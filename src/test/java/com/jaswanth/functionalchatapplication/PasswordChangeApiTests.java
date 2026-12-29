package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.config.CorsConfig;
import com.jaswanth.functionalchatapplication.config.SecurityConfig;
import com.jaswanth.functionalchatapplication.controller.PasswordChangeController;
import com.jaswanth.functionalchatapplication.security.GoogleOAuthSuccessHandler;
import com.jaswanth.functionalchatapplication.security.JwtFilter;
import com.jaswanth.functionalchatapplication.security.JwtService;
import com.jaswanth.functionalchatapplication.service.PasswordChangeService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.test.context.support.WithMockUser;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(PasswordChangeController.class)
@ActiveProfiles("test")
@Import({SecurityConfig.class, CorsConfig.class, JwtFilter.class})
class PasswordChangeApiTests {
    @Autowired MockMvc mvc;
    @MockitoBean PasswordChangeService passwords;
    @MockitoBean GoogleOAuthSuccessHandler oauth;
    @MockitoBean JwtService jwt;
    @MockitoBean UserDetailsService details;
    private static final String REQUEST = "{\"username\":\"Other\",\"currentPassword\":\"OldPass1!\",\"newPassword\":\"NewPass2!\"}";

    @Test void requiresAuthentication() throws Exception {
        mvc.perform(put("/users/me/password").contentType(MediaType.APPLICATION_JSON).content(REQUEST))
                .andExpect(status().is4xxClientError());
        verifyNoInteractions(passwords);
    }

    @Test @WithMockUser(username="Owner")
    void changesOnlyAuthenticatedAccountAndReturnsNoCredentials() throws Exception {
        mvc.perform(put("/users/me/password").contentType(MediaType.APPLICATION_JSON).content(REQUEST))
                .andExpect(status().isNoContent()).andExpect(content().string(""))
                .andExpect(header().string("Cache-Control","no-store"));
        verify(passwords).change("Owner","OldPass1!","NewPass2!");
    }

    @Test @WithMockUser(username="Owner")
    void rejectsWeakMissingAndMalformedPasswords() throws Exception {
        for (String body : new String[]{"{}", "{\"currentPassword\":\"OldPass1!\",\"newPassword\":\"weak\"}",
                "{\"currentPassword\":\"OldPass1!\",\"newPassword\":\"Aa3!"+"x".repeat(69)+"\"}"}) {
            mvc.perform(put("/users/me/password").contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isBadRequest());
        }
        verifyNoInteractions(passwords);
    }
}
