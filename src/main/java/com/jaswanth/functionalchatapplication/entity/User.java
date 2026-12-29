package com.jaswanth.functionalchatapplication.entity;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import jakarta.persistence.*;
import lombok.*;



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
    @Column(nullable = false)
    private String password;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private AuthProvider provider;
}
