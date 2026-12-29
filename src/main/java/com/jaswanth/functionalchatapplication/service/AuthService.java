package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import com.jaswanth.functionalchatapplication.entity.RefreshToken;
import com.jaswanth.functionalchatapplication.dto.AuthResponse;
import com.jaswanth.functionalchatapplication.dto.LoginRequest;
import com.jaswanth.functionalchatapplication.dto.RefreshRequest;
import com.jaswanth.functionalchatapplication.dto.RegisterRequest;

import com.jaswanth.functionalchatapplication.entity.User;

import com.jaswanth.functionalchatapplication.exception.UserAlreadyExistsException;
import com.jaswanth.functionalchatapplication.exception.InvalidTokenException;
import com.jaswanth.functionalchatapplication.repo.RefreshTokenRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import com.jaswanth.functionalchatapplication.security.JwtService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.temporal.ChronoUnit;

@Service
@RequiredArgsConstructor
@Slf4j
public class AuthService {

    private final AuthenticationManager authenticationManager;
    private final JwtService jwtService;
    private final UserRepo userRepo;
    private final PasswordEncoder passwordEncoder;
    private final RefreshTokenRepo refreshTokenRepo;
    public void verifyLogin(LoginRequest request) {

        log.info("Login attempt for user: {}", request.getUsername());

        User user = userRepo.findByUsername(request.getUsername()).orElseThrow(() -> new BadCredentialsException("Invalid credentials"));
        if (user.getProvider() == AuthProvider.GOOGLE) {
            throw new BadCredentialsException("Please login using Google");
        }
        authenticationManager.authenticate(new UsernamePasswordAuthenticationToken(request.getUsername(), request.getPassword()));
    }

    @Transactional
    public AuthResponse login(LoginRequest request) {
        verifyLogin(request);
        String refreshTokenValue = jwtService.generateRefreshToken();


        RefreshToken refreshToken = RefreshToken.builder()
                        .token(refreshTokenValue)
                        .username(request.getUsername())
                        .expiryDate(Instant.now().plus(7, ChronoUnit.DAYS))
                        .build();
        refreshToken = refreshTokenRepo.save(refreshToken);
        String accessToken = jwtService.generateToken(request.getUsername(), refreshToken.getId());

        log.info("Login successful for user: {}", request.getUsername());

        return AuthResponse.builder()
                .accessToken(accessToken)
                .refreshToken(refreshTokenValue)
                .build();
    }
    public void logout(String refreshToken) {

        if (refreshToken == null || refreshToken.startsWith("web:")) return;
        refreshTokenRepo.findByToken(refreshToken).ifPresent(refreshTokenRepo::delete);
    }

    public String register(RegisterRequest request) {

        log.info("Registration attempt for user: {}", request.getUsername());

        if (userRepo.findByUsername(request.getUsername()).isPresent()) {

            throw new UserAlreadyExistsException("Username already exists");
        }

        User user = User.builder()
                .username(request.getUsername())
                .password(passwordEncoder.encode(request.getPassword()))
                .provider(AuthProvider.LOCAL)
                .build();

        userRepo.save(user);

        log.info("User registered successfully: {}", request.getUsername());
        return "User registered successfully";
    }

    @Transactional
    public AuthResponse refreshToken(RefreshRequest request) {

        if (request.getRefreshToken() == null || request.getRefreshToken().startsWith("web:")) {
            throw new InvalidTokenException("Invalid refresh token");
        }
        RefreshToken refreshToken = refreshTokenRepo.findByToken(request.getRefreshToken())
                .orElseThrow(() -> new InvalidTokenException("Invalid refresh token"));

        if (refreshToken.getExpiryDate().isBefore(Instant.now())) {
            throw new InvalidTokenException("Refresh token expired");
        }

        String newRefresh = jwtService.generateRefreshToken();
        RefreshToken newRefreshToken = RefreshToken.builder()
                .token(newRefresh)
                .username(refreshToken.getUsername())
                .expiryDate(Instant.now().plus(7, ChronoUnit.DAYS))
                .build();
        newRefreshToken = refreshTokenRepo.save(newRefreshToken);
        String newAccessToken = jwtService.generateToken(refreshToken.getUsername(), newRefreshToken.getId());
        log.info("Access token refreshed for user: {}", refreshToken.getUsername());
        refreshTokenRepo.delete(refreshToken);



        return AuthResponse.builder()
                .accessToken(newAccessToken)
                .refreshToken(newRefresh)
                .build();
    }
}