package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.entity.BellSubscription;
import com.jaswanth.functionalchatapplication.repo.BellSubscriptionRepo;
import com.jaswanth.functionalchatapplication.repo.RefreshTokenRepo;
import nl.martijndwars.webpush.*;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.springframework.beans.factory.annotation.Value;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Security;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;

@Service
@Slf4j
public class BellPushService {
    private final BellSubscriptionRepo subscriptions;
    private final RefreshTokenRepo sessions;
    private final String publicKey;
    private final WebPush push;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5)).followRedirects(HttpClient.Redirect.NEVER).build();

    // Use the established Web Push library for encryption/VAPID, and a bounded, redirect-free HTTP transport.
    static final class WebPush extends AbstractPushService<WebPush> {
        WebPush(String pub, String priv, String subject) throws GeneralSecurityException {
            super(pub, priv, subject);
        }
        nl.martijndwars.webpush.HttpRequest prepare(Notification note) throws Exception {
            return prepareRequest(note, Encoding.AES128GCM);
        }
    }

    public BellPushService(BellSubscriptionRepo subscriptions, RefreshTokenRepo sessions,
                           @Value("${BELL_VAPID_PUBLIC:}") String publicKey,
                           @Value("${BELL_VAPID_PRIVATE:}") String privateKey,
                           @Value("${BELL_VAPID_SUBJECT:https://connectchat-jaswanth.vercel.app}") String subject) {
        this.subscriptions = subscriptions;
        this.sessions = sessions;
        this.publicKey = publicKey;
        if (Security.getProvider("BC") == null) Security.addProvider(new BouncyCastleProvider());
        try {
            push = publicKey.isBlank() || privateKey.isBlank() ? null : new WebPush(publicKey, privateKey, subject);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Invalid bell push configuration");
        }
    }

    public record Keys(String p256dh, String auth) {}
    public record Registration(String endpoint, Keys keys) {}
    public record Config(String publicKey, boolean enabled, boolean selectedElsewhere) {}

    public Config config(String username, Long sid) {
        var selected = push == null ? Optional.<BellSubscription>empty()
                : subscriptions.findById(username).filter(this::active);
        boolean here = sid != null && selected.filter(b -> sid.equals(b.getSessionId())).isPresent();
        return new Config(push == null ? "" : publicKey, here, selected.isPresent() && !here);
    }

    public void register(String username, Long sid, Registration registration) {
        if (push == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Bell push not configured");
        if (sid == null || sessions.findById(sid).filter(s -> s.getUsername().equals(username)
                && s.getExpiryDate().isAfter(Instant.now()) && s.getToken().startsWith("web:")).isEmpty())
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Sign in to enable background bells");
        if (registration == null || !allowedEndpoint(registration.endpoint()) || registration.keys() == null
                || !validKeys(registration.keys())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid push subscription");
        }
        subscriptions.save(new BellSubscription(username, sid, registration.endpoint(),
                registration.keys().p256dh(), registration.keys().auth(), Instant.now().truncatedTo(ChronoUnit.MICROS)));
    }

    public void disable(String username, Long sid) {
        if (sid != null) subscriptions.disable(username, sid);
    }

    static boolean allowedEndpoint(String endpoint) {
        if (endpoint == null || endpoint.length() > 2048) return false;
        try {
            URI u = URI.create(endpoint);
            if (!"https".equals(u.getScheme()) || u.getUserInfo() != null || u.getFragment() != null
                    || u.getHost() == null || (u.getPort() != -1 && u.getPort() != 443)) return false;
            String host = u.getHost().toLowerCase(Locale.ROOT);
            String path = u.getPath();
            return (host.equals("fcm.googleapis.com") && (path.startsWith("/fcm/send/") || path.startsWith("/wp/")))
                    || (host.equals("updates.push.services.mozilla.com") && path.startsWith("/wpush/"))
                    || (host.equals("web.push.apple.com") && path.startsWith("/"));
        } catch (IllegalArgumentException e) { return false; }
    }

    private static boolean validKeys(Keys k) {
        try {
            if (k.p256dh() == null || k.auth() == null || k.p256dh().length() > 100 || k.auth().length() > 40) return false;
            byte[] pub = Base64.getUrlDecoder().decode(k.p256dh());
            if (pub.length != 65 || pub[0] != 4 || Base64.getUrlDecoder().decode(k.auth()).length != 16) return false;
            Utils.loadPublicKey(k.p256dh());
            return true;
        } catch (RuntimeException | GeneralSecurityException e) { return false; }
    }

    private boolean active(BellSubscription b) {
        return sessions.existsByIdAndUsernameAndExpiryDateAfter(b.getSessionId(), b.getUsername(), Instant.now());
    }
    public boolean available(String user) {
        return push != null && subscriptions.findById(user).filter(this::active).isPresent();
    }

    public void send(String user) {
        if (push == null) return;
        subscriptions.findById(user).filter(this::active).ifPresent(b -> {
            if (!allowedEndpoint(b.getEndpoint())) return;
            try {
                byte[] payload = "{\"type\":\"bell\"}".getBytes(StandardCharsets.UTF_8);
                Notification note = new Notification(b.getEndpoint(),
                        (org.bouncycastle.jce.interfaces.ECPublicKey) Utils.loadPublicKey(b.getP256dh()),
                        Base64.getUrlDecoder().decode(b.getAuth()), payload, 15, Urgency.HIGH, "connect-bell");
                var prepared = push.prepare(note);
                var request = java.net.http.HttpRequest.newBuilder(URI.create(prepared.getUrl())).timeout(Duration.ofSeconds(8));
                prepared.getHeaders().forEach(request::header);
                http.sendAsync(request.POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(prepared.getBody())).build(),
                        HttpResponse.BodyHandlers.discarding()).thenAccept(response -> {
                            if (response.statusCode() == 404 || response.statusCode() == 410)
                                subscriptions.removeVersion(b.getUsername(), b.getUpdatedAt());
                            else if (response.statusCode() / 100 != 2)
                                log.warn("Bell push provider returned status {}", response.statusCode());
                        }).exceptionally(e -> { log.warn("Bell push transport failed"); return null; });
            } catch (Exception e) {
                // Never log capability URLs, encryption keys, or notification payloads.
                log.warn("Bell push preparation failed");
            }
        });
    }

    @Scheduled(fixedDelay = 3600000)
    public void prune() { subscriptions.prune(Instant.now()); }
}
