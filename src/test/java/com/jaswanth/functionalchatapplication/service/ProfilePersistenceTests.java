package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import com.jaswanth.functionalchatapplication.entity.User;
import com.jaswanth.functionalchatapplication.entity.Conversation;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import com.jaswanth.functionalchatapplication.repo.ConversationRepo;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@DataJpaTest(showSql=false)
@ActiveProfiles("test")
class ProfilePersistenceTests {
    @Autowired UserRepo users;
    @Autowired ConversationRepo conversations;
    @Autowired MessageRepo messages;
    @Autowired EntityManager em;

    private User insert(String username) {
        return users.saveAndFlush(User.builder().username(username).password("test-credential")
                .provider(AuthProvider.LOCAL).build());
    }

    @Test void displayNamePersistsWithoutChangingAccountOrCredentialsAndExposesPeerLabel() {
        insert("Alpha");
        insert("Beta");
        conversations.saveAndFlush(Conversation.builder().user1("Alpha").user2("Beta")
            .lastMessage("hello").lastMessageTime(Instant.now())
            .unreadCountUser1(0).unreadCountUser2(1).build());
        UserService profiles = new UserService(users, mock(OnlineUserService.class));

        assertEquals("Alpha", profiles.getProfile("Alpha").displayName());
        assertEquals("Alpha New", profiles.updateProfile("Alpha", "  Alpha New ").displayName());
        em.clear();
        assertEquals("Alpha New", profiles.getProfile("Alpha").displayName());
        var account = users.findByUsername("Alpha").orElseThrow();
        assertEquals("Alpha", account.getUsername());
        assertEquals("test-credential", account.getPassword());
        assertEquals("Beta", profiles.getProfile("Beta").displayName());
        var search = profiles.searchUsers("New", "Beta").get(0);
        assertEquals("Alpha", search.getUsername());
        assertEquals("Alpha New", search.getDisplayName());
        var conversation = new ConversationService(conversations, users, messages).getUserConversations("Beta").get(0);
        assertEquals("Alpha", conversation.getOtherUser());
        assertEquals("Alpha New", conversation.getOtherDisplayName());

        profiles.updateProfile("Alpha", "");
        em.clear();
        assertEquals("Alpha", profiles.getProfile("Alpha").displayName());
        assertNull(users.findByUsername("Alpha").orElseThrow().getDisplayName());
    }

    @Test void invalidNamesCannotModifyProfile() {
        insert("Alpha");
        UserService profiles = new UserService(users, mock(OnlineUserService.class));
        for (String invalid : new String[] {null, "A".repeat(61), "Hi\nThere", "Hi\u202eThere"}) {
            var error = assertThrows(ResponseStatusException.class, () -> profiles.updateProfile("Alpha", invalid));
            assertEquals(400, error.getStatusCode().value());
        }
        assertEquals("Alpha", profiles.getProfile("Alpha").displayName());
    }
}
