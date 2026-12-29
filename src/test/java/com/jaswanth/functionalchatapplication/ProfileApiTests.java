package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.config.CorsConfig;
import com.jaswanth.functionalchatapplication.config.SecurityConfig;
import com.jaswanth.functionalchatapplication.controller.UserController;
import com.jaswanth.functionalchatapplication.dto.ProfileResponse;
import com.jaswanth.functionalchatapplication.security.GoogleOAuthSuccessHandler;
import com.jaswanth.functionalchatapplication.security.JwtService;
import com.jaswanth.functionalchatapplication.security.JwtFilter;
import com.jaswanth.functionalchatapplication.service.OnlineUserService;
import com.jaswanth.functionalchatapplication.service.UserService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.test.context.support.WithMockUser;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(UserController.class)
@ActiveProfiles("test")
@Import({SecurityConfig.class, CorsConfig.class, JwtFilter.class})
class ProfileApiTests {
    @Autowired MockMvc mvc;
    @MockitoBean UserService profiles;
    @MockitoBean OnlineUserService online;
    @MockitoBean GoogleOAuthSuccessHandler oauth;
    @MockitoBean JwtService jwt;
    @MockitoBean UserDetailsService details;

    @Test void profileRequiresAuthentication() throws Exception {
        mvc.perform(get("/users/me")).andExpect(status().is4xxClientError());
        mvc.perform(put("/users/me").contentType(MediaType.APPLICATION_JSON)
                .content("{\"displayName\":\"New\"}")).andExpect(status().is4xxClientError());
        verifyNoInteractions(profiles);
    }

    @Test @WithMockUser(username="Alpha")
    void usesAuthenticatedUsernameEvenWhenBodyContainsAnotherUsername() throws Exception {
        when(profiles.updateProfile("Alpha", "New Name")).thenReturn(new ProfileResponse("Alpha", "New Name"));
        mvc.perform(put("/users/me").contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"Beta\",\"displayName\":\"New Name\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.username").value("Alpha"))
                .andExpect(jsonPath("$.displayName").value("New Name"));
        verify(profiles).updateProfile("Alpha", "New Name");
        verify(profiles, never()).updateProfile(eq("Beta"), anyString());
        when(profiles.getProfile("Alpha")).thenReturn(new ProfileResponse("Alpha", "New Name"));
        mvc.perform(get("/users/me")).andExpect(status().isOk())
                .andExpect(jsonPath("$.displayName").value("New Name"));
    }

    @Test @WithMockUser(username="Alpha")
    void rejectsNullOrLongDisplayNameBeforeServiceCall() throws Exception {
        mvc.perform(put("/users/me").contentType(MediaType.APPLICATION_JSON)
                .content("{}")).andExpect(status().isBadRequest());
        mvc.perform(put("/users/me").contentType(MediaType.APPLICATION_JSON)
                .content("{\"displayName\":\"" + "x".repeat(61) + "\"}")).andExpect(status().isBadRequest());
        verifyNoInteractions(profiles);
    }
}
