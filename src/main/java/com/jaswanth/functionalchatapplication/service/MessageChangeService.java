package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import com.jaswanth.functionalchatapplication.entity.Conversation;
import com.jaswanth.functionalchatapplication.entity.Message;
import com.jaswanth.functionalchatapplication.repo.AttachmentRepo;
import com.jaswanth.functionalchatapplication.repo.ConversationRepo;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.UUID;
import java.util.regex.Pattern;

@Service
@RequiredArgsConstructor
public class MessageChangeService {
    public record Change(long id, String sender, String receiver, String content, Instant editedAt, boolean removed) {}
    private static final Pattern FILE = Pattern.compile("^attachment:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}):.+$");
    private final MessageRepo messages;
    private final ConversationRepo conversations;
    private final ConversationService conversationService;
    private final AttachmentRepo files;
    private final ApplicationEventPublisher events;
    private final SimpMessagingTemplate broker;

    @Transactional
    public Change edit(String sender, long id, String text) {
        if (text == null || text.isBlank() || text.length() > 1000 || FILE.matcher(text.strip()).matches()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a text message of 1–1000 characters.");
        }
        return change(sender, id, text.strip());
    }

    @Transactional
    public Change unsend(String sender, long id) {
        return change(sender, id, null);
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Message unavailable.");
    }

    private Change change(String sender, long id, String text) {
        // Use the same pair-first lock order as sends and read receipts. Scope both reads to the author.
        String peer = messages.recipientOf(id, sender).orElseThrow(MessageChangeService::missing);
        boolean first = sender.compareTo(peer) < 0;
        conversationService.lockPair(sender, peer);
        var summaries = conversations.findAllByUser1AndUser2OrderByIdAsc(first ? sender : peer, first ? peer : sender);
        if (summaries.isEmpty()) throw missing();
        Conversation chat = summaries.get(0);
        Message original = messages.findByIdAndSender(id, sender).orElseThrow(MessageChangeService::missing);
        Instant now = Instant.now();
        if (original.getTimestamp() == null || !now.isBefore(original.getTimestamp().plusSeconds(300))) {
            throw new ResponseStatusException(HttpStatus.GONE, "The 5-minute window has closed.");
        }
        var attachment = FILE.matcher(original.getContent());
        if (text == null) {
            messages.delete(original);
            messages.flush();
            if (attachment.matches()) {
                String key = attachment.group(1);
                if (!messages.existsBySenderAndReceiverAndContentStartingWith(sender, peer, "attachment:" + key + ":")) {
                    files.findById(UUID.fromString(key))
                            .filter(f -> sender.equals(f.getSender()) && peer.equals(f.getReceiver()))
                            .ifPresent(files::delete);
                }
            }
        } else {
            if (attachment.matches()) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Only text messages can be edited.");
            }
            original.setContent(text);
            original.setEditedAt(now);
        }

        // The original send time never changes. Restore the previous snippet on removal.
        var last = messages.latest(sender, peer, PageRequest.of(0, 1));
        if (last.isEmpty()) {
            // No chat messages remain: remove all summary rows for the empty
            // pair so an old duplicate does not leave a phantom conversation.
            conversations.deleteAll(summaries);
        } else {
            chat.setLastMessage(last.get(0).getContent());
            chat.setLastMessageTime(last.get(0).getTimestamp());
            if (text == null) {
                int unread = Math.toIntExact(messages.countBySenderAndReceiverAndStatusNot(sender, peer, MessageStatus.READ));
                if (first) chat.setUnreadCountUser2(unread);
                else chat.setUnreadCountUser1(unread);
            }
        }
        Change result = new Change(id, sender, peer, text, now, text == null);
        events.publishEvent(result);
        return result;
    }

    @TransactionalEventListener
    public void notifyParticipants(Change change) {
        broker.convertAndSendToUser(change.receiver(), "/queue/message-changes", change);
        broker.convertAndSendToUser(change.sender(), "/queue/message-changes", change);
    }
}
