package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.config.CorsConfig;
import com.jaswanth.functionalchatapplication.config.SecurityConfig;
import com.jaswanth.functionalchatapplication.controller.LastSeenController;
import com.jaswanth.functionalchatapplication.security.GoogleOAuthSuccessHandler;
import com.jaswanth.functionalchatapplication.security.JwtFilter;
import com.jaswanth.functionalchatapplication.security.JwtService;
import com.jaswanth.functionalchatapplication.service.LastSeenService;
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
import java.time.Instant;
import java.util.Set;

import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(LastSeenController.class)
@ActiveProfiles("test")
@Import({SecurityConfig.class,CorsConfig.class,JwtFilter.class})
class LastSeenApiTests {
    @Autowired MockMvc mvc;
    @MockitoBean LastSeenService lastSeen;
    @MockitoBean GoogleOAuthSuccessHandler oauth;
    @MockitoBean JwtService jwt;
    @MockitoBean UserDetailsService details;
    @Test void allRoutesRequireAuthentication() throws Exception {
        mvc.perform(get("/users/me/privacy")).andExpect(status().is4xxClientError());
        mvc.perform(put("/users/me/privacy").contentType(MediaType.APPLICATION_JSON).content("{\"showLastSeen\":false}"))
                .andExpect(status().is4xxClientError());
        mvc.perform(post("/users/me/presence").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().is4xxClientError());
        verifyNoInteractions(lastSeen);
    }

    @Test @WithMockUser(username="Viewer")
    void requestCannotEditAnotherAccountOrChooseHeartbeatTime() throws Exception {
        when(lastSeen.updatePrivacy("Viewer",false)).thenReturn(new LastSeenService.Privacy(false));
        mvc.perform(put("/users/me/privacy").contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"Peer\",\"showLastSeen\":false}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.showLastSeen").value(false))
                .andExpect(header().string("Cache-Control","no-store"));
        verify(lastSeen).updatePrivacy("Viewer",false);
        when(lastSeen.poll(eq("Viewer"),eq("Peer"),any(Instant.class)))
                .thenReturn(new LastSeenService.Presence(Set.of(),new LastSeenService.Peer("Peer",false,null)));
        Instant before=Instant.now().minusSeconds(1);
        mvc.perform(post("/users/me/presence").contentType(MediaType.APPLICATION_JSON)
                .content("{\"peer\":\"Peer\",\"username\":\"Other\",\"now\":\"2000-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.peer.online").value(false))
                .andExpect(jsonPath("$.peer.lastSeen").doesNotExist()).andExpect(header().string("Cache-Control","no-store"));
        verify(lastSeen).poll(eq("Viewer"),eq("Peer"),argThat(t->t.isAfter(before)&&t.isBefore(Instant.now().plusSeconds(1))));
    }

    @Test @WithMockUser(username="Viewer")
    void rejectsMissingPrivacyValueAndInvalidPeer() throws Exception {
        mvc.perform(put("/users/me/privacy").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/users/me/presence").contentType(MediaType.APPLICATION_JSON).content("{\"peer\":\"!bad\"}"))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(lastSeen);
    }
}
