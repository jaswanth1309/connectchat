package com.jaswanth.functionalchatapplication.websocket;

import com.jaswanth.functionalchatapplication.security.JwtService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.MessageDeliveryException;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.simp.stomp.StompCommand;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.messaging.support.MessageHeaderAccessor;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;

import java.time.Instant;
import java.util.Collections;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;

@Slf4j
@Component
@RequiredArgsConstructor
public class WebSocketAuthInterceptor implements ChannelInterceptor {

    private final JwtService jwtService;
    private final ConcurrentMap<String, WebSocketSession> transports = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, Credential> credentials = new ConcurrentHashMap<>();

    private record Credential(String token, Instant expiresAt) {}

    public void opened(WebSocketSession session) {
        transports.put(session.getId(), session);
    }

    public void closed(WebSocketSession session) {
        if (transports.remove(session.getId(), session)) credentials.remove(session.getId());
    }

    private boolean active(Credential credential) {
        return credential != null && Instant.now().isBefore(credential.expiresAt())
                && jwtService.isValid(credential.token());
    }

    // An idle session must not keep subscriptions alive after its credential expires
    // or its device is revoked. Inbound/outbound checks also enforce this between sweeps.
    @Scheduled(fixedDelay = 5000)
    public void expireSessions() {
        credentials.forEach((id, credential) -> {
            try {
                if (!active(credential) && credentials.get(id) == credential) {
                    WebSocketSession transport = transports.get(id);
                    if (transport != null && transport.isOpen()) {
                        transport.close(new CloseStatus(1008, "Session expired or revoked"));
                    }
                    credentials.remove(id, credential);
                }
            } catch (Exception ex) {
                // Keep the record for retry after transient infrastructure failures.
                log.warn("Could not check or close WebSocket session: {}", ex.getClass().getSimpleName());
            }
        });
    }

    // Only pass deliveries to sessions whose original authentication is still valid.
    // STOMP management frames (CONNECTED, ERROR, DISCONNECT ACK) are not user content.
    public Message<?> authorizeOutbound(Message<?> message) {
        if (SimpMessageType.MESSAGE != SimpMessageHeaderAccessor.getMessageType(message.getHeaders())) return message;
        String id = SimpMessageHeaderAccessor.getSessionId(message.getHeaders());
        if (id == null) return null;
        try {
            return active(credentials.get(id)) ? message : null;
        } catch (RuntimeException ex) {
            // Fail closed: the scheduled sweep will try again when the DB recovers.
            return null;
        }
    }


    @Override
    public Message<?> preSend(Message<?> message, MessageChannel channel) {
        StompHeaderAccessor accessor = MessageHeaderAccessor.getAccessor(message, StompHeaderAccessor.class);

        if (accessor == null) {
            return message;
        }

        if (StompCommand.CONNECT.equals(accessor.getCommand()) || StompCommand.STOMP.equals(accessor.getCommand())) {
            String authHeader = accessor.getFirstNativeHeader("Authorization");
            String token = authHeader != null && authHeader.startsWith("Bearer ")
                    ? authHeader.substring(7) : null;
            if (token == null || !jwtService.isValid(token)) {

                log.warn("Invalid WebSocket token");

                throw new MessageDeliveryException("Invalid JWT token");
            }

            String id = accessor.getSessionId();
            if (id == null || !transports.containsKey(id) || credentials.containsKey(id)) throw new MessageDeliveryException("Invalid session");
            String username;
            Instant expiresAt;
            try {
                username = jwtService.extractUsername(token);
                expiresAt = jwtService.extractExpiration(token).toInstant();
            } catch (RuntimeException ex) {
                throw new MessageDeliveryException("Invalid JWT token");
            }
            if (!Instant.now().isBefore(expiresAt)) throw new MessageDeliveryException("Invalid JWT token");
            credentials.put(id, new Credential(token, expiresAt));

            UsernamePasswordAuthenticationToken auth =
                    new UsernamePasswordAuthenticationToken(
                            username,
                            null,
                            Collections.emptyList()
                    );

            accessor.setUser(auth);

            log.info("WebSocket authenticated for user: {}", username);
        }
        if (StompCommand.SEND.equals(accessor.getCommand()) || StompCommand.SUBSCRIBE.equals(accessor.getCommand())) {
            if (accessor.getUser() == null || accessor.getSessionId() == null
                    || !active(credentials.get(accessor.getSessionId()))) {
                throw new MessageDeliveryException("Session expired or revoked");
            }
            String dest = accessor.getDestination();
            boolean allowed = StompCommand.SUBSCRIBE.equals(accessor.getCommand())
                ? "/user/queue/messages".equals(dest) || "/user/queue/typing".equals(dest) || "/user/queue/read-receipts".equals(dest)
                    || "/user/queue/viewing".equals(dest) || "/user/queue/bell".equals(dest)
                    || "/user/queue/message-changes".equals(dest)
                : "/app/private-message".equals(dest) || "/app/typing".equals(dest) || "/app/read-messages".equals(dest)
                    || "/app/viewing".equals(dest) || "/app/inbox".equals(dest)
                    || "/app/bell".equals(dest) || "/app/bell-ready".equals(dest) || "/app/bell-heard".equals(dest);
            if (!allowed) throw new MessageDeliveryException("Unknown destination");
        }
        return message;
    }
}
