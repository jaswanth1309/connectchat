package com.jaswanth.functionalchatapplication.repo;

import com.jaswanth.functionalchatapplication.entity.BellSubscription;
import java.time.Instant;
import org.springframework.data.jpa.repository.*;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface BellSubscriptionRepo extends JpaRepository<BellSubscription, String> {
    @Transactional
    @Modifying
    @Query("delete from BellSubscription b where b.username=:username and b.sessionId=:sid")
    void disable(@Param("username") String username, @Param("sid") Long sid);

    @Transactional
    @Modifying
    @Query("delete from BellSubscription b where b.username=:username and b.updatedAt=:updated")
    void removeVersion(@Param("username") String username, @Param("updated") Instant updated);

    @Transactional
    @Modifying
    @Query("delete from BellSubscription b where not exists (select r.id from RefreshToken r where r.id=b.sessionId and r.username=b.username and r.expiryDate>:now)")
    void prune(@Param("now") Instant now);
}
