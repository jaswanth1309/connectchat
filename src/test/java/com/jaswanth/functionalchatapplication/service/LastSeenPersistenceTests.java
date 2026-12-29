package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import com.jaswanth.functionalchatapplication.entity.User;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.test.context.ActiveProfiles;

import java.time.Instant;
import java.util.Set;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@DataJpaTest(showSql=false)
@ActiveProfiles("test")
class LastSeenPersistenceTests {
    @Autowired UserRepo users;
    @Autowired EntityManager em;
    private final Instant now=Instant.parse("2026-12-29T05:50:00Z");

    private void add(String name, Instant seen, Boolean hidden) {
        users.saveAndFlush(User.builder().username(name).password("fixture-hash")
                .displayName("Name "+name).provider(AuthProvider.LOCAL).lastSeen(seen).hideLastSeen(hidden).build());
    }
    @Test void offlineTimestampOnlySharedWithPreviouslyMessagedUserAndPrivacyIsPersistent() {
        add("Viewer",null,null);
        add("Peer",now.minusSeconds(120),null);
        add("Stranger",null,null);
        MessageRepo messages=mock(MessageRepo.class);
        OnlineUserService online=mock(OnlineUserService.class);
        when(online.getOnlineUsers()).thenReturn(Set.of());
        when(messages.existsBySenderAndReceiver("Peer","Viewer")).thenReturn(true);
        LastSeenService service=new LastSeenService(users,messages,online);
        assertTrue(service.privacy("Peer").showLastSeen());
        assertEquals(now.minusSeconds(120),service.poll("Viewer","Peer",now).peer().lastSeen());
        assertNull(service.poll("Stranger","Peer",now).peer().lastSeen());
        assertFalse(service.updatePrivacy("Peer",false).showLastSeen());
        em.flush();em.clear();
        assertFalse(service.privacy("Peer").showLastSeen());
        assertNull(service.poll("Viewer","Peer",now).peer().lastSeen());
        assertTrue(service.updatePrivacy("Peer",true).showLastSeen());
        assertEquals(now.minusSeconds(120),service.poll("Viewer","Peer",now).peer().lastSeen());
        assertEquals("fixture-hash",users.findByUsername("Peer").orElseThrow().getPassword());
    }

    @Test void foregroundPresenceExpiresWhileConnectedAndNoTimestampExposedWhenOnline() {
        add("Viewer",null,null);
        add("Peer",now.minusSeconds(10),false);
        add("Legacy",null,null);
        MessageRepo messages=mock(MessageRepo.class);
        when(messages.existsBySenderAndReceiver("Peer","Viewer")).thenReturn(true);
        OnlineUserService online=mock(OnlineUserService.class);
        when(online.getOnlineUsers()).thenReturn(Set.of("Peer","Legacy"));
        LastSeenService service=new LastSeenService(users,messages,online);
        var active=service.poll("Viewer","Peer",now).peer();
        assertTrue(active.online());assertNull(active.lastSeen());
        var inactive=service.poll("Viewer","Peer",now.plusSeconds(30)).peer();
        assertFalse(inactive.online());assertEquals(now.minusSeconds(10),inactive.lastSeen());
        assertTrue(service.poll("Viewer","Legacy",now).peer().online());
        assertNull(service.poll("Viewer","Legacy",now).peer().lastSeen());
        when(online.getOnlineUsers()).thenReturn(Set.of());
        assertFalse(service.poll("Viewer","Peer",now).peer().online());
    }

    @Test void heartbeatWritesOnlyAuthenticatedSenderAndIsMonotonicThrottled() {
        add("Viewer",null,null);
        add("Peer",now.minusSeconds(60),false);
        OnlineUserService online=mock(OnlineUserService.class);
        when(online.getOnlineUsers()).thenReturn(Set.of());
        LastSeenService service=new LastSeenService(users,mock(MessageRepo.class),online);
        service.poll("Viewer","Peer",now);
        service.poll("Viewer",null,now.plusSeconds(8));
        assertEquals(now,users.findByUsername("Viewer").orElseThrow().getLastSeen());
        service.poll("Viewer",null,now.plusSeconds(16));
        service.poll("Viewer",null,now.minusSeconds(10));
        assertEquals(now.plusSeconds(16),users.findByUsername("Viewer").orElseThrow().getLastSeen());
        var target=users.findByUsername("Peer").orElseThrow();
        assertEquals(now.minusSeconds(60),target.getLastSeen());
        assertEquals("Name Peer",target.getDisplayName());
        assertNull(service.poll("Viewer","Nobody",now).peer().lastSeen());
    }
}
