package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.entity.*;
import com.jaswanth.functionalchatapplication.repo.*;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.test.context.ActiveProfiles;
import static org.junit.jupiter.api.Assertions.*;

@DataJpaTest(showSql=false)
@ActiveProfiles("test")
class BellSubscriptionPersistenceTests {
    @Autowired BellSubscriptionRepo subscriptions;
    @Autowired RefreshTokenRepo sessions;
    @Autowired jakarta.persistence.EntityManager em;

    @Test void revokeOnlyMatchingDeviceAndPruneExpiredSessions() {
        var now=Instant.now().truncatedTo(ChronoUnit.MICROS);
        var valid=sessions.saveAndFlush(RefreshToken.builder().username("Friend").token("web:unique-1").expiryDate(now.plusSeconds(60)).build());
        var expired=sessions.saveAndFlush(RefreshToken.builder().username("Other").token("web:unique-2").expiryDate(now.minusSeconds(60)).build());
        subscriptions.saveAndFlush(new BellSubscription("Friend",valid.getId(),"https://fcm.googleapis.com/fcm/send/1","p","a",now));
        subscriptions.saveAndFlush(new BellSubscription("Other",expired.getId(),"https://fcm.googleapis.com/fcm/send/2","p","a",now));
        subscriptions.disable("Friend",expired.getId()); em.clear();
        assertTrue(subscriptions.existsById("Friend"));
        subscriptions.prune(now); em.clear();
        assertTrue(subscriptions.existsById("Friend")); assertFalse(subscriptions.existsById("Other"));
        subscriptions.disable("Friend",valid.getId());em.clear();
        assertFalse(subscriptions.existsById("Friend"));
    }
}
