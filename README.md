# ConnectChat

[Launch ConnectChat](https://connectchat-jaswanth.vercel.app) · [Source and adaptation](NOTICE.md)

Jaswanth Ravilla's deployment of the Spring Boot chat project. The dashboard follows the original HTML client. The standalone landing page and sign-in screens use a new implementation based on the public site. Java 21, PostgreSQL, Spring Security, STOMP and a responsive browser client.

## Try it

Open **Start Chatting Now** in two separate tabs. Continue as a guest in each. Search the second tab's username from **New chat** in the first. Sign up with a username and password for access across devices. Guest credentials only work for the current tab. As with registered accounts, guest usernames and messages persist on the server. This portfolio demo is not for sensitive material.

The interactive landing-page preview is local. The dashboard uses the API, saves messages and subscribes to private queues. If WebSocket connectivity is unavailable it switches to HTTP with periodic sync. Media uploads support common images, audio clips, text and PDF up to 900 KB each, with a 20-file cap per account.

## Local setup

1. Provision a PostgreSQL database and set DB_URL (JDBC), DB_USERNAME, DB_PASSWORD, JWT_SECRET (a random Base64 key with at least 64 decoded bytes) and FRONTEND_ORIGIN (http://127.0.0.1:4173). Keep secrets out of Git.
2. Run `mvn spring-boot:run` with JDK 21 or build the root Dockerfile. The default port is 8080.
3. Run `npx serve -s public -l 4173` for the web files with SPA routing, then visit http://127.0.0.1:4173.
4. Set the production API origin in public/chat.js for a new deployment. The frontend is deployed on Vercel and the server on Railway. Do not include credentials in the frontend.

The Google OAuth integration is optional and disabled on the demo. Basic health is exposed at /actuator/health.
