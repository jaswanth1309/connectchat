package com.jaswanth.functionalchatapplication.entity;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import jakarta.persistence.*;
import lombok.*;
import java.time.Instant;



@Entity
@Table(name = "users")
@Getter
@Setter
@AllArgsConstructor
@NoArgsConstructor
@Builder
public class User {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(unique = true, nullable = false)
    private String username;

    // Optional profile label; never used for authentication or message routing.
    @Column(length = 60)
    private String displayName;
    // Nullable columns preserve existing accounts on rollout. Null privacy means visible.
    private Instant lastSeen;
    private Boolean hideLastSeen;

    @Column(nullable = false)
    private String password;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private AuthProvider provider;
}
