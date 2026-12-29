package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.dto.PasswordChangeRequest;
import com.jaswanth.functionalchatapplication.service.PasswordChangeService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;

@RestController
@RequiredArgsConstructor
@RequestMapping("/users/me/password")
public class PasswordChangeController {
    private final PasswordChangeService passwords;

    @PutMapping
    public ResponseEntity<Void> change(@Valid @RequestBody PasswordChangeRequest request, Principal principal) {
        passwords.change(principal.getName(), request.getCurrentPassword(), request.getNewPassword());
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }
}
