package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import com.jaswanth.functionalchatapplication.dto.ChatMessage;
import com.jaswanth.functionalchatapplication.entity.Message;
import com.jaswanth.functionalchatapplication.exception.ResourceNotFoundException;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import jakarta.transaction.Transactional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;

@Slf4j
@Service
@RequiredArgsConstructor
public class ChatOrchestrationService {
    private final ChatService chatService;
    private final ConversationService conversationService;
    private final OnlineUserService onlineUserService;
    private final SimpMessagingTemplate messagingTemplate;
    private final UserRepo userRepo;

    @Transactional
    public Message processPrivateMessage(String sender, ChatMessage chatMessage) {

        log.info("Processing message from {} to {}", sender, chatMessage.getReceiver());
        if (sender.equals(chatMessage.getReceiver())) {
            throw new IllegalArgumentException("You cannot message yourself");
        }

        boolean receiverExists = userRepo.findByUsername(chatMessage.getReceiver()).isPresent();
        if (!receiverExists) {
            throw new ResourceNotFoundException("Receiver does not exist");
        }

        // A stable pair lock must precede inserting any message or reading a
        // nonexistent conversation, including both directions of a first send.
        conversationService.lockPair(sender, chatMessage.getReceiver());
        if (chatMessage.getClientMessageId() != null) {
            var previous = chatService.findByClientMessageId(sender, chatMessage.getReceiver(), chatMessage.getClientMessageId());
            if (previous.isPresent()) return previous.get();
        }
        Message savedMessage = chatService.save(sender, chatMessage);
        conversationService.createOrUpdateConversation(sender, chatMessage.getReceiver(), chatMessage.getContent());

        if (onlineUserService.isOnline(chatMessage.getReceiver())) {
            savedMessage = chatService.updateStatus(savedMessage, MessageStatus.DELIVERED);
            log.info("Message delivered to {}", chatMessage.getReceiver());
        }

        // Publish only committed messages, including the server id for the sending tab.
        Message result = savedMessage;
        org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(
                new org.springframework.transaction.support.TransactionSynchronization() {
                    @Override public void afterCommit() {
                        messagingTemplate.convertAndSendToUser(result.getReceiver(), "/queue/messages", result);
                        messagingTemplate.convertAndSendToUser(sender, "/queue/messages", result);
                    }
                });
        return result;
    }
}