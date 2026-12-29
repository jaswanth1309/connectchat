package com.jaswanth.functionalchatapplication.repo;

import com.jaswanth.functionalchatapplication.entity.Conversation;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface ConversationRepo
        extends JpaRepository<Conversation, Long> {

    // Legacy databases may contain duplicate summary rows. Never fail a chat
    // operation because of those rows; the oldest summary is the canonical one.
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    List<Conversation> findAllByUser1AndUser2OrderByIdAsc(String user1, String user2);

    List<Conversation>
    findByUser1OrUser2OrderByLastMessageTimeDesc(
            String user1,
            String user2
    );
}