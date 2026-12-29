package com.jaswanth.functionalchatapplication.entity;

import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;



@Entity
@Table(indexes = {
        @Index(name = "idx_sender_receiver", columnList = "sender,receiver"),
        @Index(name = "idx_timestamp", columnList = "timestamp")
        })
@Getter
@Setter
@AllArgsConstructor
@NoArgsConstructor
@Builder
public class Message {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String sender;
    private String receiver;
    @Column(length = 1000)
    private String content;
    private Instant timestamp;
    private Instant editedAt;
    @Enumerated(EnumType.STRING)
    private MessageStatus status;
    private Long replyToId;
    @Column(updatable = false)
    private java.util.UUID clientMessageId;
}
