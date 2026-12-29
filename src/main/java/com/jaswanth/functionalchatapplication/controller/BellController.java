package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.repo.MessageRepo;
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

/** Transient one-way cues. No chat message, receipt, push or deferred delivery. */
@Controller
@RequiredArgsConstructor
public class BellController {
    private final SimpMessagingTemplate broker;
    private final MessageRepo history;
    private static final int GAP_SECONDS = 3;
    private static final int LEASE_SECONDS = 35;

    public record Target(String receiver) {}
    public record Preference(boolean enabled) {}
    private record Device(String session, Instant until) {}

    // Only the latest foreground session on which the recipient enabled audio.
    private final Map<String, Device> devices = new HashMap<>();
    private final Map<String, Instant> sent = new HashMap<>();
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

    @MessageMapping("/bell")
    public void send(Principal principal, Target request) {
        String from = principal.getName();
        String to = request.receiver();
        if (to == null || to.equalsIgnoreCase(from) || !to.matches("[a-zA-Z0-9_]{4,20}")) return;
        Device device;
        synchronized (this) {
            Instant now = Instant.now();
            device = devices.get(to);
            if (device == null || !device.until().isAfter(now) ||
                    sent.getOrDefault(from, Instant.EPOCH).isAfter(now) ||
                    received.getOrDefault(to, Instant.EPOCH).isAfter(now)) return;
            sent.put(from, now.plusSeconds(GAP_SECONDS));
        }
        // A username search or unsolicited first message is not a trusted contact.
        if (!history.existsBySenderAndReceiver(to, from)) return;

        synchronized (this) {
            Instant now = Instant.now();
            Device current = devices.get(to);
            if (current == null || !current.session().equals(device.session()) ||
                    !current.until().isAfter(now) ||
                    received.getOrDefault(to, Instant.EPOCH).isAfter(now)) return;
            received.put(to, now.plusSeconds(GAP_SECONDS));
        }

        // Use a session-specific user destination. An expired session must never
        // fall back to all of this account's phones or tabs.
        var headers = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        headers.setSessionId(device.session());
        headers.setLeaveMutable(true);
        broker.convertAndSendToUser(device.session(), "/queue/bell", Map.of("sound", "ting"),
                headers.getMessageHeaders());
    }

    @Scheduled(fixedDelay = 30000)
    public synchronized void expire() {
        Instant now = Instant.now();
        devices.values().removeIf(d -> !d.until().isAfter(now));
        sent.values().removeIf(until -> !until.isAfter(now));
        received.values().removeIf(until -> !until.isAfter(now));
    }
}
