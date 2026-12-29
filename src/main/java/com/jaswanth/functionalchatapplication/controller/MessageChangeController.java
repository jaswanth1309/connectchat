package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.service.MessageChangeService;
import com.jaswanth.functionalchatapplication.service.MessageChangeService.Change;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.security.Principal;
import java.util.Map;

@RestController
@RequiredArgsConstructor
@RequestMapping("/messages")
public class MessageChangeController {
    public record Edit(String content) {}
    private final MessageChangeService changes;

    @PutMapping("/{id}")
    public Change edit(@PathVariable long id, @RequestBody Edit body, Principal principal) {
        return changes.edit(principal.getName(), id, body.content());
    }

    @DeleteMapping("/{id}")
    public Change unsend(@PathVariable long id, Principal principal) {
        return changes.unsend(principal.getName(), id);
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<Map<String, String>> rejected(ResponseStatusException reason) {
        return ResponseEntity.status(reason.getStatusCode()).body(Map.of("message", reason.getReason()));
    }
}
