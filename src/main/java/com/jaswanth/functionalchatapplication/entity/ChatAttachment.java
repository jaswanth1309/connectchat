package com.jaswanth.functionalchatapplication.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;
import java.util.UUID;

@Getter
@Setter
@Entity
@Table(indexes = @Index(columnList="sender"))
public class ChatAttachment {
    @Id @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;
    @Column(nullable = false)
    private String sender;
    @Column(nullable = false)
    private String receiver;
    private String mediaType;
    @Column(nullable = false)
    private byte[] payload;
}
