package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.service.BellPushService;
import lombok.RequiredArgsConstructor;
import org.springframework.context.event.EventListener;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.messaging.handler.annotation.MessageMapping;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Controller;
import org.springframework.web.socket.messaging.SessionDisconnectEvent;

import java.security.Principal;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/** One-way recipient cues with an opt-in, short-lived background push fallback. */
@Controller
@RequiredArgsConstructor
public class BellController {
    private final SimpMessagingTemplate broker;
    private final MessageRepo history;
    private final BellPushService push;
    private static final int GAP_SECONDS = 3;
    private static final int LEASE_SECONDS = 35;

    public record Target(String receiver) {}
    public record Preference(boolean enabled) {}
    public record Heard(String id) {}
    private record Pending(String id, String session) {}
    private record Device(String session, Instant until) {}

    // Only the latest foreground session on which the recipient enabled audio.
    private final Map<String, Device> devices = new HashMap<>();
    private final Map<String, Instant> sent = new HashMap<>();
    private final Map<String, Pending> pending = new HashMap<>();
    private final Map<String, Instant> received = new HashMap<>();

    @MessageMapping("/bell-ready")
    public synchronized void ready(@Header("simpSessionId") String session,
                                   Principal principal, Preference preference) {
        String user = principal.getName();
        if (preference.enabled()) {
            devices.put(user, new Device(session, Instant.now().plusSeconds(LEASE_SECONDS)));
        } else {
            drop(user, session);
        }
    }

    private void drop(String user, String session) {
        devices.computeIfPresent(user, (k, d) -> d.session().equals(session) ? null : d);
    }

    @EventListener
    public synchronized void disconnected(SessionDisconnectEvent event) {
        if (event.getUser() != null) drop(event.getUser().getName(), event.getSessionId());
    }

    @MessageMapping("/bell-heard")
    public synchronized void heard(@Header("simpSessionId") String session, Principal principal, Heard heard) {
        Pending current = pending.get(principal.getName());
        if (current != null && current.id().equals(heard.id()) && current.session().equals(session))
            pending.remove(principal.getName());
    }

    @MessageMapping("/bell")
    public void send(Principal principal, Target request) {
        String from = principal.getName();
        String to = request.receiver();
        if (to == null || to.equalsIgnoreCase(from) || !to.matches("[a-zA-Z0-9_]{4,20}")) return;
        Device device;
        synchronized (this) {
            Instant now = Instant.now();
            if (sent.getOrDefault(from, Instant.EPOCH).isAfter(now) ||
                    received.getOrDefault(to, Instant.EPOCH).isAfter(now)) return;
            sent.put(from, now.plusSeconds(GAP_SECONDS));
            device = devices.get(to);
            if (device != null && !device.until().isAfter(now)) device = null;
        }
        boolean background = push.available(to);
        if (device == null && !background) return;
        // A username search or unsolicited first message is not a trusted contact.
        if (!history.existsBySenderAndReceiver(to, from)) return;

        synchronized (this) {
            Instant now = Instant.now();
            if (received.getOrDefault(to, Instant.EPOCH).isAfter(now)) return;
            Device current = devices.get(to);
            device = current != null && current.until().isAfter(now) ? current : null;
            if (device == null && !background) return;
            received.put(to, now.plusSeconds(GAP_SECONDS));
        }

        if (device == null) {
            push.send(to);
            return;
        }

        // If the tab became hidden or closed after advertising readiness, use
        // background push unless this exact recipient socket confirms playback.
        Map<String, String> signal = Map.of("sound", "ting");
        if (background) {
            Pending cue = new Pending(UUID.randomUUID().toString(), device.session());
            synchronized (this) { pending.put(to, cue); }
            signal = Map.of("sound", "ting", "id", cue.id());
            CompletableFuture.delayedExecutor(1200, TimeUnit.MILLISECONDS).execute(() -> {
                boolean missed;
                synchronized (this) { missed = pending.remove(to, cue); }
                if (missed) push.send(to);
            });
        }
        var headers = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        headers.setSessionId(device.session());
        headers.setLeaveMutable(true);
        broker.convertAndSendToUser(device.session(), "/queue/bell", signal, headers.getMessageHeaders());
    }

    @Scheduled(fixedDelay = 30000)
    public synchronized void expire() {
        Instant now = Instant.now();
        devices.values().removeIf(d -> !d.until().isAfter(now));
        sent.values().removeIf(until -> !until.isAfter(now));
        received.values().removeIf(until -> !until.isAfter(now));
    }
}
