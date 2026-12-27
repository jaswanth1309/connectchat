package com.jaswanth.functionalchatapplication.service;

import lombok.RequiredArgsConstructor;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.*;

@Service
@RequiredArgsConstructor
public class OnlineUserService {
    private final SimpMessagingTemplate messages;
    private final Map<String, String> sessions = new HashMap<>();
    private final Map<String, View> views = new HashMap<>();
    private record View(String user, String peer, Instant expires) {}

    public synchronized void addUser(String id, String user) {
        sessions.put(id, user);
    }

    public synchronized void removeUser(String id) {
        sessions.remove(id);
        leave(id);
    }

    public synchronized boolean isOnline(String username) {
        return sessions.containsValue(username);
    }

    public synchronized Set<String> getOnlineUsers() {
        return Set.copyOf(sessions.values());
    }

    // Publish presence only to the two participants while both have this chat open.
    public synchronized void view(String id, String user, String peer) {
        if (!user.equals(sessions.get(id))) return;
        View old = views.get(id);
        if (old != null && !old.peer.equals(peer)) leave(id);
        if (peer == null || peer.equals(user) || !peer.matches("[a-zA-Z0-9_]{4,20}")) return;
        views.put(id, new View(user, peer, Instant.now().plusSeconds(32)));
        if (viewing(peer, user)) {
            notifyPeer(user, peer, true);
            notifyPeer(peer, user, true);
        } else if (old == null || !old.peer.equals(peer)) {
            notifyPeer(peer, user, false);
        }
    }

    private boolean viewing(String user, String peer) {
        return views.values().stream().anyMatch(v -> v.user.equals(user) && v.peer.equals(peer)
                && v.expires.isAfter(Instant.now()));
    }

    private void leave(String id) {
        View v = views.remove(id);
        if (v != null && !viewing(v.user, v.peer) && viewing(v.peer, v.user)) {
            notifyPeer(v.user, v.peer, false);
        }
    }

    private void notifyPeer(String user, String peer, boolean active) {
        messages.convertAndSendToUser(peer, "/queue/viewing", Map.of("sender", user, "active", active));
    }

    @Scheduled(fixedDelay = 5000)
    public synchronized void expireViews() {
        Instant now = Instant.now();
        views.entrySet().stream().filter(e -> e.getValue().expires.isBefore(now))
                .map(Map.Entry::getKey).toList().forEach(this::leave);
    }
}
