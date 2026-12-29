package com.jaswanth.functionalchatapplication.security;

import com.jaswanth.functionalchatapplication.repo.RefreshTokenRepo;

import io.jsonwebtoken.ExpiredJwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.MalformedJwtException;
import io.jsonwebtoken.security.Keys;
import io.jsonwebtoken.security.SignatureException;
import jakarta.annotation.PostConstruct;
import lombok.extern.slf4j.Slf4j;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.security.Key;
import java.time.Instant;
import java.util.Date;
import java.util.UUID;

@Service
@Slf4j
@RequiredArgsConstructor
public class JwtService {
    private final RefreshTokenRepo sessions;

    @Value("${jwt.secret}")
    private String secret;

    @Value("${jwt.expiration}")
    private long expiration;

    private Key key;

    @PostConstruct
    public void init() {
        this.key = Keys.hmacShaKeyFor(secret.getBytes());
    }

    public String generateToken(String username, Long sessionId) {

        return Jwts.builder()
                .setSubject(username)
                .claim("type","access")
                .claim("sid", java.util.Objects.requireNonNull(sessionId))
                .setIssuedAt(new Date())
                .setExpiration(new Date(System.currentTimeMillis() + expiration))
                .signWith(key)
                .compact();
    }

    public String extractUsername(String token) {

        return Jwts.parserBuilder()
                .setSigningKey(key)
                .build()
                .parseClaimsJws(token)
                .getBody()
                .getSubject();
    }

    public boolean isValid(String token) {
        try {
            var claims = Jwts.parserBuilder()
                    .setSigningKey(key)
                    .build()
                    .parseClaimsJws(token)
                    .getBody();
            String type = claims.get("type", String.class);

            if (!"access".equals(type) || claims.getExpiration() == null) return false;
            Object sid = claims.get("sid");
            // Tokens already issued before this rollout retain their original expiry;
            // renewed tokens are tied to their exact persisted device session.
            if (sid == null) return true;
            if (!(sid instanceof Number id) || id.longValue() <= 0) return false;
            return sessions.existsByIdAndUsernameAndExpiryDateAfter(id.longValue(), claims.getSubject(), Instant.now());
        } catch (ExpiredJwtException e) {
            log.warn("JWT expired");
        } catch (MalformedJwtException e) {
            log.warn("Malformed JWT");
        } catch (SignatureException e) {
            log.warn("Invalid JWT signature");
        } catch (io.jsonwebtoken.JwtException | IllegalArgumentException e) {
            log.warn("JWT validation failed");
        }
        return false;
    }
    public Long extractSessionId(String token) {
        Object sid = Jwts.parserBuilder().setSigningKey(key).build()
                .parseClaimsJws(token).getBody().get("sid");
        return sid instanceof Number n && n.longValue() > 0 ? n.longValue() : null;
    }

    public Date extractExpiration(String token) {

        return Jwts.parserBuilder()
                .setSigningKey(key)
                .build()
                .parseClaimsJws(token)
                .getBody()
                .getExpiration();
    }

    public String generateRefreshToken() {
        return UUID.randomUUID().toString();
    }
    public String extractTokenType(String token) {

        return Jwts.parserBuilder()
                .setSigningKey(key)
                .build()
                .parseClaimsJws(token)
                .getBody()
                .get("type", String.class);
    }
}