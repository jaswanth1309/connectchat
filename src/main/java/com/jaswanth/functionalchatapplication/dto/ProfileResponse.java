package com.jaswanth.functionalchatapplication.dto;

import com.jaswanth.functionalchatapplication.entity.User;

/** Public profile label, with the stable account identifier preserved. */
public record ProfileResponse(String username, String displayName) {
    public static ProfileResponse from(User user) {
        return new ProfileResponse(user.getUsername(), effectiveName(user));
    }

    public static String effectiveName(User user) {
        String name = user.getDisplayName();
        return name == null || name.isBlank() ? user.getUsername() : name;
    }
}
