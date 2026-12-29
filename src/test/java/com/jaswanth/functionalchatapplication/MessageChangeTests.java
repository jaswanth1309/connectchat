package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import com.jaswanth.functionalchatapplication.entity.ChatAttachment;
import com.jaswanth.functionalchatapplication.entity.Conversation;
import com.jaswanth.functionalchatapplication.entity.Message;
import com.jaswanth.functionalchatapplication.entity.User;
import com.jaswanth.functionalchatapplication.repo.AttachmentRepo;
import com.jaswanth.functionalchatapplication.repo.ConversationRepo;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import com.jaswanth.functionalchatapplication.service.ConversationService;
import com.jaswanth.functionalchatapplication.service.MessageChangeService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.context.annotation.Import;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.transaction.TestTransaction;
import org.springframework.web.server.ResponseStatusException;
import java.time.Instant;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@DataJpaTest(showSql = false)
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.ANY)
@ActiveProfiles("test")
@Import({MessageChangeService.class, ConversationService.class})
class MessageChangeTests {
    @Autowired MessageChangeService changes;
    @Autowired ConversationService chats;
    @Autowired MessageRepo messages;
    @Autowired ConversationRepo conversations;
    @Autowired AttachmentRepo files;
    @Autowired UserRepo users;
    @MockitoBean SimpMessagingTemplate broker;

    @BeforeEach void participantsExist() {
        for (String username : new String[]{"Jashu", "Avinash"}) {
            if (users.findByUsername(username).isEmpty()) {
                users.saveAndFlush(User.builder().username(username).password("unused")
                        .provider(AuthProvider.LOCAL).build());
            }
        }
    }

    Message send(String from, String to, String text, int age) {
        var m = messages.saveAndFlush(Message.builder().sender(from).receiver(to).content(text)
                .timestamp(Instant.now().minusSeconds(age)).status(MessageStatus.SENT).build());
        chats.createOrUpdateConversation(from, to, text);
        return m;
    }

    @Test void editPreservesSendTimeAndUnreadCountsAndPublishesOnlyAfterCommit() {
        var m = send("Jashu", "Avinash", "Hi", 200);
        var timestamp = m.getTimestamp();
        var event = changes.edit("Jashu", m.getId(), "  Updated  ");
        assertEquals(timestamp, m.getTimestamp());
        assertNotNull(m.getEditedAt());
        assertEquals("Updated", m.getContent());
        assertEquals("Updated", chats.getUserConversations("Avinash").get(0).getLastMessage());
        assertEquals(1, chats.getUserConversations("Avinash").get(0).getUnreadCount());
        Long chatId = conversations.findAllByUser1AndUser2OrderByIdAsc("Avinash", "Jashu").get(0).getId();
        verifyNoInteractions(broker);
        TestTransaction.flagForCommit();
        TestTransaction.end();
        try {
            verify(broker).convertAndSendToUser("Avinash", "/queue/message-changes", event);
            verify(broker).convertAndSendToUser("Jashu", "/queue/message-changes", event);
            verifyNoMoreInteractions(broker);
        } finally {
            messages.deleteById(m.getId());
            conversations.deleteById(chatId);
        }
    }

    @Test void onlyTheOriginalAuthorCanChangeMessages() {
        var m = send("Jashu", "Avinash", "Hi", 3);
        for (String user : new String[]{"Avinash", "Rushi"}) {
            assertEquals(404, assertThrows(ResponseStatusException.class,
                    () -> changes.edit(user, m.getId(), "Changed")).getStatusCode().value());
            assertEquals(404, assertThrows(ResponseStatusException.class,
                    () -> changes.unsend(user, m.getId())).getStatusCode().value());
        }
        assertEquals("Hi", messages.findById(m.getId()).orElseThrow().getContent());
    }

