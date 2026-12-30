# Connect Chat on Cloudflare

This directory contains the Cloudflare chat backend and a separate frontend release build. The default configuration is for an isolated preview with no public route. Use synthetic accounts and keys for tests. Keep preview and production storage and secrets separate.

## Release build

Run `npm run release:build` in this directory with `CHAT_API_ORIGIN` set to the verified HTTPS origin for the production Connect Chat Worker. The generated `.release/` directory contains only the static client and Vercel configuration. Deploy that directory as the project root. Check its ten source files against the deployment manifest. The build changes the REST destination, first-party session rewrite, WebSocket username hint and client cache version together.

The original repository root still targets the previous backend. Deploying it directly would revert routing. Keep the old chat deployment stopped while the Cloudflare database accepts writes. Leave unrelated resources in the shared project unchanged.

## Run locally

Use Node 24.11+ and Python 3.11+. From this directory run the following commands.

```sh
npm ci --ignore-scripts
npm run check
npm test -- --run
(cd .. && node --test tests/*.test.cjs)
python3 -m unittest discover -s migration
npm run dev
```

Open [the local chat](http://127.0.0.1:4173/chat). The launcher builds a separate static frontend, creates disposable local secrets on first use, applies only local migrations and starts the Worker emulator on port 8080. Keep generated keys, local state, snapshots and migration output outside source control. Do not use production credentials for these tests.

## Architecture

| Component | Implementation                                                                                                                                                                                                                                                                                                    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel    | The existing public directory remains unchanged. The build script copies approved assets into an ignored preview directory and retargets both the API and the first-party session rewrite. Git deployments from this branch are disabled.                                                                         |
| Worker    | REST handlers, exact-origin CORS, short-lived JWTs, hashed refresh credentials, private media access, last-seen privacy and registration limits. The preview uses its own secrets.                                                                                                                                |
| Inbox     | One SQLite Durable Object per username. Hibernatable sockets support the STOMP 1.2 frames used by the web app, including receipts, typing, viewing, edits, foreground bells and a push fallback. The routing hint in the WebSocket URL must match the authenticated subject. Never put a bearer token in the URL. |
| Passwords | Isolated BCrypt verification and encoding in a Durable Object. The deployed runtime still needs load and CPU testing.                                                                                                                                                                                             |
| D1        | Chat users, refresh sessions, push devices, message history, conversation projections, attachment metadata and a cleanup queue. The API derives unread counts from messages.                                                                                                                                      |
| R2        | Private Standard objects under `media/<uuid>`. A chat participant must authenticate to read a file. The client sends large files in authenticated R2 multipart requests. The stored file count stays at 20 per sender. Interrupted uploads are eligible for cleanup on later media operations.                    |

Set `CHAT_D1_ID` only for the verified preview database. Use an exact dedicated HTTPS origin for `CHAT_FRONTEND_ORIGIN`. The Worker expects secrets named `JWT_SECRET`, `BELL_VAPID_PUBLIC` and `BELL_VAPID_PRIVATE`. Do not reuse preview keys for production. To build a separate frontend preview, set `CHAT_API_ORIGIN` to the dedicated preview Worker origin and run `npm run preview:build`. The generated directory is `.preview/`. A private deployment with no route is deliberately unreachable from a browser.

## Fast send and history

Apply `0006_thread_sync.sql` before the Worker upgrade. The browser waits for the socket capability announcement before using the ordered send stream. A committed echo confirms each request. A dropped socket or missing confirmation falls back to HTTP using the same client UUID. The legacy history route remains available.

The first sync loads 60 messages. Scrolling back fetches older pages of 160. Search and shared media can request the rest. A per-thread cursor tracks inserts, updates, reads and attachment expiry without copying message bodies. Unsend invalidates older cursors. The browser keeps the most recent active window in encrypted session storage. Its key comes from an authenticated session and stays in memory. Restores verify changes with the server before showing cached text. Guests skip disk caching.

## Live presence and attachment retention

The web client sends a visibility update when the active conversation or foreground state changes. A four-second heartbeat restores subscriptions after hibernation. Only sockets currently viewing that peer receive status updates. A visible second tab keeps the account online. The HTTP fallback still checks last-seen privacy.

Apply `migrations/0005_media_retention.sql` before deploying the Worker. Configure the scheduled handler for `*/5 * * * *` on the same Worker. It operates only on Connect Chat attachment records and their private objects. Each new attachment expires after 168 hours. Existing linked files use the original send time. Standalone files without a historical timestamp get seven days from migration. Downloads check expiry even between sweeps.

Each run replaces up to twelve expired attachment references with “Attachment expired” and keeps text, message ids, receipts and replies. The existing deletion queue retries failed object removals on later runs. A backlog may take multiple runs. This process cannot erase copies already downloaded to devices.

## Data rehearsal

Use `migration/read-chat.sql` only for a controlled, authorized export. It requires a verified PostgreSQL schema, a read-only role and confirmation that every row in the six listed relations belongs to Connect Chat. Stop if any table serves more than one application. The exporter runs a repeatable read with explicit columns. Its output contains sensitive records. Avoid terminal output, logs, public storage, repository artifacts and insecure temporary files.

`migration/rehearse.py` consumes that JSON Lines stream on standard input. It never connects to a service or uploads data. It checks the manifest, numeric IDs, login formats, message retries, pair membership, unread counts, attachment lengths and SHA-256 digests, and device-session relationships against an in-memory SQLite database. It keeps no file bytes after each check. The original Java summary timestamp may differ from the message timestamp. Review all reported offsets. Duplicate summaries, unsupported providers and data mismatches block approval.

For small snapshots, `migration/prepare.py` validates the entire export before preparing the rows and media in memory. It preserves the source conversation IDs and separate summary timestamps. Upload each private object and verify its digest before writing metadata. Apply conversation rows before messages so the insert trigger can reuse the original IDs. Compare every typed field, table count and media digest after the last source write. The local tools have no deployment credentials or automatic cloud writes.

## Readiness and rollback

1. Obtain a restorable, encrypted chat-only backup and independently reconcile source counts, original IDs, timestamps, reply chains, unread counts, credentials and byte hashes. Preserve summary IDs and metadata in the archive. Check the existing session and push key formats in a private environment.
2. Rehearse an idempotent transfer to a separate target. Upload and read back each object, verify its digest, then link its metadata. Confirm the target contains no missing or extra objects. No production tokens or user data belong in the preview.
3. Verify the Vercel session cookie, cross-origin API, WebSocket routing and connection recovery on both iOS and Android. Test real background push, multiple tabs, quota errors, edits, offline delivery and logout. Resolve any legacy Google login, SockJS or other external client dependency before moving traffic. The current client uses native WebSockets.
4. Measure Worker CPU, requests, Durable Object duration, D1 read/write counts and media operations with realistic load. Test near the largest existing history and paginate before cutover if required.
5. After explicit approval, briefly pause chat writes, transfer the final delta, repeat reconciliation, then switch the frontend API and session rewrite together. Keep the old deployment and source data intact. If rollback is needed after new writes, pause writes and reconcile the reverse delta before restoring the old routes.

## Cost checks

The active tab polls every eight seconds. Two continuously visible tabs generate about 21,600 presence requests per day before preflights, reconnects, messages and other activity. Background tabs skip polling. D1 writes also count index updates. A retry or a missed WebSocket can generate extra requests. Measure usage before promising a zero bill.

| Free allowance          | Current reference                                                                                                                                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker requests and CPU | [100,000 requests per day, 10 ms CPU per invocation](https://developers.cloudflare.com/workers/platform/pricing/)                                                                                                 |
| SQLite Durable Objects  | [100,000 requests and 13,000 GB-s per day](https://developers.cloudflare.com/durable-objects/platform/pricing/)                                                                                                   |
| D1                      | [5 million rows read and 100,000 rows written per day](https://developers.cloudflare.com/d1/platform/pricing/), [500 MB per database and 5 GB per account](https://developers.cloudflare.com/d1/platform/limits/) |
| R2 Standard             | [10 GB-month, 1 million Class A and 10 million Class B operations per month](https://developers.cloudflare.com/r2/pricing/). Usage above the allowance can incur charges.                                         |

Check account usage and current plan terms before deployment. A free quota can be exhausted even when the number of chat users is small.
