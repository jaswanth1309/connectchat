package com.jaswanth.functionalchatapplication.dto;

import com.jaswanth.functionalchatapplication.Enumeration.MessageStatus;
import lombok.*;

@Getter
@Setter
@AllArgsConstructor
@NoArgsConstructor
@Builder
public class ReadReceipt {
    private String sender;
    private String receiver;
    private Long throughId;
    private MessageStatus status;
}
