package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.repo.RefreshTokenRepo;
import com.jaswanth.functionalchatapplication.security.JwtService;
import com.jaswanth.functionalchatapplication.websocket.WebSocketAuthInterceptor;
import org.junit.jupiter.api.Test;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageDeliveryException;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.simp.stomp.StompCommand;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;

import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class WebSocketSessionExpiryTests {
    private static final String TOKEN = "signed-token";
    private static final String ID = "session-a";

    @Test void revokedDeviceCannotSendOrReceiveEvenBeforeTransportSweep() throws Exception {
        JwtService jwt = mock(JwtService.class);
        when(jwt.isValid(TOKEN)).thenReturn(true);
        when(jwt.extractUsername(TOKEN)).thenReturn("Jashu");
        when(jwt.extractExpiration(TOKEN)).thenReturn(Date.from(Instant.now().plusSeconds(3600)));
        var auth = new WebSocketAuthInterceptor(jwt);
        WebSocketSession transport = mock(WebSocketSession.class);
        when(transport.getId()).thenReturn(ID);
        when(transport.isOpen()).thenReturn(true);
        auth.opened(transport);
        StompHeaderAccessor connection = connect(auth);
        Message<byte[]> send = send(connection);
        Message<byte[]> outbound = outbound();
        assertSame(send, auth.preSend(send, null));
        assertSame(outbound, auth.authorizeOutbound(outbound));

        when(jwt.isValid(TOKEN)).thenReturn(false);
        assertThrows(MessageDeliveryException.class, () -> auth.preSend(send, null));
        assertNull(auth.authorizeOutbound(outbound));
        auth.expireSessions();
        verify(transport).close(argThat(status -> status.getCode() == CloseStatus.POLICY_VIOLATION.getCode()));
    }

    @Test void idleSocketStopsReceivingWhenAccessTokenExpires() throws Exception {
        JwtService jwt = mock(JwtService.class);
        when(jwt.isValid(TOKEN)).thenReturn(true);
        when(jwt.extractUsername(TOKEN)).thenReturn("Jashu");
        when(jwt.extractExpiration(TOKEN)).thenReturn(Date.from(Instant.now().plusSeconds(3)));
        var auth = new WebSocketAuthInterceptor(jwt);
        WebSocketSession transport = mock(WebSocketSession.class);
        when(transport.getId()).thenReturn(ID);
        when(transport.isOpen()).thenReturn(true);
        auth.opened(transport);
        StompHeaderAccessor connection = connect(auth);
        Message<byte[]> send = send(connection);
        Message<byte[]> outbound = outbound();
        assertSame(outbound, auth.authorizeOutbound(outbound));
        await().atMost(Duration.ofSeconds(5)).until(() -> auth.authorizeOutbound(outbound) == null);
        assertThrows(MessageDeliveryException.class, () -> auth.preSend(send, null));
        auth.expireSessions();
        verify(transport).close(argThat(status -> status.getCode() == 1008));
    }

    @Test void jwtRevocationIsScopedToTheExactDeviceAndNewTokensExpire() {
        RefreshTokenRepo tokens = mock(RefreshTokenRepo.class);
        AtomicBoolean firstDevice = new AtomicBoolean(true);
        when(tokens.existsByIdAndUsernameAndExpiryDateAfter(eq(1L), eq("Jashu"), any(Instant.class)))
                .thenAnswer(inv -> firstDevice.get());
        when(tokens.existsByIdAndUsernameAndExpiryDateAfter(eq(2L), eq("Jashu"), any(Instant.class))).thenReturn(true);
        JwtService jwt = new JwtService(tokens);
        ReflectionTestUtils.setField(jwt, "secret", "0123456789ABCDEF".repeat(4));
        ReflectionTestUtils.setField(jwt, "expiration", 3600000L);
        jwt.init();
        String first = jwt.generateToken("Jashu", 1L);
        String second = jwt.generateToken("Jashu", 2L);
        assertTrue(jwt.isValid(first));
        assertTrue(jwt.isValid(second));
        firstDevice.set(false);
        assertFalse(jwt.isValid(first));
        assertTrue(jwt.isValid(second));
        ReflectionTestUtils.setField(jwt, "expiration", -1000L);
        assertFalse(jwt.isValid(jwt.generateToken("Jashu", 2L)));
    }

    private StompHeaderAccessor connect(WebSocketAuthInterceptor auth) {
        StompHeaderAccessor connection = StompHeaderAccessor.create(StompCommand.CONNECT);
        connection.setSessionId(ID);
        connection.setNativeHeader("Authorization", "Bearer " + TOKEN);
        connection.setLeaveMutable(true);
        auth.preSend(MessageBuilder.createMessage(new byte[0], connection.getMessageHeaders()), null);
        return connection;
    }

    private Message<byte[]> send(StompHeaderAccessor connection) {
        StompHeaderAccessor send = StompHeaderAccessor.create(StompCommand.SEND);
        send.setSessionId(ID);
        send.setUser(connection.getUser());
        send.setDestination("/app/private-message");
        send.setLeaveMutable(true);
        return MessageBuilder.createMessage(new byte[0], send.getMessageHeaders());
    }

    private Message<byte[]> outbound() {
        SimpMessageHeaderAccessor outgoing = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        outgoing.setSessionId(ID);
        return MessageBuilder.createMessage(new byte[0], outgoing.getMessageHeaders());
    }
}
