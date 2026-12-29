package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import com.jaswanth.functionalchatapplication.dto.ConversationResponse;
import com.jaswanth.functionalchatapplication.dto.ProfileResponse;
import com.jaswanth.functionalchatapplication.entity.Conversation;
import com.jaswanth.functionalchatapplication.exception.ResourceNotFoundException;
import com.jaswanth.functionalchatapplication.repo.ConversationRepo;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.HashMap;
import java.util.List;

@Service
@RequiredArgsConstructor
public class ConversationService {
    private final ConversationRepo conversationRepo;
    private final UserRepo users;
    private final MessageRepo messages;

    // A SELECT FOR UPDATE on a conversation cannot lock a row that does not
    // exist yet. All operations on a pair instead acquire existing unique user
    // rows in the same lexical order and hold them until the outer transaction
    // ends. Acquiring both also serializes each user's attachment quota checks.
    // This needs no destructive migration or in-process synchronization.
    @Transactional(propagation = Propagation.MANDATORY)
    public void lockPair(String a, String b) {
        String first = a.compareTo(b) < 0 ? a : b;
        String second = a.compareTo(b) < 0 ? b : a;
        users.lockByUsername(first).orElseThrow(() -> new ResourceNotFoundException("User does not exist"));
        if (!first.equals(second)) {
            users.lockByUsername(second).orElseThrow(() -> new ResourceNotFoundException("User does not exist"));
        }
    }

    @Transactional
    public Conversation createOrUpdateConversation(String sender, String receiver, String messageContent) {
        lockPair(sender, receiver);
        String user1 = sender.compareTo(receiver) < 0 ? sender : receiver;
        String user2 = sender.compareTo(receiver) < 0 ? receiver : sender;
        var rows = conversationRepo.findAllByUser1AndUser2OrderByIdAsc(user1, user2);
        Conversation conversation;

        if (!rows.isEmpty()) {
            conversation = rows.get(0);
            conversation.setLastMessage(messageContent);
            conversation.setLastMessageTime(Instant.now());
            if (rows.size() > 1) {
                // Duplicate summaries are metadata only. Derive counts from the
                // actual messages (including the newly saved message) rather than
                // adding the ambiguous summaries together. Keep old rows intact.
                conversation.setUnreadCountUser1(unread(user2, user1));
                conversation.setUnreadCountUser2(unread(user1, user2));
            } else if (receiver.equals(user1)) {
                conversation.setUnreadCountUser1(conversation.getUnreadCountUser1() + 1);
            } else {
                conversation.setUnreadCountUser2(conversation.getUnreadCountUser2() + 1);
            }
        } else {
            conversation = Conversation.builder()
                    .user1(user1).user2(user2)
                    .lastMessage(messageContent).lastMessageTime(Instant.now())
                    .unreadCountUser1(receiver.equals(user1) ? 1 : 0)
                    .unreadCountUser2(receiver.equals(user2) ? 1 : 0)
                    .build();
        }
        return conversationRepo.save(conversation);
    }

    private int unread(String sender, String receiver) {
        return Math.toIntExact(messages.countBySenderAndReceiverAndStatusNot(sender, receiver, MessageStatus.READ));
    }

    public void updateUnreadCount(String sender, String receiver, java.util.function.IntSupplier afterLock) {
        lockPair(sender, receiver);
        String user1 = sender.compareTo(receiver) < 0 ? sender : receiver;
        String user2 = sender.compareTo(receiver) < 0 ? receiver : sender;
        var rows = conversationRepo.findAllByUser1AndUser2OrderByIdAsc(user1, user2);
        if (!rows.isEmpty()) {
            Conversation c = rows.get(0);
            int unread = afterLock.getAsInt();
            if (receiver.equals(c.getUser1())) c.setUnreadCountUser1(unread);
            else c.setUnreadCountUser2(unread);
        }
    }

    public List<ConversationResponse> getUserConversations(String currentUser) {
        // Present one row per peer even for legacy pairs with duplicate metadata.
        // Their messages remain the source of truth and are never deleted here.
        var grouped = new LinkedHashMap<String, List<Conversation>>();
        for (Conversation row : conversationRepo.findByUser1OrUser2OrderByLastMessageTimeDesc(currentUser, currentUser)) {
            String peer = currentUser.equals(row.getUser1()) ? row.getUser2() : row.getUser1();
            grouped.computeIfAbsent(peer, ignored -> new ArrayList<>()).add(row);
        }
        var peerNames = new HashMap<String, String>();
        if (!grouped.isEmpty()) {
            for (var peer : users.findByUsernameIn(grouped.keySet())) {
                peerNames.put(peer.getUsername(), ProfileResponse.effectiveName(peer));
            }
        }
        var result = new ArrayList<ConversationResponse>();
        grouped.forEach((peer, rows) -> {
            if (rows.size() > 1) {
                var latest = messages.latest(currentUser, peer, PageRequest.of(0, 1));
                if (!latest.isEmpty()) {
                    var message = latest.get(0);
                    result.add(ConversationResponse.builder().otherUser(peer)
                            .otherDisplayName(peerNames.getOrDefault(peer, peer))
                            .lastMessage(message.getContent()).lastMessageTime(message.getTimestamp())
                            .unreadCount(unread(peer, currentUser)).build());
                }
            } else {
                Conversation row = rows.get(0);
                result.add(ConversationResponse.builder().otherUser(peer)
                            .otherDisplayName(peerNames.getOrDefault(peer, peer))
                        .lastMessage(row.getLastMessage()).lastMessageTime(row.getLastMessageTime())
                        .unreadCount(currentUser.equals(row.getUser1()) ? row.getUnreadCountUser1() : row.getUnreadCountUser2())
                        .build());
            }
        });
        result.sort(Comparator.comparing(ConversationResponse::getLastMessageTime,
                Comparator.nullsLast(Comparator.reverseOrder())));
        return result;
    }
}
