package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.controller.BellController;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.service.BellPushService;
import org.junit.jupiter.api.Test;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.web.socket.messaging.SessionDisconnectEvent;

import java.util.Map;
import static org.mockito.Mockito.*;

class BellTests {
    private final MessageRepo history = mock(MessageRepo.class);
    private final SimpMessagingTemplate broker = mock(SimpMessagingTemplate.class);
    private final BellPushService push = mock(BellPushService.class);
    private final BellController bells = new BellController(broker, history, push);

    private void tap(String who, String peer) {
        bells.send(() -> who, new BellController.Target(peer));
    }
    private void allow(String session, boolean on) {
        bells.ready(session, () -> "Avinash", new BellController.Preference(on));
    }

    @Test void silentForSelfUnknownInvalidOfflineOrMutedTargets() {
        tap("Jashu", "Avinash");
        allow("phone", true);
        tap("Avinash", "Avinash");
        tap("Jashu", null);
        tap("Jashu", "../queue/other");
        tap("Jashu", "Someone");
        allow("phone", false);
        tap("Jashu", "Avinash");
        verifyNoInteractions(broker, history);
    }

    @Test void strangerCannotPingBySearchingAUsername() {
        allow("phone", true);
        tap("Stranger", "Avinash");
        verify(history).existsBySenderAndReceiver("Avinash", "Stranger");
        verifyNoMoreInteractions(history);
        verifyNoInteractions(broker);
    }

    @Test void oneRecipientSessionOneCueAndNoSenderDataOrHistoryWrite() {
        when(history.existsBySenderAndReceiver("Avinash", "Jashu")).thenReturn(true);
        allow("old", true);
        allow("mobile", true);
        allow("old", false);
        tap("Jashu", "Avinash");
        tap("Jashu", "Avinash");
        tap("Other", "Avinash");
        verify(broker).convertAndSendToUser(eq("mobile"), eq("/queue/bell"),
                eq(Map.of("sound","ting")), argThat((Map<String,Object> h) -> "mobile".equals(h.get("simpSessionId"))));
        verify(history).existsBySenderAndReceiver("Avinash", "Jashu");
        verifyNoMoreInteractions(broker, history);
    }

    @Test void closedTabUsesOptedInBackgroundDevice() {
        when(push.available("Avinash")).thenReturn(true);
        when(history.existsBySenderAndReceiver("Avinash", "Jashu")).thenReturn(true);
        tap("Jashu", "Avinash");
        tap("Jashu", "Avinash");
        verify(push, times(1)).send("Avinash");
        verifyNoInteractions(broker);
    }

    @Test void strangerCannotTriggerBackgroundPush() {
        when(push.available("Avinash")).thenReturn(true);
        tap("Stranger", "Avinash");
        verify(push, never()).send(anyString());
        verifyNoInteractions(broker);
    }

    @Test void staleForegroundFallsBackToPush() {
        when(push.available("Avinash")).thenReturn(true);
        when(history.existsBySenderAndReceiver("Avinash", "Jashu")).thenReturn(true);
        allow("mobile", true);
        tap("Jashu", "Avinash");
        verify(push, timeout(2500)).send("Avinash");
    }

    @Test void confirmedForegroundPlaybackSuppressesPush() throws Exception {
        when(push.available("Avinash")).thenReturn(true);
        when(history.existsBySenderAndReceiver("Avinash", "Jashu")).thenReturn(true);
        allow("mobile", true);
        tap("Jashu", "Avinash");
        var captor = org.mockito.ArgumentCaptor.forClass(Object.class);
        verify(broker).convertAndSendToUser(eq("mobile"), eq("/queue/bell"), captor.capture(), anyMap());
        String id = (String)((Map<?,?>) captor.getValue()).get("id");
        bells.heard("mobile", () -> "Avinash", new BellController.Heard(id));
        verify(push, after(1600).never()).send("Avinash");
    }

    @Test void neverReplaysAfterDisconnectAndReconnect() {
        allow("mobile", true);
        SessionDisconnectEvent event = mock(SessionDisconnectEvent.class);
        when(event.getUser()).thenReturn(() -> "Avinash");
        when(event.getSessionId()).thenReturn("mobile");
        bells.disconnected(event);
        tap("Jashu", "Avinash");
        allow("new", true);
        verifyNoInteractions(history, broker);
    }
}
