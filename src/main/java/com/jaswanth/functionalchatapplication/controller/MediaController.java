package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.entity.ChatAttachment;
import com.jaswanth.functionalchatapplication.repo.AttachmentRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import java.io.IOException;
import java.security.Principal;
import java.util.*;
import lombok.RequiredArgsConstructor;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/media")
@RequiredArgsConstructor
public class MediaController {
    private static final Set<String> ALLOWED = Set.of("image/png","image/jpeg","image/webp","image/gif",
            "audio/webm","audio/ogg","audio/mpeg","audio/mp4","audio/wav","application/pdf","text/plain");
    private final AttachmentRepo files;
    private final UserRepo users;

    @PostMapping
    public Map<String,String> put(@RequestParam MultipartFile file, @RequestParam String receiver,
                                  Principal principal) throws IOException {
        String sender = principal.getName();
        String type = Objects.toString(file.getContentType(), "").split(";")[0];
        if (!ALLOWED.contains(type) || file.isEmpty() || file.getSize() > 900000 ||
                sender.equals(receiver) || users.findByUsername(receiver).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        if (files.countBySender(sender) >= 20) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS);
        ChatAttachment attachment = new ChatAttachment();
        attachment.setSender(sender);
        attachment.setReceiver(receiver);
        attachment.setMediaType(type);
        attachment.setPayload(file.getBytes());
        return Map.of("id", files.save(attachment).getId().toString());
    }

    @GetMapping("/{id}")
    public ResponseEntity<byte[]> get(@PathVariable UUID id, Principal principal) {
        String viewer = principal.getName();
        ChatAttachment item = files.findById(id)
                .filter(file -> viewer.equals(file.getSender()) || viewer.equals(file.getReceiver()))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment")
                .header("X-Content-Type-Options","nosniff")
                .header("Content-Security-Policy","default-src 'none'; sandbox")
                .contentType(MediaType.parseMediaType(item.getMediaType())).body(item.getPayload());
    }
}
