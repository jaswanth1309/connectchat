package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.service.LastSeenService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.security.Principal;
import java.time.Instant;

@RestController
@RequestMapping("/users/me")
@RequiredArgsConstructor
public class LastSeenController {
    private final LastSeenService lastSeen;

    public record PrivacyUpdate(@NotNull Boolean showLastSeen) {}
    public record PresenceRequest(@Pattern(regexp = "^[a-zA-Z0-9_]{4,20}$") String peer) {}

    @GetMapping("/privacy")
    public ResponseEntity<LastSeenService.Privacy> privacy(Principal principal) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(lastSeen.privacy(principal.getName()));
    }

    @PutMapping("/privacy")
    public ResponseEntity<LastSeenService.Privacy> updatePrivacy(@Valid @RequestBody PrivacyUpdate request, Principal principal) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(lastSeen.updatePrivacy(principal.getName(), request.showLastSeen()));
    }

    @PostMapping("/presence")
    public ResponseEntity<LastSeenService.Presence> presence(@Valid @RequestBody PresenceRequest request, Principal principal) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(lastSeen.poll(principal.getName(), request.peer(), Instant.now()));
    }
}
