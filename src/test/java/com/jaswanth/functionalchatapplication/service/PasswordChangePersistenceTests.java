package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import com.jaswanth.functionalchatapplication.entity.User;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;

@DataJpaTest(showSql=false)
@ActiveProfiles("test")
class PasswordChangePersistenceTests {
    @Autowired UserRepo users;
    @Autowired EntityManager em;
    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder(4);
    private static final String OLD = "OldPass1!", NEXT = "NewPass2!";

    private User create(String username, AuthProvider provider) {
        return users.saveAndFlush(User.builder().username(username).displayName("Test Name")
                .password(encoder.encode(OLD)).provider(provider).build());
    }

    @Test void updatesEncodedPasswordOnlyAndRejectsOldPassword() {
        create("Owner", AuthProvider.LOCAL);
        String other = create("Other", AuthProvider.LOCAL).getPassword();
        PasswordChangeService service = new PasswordChangeService(users, encoder);
        service.change("Owner", OLD, NEXT);
        em.flush(); em.clear();
        User account = users.findByUsername("Owner").orElseThrow();
        assertEquals("Test Name", account.getDisplayName());
        assertEquals("Owner", account.getUsername());
        assertNotEquals(NEXT, account.getPassword());
        assertTrue(encoder.matches(NEXT, account.getPassword()));
        assertFalse(encoder.matches(OLD, account.getPassword()));
        assertEquals(other, users.findByUsername("Other").orElseThrow().getPassword());
    }

    @Test void wrongCurrentPasswordOrWeakNewPasswordCannotChangeHash() {
        String before = create("Owner", AuthProvider.LOCAL).getPassword();
        PasswordChangeService service = new PasswordChangeService(users, encoder);
        assertThrows(ResponseStatusException.class, () -> service.change("Owner","WrongPass1!",NEXT));
        assertThrows(ResponseStatusException.class, () -> service.change("Owner",OLD,"weak"));
        assertThrows(ResponseStatusException.class, () -> service.change("Owner",OLD,OLD));
        em.flush(); em.clear();
        assertEquals(before, users.findByUsername("Owner").orElseThrow().getPassword());
    }

    @Test void googleAndGuestAccountsCannotChangePassword() {
        create("Google", AuthProvider.GOOGLE);
        create("Guest_0123456789", AuthProvider.LOCAL);
        PasswordChangeService service = new PasswordChangeService(users, encoder);
        for (String username : new String[]{"Google","Guest_0123456789"}) {
            var error = assertThrows(ResponseStatusException.class, () -> service.change(username,OLD,NEXT));
            assertEquals(403,error.getStatusCode().value());
            assertTrue(encoder.matches(OLD,users.findByUsername(username).orElseThrow().getPassword()));
        }
    }
}
