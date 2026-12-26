package com.jaswanth.functionalchatapplication.repo;

import com.jaswanth.functionalchatapplication.entity.ChatAttachment;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface AttachmentRepo extends JpaRepository<ChatAttachment, UUID> {
    long countBySender(String sender);
}
