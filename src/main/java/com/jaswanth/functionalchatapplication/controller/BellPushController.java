package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.security.JwtService;
import com.jaswanth.functionalchatapplication.service.BellPushService;
import java.security.Principal;
import lombok.RequiredArgsConstructor;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/bell/push")
@RequiredArgsConstructor
public class BellPushController {
    private final BellPushService push;
    private final JwtService jwt;

    private Long session(String authorization) {
        if (authorization == null || !authorization.startsWith("Bearer "))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
        return jwt.extractSessionId(authorization.substring(7));
    }

    @GetMapping
    public ResponseEntity<BellPushService.Config> config(Principal user, @RequestHeader("Authorization") String authorization) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(push.config(user.getName(), session(authorization)));
    }

    @PostMapping
    public ResponseEntity<Void> register(Principal user, @RequestHeader("Authorization") String authorization,
                                          @RequestBody BellPushService.Registration body) {
        push.register(user.getName(), session(authorization), body);
        return ResponseEntity.noContent().build();
    }

    @DeleteMapping
    public ResponseEntity<Void> disable(Principal user, @RequestHeader("Authorization") String authorization) {
        push.disable(user.getName(), session(authorization));
        return ResponseEntity.noContent().build();
    }
}
