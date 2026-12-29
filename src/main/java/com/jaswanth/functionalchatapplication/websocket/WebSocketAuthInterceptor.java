package com.jaswanth.functionalchatapplication.websocket;

import com.jaswanth.functionalchatapplication.security.JwtService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.MessageDeliveryException;
import org.springframework.messaging.simp.stomp.StompCommand;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.messaging.support.MessageHeaderAccessor;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.stereotype.Component;

import java.util.Collections;

@Slf4j
@Component
@RequiredArgsConstructor
public class WebSocketAuthInterceptor implements ChannelInterceptor {

    private final JwtService jwtService;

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

            String username = jwtService.extractUsername(token);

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
            if (accessor.getUser() == null) throw new MessageDeliveryException("Sign in first");
            String dest = accessor.getDestination();
            boolean allowed = StompCommand.SUBSCRIBE.equals(accessor.getCommand())
                ? "/user/queue/messages".equals(dest) || "/user/queue/typing".equals(dest) || "/user/queue/read-receipts".equals(dest)
                    || "/user/queue/viewing".equals(dest) || "/user/queue/bell".equals(dest)
                    || "/user/queue/message-changes".equals(dest)
                : "/app/private-message".equals(dest) || "/app/typing".equals(dest) || "/app/read-messages".equals(dest)
                    || "/app/viewing".equals(dest) || "/app/inbox".equals(dest)
                    || "/app/bell".equals(dest) || "/app/bell-ready".equals(dest);
            if (!allowed) throw new MessageDeliveryException("Unknown destination");
        }
        return message;
    }
}
