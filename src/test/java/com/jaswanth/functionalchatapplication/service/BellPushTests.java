package com.jaswanth.functionalchatapplication.service;

import com.jaswanth.functionalchatapplication.entity.*;
import com.jaswanth.functionalchatapplication.repo.*;
import java.security.*;
import java.security.spec.ECGenParameterSpec;
import java.time.Instant;
import java.util.*;
import org.bouncycastle.jce.interfaces.ECPublicKey;
import org.bouncycastle.jce.interfaces.ECPrivateKey;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class BellPushTests {
    private final BellSubscriptionRepo subscriptions = mock(BellSubscriptionRepo.class);
    private final RefreshTokenRepo sessions = mock(RefreshTokenRepo.class);
    private final String endpoint = "https://fcm.googleapis.com/fcm/send/example";

    private static String enc(byte[] bytes) { return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes); }
    private static KeyPair keypair() throws Exception {
        if(Security.getProvider("BC")==null) Security.addProvider(new BouncyCastleProvider());
        var generator=KeyPairGenerator.getInstance("EC","BC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        return generator.generateKeyPair();
    }
    private BellPushService configured() throws Exception {
        var key=keypair();
        byte[] priv=((ECPrivateKey)key.getPrivate()).getD().toByteArray();
        // BouncyCastle may include a leading sign byte.
        byte[] scalar=new byte[32];
        System.arraycopy(priv,Math.max(0,priv.length-32),scalar,Math.max(0,32-priv.length),Math.min(32,priv.length));
        return new BellPushService(subscriptions,sessions,enc(((ECPublicKey)key.getPublic()).getQ().getEncoded(false)),
                enc(scalar),"https://connectchat-jaswanth.vercel.app");
    }
    private BellPushService.Registration subscription(String endpoint) throws Exception {
        return new BellPushService.Registration(endpoint,new BellPushService.Keys(
                enc(((ECPublicKey)keypair().getPublic()).getQ().getEncoded(false)),enc(new byte[16])));
    }
    @Test void vapidAndEncryptedPayloadArePreparedWithoutSendingNetworkRequest() throws Exception {
        var server=keypair();
        var client=keypair();
        var priv=((ECPrivateKey)server.getPrivate()).getD().toByteArray();
        var scalar=new byte[32];
        System.arraycopy(priv,Math.max(0,priv.length-32),scalar,Math.max(0,32-priv.length),Math.min(32,priv.length));
        var push=new BellPushService.WebPush(enc(((ECPublicKey)server.getPublic()).getQ().getEncoded(false)),
                enc(scalar),"https://connectchat-jaswanth.vercel.app");
        var note=new nl.martijndwars.webpush.Notification(endpoint,(ECPublicKey)client.getPublic(),new byte[16],
                "bell".getBytes(),15,nl.martijndwars.webpush.Urgency.HIGH,"connect-bell");
        var request=push.prepare(note);
        assertEquals("aes128gcm",request.getHeaders().get("Content-Encoding"));
        assertEquals("high",request.getHeaders().get("Urgency"));
        assertEquals("15",request.getHeaders().get("TTL"));
        assertTrue(request.getHeaders().get("Authorization").startsWith("vapid t="));
        assertTrue(request.getBody().length>4);
        assertTrue(BellPushService.allowedEndpoint(request.getUrl()));
    }
    @Test void onlyKnownHttpsPushOrigins() {
        assertTrue(BellPushService.allowedEndpoint(endpoint));
        assertTrue(BellPushService.allowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/example"));
        assertTrue(BellPushService.allowedEndpoint("https://web.push.apple.com/example"));
        for(String invalid:List.of("http://fcm.googleapis.com/fcm/send/x","https://fcm.googleapis.com.example.com/fcm/send/x",
                "https://fcm.googleapis.com@127.0.0.1/fcm/send/x","https://fcm.googleapis.com:123/fcm/send/x",
                "https://127.0.0.1/","https://fcm.googleapis.com/admin")) assertFalse(BellPushService.allowedEndpoint(invalid));
    }
    @Test void registrationRequiresOwnLiveBrowserSession() throws Exception {
        var service=configured();
        when(sessions.findById(42L)).thenReturn(Optional.of(RefreshToken.builder().id(42L)
                .username("Friend").token("web:hash").expiryDate(Instant.now().plusSeconds(60)).build()));
        assertThrows(ResponseStatusException.class,()->service.register("Other",42L,subscription(endpoint)));
        assertThrows(ResponseStatusException.class,()->service.register("Friend",42L,subscription("https://127.0.0.1/x")));
        service.register("Friend",42L,subscription(endpoint));
        verify(subscriptions).save(argThat(s -> s.getUsername().equals("Friend") && s.getSessionId().equals(42L)));
        service.disable("Friend",42L);
        verify(subscriptions).disable("Friend",42L);
    }
    @Test void expiredOrRevokedSessionNotAvailable() throws Exception {
        var service=configured();
        when(subscriptions.findById("Friend")).thenReturn(Optional.of(new BellSubscription("Friend",42L,endpoint,"p","a",Instant.now())));
        assertFalse(service.available("Friend"));
        assertFalse(service.config("Friend",42L).enabled());
        when(sessions.existsByIdAndUsernameAndExpiryDateAfter(eq(42L),eq("Friend"),any())).thenReturn(true);
        assertTrue(service.available("Friend"));
        assertTrue(service.config("Friend",42L).enabled());
        assertFalse(service.config("Friend",43L).enabled());
        assertTrue(service.config("Friend",43L).selectedElsewhere());
        assertFalse(service.config("Friend",42L).selectedElsewhere());
    }
}
