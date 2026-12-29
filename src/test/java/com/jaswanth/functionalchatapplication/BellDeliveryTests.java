package com.jaswanth.functionalchatapplication;

import com.jaswanth.functionalchatapplication.config.WebSocketConfig;
import com.jaswanth.functionalchatapplication.controller.BellController;
import com.jaswanth.functionalchatapplication.repo.MessageRepo;
import com.jaswanth.functionalchatapplication.security.JwtService;
import com.jaswanth.functionalchatapplication.websocket.WebSocketAuthInterceptor;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.ImportAutoConfiguration;
import org.springframework.boot.autoconfigure.jackson.JacksonAutoConfiguration;
import org.springframework.boot.autoconfigure.web.servlet.DispatcherServletAutoConfiguration;
import org.springframework.boot.autoconfigure.web.servlet.ServletWebServerFactoryAutoConfiguration;
import org.springframework.boot.autoconfigure.web.servlet.WebMvcAutoConfiguration;
import org.springframework.boot.autoconfigure.websocket.servlet.WebSocketServletAutoConfiguration;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.time.Duration;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    classes = BellDeliveryTests.Server.class, properties = "spring.profiles.active=test")
class BellDeliveryTests {
    @Configuration(proxyBeanMethods = false)
    @Import({WebSocketConfig.class, BellController.class})
    @ImportAutoConfiguration({ServletWebServerFactoryAutoConfiguration.class, DispatcherServletAutoConfiguration.class,
            WebMvcAutoConfiguration.class, JacksonAutoConfiguration.class, WebSocketServletAutoConfiguration.class})
    static class Server {
        @Bean com.jaswanth.functionalchatapplication.service.BellPushService push() {
            return mock(com.jaswanth.functionalchatapplication.service.BellPushService.class);
        }
        @Bean MessageRepo history() {
            MessageRepo history = mock(MessageRepo.class);
            when(history.existsBySenderAndReceiver("Avinash","Jashu")).thenReturn(true);
            return history;
        }
        @Bean WebSocketAuthInterceptor authentication() {
            JwtService service = mock(JwtService.class);
            for (String name : new String[]{"Jashu", "Avinash", "Rushi"}) {
                when(service.isValid(name)).thenReturn(true);
                when(service.extractUsername(name)).thenReturn(name);
                when(service.extractExpiration(name)).thenReturn(java.util.Date.from(java.time.Instant.now().plusSeconds(3600)));
            }
            return new WebSocketAuthInterceptor(service);
        }
    }

    @LocalServerPort int port;
    @MockitoSpyBean BellController bells;

    static final class Client implements WebSocket.Listener, AutoCloseable {
        private final BlockingQueue<String> frames = new LinkedBlockingQueue<>();
        private final StringBuilder pending = new StringBuilder();
        private final WebSocket ws;
        Client(HttpClient client, int port, String name) throws Exception {
            ws = client.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(5)).subprotocols("v12.stomp")
                    .buildAsync(URI.create("ws://127.0.0.1:"+port+"/ws-native"), this).join();
            frame("CONNECT\naccept-version:1.2\nhost:localhost\nAuthorization:Bearer "+name+"\n\n");
            assertTrue(next().startsWith("CONNECTED"));
            frame("SUBSCRIBE\nid:sub-4\ndestination:/user/queue/bell\nack:auto\n\n");
        }
        private void frame(String body) { ws.sendText(body+"\0",true).join(); }
        void send(String action, String json) {
            frame("SEND\ndestination:/app/"+action+"\ncontent-type:application/json\n\n"+json);
        }
        String next() throws InterruptedException {
            String result = frames.poll(4,TimeUnit.SECONDS);
            assertNotNull(result, "Missing STOMP response");
            return result;
        }
        @Override public CompletionStage<?> onText(WebSocket socket, CharSequence text, boolean last) {
            pending.append(text);
            if (last) {
                frames.add(pending.toString());
                pending.setLength(0);
            }
            socket.request(1);
            return null;
        }
        @Override public void close() { ws.abort(); }
    }

    @Test void soundGoesOnlyToTheListeningFriend() throws Exception {
        try (HttpClient client=HttpClient.newHttpClient();
             Client sender=new Client(client,port,"Jashu");
             Client receiver=new Client(client,port,"Avinash");
             Client otherTab=new Client(client,port,"Avinash");
             Client stranger=new Client(client,port,"Rushi")) {
            receiver.send("bell-ready","{\"enabled\":true}");
            org.awaitility.Awaitility.await().atMost(Duration.ofSeconds(4)).untilAsserted(
                    () -> verify(bells).ready(anyString(),any(),eq(new BellController.Preference(true))));
            sender.send("bell","{\"receiver\":\"Avinash\"}");
            String event=receiver.next();
            assertTrue(event.startsWith("MESSAGE"));
            assertTrue(event.contains("subscription:sub-4\n"));
            assertFalse(event.contains("Jashu"));
            assertEquals("{\"sound\":\"ting\"}\0",event.substring(event.indexOf("\n\n")+2));
            for (Client silent : new Client[]{sender,otherTab,stranger,receiver}) {
                assertNull(silent.frames.poll(150,TimeUnit.MILLISECONDS));
            }
        }
    }
}
