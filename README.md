# ConnectChat

[Launch ConnectChat](https://connectchat-jaswanth.vercel.app) · [Source and adaptation](NOTICE.md)

Jaswanth Ravilla's deployment of the Spring Boot chat project. Connect uses Java 21, PostgreSQL, Spring Security, STOMP and a responsive browser client.

## Try it

Open **Start Chatting Now** in two separate tabs. Continue as a guest in each. Tap the search icon in **Chats** and find the other tab's username. Sign up with a username and password for access across devices. Guest credentials only work for the current tab. As with registered accounts, guest usernames and messages persist on the server. This portfolio demo is not for sensitive material.

The interactive landing-page preview is local. The dashboard sends text messages through an acknowledged HTTP request and subscribes to private queues for real-time updates. An unconfirmed send retains the draft and its retry key; repeating the same request does not create another message. If WebSocket connectivity is unavailable, periodic sync recovers state. Media uploads support common images, audio clips, text and PDF up to 900 KB each, with a 20-file cap per account. The current client stores each attachment and its message in one transaction.

## Conversations

- **Chats** shows recent conversations. Use the filter for unread chats. **Me** contains display-name editing, appearance, bell sounds and sign-out controls. Display names are separate from immutable login usernames. **Me → Security → Change password** is available for registered password-based accounts. It verifies the current password, requires a valid new password and confirmation, and stores only its BCrypt hash. Currently signed-in devices stay signed in; the new password is required at the next login.
- In the message composer, Enter inserts a new line; use the Send button to send.
- Drag left in a conversation to see message times. Release to hide them. Browser Back from a chat, profile or search returns to Chats; Back at Chats can leave the app normally.
- Hold a message, right-click it or press Enter on a focused bubble to open its menu. The author can edit text or unsend a message for both participants for five minutes after sending. The server enforces the cutoff. An edit never extends it.
- **Me → Bell sounds** is enabled by default for the custom uploaded sound while the chat is visible; turn it off if preferred. In a signed-in browser, background bells are offered by default; explicitly allow browser notifications (or decline) to enable them. Enable **Me → Background bell** and allow notifications to receive a normal device notification when the tab is closed or the screen is locked. On iPhone/iPad, first add ConnectChat to the Home Screen. The device must be online and notifications cannot be silenced by system settings. Only the most recently opted-in background device per account receives the push; the server suppresses duplicate pushes when a foreground socket confirms playback. Trusted chat partners can ring after you have messaged them, with a three-second cooldown and a short push expiry.
- Drag a message right to reply, or use the reply button on hover or keyboard focus. Tap the quoted excerpt to jump back. Press Escape to dismiss a draft reply.
- One check means sent, two grey checks mean delivered, and two blue checks mean read. Read receipts are bounded by the last visible message. Hidden tabs do not mark incoming messages as read.
- The chat header shows Online, In this chat, or Offline with a last-seen time (when available). A foreground heartbeat updates activity; a background tab may take roughly 30 seconds to appear offline. Last seen is shared only with people the account has messaged and can be hidden in **Me → Privacy**. Online and in-chat indicators are unaffected by the privacy choice.
- When both participants view the same conversation, the header shows **In this chat**. A chat change, hidden tab, disconnect or expired viewing heartbeat clears the indicator.
- The database keeps messages until unsent. Replies reference the original ID. Edits update the existing message and its nullable `edited_at` field.
- Registered accounts stay signed in per browser. Visiting the app renews a 365-day device cookie. Sign out on shared devices. Clearing site data, using private browsing, or letting a session expire can require signing in again. The app keeps the access token in memory and stores only a hash of the device credential in PostgreSQL. Guests stay tab-local. New WebSocket sessions are rechecked against access-token expiry and the device session; an expired or revoked session is disconnected.

## Local setup

1. Provision a PostgreSQL database and set DB_URL (JDBC), DB_USERNAME, DB_PASSWORD, JWT_SECRET (a random Base64 key with at least 64 decoded bytes) and FRONTEND_ORIGIN (http://127.0.0.1:4173). Keep secrets out of Git.
2. Run `mvn spring-boot:run` with JDK 21 or build the root Dockerfile. The default port is 8080.
3. Run `npx serve -s public -l 4173` for the web files with SPA routing, then visit http://127.0.0.1:4173.
4. Set the production API origin in public/chat.js and the same-origin /auth/session rewrite in vercel.json for a new deployment. Use HTTPS in production. The frontend is deployed on Vercel and the server on Railway. Do not include credentials in the frontend.
5. To enable background bells, configure a persistent P-256 Web Push/VAPID key pair as `BELL_VAPID_PUBLIC` (uncompressed public point, base64url) and `BELL_VAPID_PRIVATE` (32-byte scalar, base64url) in the backend environment. Keep the private key secret. Optionally set `BELL_VAPID_SUBJECT` to a valid HTTPS contact URL. Do not rotate these keys without re-enrolling devices. With no keys configured, foreground bells still work.

Run `./mvnw test` with JDK 21 to check message interactions, bell delivery, device expiry, first-message concurrency, retries and transactional media sends. Run `node --test tests/*.test.cjs` for the browser send regressions. To verify the UI, open two separate browser profiles, exchange a message, and check the receipt before and after entering the chat. Reopen the browser to verify the session and the quoted message.

The Google OAuth integration is optional and disabled on the demo. Basic health is exposed at /actuator/health.
