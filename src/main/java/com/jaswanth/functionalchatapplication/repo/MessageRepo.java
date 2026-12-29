package com.jaswanth.functionalchatapplication.repo;

import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import com.jaswanth.functionalchatapplication.entity.Message;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface MessageRepo
        extends JpaRepository<Message, Long> {
    boolean existsBySenderAndReceiver(String sender, String receiver);

    @Query("""
            SELECT m FROM Message m
            WHERE
            (m.sender = :sender AND m.receiver = :receiver)
            OR
            (m.sender = :receiver AND m.receiver = :sender)
            ORDER BY m.timestamp ASC, m.id ASC
            """)
    List<Message> findConversationMessages(
            @Param("sender") String sender,
            @Param("receiver") String receiver
    );

    @org.springframework.data.jpa.repository.Modifying
    @Query("update Message m set m.status = :status where m.sender = :sender " +
            "and m.receiver = :receiver and m.id <= :through and m.status <> :status")
    int markRead(@Param("sender") String sender, @Param("receiver") String receiver,
                 @Param("through") long through, @Param("status") MessageStatus status);

    long countBySenderAndReceiverAndStatusNot(String sender, String receiver, MessageStatus status);

    List<Message> findByReceiverAndStatus(String receiver, MessageStatus status);

    @org.springframework.data.jpa.repository.Modifying
    @Query("update Message m set m.status = :delivered where m.id in :ids and m.status = :sent")
    void deliver(@Param("ids") List<Long> ids, @Param("sent") MessageStatus sent,
                 @Param("delivered") MessageStatus delivered);
}
