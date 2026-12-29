package com.jaswanth.functionalchatapplication.entity;

import jakarta.persistence.*;
import java.time.Instant;
import lombok.*;

@Entity
@Table(name = "bell_subscription")
@Getter @Setter @NoArgsConstructor @AllArgsConstructor
public class BellSubscription {
    // One explicitly selected background device per account.
    @Id @Column(length = 20)
    private String username;
    @Column(nullable = false)
    private Long sessionId;
    @Column(nullable = false, length = 2048)
    private String endpoint;
    @Column(nullable = false, length = 100)
    private String p256dh;
    @Column(nullable = false, length = 40)
    private String auth;
    @Column(nullable = false)
    private Instant updatedAt;
}
