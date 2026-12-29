package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.dto.UserResponse;
import com.jaswanth.functionalchatapplication.dto.ProfileResponse;
import com.jaswanth.functionalchatapplication.exception.ResourceNotFoundException;
import com.jaswanth.functionalchatapplication.entity.User;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

@Service
@RequiredArgsConstructor
public class UserService {

    private final UserRepo userRepo;
    private final OnlineUserService onlineUserService;

    @Transactional(readOnly = true)
    public ProfileResponse getProfile(String username) {
        return userRepo.findByUsername(username).map(ProfileResponse::from)
                .orElseThrow(() -> new ResourceNotFoundException("User does not exist"));
    }

    @Transactional
    public ProfileResponse updateProfile(String username, String requestedName) {
        if (requestedName == null || requestedName.length() > 60
                || requestedName.codePoints().anyMatch(c -> Character.isISOControl(c)
                        || c == 0x2028 || c == 0x2029
                        || (c >= 0x202A && c <= 0x202E)
                        || (c >= 0x2066 && c <= 0x2069))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Display name must be no more than 60 characters and use a single line");
        }
        String name = requestedName.strip();
        if (name.codePoints().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c))) {
            name = null;
        }
        if (userRepo.updateDisplayName(username, name) != 1) {
            throw new ResourceNotFoundException("User does not exist");
        }
        return new ProfileResponse(username, name == null ? username : name);
    }

    public List<UserResponse> searchUsers(String keyword, String currentUser) {

        List<User> users = userRepo.findTop10ByUsernameContainingIgnoreCaseOrDisplayNameContainingIgnoreCase(keyword, keyword);
        return users.stream().filter(user -> !user.getUsername().equals(currentUser)).map(user ->
                        UserResponse.builder()
                                .username(user.getUsername())
                                .displayName(ProfileResponse.effectiveName(user))
                                .online(onlineUserService.isOnline(user.getUsername()))
                                .build()).toList();
    }
}