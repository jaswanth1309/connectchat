package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.AuthProvider;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

@Service
@RequiredArgsConstructor
public class PasswordChangeService {
    private final UserRepo users;
    private final PasswordEncoder encoder;
    private static final Pattern NEW_PASSWORD = Pattern.compile(
            "^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d)(?=.*[@$!%*?&])[A-Za-z\\d@$!%*?&]{8,72}$");

    @Transactional
    public void change(String username, String current, String next) {
        if (current == null || current.isBlank() || current.getBytes(StandardCharsets.UTF_8).length > 72
                || next == null || !NEW_PASSWORD.matcher(next).matches()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a valid current and new password");
        }
        // Serialize changes to the same account. Never identify the account from the request body.
        var user = users.lockByUsername(username).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.FORBIDDEN, "Please sign in again"));
        if (user.getProvider() != AuthProvider.LOCAL || username.matches("Guest_[0-9a-f]{10}")) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Password changes are available for registered password-based accounts only");
        }
        if (!encoder.matches(current, user.getPassword())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Current password is incorrect");
        }
        if (current.equals(next)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a different new password");
        }
        // Persist only a freshly encoded password. Existing sessions are not revoked.
        user.setPassword(encoder.encode(next));
        users.save(user);
    }
}
