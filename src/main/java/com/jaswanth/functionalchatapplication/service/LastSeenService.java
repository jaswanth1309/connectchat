package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.exception.ResourceNotFoundException;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.Set;

@Service
@RequiredArgsConstructor
public class LastSeenService {
    private final UserRepo users;
    private final MessageRepo messages;
    private final OnlineUserService online;

    public record Privacy(boolean showLastSeen) {}
    public record Peer(String username, boolean online, Instant lastSeen) {}
    public record Presence(Set<String> onlineUsers, Peer peer) {}

    @Transactional(readOnly = true)
    public Privacy privacy(String username) {
        return users.findByUsername(username)
                .map(user -> new Privacy(!Boolean.TRUE.equals(user.getHideLastSeen())))
                .orElseThrow(() -> new ResourceNotFoundException("User does not exist"));
    }

    @Transactional
    public Privacy updatePrivacy(String username, boolean show) {
        if (users.updateLastSeenPrivacy(username, !show) != 1)
            throw new ResourceNotFoundException("User does not exist");
        return new Privacy(show);
    }

    // Foreground heartbeats are authenticated. Use server time, never a client timestamp.
    // Throttle durable writes even with multiple tabs, so account presence is bounded.
    @Transactional
    public Presence poll(String username, String peer, Instant now) {
        users.touchLastSeen(username, now, now.minusSeconds(12));
        Set<String> connected = online.getOnlineUsers();
        if (peer == null || peer.equals(username)) return new Presence(connected, null);
        var target = users.findByUsername(peer).orElse(null);
        if (target == null) return new Presence(connected, new Peer(peer, false, null));
        Instant seen = target.getLastSeen();
        // A hidden tab may keep its transport open. Foreground activity expires
        // after 30 seconds. Null supports old clients until their first heartbeat.
        boolean active = connected.contains(peer) && (seen == null || seen.isAfter(now.minusSeconds(30)));
        // Only a person the peer has actually messaged can see their timestamp.
        // This prevents sending unsolicited messages to track arbitrary accounts.
        Instant visible = !active && !Boolean.TRUE.equals(target.getHideLastSeen())
                && seen != null && messages.existsBySenderAndReceiver(peer, username) ? seen : null;
        return new Presence(connected, new Peer(peer, active, visible));
    }
}
