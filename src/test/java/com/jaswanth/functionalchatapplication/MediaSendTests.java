package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import com.jaswanth.functionalchatapplication.controller.MediaController;
import com.jaswanth.functionalchatapplication.entity.User;
import com.jaswanth.functionalchatapplication.exception.ResourceNotFoundException;
import com.jaswanth.functionalchatapplication.repo.AttachmentRepo;
import com.jaswanth.functionalchatapplication.repo.ConversationRepo;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import com.jaswanth.functionalchatapplication.service.ChatOrchestrationService;
import com.jaswanth.functionalchatapplication.service.ChatService;
import com.jaswanth.functionalchatapplication.service.ConversationService;
import com.jaswanth.functionalchatapplication.service.OnlineUserService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.context.annotation.Import;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@DataJpaTest(showSql = false)
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.ANY)
@ActiveProfiles("test")
@Import({MediaController.class, ChatOrchestrationService.class, ChatService.class,
        ConversationService.class, OnlineUserService.class})
// Let the controller own its transaction so the assertions observe commit/rollback.
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class MediaSendTests {
    private static final String SENDER = "media_sender";
    private static final String RECIPIENT = "media_recipient";
    @Autowired MediaController media;
    @Autowired AttachmentRepo files;
    @Autowired MessageRepo messages;
    @Autowired ConversationRepo conversations;
    @Autowired UserRepo users;
    @MockitoBean SimpMessagingTemplate broker;

    @BeforeEach void seed() {
        for (String name : new String[]{SENDER, RECIPIENT}) {
            users.save(User.builder().username(name).password("hash").provider(AuthProvider.LOCAL).build());
        }
    }

    @AfterEach void cleanup() {
        conversations.deleteAll();
        messages.deleteAll();
        files.deleteAll();
        users.deleteAll();
    }

    private MockMultipartFile file() {
        return new MockMultipartFile("file", "test.txt", "text/plain", new byte[]{1,2,3});
    }

    @Test void sendsAndStoresAttachmentInOneCommittedTransaction() throws Exception {
        var message = media.send(file(), RECIPIENT, null, () -> SENDER);
        assertNotNull(message.getId());
        assertTrue(messages.existsById(message.getId()));
        assertEquals(1, files.countBySender(SENDER));
        assertEquals(SENDER, message.getSender());
        assertEquals(RECIPIENT, message.getReceiver());
        String[] parts = message.getContent().split(":",3);
        assertEquals("attachment", parts[0]);
        assertEquals("test.txt", parts[2]);
        var attachment = files.findById(UUID.fromString(parts[1])).orElseThrow();
        assertArrayEquals(new byte[]{1,2,3}, attachment.getPayload());
        assertEquals(RECIPIENT, attachment.getReceiver());
        verify(broker).convertAndSendToUser(eq(SENDER), eq("/queue/messages"), any());
        verify(broker).convertAndSendToUser(eq(RECIPIENT), eq("/queue/messages"), any());
    }

    @Test void failedMessageRollsBackAttachmentAndPreservesQuota() {
        for (int i=0; i<25; i++) {
            assertThrows(ResourceNotFoundException.class,
                    () -> media.send(file(), RECIPIENT, Long.MAX_VALUE, () -> SENDER));
        }
        assertEquals(0, files.countBySender(SENDER));
        assertEquals(0, messages.count());
        assertEquals(0, conversations.count());
        verifyNoInteractions(broker);
    }
}
