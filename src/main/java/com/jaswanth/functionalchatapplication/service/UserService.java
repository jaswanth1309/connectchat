package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.dto.UserResponse;
import com.jaswanth.functionalchatapplication.entity.User;
import com.jaswanth.functionalchatapplication.repo.UserRepo;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
@RequiredArgsConstructor
public class UserService {

    private final UserRepo userRepo;
    private final OnlineUserService onlineUserService;

    public List<UserResponse> searchUsers(String keyword, String currentUser) {

        List<User> users = userRepo.findTop10ByUsernameContainingIgnoreCase(keyword);
        return users.stream().filter(user -> !user.getUsername().equals(currentUser)).map(user ->
                        UserResponse.builder()
                                .username(user.getUsername())
                                .online(onlineUserService.isOnline(user.getUsername()))
                                .build()).toList();
    }
}