    @Test void fiveMinutesCountsFromSendEvenAfterAnEdit() {
        var m = send("Jashu", "Avinash", "Original", 300);
        m.setEditedAt(Instant.now().minusSeconds(1));
        assertEquals(410, assertThrows(ResponseStatusException.class,
                () -> changes.edit("Jashu", m.getId(), "Changed")).getStatusCode().value());
        assertEquals(410, assertThrows(ResponseStatusException.class,
                () -> changes.unsend("Jashu", m.getId())).getStatusCode().value());
        assertEquals("Original", m.getContent());
    }

    @Test void removingMessagesRepairsBothPreviewsAndUnreadCounts() {
        var first = send("Avinash", "Jashu", "Earlier", 140);
        var last = send("Jashu", "Avinash", "Later", 8);
        changes.edit("Avinash", first.getId(), "Revised");
        assertEquals("Later", chats.getUserConversations("Avinash").get(0).getLastMessage());
        var result = changes.unsend("Jashu", last.getId());
        assertTrue(result.removed());
        assertNull(result.content());
        assertFalse(messages.existsById(last.getId()));
        Conversation row = conversations.findAll().get(0);
        assertEquals("Revised", row.getLastMessage());
        assertEquals(first.getTimestamp(), row.getLastMessageTime());
        assertEquals(0, row.getUnreadCountUser1());
        assertEquals(1, row.getUnreadCountUser2());
        changes.unsend("Avinash", first.getId());
        assertTrue(chats.getUserConversations("Jashu").isEmpty());
        assertTrue(chats.getUserConversations("Avinash").isEmpty());
    }

    @Test void legacyDuplicateSummariesDoNotBlockEditOrLeavePhantomChats() {
        var m = send("Jashu", "Avinash", "Hi", 30);
        conversations.saveAndFlush(Conversation.builder().user1("Avinash").user2("Jashu")
                .lastMessage("Stale duplicate").lastMessageTime(Instant.now())
                .unreadCountUser1(10).unreadCountUser2(10).build());
        changes.edit("Jashu", m.getId(), "Edited");
        assertEquals(1, chats.getUserConversations("Avinash").size());
        assertEquals("Edited", chats.getUserConversations("Avinash").get(0).getLastMessage());
        assertEquals(2, conversations.findAllByUser1AndUser2OrderByIdAsc("Avinash", "Jashu").size());
        changes.unsend("Jashu", m.getId());
        assertTrue(chats.getUserConversations("Avinash").isEmpty());
        assertTrue(conversations.findAllByUser1AndUser2OrderByIdAsc("Avinash", "Jashu").isEmpty());
    }

    @Test void rejectsBlankLongAndAttachmentEdits() {
        var m = send("Jashu", "Avinash", "Text", 2);
        for (String text : new String[]{"   ", "x".repeat(1001), "attachment:" + java.util.UUID.randomUUID() + ":x"}) {
            assertEquals(400, assertThrows(ResponseStatusException.class,
                    () -> changes.edit("Jashu", m.getId(), text)).getStatusCode().value());
        }
        assertEquals("Text", m.getContent());
    }

    @Test void unsendRevokesOnlyTheMatchingUnsharedUpload() {
        var f = new ChatAttachment();
        f.setSender("Jashu"); f.setReceiver("Avinash"); f.setPayload(new byte[]{1});
        files.saveAndFlush(f);
        String ref = "attachment:" + f.getId() + ":note.mp4";
        var first = send("Jashu", "Avinash", ref, 50);
        var last = send("Jashu", "Avinash", ref, 45);
        changes.unsend("Jashu", first.getId());
        assertTrue(files.existsById(f.getId()));
        changes.unsend("Jashu", last.getId());
        assertFalse(files.existsById(f.getId()));
    }

    @Test void cannotReplaceAnAttachmentWithText() {
        var m = send("Jashu", "Avinash", "attachment:" + java.util.UUID.randomUUID() + ":file.pdf", 1);
        assertEquals(400, assertThrows(ResponseStatusException.class,
                () -> changes.edit("Jashu", m.getId(), "New text")).getStatusCode().value());
    }
}
