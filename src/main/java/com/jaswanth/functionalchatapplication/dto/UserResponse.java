package com.jaswanth.functionalchatapplication.dto;

import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class UserResponse {
    private String username;
    private String displayName;
    private boolean online;
}
