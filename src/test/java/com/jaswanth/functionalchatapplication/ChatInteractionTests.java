package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.dto.ChatMessage;
import com.jaswanth.functionalchatapplication.entity.Message;
import com.jaswanth.functionalchatapplication.exception.ResourceNotFoundException;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.service.ChatService;
import com.jaswanth.functionalchatapplication.service.ConversationService;
import com.jaswanth.functionalchatapplication.service.OnlineUserService;
import org.junit.jupiter.api.Test;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ChatInteractionTests {
    private final MessageRepo repo = mock(MessageRepo.class);
    private final ChatService chat = new ChatService(repo, mock(ConversationService.class));

    @Test
    void replyMustReferToThisConversationAndCanQuoteEitherParticipant() {
        when(repo.findById(8L)).thenReturn(Optional.of(Message.builder()
                .sender("Karthik").receiver("Jashu").build()));
        when(repo.save(any(Message.class))).thenAnswer(call -> call.getArgument(0));
        ChatMessage reply = new ChatMessage("Karthik", "Yes", 8L);
        assertEquals(8L, chat.save("Jashu", reply).getReplyToId());
        assertThrows(ResourceNotFoundException.class, () -> chat.save("Someone", reply));
        reply.setReceiver("Jashu");
        assertEquals(8L, chat.save("Karthik", reply).getReplyToId());
        reply.setReplyToId(12L);
        assertThrows(ResourceNotFoundException.class, () -> chat.save("Karthik", reply));
        reply.setReplyToId(null);
        assertNull(chat.save("Karthik", reply).getReplyToId());
    }

    @Test
    void presenceRequiresMutualViewsAndLastViewingSessionLeaving() {
        SimpMessagingTemplate bus = mock(SimpMessagingTemplate.class);
        OnlineUserService online = new OnlineUserService(bus);
        online.addUser("a","Jashu");
        online.addUser("b","Karthik");
        online.addUser("c","Karthik");
        online.view("a","Jashu","Karthik");
        verify(bus, never()).convertAndSendToUser("Karthik","/queue/viewing",Map.of("sender","Jashu","active",true));
        online.view("b","Karthik","Jashu");
        verify(bus).convertAndSendToUser("Jashu","/queue/viewing",Map.of("sender","Karthik","active",true));
        online.view("c","Karthik","Jashu");
        clearInvocations(bus);
        online.removeUser("b");
        assertTrue(online.isOnline("Karthik"));
        verifyNoInteractions(bus);
        online.view("c","Karthik",null);
        verify(bus).convertAndSendToUser("Jashu","/queue/viewing",Map.of("sender","Karthik","active",false));
        online.removeUser("c");
        assertFalse(online.isOnline("Karthik"));
    }
}
