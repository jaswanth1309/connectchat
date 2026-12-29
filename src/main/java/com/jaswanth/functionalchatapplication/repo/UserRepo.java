package com.jaswanth.functionalchatapplication.repo;

import com.jaswanth.functionalchatapplication.entity.User;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface UserRepo extends JpaRepository<User,Long> {
    Optional<User> findByUsername(String username);

    // The canonical participant exists even before a conversation does. Locking this
    // unique row serializes the first send across transactions and server replicas.
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select u from User u where u.username = :username")
    Optional<User> lockByUsername(@Param("username") String username);
    List<User> findTop10ByUsernameContainingIgnoreCase(
            String username
    );

}
