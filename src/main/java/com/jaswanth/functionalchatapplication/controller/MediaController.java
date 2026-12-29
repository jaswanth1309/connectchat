package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.dto.ChatMessage;
import com.jaswanth.functionalchatapplication.entity.ChatAttachment;
import com.jaswanth.functionalchatapplication.entity.Message;
import com.jaswanth.functionalchatapplication.repo.AttachmentRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import com.jaswanth.functionalchatapplication.service.ChatOrchestrationService;
import com.jaswanth.functionalchatapplication.service.ConversationService;
import java.io.IOException;
import java.security.Principal;
import java.util.*;
import lombok.RequiredArgsConstructor;
import org.springframework.http.*;
import org.springframework.transaction.annotation.Transactional;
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
    private final ChatOrchestrationService chat;
    private final ConversationService conversations;

    @PostMapping
    @Transactional(rollbackFor = IOException.class)
    public Map<String,String> put(@RequestParam MultipartFile file, @RequestParam String receiver,
                                  Principal principal) throws IOException {
        // Legacy upload-only API; the web client uses the atomic endpoint below.
        return Map.of("id", store(file, receiver, principal.getName()).getId().toString());
    }

    @PostMapping("/send")
    @Transactional(rollbackFor = IOException.class)
    public Message send(@RequestParam MultipartFile file, @RequestParam String receiver,
                        @RequestParam(required = false) Long replyToId, Principal principal) throws IOException {
        String sender = principal.getName();
        ChatAttachment attachment = store(file, receiver, sender);
        String filename = Objects.toString(file.getOriginalFilename(), "").replaceAll("[\\r\\n]", " ").strip();
        if (filename.isEmpty()) filename = "Attachment";
        if (filename.length() > 100) filename = filename.substring(0, 100);
        // File and message are committed together; save failure or invalid reply rolls back both.
        return chat.processPrivateMessage(sender, ChatMessage.builder().receiver(receiver)
                .replyToId(replyToId).content("attachment:" + attachment.getId() + ":" + filename).build());
    }

    private ChatAttachment store(MultipartFile file, String receiver, String sender) throws IOException {
        String type = Objects.toString(file.getContentType(), "").split(";")[0];
        if (!ALLOWED.contains(type) || file.isEmpty() || file.getSize() > 900000 ||
                sender.equals(receiver) || users.findByUsername(receiver).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        // Same pair lock used by message creation; acquire before the attachment write.
        conversations.lockPair(sender, receiver);
        if (files.countBySender(sender) >= 20) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS);
        ChatAttachment attachment = new ChatAttachment();
        attachment.setSender(sender);
        attachment.setReceiver(receiver);
        attachment.setMediaType(type);
        attachment.setPayload(file.getBytes());
        return files.save(attachment);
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
