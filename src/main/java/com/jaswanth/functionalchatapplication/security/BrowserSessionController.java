package com.jaswanth.functionalchatapplication.security;

import com.jaswanth.functionalchatapplication.dto.LoginRequest;
import com.jaswanth.functionalchatapplication.dto.RefreshRequest;
import com.jaswanth.functionalchatapplication.entity.RefreshToken;
import com.jaswanth.functionalchatapplication.exception.InvalidTokenException;
import com.jaswanth.functionalchatapplication.repo.RefreshTokenRepo;
import com.jaswanth.functionalchatapplication.service.AuthService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;

/** Same-origin browser endpoints. A device can be removed without signing out other devices. */
@RestController
@RequestMapping(value = "/auth/session", headers = "X-ConnectChat=web")
@RequiredArgsConstructor
@Transactional
public class BrowserSessionController {
    private static final String COOKIE = "cc-device";
    private static final Duration LIFETIME = Duration.ofDays(365);
    private static final SecureRandom RANDOM = new SecureRandom();
    private final AuthService auth;
    private final RefreshTokenRepo tokens;
    private final JwtService jwt;

    @Value("${FRONTEND_ORIGIN:http://127.0.0.1:4173}")
    private String frontend;

    public record Session(String me, String accessToken) {}

    @PostMapping("/login")
    public ResponseEntity<Session> login(@Valid @RequestBody LoginRequest request,
            @CookieValue(name = COOKIE, required = false) String oldDevice) {
        auth.verifyLogin(request);
        return start(request.getUsername(), oldDevice);
    }

    // Exchange a still-valid session from the original tab-based client once.
    @PostMapping("/upgrade")
    public ResponseEntity<Session> upgrade(@RequestBody RefreshRequest request,
            @CookieValue(name = COOKIE, required = false) String oldDevice) {
        String token = request.getRefreshToken();
        if (token == null || token.startsWith("web:")) throw invalid();
        RefreshToken legacy = findValid(token);
        tokens.delete(legacy);
        return start(legacy.getUsername(), oldDevice);
    }

    private ResponseEntity<Session> start(String username, String oldDevice) {
        revoke(oldDevice);
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String device = HexFormat.of().formatHex(bytes);
        RefreshToken session = RefreshToken.builder().username(username).token(key(device)).build();
        return renew(session, device);
    }

    @PostMapping("/restore")
    public ResponseEntity<Session> restore(@CookieValue(name = COOKIE, required = false) String device) {
        if (device == null || device.isBlank()) throw invalid();
        return renew(findValid(key(device)), device);
    }

    @PostMapping("/logout")
    public ResponseEntity<Void> logout(@CookieValue(name = COOKIE, required = false) String device) {
        revoke(device);
        return ResponseEntity.noContent().header(HttpHeaders.SET_COOKIE, cookie("", Duration.ZERO)).build();
    }

    private void revoke(String device) {
        if (device != null) tokens.findByToken(key(device)).ifPresent(tokens::delete);
    }

    private RefreshToken findValid(String key) {
        return tokens.findByToken(key).filter(t -> t.getExpiryDate().isAfter(Instant.now()))
                .orElseThrow(BrowserSessionController::invalid);
    }

    private static InvalidTokenException invalid() {
        return new InvalidTokenException("Please sign in again");
    }

    private ResponseEntity<Session> renew(RefreshToken session, String device) {
        session.setExpiryDate(Instant.now().plus(LIFETIME));
        session = tokens.save(session);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .header(HttpHeaders.SET_COOKIE, cookie(device, LIFETIME))
                .body(new Session(session.getUsername(), jwt.generateToken(session.getUsername(), session.getId())));
    }

    private String cookie(String device, Duration age) {
        return ResponseCookie.from(COOKIE, device).path("/auth/session")
                .maxAge(age).httpOnly(true).secure(frontend.startsWith("https://"))
                .sameSite("Strict").build().toString();
    }

    private static String key(String device) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(device.getBytes(StandardCharsets.UTF_8));
            return "web:" + HexFormat.of().formatHex(hash);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
