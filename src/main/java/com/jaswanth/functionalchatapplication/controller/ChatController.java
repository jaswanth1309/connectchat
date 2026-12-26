package com.jaswanth.functionalchatapplication.controller;

import com.jaswanth.functionalchatapplication.dto.ChatMessage;
import com.jaswanth.functionalchatapplication.dto.ReadReceipt;
import com.jaswanth.functionalchatapplication.service.ChatOrchestrationService;
import com.jaswanth.functionalchatapplication.service.ChatService;
import com.jaswanth.functionalchatapplication.service.ConversationService;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.messaging.handler.annotation.MessageMapping;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Controller;

import java.security.Principal;

@Controller
@RequiredArgsConstructor
@Tag(name = "WebSocket Chat APIs")

public class ChatController {
    private final ChatOrchestrationService orchestrationService;
    private final ChatService chatService;
    private final ConversationService conversationService;
    private final SimpMessagingTemplate messagingTemplate;

    @MessageMapping("/private-message")
    public void sendPrivateMessage(@Valid ChatMessage chatMessage, Principal principal) {
        orchestrationService.processPrivateMessage(principal.getName(), chatMessage);
    }

    @MessageMapping("/typing")
    public void typing(ReadReceipt request, Principal principal) {
        String receiver = request.getReceiver();
        if (receiver != null && receiver.matches("[a-zA-Z0-9_]{4,20}")) {
            messagingTemplate.convertAndSendToUser(receiver, "/queue/typing",
                    java.util.Map.of("sender", principal.getName()));
        }
    }

    @MessageMapping("/read-messages")
    public void markMessageAsRead(ReadReceipt readReceipt, Principal principal) {
        readReceipt.setReceiver(principal.getName());

        chatService.markMessagesAsRead(readReceipt.getSender(), readReceipt.getReceiver());
        conversationService.markConversationAsRead(readReceipt.getSender(), readReceipt.getReceiver());
        messagingTemplate.convertAndSendToUser(readReceipt.getSender(), "/queue/read-receipts", readReceipt);
    }
}