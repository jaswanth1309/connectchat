package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import com.jaswanth.functionalchatapplication.dto.ChatMessage;
import com.jaswanth.functionalchatapplication.entity.Conversation;
import com.jaswanth.functionalchatapplication.entity.Message;
import com.jaswanth.functionalchatapplication.entity.User;
import com.jaswanth.functionalchatapplication.repo.ConversationRepo;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import com.jaswanth.functionalchatapplication.service.ChatOrchestrationService;
import com.jaswanth.functionalchatapplication.service.ChatService;
import com.jaswanth.functionalchatapplication.service.ConversationService;
import com.jaswanth.functionalchatapplication.service.OnlineUserService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.context.annotation.Import;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

@DataJpaTest(showSql = false)
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.ANY)
@ActiveProfiles("test")
@Import({ConversationService.class, ChatService.class, ChatOrchestrationService.class})
class ConversationRaceTests {
    @Autowired ChatOrchestrationService send;
    @Autowired ConversationService chats;
    @Autowired ConversationRepo summaries;
    @Autowired MessageRepo messages;
    @Autowired UserRepo users;
    @MockitoBean SimpMessagingTemplate broker;
    @MockitoBean OnlineUserService presence;

    private User newUser(String username) {
        return users.saveAndFlush(User.builder().username(username).password("unused")
                .provider(AuthProvider.LOCAL).build());
    }

    private ChatMessage payload(String receiver, String content, UUID id) {
        ChatMessage message = new ChatMessage(receiver, content, null);
        message.setClientMessageId(id);
        return message;
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void simultaneousFirstMessagesAndIdempotentRetriesProduceOnlyOneConversation() throws Exception {
        User a = newUser("RaceA");
        User b = newUser("RaceB");
        var ready = new CountDownLatch(2);
        var go = new CountDownLatch(1);
        var pool = Executors.newFixedThreadPool(2);
        try {
            UUID id = UUID.randomUUID();
            var fromA = pool.submit(() -> {
                ready.countDown();
                assertTrue(go.await(5, TimeUnit.SECONDS));
                return send.processPrivateMessage(a.getUsername(), payload(b.getUsername(), "First", id));
            });
            var fromB = pool.submit(() -> {
                ready.countDown();
                assertTrue(go.await(5, TimeUnit.SECONDS));
                return send.processPrivateMessage(b.getUsername(), payload(a.getUsername(), "Reply", UUID.randomUUID()));
            });
            assertTrue(ready.await(5, TimeUnit.SECONDS));
            go.countDown();
            Message first = fromA.get(15, TimeUnit.SECONDS);
            assertNotNull(fromB.get(15, TimeUnit.SECONDS).getId());
            var retried = send.processPrivateMessage(a.getUsername(), payload(b.getUsername(), "First", id));
            assertEquals(first.getId(), retried.getId());
            assertEquals(2, messages.findConversationMessages(a.getUsername(), b.getUsername()).size());
            List<Conversation> rows = summaries.findByUser1OrUser2OrderByLastMessageTimeDesc(a.getUsername(), a.getUsername());
            assertEquals(1, rows.size());
            assertEquals(1, rows.get(0).getUnreadCountUser1());
            assertEquals(1, rows.get(0).getUnreadCountUser2());
        } finally {
            pool.shutdownNow();
            messages.deleteAll(messages.findConversationMessages(a.getUsername(), b.getUsername()));
            summaries.deleteAll(summaries.findByUser1OrUser2OrderByLastMessageTimeDesc(a.getUsername(), a.getUsername()));
            users.deleteAll(List.of(a, b));
        }
    }

    @Test
    void existingDuplicateSummariesDoNotLoseHistoryOrPreventSends() {
        User a = newUser("LegacyA"); User b = newUser("LegacyB");
        messages.saveAndFlush(Message.builder().sender(a.getUsername()).receiver(b.getUsername())
                .content("Original").timestamp(Instant.now().minusSeconds(10)).status(MessageStatus.SENT).build());
        for (int i = 0; i < 2; i++) {
            summaries.saveAndFlush(Conversation.builder().user1(a.getUsername()).user2(b.getUsername())
                    .lastMessage("Stale duplicate").lastMessageTime(Instant.now())
                    .unreadCountUser1(20).unreadCountUser2(20).build());
        }
        var response = chats.getUserConversations(b.getUsername());
        assertEquals(1, response.size());
        assertEquals("Original", response.get(0).getLastMessage());
        assertEquals(1, response.get(0).getUnreadCount());
        send.processPrivateMessage(a.getUsername(), payload(b.getUsername(), "New", UUID.randomUUID()));
        assertEquals(2, messages.findConversationMessages(a.getUsername(), b.getUsername()).size());
        assertEquals(2, summaries.findByUser1OrUser2OrderByLastMessageTimeDesc(a.getUsername(), a.getUsername()).size(),
                "Legacy summary rows are not destroyed by a new send.");
        var updated = chats.getUserConversations(b.getUsername());
        assertEquals(1, updated.size());
        assertEquals("New", updated.get(0).getLastMessage());
        assertEquals(2, updated.get(0).getUnreadCount());
    }
}
