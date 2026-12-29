package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import com.jaswanth.functionalchatapplication.dto.ChatMessage;
import com.jaswanth.functionalchatapplication.entity.Message;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import jakarta.transaction.Transactional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.List;

@Slf4j
@Service
@RequiredArgsConstructor
public class ChatService {

    private final MessageRepo repo;
    private final ConversationService conversations;

    public java.util.Optional<Message> findByClientMessageId(String sender, String receiver, java.util.UUID clientMessageId) {
        return repo.findFirstBySenderAndReceiverAndClientMessageIdOrderByIdAsc(sender, receiver, clientMessageId);
    }

    public Message save(String sender, ChatMessage chatMessage) {
        Long reply = chatMessage.getReplyToId();
        if (reply != null) {
            String receiver = chatMessage.getReceiver();
            repo.findById(reply)
                    .filter(m -> (sender.equals(m.getSender()) && receiver.equals(m.getReceiver()))
                            || (sender.equals(m.getReceiver()) && receiver.equals(m.getSender())))
                    .orElseThrow(() -> new com.jaswanth.functionalchatapplication.exception.ResourceNotFoundException(
                            "Original message not found in this chat"));
        }
        Message message = Message.builder()
                .replyToId(reply)
                .clientMessageId(chatMessage.getClientMessageId())
                .sender(sender)
                .receiver(chatMessage.getReceiver())
                .content(chatMessage.getContent())
                .timestamp(Instant.now())
                .status(MessageStatus.SENT)
                .build();

        log.info("Message saved from {} to {}", sender, chatMessage.getReceiver());
        return repo.save(message);
    }

    public Message updateStatus(Message message, MessageStatus status) {
        message.setStatus(status);
        return repo.save(message);
    }

    public List<Message> getChatMessages(String sender, String receiver) {
        return repo.findConversationMessages(sender, receiver);
    }

    @Transactional
    public void markMessagesAsRead(String sender, String receiver, Long throughId) {
        // Older clients didn't include the highest visible id.
        long limit = throughId == null ? Long.MAX_VALUE : throughId;
        conversations.updateUnreadCount(sender, receiver, () -> {
            repo.markRead(sender, receiver, limit, MessageStatus.READ);
            return Math.toIntExact(repo.countBySenderAndReceiverAndStatusNot(sender, receiver, MessageStatus.READ));
        });
    }

    @Transactional
    public java.util.Map<String, Long> deliverPending(String receiver) {
        List<Message> pending = repo.findByReceiverAndStatus(receiver, MessageStatus.SENT);
        java.util.Map<String, Long> through = new java.util.HashMap<>();
        if (!pending.isEmpty()) {
            repo.deliver(pending.stream().map(Message::getId).toList(), MessageStatus.SENT, MessageStatus.DELIVERED);
            for (Message message : pending) through.merge(message.getSender(), message.getId(), Long::max);
        }
        return through;
    }
}
