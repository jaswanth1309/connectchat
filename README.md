# ConnectChat

[Launch ConnectChat](https://connectchat-jaswanth.vercel.app) · [Source and adaptation](NOTICE.md)

Jaswanth Ravilla's deployment of the Spring Boot chat project. Connect uses Java 21, PostgreSQL, Spring Security, STOMP and a responsive browser client.

## Try it

Open **Start Chatting Now** in two separate tabs. Continue as a guest in each. Tap the search icon in **Chats** and find the other tab's username. Sign up with a username and password for access across devices. Guest credentials only work for the current tab. As with registered accounts, guest usernames and messages persist on the server. This portfolio demo is not for sensitive material.

The interactive landing-page preview is local. The dashboard uses the API, saves messages and subscribes to private queues. If WebSocket connectivity is unavailable it switches to HTTP with periodic sync. Media uploads support common images, audio clips, text and PDF up to 900 KB each, with a 20-file cap per account.

## Conversations

- **Chats** shows recent conversations. Use the filter for unread chats. **Me** contains appearance, bell sounds and sign-out controls.
- Drag left in a conversation to see message times. Release to hide them.
- Hold a message, right-click it or press Enter on a focused bubble to open its menu. The author can edit text or unsend a message for both participants for five minutes after sending. The server enforces the cutoff. An edit never extends it.
- To hear a bell, enable **Me → Bell sounds** and keep the app visible. A chat partner can send a short sound after you have messaged them. Bell events are transient, with a three-second cooldown.
- Drag a message right to reply, or use the reply button on hover or keyboard focus. Tap the quoted excerpt to jump back. Press Escape to dismiss a draft reply.
- One check means sent, two grey checks mean delivered, and two blue checks mean read. Read receipts are bounded by the last visible message. Hidden tabs do not mark incoming messages as read.
- When both participants view the same conversation, the header shows **In this chat**. A chat change, hidden tab, disconnect or expired viewing heartbeat clears the indicator.
- The database keeps messages until unsent. Replies reference the original ID. Edits update the existing message and its nullable `edited_at` field.
- Registered accounts stay signed in per browser. Visiting the app renews a 365-day device cookie. Sign out on shared devices. Clearing site data, using private browsing, or letting a session expire can require signing in again. The app keeps the access token in memory and stores only a hash of the device credential in PostgreSQL. Guests stay tab-local.

## Local setup

1. Provision a PostgreSQL database and set DB_URL (JDBC), DB_USERNAME, DB_PASSWORD, JWT_SECRET (a random Base64 key with at least 64 decoded bytes) and FRONTEND_ORIGIN (http://127.0.0.1:4173). Keep secrets out of Git.
2. Run `mvn spring-boot:run` with JDK 21 or build the root Dockerfile. The default port is 8080.
3. Run `npx serve -s public -l 4173` for the web files with SPA routing, then visit http://127.0.0.1:4173.
4. Set the production API origin in public/chat.js and the same-origin /auth/session rewrite in vercel.json for a new deployment. Use HTTPS in production. The frontend is deployed on Vercel and the server on Railway. Do not include credentials in the frontend.

Run `mvn test` to check reply scoping and multi-session presence. To verify the UI, open two separate browser profiles, exchange a message, and check the receipt before and after entering the chat. Reopen the browser to verify the session and the quoted message.

The Google OAuth integration is optional and disabled on the demo. Basic health is exposed at /actuator/health.
