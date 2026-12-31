import { expireMedia, expireUploads } from "../src/chat.ts";
import { push } from "../src/bell.ts";
import { base64url } from "jose";
import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, reset, createScheduledController } from "cloudflare:test";
import worker from "../src/index.ts";
import type { D1Migration } from "cloudflare:test";
import { vi, expect, it, beforeEach } from "vite-plus/test";
import { allowed } from "../src/bell.ts";

declare global {
	namespace Cloudflare {
		interface Env {
			MIGRATIONS: Array<D1Migration>;
		}
	}
}
const origin = "http://127.0.0.1:4173",
	pw = "LocalTest!93";
type Login = { accessToken: string; refreshToken: string; me: string };
type Msg = {
	id: number;
	sender: string;
	receiver: string;
	content: string;
	replyToId: number;
	status: string;
};
beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, env.MIGRATIONS);
});
function isForm(v: unknown): v is FormData {
	return Object.prototype.toString.call(v) === "[object FormData]";
}
function api(path: string, method = "GET", data?: unknown, token = "", cookie = "", site = origin) {
	const headers = new Headers({ Origin: site, "X-ConnectChat": "web" });
	if (token) {
		headers.set("Authorization", "Bearer " + token);
	}
	if (cookie) {
		headers.set("Cookie", cookie);
	}
	const form = isForm(data) ? data : undefined;
	if (!form) {
		headers.set("Content-Type", "application/json");
	}
	return exports.default.fetch("https://chat.example" + path, {
		method,
		headers,
		body: form ?? JSON.stringify(data),
	});
}
async function signIn(username: string, web = true) {
	const payload = { username, password: pw };
	const response = await api("/auth/register", "POST", payload);
	expect(response.status).toBe(201);
	const res = await api(web ? "/auth/session/login" : "/auth/login", "POST", payload);
	expect(res.status).toBe(200);
	const row = await res.json<Login>();
	return {
		token: row.accessToken,
		refresh: row.refreshToken,
		cookie: res.headers.get("Set-Cookie")?.split(";")[0] ?? "",
	};
}
it("issues and revokes first-party sessions, rejects a different origin", async () => {
	const a = await signIn("Alpha");
	expect(a.cookie).toMatch(/^cc-device=[a-f0-9]{64}$/);
	expect(
		(await api("/users/me", "GET", undefined, a.token, "", "https://other.example")).status,
	).toBe(403);
	const restored = await api("/auth/session/restore", "POST", {}, "", a.cookie);
	expect(restored.status).toBe(200);
	expect(restored.headers.get("Set-Cookie")).toContain("HttpOnly; SameSite=Strict");
	expect((await restored.json<Login>()).me).toBe("Alpha");
	expect((await api("/auth/session/logout", "POST", {}, "", a.cookie)).status).toBe(204);
	expect((await api("/users/me", "GET", undefined, a.token)).status).toBe(401);
});
it("rotates tab-local refresh credentials once", async () => {
	const a = await signIn("Guest_123456789a", false);
	const refresh = () => api("/auth/refresh", "POST", { refreshToken: a.refresh });
	expect((await refresh()).status).toBe(200);
	expect((await refresh()).status).toBe(401);
	expect((await api("/users/me", "GET", undefined, a.token)).status).toBe(401);
});
it("persists one message on retry and preserves a reply after unsend", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo");
	const send = () =>
		api(
			"/messages",
			"POST",
			{ receiver: "Bravo", content: "Hey\nfriend", clientMessageId: key },
			a.token,
		);
	const key = crypto.randomUUID();
	const [one, two] = await Promise.all([send(), send()]);
	expect(one.status).toBe(200);
	const msg = await one.json<Msg>();
	expect((await two.json<Msg>()).id).toBe(msg.id);
	const c = await api("/conversations", "GET", undefined, b.token);
	expect(await c.json()).toMatchObject([{ otherUser: "Alpha", unreadCount: 1 }]);
	const response = await api(
		"/messages",
		"POST",
		{ receiver: "Alpha", content: "reply", replyToId: msg.id },
		b.token,
	);
	expect((await response.json<Msg>()).replyToId).toBe(msg.id);
	expect((await api("/messages/" + msg.id, "DELETE", undefined, b.token)).status).toBe(404);
	expect((await api("/messages/" + msg.id, "PUT", { content: "edited" }, a.token)).status).toBe(
		200,
	);
	expect((await api("/messages/" + msg.id, "DELETE", undefined, a.token)).status).toBe(200);
	const history = await api("/messages/history?receiver=Bravo", "GET", undefined, a.token);
	expect(await history.json()).toMatchObject([{ replyToId: msg.id, content: "reply" }]);
});
it("accepts a private file and removes its object after unsend", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo"),
		c = await signIn("Charlie");
	const form = new FormData();
	form.append("file", new File(["private"], "memo.txt", { type: "text/plain" }));
	form.append("receiver", "Bravo");
	const uploaded = await api("/media/send", "POST", form, a.token);
	expect(uploaded.status).toBe(200);
	const m = await uploaded.json<Msg>();
	const url = "/media/" + m.content.split(":")[1];
	expect((await api(url, "GET", undefined, c.token)).status).toBe(404);
	expect(await (await api(url, "GET", undefined, b.token)).text()).toBe("private");
	expect((await api("/messages/" + m.id, "DELETE", undefined, a.token)).status).toBe(200);
	expect((await env.MEDIA.list()).objects.length).toBe(0);
});
it("only accepts supported HTTPS push providers", () => {
	expect(allowed("https://fcm.googleapis.com/fcm/send/demo")).toBe(true);
	expect(allowed("https://fcm.googleapis.com.example.org/fcm/send/demo")).toBe(false);
	expect(allowed("https://other@web.push.apple.com/x")).toBe(false);
	expect(allowed("http://web.push.apple.com/x")).toBe(false);
});

const queues = ["messages", "read-receipts", "typing", "viewing", "bell", "message-changes"];
async function openSocket(name: string) {
	const res = await exports.default.fetch(
		"https://chat.example/ws-native?as=" + encodeURIComponent(name),
		{
			headers: {
				Upgrade: "websocket",
				Origin: origin,
				"Sec-WebSocket-Protocol": "v12.stomp",
			},
		},
	);
	expect(res.status).toBe(101);
	const ws = res.webSocket;
	if (!ws) {
		throw new Error("Expected socket");
	}
	ws.accept();
	return ws;
}
function waitMessage(ws: WebSocket, match: string) {
	return new Promise<string>((resolve, reject) => {
		const end = setTimeout(() => {
			ws.removeEventListener("message", listen);
			reject(new Error("Timed out waiting for " + match));
		}, 2200);
		function listen(e: MessageEvent) {
			if (typeof e.data !== "string" || !e.data.includes(match)) {
				return;
			}
			clearTimeout(end);
			ws.removeEventListener("message", listen);
			resolve(e.data);
		}
		ws.addEventListener("message", listen);
	});
}
function waitClose(ws: WebSocket) {
	return new Promise<number>((resolve) => {
		ws.addEventListener("close", (e) => resolve(e.code), { once: true });
	});
}
function emit(ws: WebSocket, command: string, body: unknown) {
	ws.send(
		"SEND\ndestination:/app/" +
			command +
			"\ncontent-type:application/json\n\n" +
			JSON.stringify(body) +
			"\0",
	);
}
async function subscribe(name: string, token: string) {
	const ws = await openSocket(name);
	const connected = waitMessage(ws, "CONNECTED\n");
	ws.send("CONNECT\nAuthorization:Bearer " + token + "\n\n\0");
	await connected;
	queues.forEach((t, i) =>
		ws.send("SUBSCRIBE\nid:sub-" + i + "\ndestination:/user/queue/" + t + "\nack:auto\n\n\0"),
	);
	await expect.poll(() => exports.Inbox.getByName(name).connected()).toBe(true);
	return ws;
}
it("binds a socket to the signed user and closes the right session at logout", async () => {
	const a = await signIn("Alpha");
	const wrong = await openSocket("Bravo");
	const closed = waitClose(wrong);
	wrong.send("CONNECT\nAuthorization:Bearer " + a.token + "\n\n\0");
	expect(await closed).toBe(1008);
	const ws = await subscribe("Alpha", a.token);
	const revoked = waitClose(ws);
	expect((await api("/auth/session/logout", "POST", {}, "", a.cookie)).status).toBe(204);
	expect(await revoked).toBe(1008);
	expect(await exports.Inbox.getByName("Alpha").connected()).toBe(false);
});
it("delivers offline messages, receipts, typing, viewing, foreground bell and edits across two sockets", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo");
	const alice = await subscribe("Alpha", a.token);
	const initial = await api("/messages", "POST", { receiver: "Bravo", content: "hi" }, a.token);
	const m = await initial.json<Msg>();
	expect(m.status).toBe("SENT");
	const bob = await subscribe("Bravo", b.token);
	try {
		const delivered = waitMessage(alice, "subscription:sub-1");
		emit(bob, "inbox", {});
		expect(await delivered).toContain('"status":"DELIVERED"');
		const seen = waitMessage(alice, "subscription:sub-1");
		emit(bob, "read-messages", { sender: "Alpha", throughId: m.id });
		expect(await seen).toContain('"status":"READ"');
		const typing = waitMessage(bob, "subscription:sub-2");
		emit(alice, "bell-ready", { enabled: true });
		emit(alice, "typing", { receiver: "Bravo" });
		expect(await typing).toContain('"sender":"Alpha"');
		emit(alice, "viewing", { receiver: "Bravo" });
		await expect.poll(() => exports.Inbox.getByName("Alpha").isViewing("Bravo")).toBe(true);
		const here = waitMessage(alice, '"active":true');
		emit(bob, "viewing", { receiver: "Alpha" });
		expect(await here).toContain("subscription:sub-3");
		const bell = waitMessage(alice, "subscription:sub-4");
		emit(bob, "bell", { receiver: "Alpha" });
		expect(await bell).toContain('"sound":"ting"');
		const message = waitMessage(bob, "subscription:sub-0");
		emit(alice, "private-message", { receiver: "Bravo", content: "online" });
		expect(await message).toContain('"status":"DELIVERED"');
		const updated = waitMessage(bob, "subscription:sub-5");
		expect((await api("/messages/" + m.id, "PUT", { content: "fixed" }, a.token)).status).toBe(200);
		expect(await updated).toContain('"content":"fixed"');
	} finally {
		alice.close();
		bob.close();
	}
});
it("keeps last seen private and rejects cross-chat replies and edits beyond five minutes", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo"),
		c = await signIn("Charlie");
	const response = await api("/messages", "POST", { receiver: "Bravo", content: "hello" }, a.token);
	const m = await response.json<Msg>();
	const presence = async (token: string) =>
		(await api("/users/me/presence", "POST", { peer: "Alpha" }, token)).json();
	const stamp = new Date(Date.now() - 360_000).toISOString();
	await env.DB.prepare("UPDATE users SET last_seen=? WHERE username='Alpha'").bind(stamp).run();
	expect(await presence(b.token)).toMatchObject({ peer: { lastSeen: stamp } });
	expect(await presence(c.token)).toMatchObject({ peer: { lastSeen: null } });
	await api("/users/me/privacy", "PUT", { showLastSeen: false }, a.token);
	expect(await presence(b.token)).toMatchObject({ peer: { lastSeen: null } });
	expect(
		(await api("/messages", "POST", { receiver: "Bravo", content: "x", replyToId: m.id }, c.token))
			.status,
	).toBe(404);
	await env.DB.prepare("UPDATE message SET timestamp=? WHERE id=?").bind(stamp, m.id).run();
	expect((await api("/messages/" + m.id, "PUT", { content: "changed" }, a.token)).status).toBe(410);
	expect((await api("/messages/" + m.id, "DELETE", undefined, a.token)).status).toBe(410);
});

it("keeps the device session when a registered user changes password and profile", async () => {
	const a = await signIn("Alpha");
	const newPassword = "NewPassword3!";
	const profile = await api("/users/me", "PUT", { displayName: "A name" }, a.token);
	expect(await profile.json()).toMatchObject({ displayName: "A name" });
	const change = await api(
		"/users/me/password",
		"PUT",
		{ currentPassword: pw, newPassword },
		a.token,
	);
	expect(change.status).toBe(204);
	expect((await api("/auth/session/restore", "POST", {}, "", a.cookie)).status).toBe(200);
	expect(
		(await api("/auth/session/login", "POST", { username: "Alpha", password: pw })).status,
	).toBe(401);
	expect(
		(await api("/auth/session/login", "POST", { username: "Alpha", password: newPassword })).status,
	).toBe(200);
});
it("exchanges a legacy session once and refuses a replay", async () => {
	const a = await signIn("Alpha", false);
	const upgrade = () => api("/auth/session/upgrade", "POST", { refreshToken: a.refresh });
	const web = await upgrade();
	expect(web.status).toBe(200);
	expect(web.headers.get("Set-Cookie")).toContain("cc-device=");
	expect((await upgrade()).status).toBe(401);
	expect((await api("/users/me", "GET", undefined, a.token)).status).toBe(401);
});
it("accepts files larger than 900 KB and limits the count to 20 per sender", async () => {
	const a = await signIn("Alpha");
	await signIn("Bravo");
	function put(size: number) {
		const data = new FormData();
		data.append("file", new File([new Uint8Array(size)], "test.png", { type: "image/png" }));
		data.append("receiver", "Bravo");
		return api("/media/send", "POST", data, a.token);
	}
	expect((await put(1_250_000)).status).toBe(200);
	for (let i = 1; i < 20; i++) {
		expect((await put(5)).status).toBe(200);
	}
	expect((await put(5)).status).toBe(429);
	expect((await env.MEDIA.list()).objects.length).toBe(20);
});
it("accepts a supported device subscription and removes it on logout without sending a push", async () => {
	const a = await signIn("Alpha");
	const info = await api("/bell/push", "GET", undefined, a.token);
	const { publicKey } = await info.json<{ publicKey: string }>();
	const register = await api(
		"/bell/push",
		"POST",
		{
			endpoint: "https://fcm.googleapis.com/fcm/send/synthetic",
			keys: { p256dh: publicKey, auth: "AAAAAAAAAAAAAAAAAAAAAA" },
		},
		a.token,
	);
	expect(register.status).toBe(204);
	expect(await (await api("/bell/push", "GET", undefined, a.token)).json()).toMatchObject({
		enabled: true,
	});
	await api("/auth/session/logout", "POST", {}, "", a.cookie);
	expect(await env.DB.prepare("SELECT count(*) n FROM bell_subscription").first("n")).toBe(0);
});
for (const [platform, url] of [
	["android", "https://fcm.googleapis.com/fcm/send/synthetic"],
	["apple", "https://web.push.apple.com/synthetic"],
]) {
	it(
		"prepares encrypted offline bell for " + platform + " and cleans expired devices",
		async () => {
			await signIn("Alpha");
			const b = await signIn("Bravo");
			const key = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
				"deriveBits",
			]);
			if (!("publicKey" in key)) {
				throw new Error("Missing test key pair");
			}
			const raw = await crypto.subtle.exportKey("raw", key.publicKey);
			if (!("byteLength" in raw)) {
				throw new Error("Expected raw public key bytes");
			}
			const p256dh = base64url.encode(new Uint8Array(raw));
			const data = {
				endpoint: url,
				keys: { p256dh, auth: base64url.encode(crypto.getRandomValues(new Uint8Array(16))) },
			};
			expect((await api("/bell/push", "POST", data, b.token)).status).toBe(204);
			expect(
				(await api("/messages", "POST", { receiver: "Alpha", content: "sample" }, b.token)).status,
			).toBe(200);
			const sent: Array<{
				url: string;
				method: string;
				headers: Headers;
				size: number;
				redirect: string;
			}> = [];
			const mock = async (input: Request | URL | string, init?: RequestInit) => {
				const req = new Request(input, init);
				const size = (await req.arrayBuffer()).byteLength;
				sent.push({
					url: req.url,
					method: req.method,
					headers: new Headers(req.headers),
					size,
					redirect: req.redirect,
				});
				return new Response(null, { status: sent.length === 1 ? 201 : 410 });
			};
			vi.stubGlobal("fetch", mock);
			try {
				await exports.Inbox.getByName("Bravo").ring("Alpha", "Bravo");
				await expect.poll(() => sent.length, { timeout: 2300 }).toBe(1);
				const r = sent[0];
				expect(r.url).toBe(url);
				expect(r.method).toBe("POST");
				expect(r.headers.get("Authorization")).toMatch(/^vapid /i);
				expect(r.headers.get("Content-Encoding")).toBe("aes128gcm");
				expect(r.headers.get("TTL")).toBe("15");
				expect(r.size).toBeGreaterThan(86);
				expect(r.redirect).toBe("manual");
				await push(env, "Bravo");
				expect(sent.length).toBe(2);
				expect(await env.DB.prepare("SELECT count(*) n FROM bell_subscription").first("n")).toBe(0);
			} finally {
				vi.unstubAllGlobals();
			}
		},
	);
}

const part = (path: string, n: number, token: string, bytes: Uint8Array) =>
	exports.default.fetch("https://chat.example" + path + "/" + n, {
		method: "PUT",
		headers: {
			Origin: origin,
			Authorization: "Bearer " + token,
			"Content-Length": String(bytes.length),
			"Content-Type": "application/octet-stream",
		},
		body: bytes,
	});
const start = async (token: string, size: number, replyToId: number | null = null) => {
	const response = await api(
		"/media/uploads",
		"POST",
		{ receiver: "Bravo", filename: "big.bin.txt", mediaType: "text/plain", size, replyToId },
		token,
	);
	expect(response.status).toBe(200);
	const { id, partSize } = await response.json<{ id: string; partSize: number }>();
	return { path: "/media/uploads/" + id, url: "/media/" + id, partSize };
};
it("streams an attachment across the Worker request boundary, protects it and retries safely", async () => {
	const a = (await signIn("Alpha")).token,
		b = (await signIn("Bravo")).token,
		c = (await signIn("Charlie")).token;
	const original = await (
		await api("/messages", "POST", { receiver: "Bravo", content: "first" }, a)
	).json<Msg>();
	const size = 101 * 1024 * 1024 + 123;
	const { path, url, partSize } = await start(a, size, original.id);
	expect((await api(path + "/complete", "POST", {}, a)).status).toBe(409);
	expect((await api(url, "GET", undefined, b)).status).toBe(404);
	expect((await part(path, 1, b, new Uint8Array(5))).status).toBe(404);
	expect((await part(path, 1, a, new Uint8Array(5))).status).toBe(400);
	const digest = new crypto.DigestStream("SHA-256"),
		writer = digest.getWriter();
	for (let offset = 0, n = 1; offset < size; offset += partSize, n++) {
		const piece = new Uint8Array(Math.min(size - offset, partSize)).fill(n);
		await writer.write(piece);
		expect((await part(path, n, a, piece)).status).toBe(204);
		if (n === 1) {
			expect((await part(path, n, a, piece)).status).toBe(204);
		}
	}
	await writer.close();
	expect((await api(path + "/complete", "POST", {}, c)).status).toBe(404);
	const finish = await api(path + "/complete", "POST", {}, a);
	expect(finish.status).toBe(200);
	const saved = await finish.json<Msg>();
	expect(saved.replyToId).toBe(original.id);
	expect((await (await api(path + "/complete", "POST", {}, a)).json<Msg>()).id).toBe(saved.id);
	expect((await api(url, "GET", undefined, c)).status).toBe(404);
	const file = await api(url, "GET", undefined, b);
	expect(file.status).toBe(200);
	const actual = new crypto.DigestStream("SHA-256");
	await file.body?.pipeTo(actual);
	expect(new Uint8Array(await actual.digest)).toEqual(new Uint8Array(await digest.digest));
	expect(await env.DB.prepare("SELECT count(*) AS n FROM media_upload_part").first("n")).toBe(0);
	expect(await env.DB.prepare("SELECT byte_length AS n FROM chat_attachment").first("n")).toBe(
		size,
	);
	expect((await api("/messages/" + saved.id, "DELETE", undefined, a)).status).toBe(200);
	expect((await env.MEDIA.list()).objects).toHaveLength(0);
}, 45_000);
it("supports a single final part, rejects the wrong sender and cancels without publishing", async () => {
	const a = (await signIn("Alpha")).token,
		b = (await signIn("Bravo")).token;
	const size = 5 * 1024 * 1024;
	const { path, url } = await start(a, size);
	expect((await part(path, 1, a, new Uint8Array(size))).status).toBe(204);
	expect((await api(path, "DELETE", undefined, b)).status).toBe(404);
	expect((await api(path, "DELETE", undefined, a)).status).toBe(204);
	expect((await api(path + "/complete", "POST", {}, a)).status).toBe(404);
	expect((await api(url, "GET", undefined, b)).status).toBe(404);
	const next = await start(a, size);
	expect((await part(next.path, 1, a, new Uint8Array(size))).status).toBe(204);
	expect((await api(next.path + "/complete", "POST", {}, a)).status).toBe(200);
	expect(await env.DB.prepare("SELECT count(*) n FROM message").first("n")).toBe(1);
});

it("checks the current session on insert and replay and cannot broadcast a rejected send", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo");
	const key = crypto.randomUUID();
	const payload = { receiver: "Bravo", content: "committed", clientMessageId: key };
	expect((await api("/messages", "POST", { ...payload, receiver: "Ghost" }, a.token)).status).toBe(
		404,
	);
	expect((await api("/messages", "POST", payload, a.token)).status).toBe(200);
	expect((await api("/auth/session/logout", "POST", {}, "", a.cookie)).status).toBe(204);
	for (const clientMessageId of [key, crypto.randomUUID()]) {
		expect((await api("/messages", "POST", { ...payload, clientMessageId }, a.token)).status).toBe(
			401,
		);
	}
	expect(
		await (await api("/messages/history?receiver=Alpha", "GET", undefined, b.token)).json(),
	).toMatchObject([{ content: "committed", status: "SENT" }]);
});

it("publishes committed text to an online receiver, keeps the original after retry and never downgrades a read", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo");
	const alice = await subscribe("Alpha", a.token),
		bob = await subscribe("Bravo", b.token);
	try {
		const key = crypto.randomUUID();
		const payload = { receiver: "Bravo", content: "live", clientMessageId: key };
		const got = waitMessage(bob, key),
			echo = waitMessage(alice, key),
			receipt = waitMessage(alice, '"status":"DELIVERED"');
		const saved = await (await api("/messages", "POST", payload, a.token)).json<Msg>();
		expect(saved.status).toBe("SENT");
		expect(await got).toContain('"id":' + saved.id);
		expect(await echo).toContain('"id":' + saved.id);
		expect(await receipt).toContain('"throughId":' + saved.id);
		const seen = waitMessage(alice, '"status":"READ"');
		emit(bob, "read-messages", { sender: "Alpha", throughId: saved.id });
		await seen;
		const replay = await (await api("/messages", "POST", payload, a.token)).json<Msg>();
		expect(replay).toMatchObject({ id: saved.id, status: "READ" });
		expect(
			await (await api("/messages/history?receiver=Alpha", "GET", undefined, b.token)).json(),
		).toMatchObject([{ id: saved.id, status: "READ" }]);
	} finally {
		alice.close();
		bob.close();
	}
});

it("expires only seven-day attachments, including standalone objects, preserving text, replies and newer files", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo");
	async function attach(path: string, name: string, type: string) {
		const form = new FormData();
		form.set("file", new File(["demo"], name, { type }));
		form.set("receiver", "Bravo");
		const res = await api(path, "POST", form, a.token);
		expect(res.status).toBe(200);
		return res.json<{ id: number | string; content: string }>();
	}
	const old = await attach("/media/send", "expired.jpg", "image/jpeg");
	const oldId = old.content.split(":")[1],
		key = "media/" + oldId;
	const extra = await attach("/media", "demo.pdf", "application/pdf");
	const fresh = await attach("/media/send", "fresh.txt", "text/plain");
	const freshId = fresh.content.split(":")[1];
	const r = await api(
		"/messages",
		"POST",
		{ receiver: "Alpha", content: "keep me", replyToId: old.id },
		b.token,
	);
	expect(r.status).toBe(200);
	await env.DB.prepare(
		"UPDATE message SET timestamp='2020-10-01T00:00:00Z' WHERE content='keep me'",
	).run();
	const deadline = await env.DB.prepare("SELECT expires_at FROM media_deadline WHERE file_id=?")
		.bind(oldId)
		.first<number>("expires_at");
	expect(Math.abs(Number(deadline) - Date.now() - 604_800_000)).toBeLessThan(30_000);
	await env.DB.prepare("UPDATE media_deadline SET expires_at=? WHERE file_id IN (?,?)")
		.bind(Date.now() - 1, oldId, extra.id)
		.run();
	expect((await api("/media/" + oldId, "GET", undefined, b.token)).status).toBe(404);
	expect(await env.MEDIA.head(key)).not.toBeNull();
	const bob = await subscribe("Bravo", b.token);
	try {
		const event = waitMessage(bob, '"expired":true');
		await expireMedia(env);
		expect(await event).toContain('"id":' + old.id);
		await expireMedia(env);
		expect(await env.MEDIA.head(key)).toBeNull();
		expect(await env.MEDIA.head("media/" + extra.id)).toBeNull();
		expect((await api("/media/" + freshId, "GET", undefined, b.token)).status).toBe(200);
		const hist = await (
			await api("/messages/history?receiver=Alpha", "GET", undefined, b.token)
		).json<Array<Msg>>();
		expect(hist.length).toBe(3);
		expect(hist.find((m) => m.id === old.id)?.content).toBe("Attachment expired");
		expect(hist.find((m) => m.content === "keep me")?.replyToId).toBe(old.id);
		expect(
			await env.DB.prepare(
				"SELECT (SELECT count(*) FROM media_gc) queued,(SELECT count(*) FROM media_deadline) deadlines,(SELECT count(*) FROM chat_attachment) files",
			).first(),
		).toMatchObject({ queued: 0, deadlines: 1, files: 1 });
	} finally {
		bob.close();
	}
});
it("retries a failed R2 expiry without exposing the object", async () => {
	const a = await signIn("Alpha");
	await signIn("Bravo");
	const form = new FormData();
	form.set("file", new File(["x"], "note.txt", { type: "text/plain" }));
	form.set("receiver", "Bravo");
	const saved = await (await api("/media/send", "POST", form, a.token)).json<Msg>();
	const fileId = saved.content.split(":")[1];
	await env.DB.prepare("UPDATE media_deadline SET expires_at=0").run();
	const fail = vi.spyOn(env.MEDIA, "delete").mockRejectedValueOnce(new Error("unavailable"));
	try {
		await expect(expireMedia(env)).rejects.toThrow("unavailable");
	} finally {
		fail.mockRestore();
	}
	expect((await api("/media/" + fileId, "GET", undefined, a.token)).status).toBe(404);
	expect(await env.DB.prepare("SELECT count(*) n FROM media_gc").first("n")).toBe(1);
	await expireMedia(env);
	expect(await env.MEDIA.head("media/" + fileId)).toBeNull();
});
it("pushes online, mutual viewing, leaving the chat, hidden, returning and closing to the open chat", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo");
	const alice = await subscribe("Alpha", a.token);
	const next = async (change: () => void, online: boolean, active: boolean) => {
		const status = waitMessage(alice, '"online":' + online + ',"active":' + active);
		change();
		expect(await status).toContain('"sender":"Bravo"');
	};
	try {
		await next(() => emit(alice, "viewing", { receiver: "Bravo", visible: true }), false, false);
		const bob = await subscribe("Bravo", b.token);
		try {
			await next(() => emit(bob, "viewing", { receiver: null, visible: true }), true, false);
			await next(() => emit(bob, "viewing", { receiver: "Alpha", visible: true }), true, true);
			await next(() => emit(bob, "viewing", { receiver: null, visible: true }), true, false);
			await next(() => emit(bob, "viewing", { receiver: null, visible: false }), false, false);
			expect(await exports.Inbox.getByName("Bravo").online()).toBe(false);
			await next(() => emit(bob, "viewing", { receiver: "Alpha", visible: true }), true, true);
			await next(() => bob.close(), false, false);
		} finally {
			bob.close();
		}
	} finally {
		alice.close();
	}
});
it("keeps a user online when a second tab is still visible", async () => {
	const a = await signIn("Alpha");
	const a1 = await subscribe("Alpha", a.token),
		a2 = await subscribe("Alpha", a.token);
	try {
		const inbox = exports.Inbox.getByName("Alpha");
		emit(a1, "viewing", { receiver: "Bravo", visible: true });
		await expect.poll(() => inbox.isViewing("Bravo")).toBe(true);
		emit(a1, "viewing", { receiver: null, visible: false });
		await expect.poll(() => inbox.isViewing("Bravo")).toBe(false);
		expect(await inbox.online()).toBe(true);
		a2.close();
		await expect.poll(() => inbox.online()).toBe(false);
	} finally {
		a1.close();
		a2.close();
	}
});

it("pages recent history and returns only the affected chat's changes across edits, receipts and removal", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo"),
		c = await signIn("Charlie");
	const sync = async (query: { cursor?: number; beforeId?: number } = {}, token = a.token) => {
		const r = await api("/messages/sync", "POST", { receiver: "Bravo", ...query }, token);
		expect(r.status).toBe(200);
		return r.json<{ cursor: number; messages: Array<Msg>; more: boolean; reset?: boolean }>();
	};
	await env.DB.prepare(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<212)
 INSERT INTO message(sender,receiver,content,timestamp,status)
 SELECT 'Alpha','Bravo','line'||n,?,'SENT' FROM nums`)
		.bind(new Date().toISOString())
		.run();
	const first = await sync();
	expect(first.messages).toHaveLength(60);
	expect(first.more).toBe(true);
	expect(first.messages[0].content).toBe("line153");
	const earlier = await sync({ beforeId: first.messages[0].id });
	expect(earlier.messages).toHaveLength(152);
	expect(earlier.more).toBe(false);
	const latest = first.messages.at(-1);
	if (!latest) {
		throw Error("latest");
	}
	expect((await sync({ cursor: first.cursor })).messages).toEqual([]);
	await api("/messages", "POST", { receiver: "Bravo", content: "private" }, c.token);
	expect((await sync({ cursor: first.cursor })).messages).toEqual([]);
	await api("/messages/" + latest.id, "PUT", { content: "changed" }, a.token);
	const edited = await sync({ cursor: first.cursor });
	expect(edited.messages).toMatchObject([{ content: "changed", id: latest.id }]);
	await api("/messages/read", "POST", { sender: "Alpha", throughId: latest.id }, b.token);
	expect((await sync({ cursor: edited.cursor })).reset).toBe(true);
	const seen = await sync();
	expect(seen.messages[0].status).toBe("READ");
	await api("/messages/" + latest.id, "DELETE", undefined, a.token);
	expect((await sync({ cursor: seen.cursor })).reset).toBe(true);
	const snap = await sync();
	expect(snap.messages.some((m) => m.id === latest.id)).toBe(false);
	expect((await sync({ cursor: snap.cursor })).messages).toEqual([]);
	expect(
		(await api("/messages/sync", "POST", { receiver: "Bravo", cursor: -1 }, a.token)).status,
	).toBe(400);
	await api("/auth/session/logout", "POST", {}, "", a.cookie);
	expect((await api("/messages/sync", "POST", { receiver: "Bravo" }, a.token)).status).toBe(401);
});
it("confirms socket replays once per request and does not resend to the receiver", async () => {
	const a = await signIn("Alpha"),
		b = await signIn("Bravo");
	const alice = await subscribe("Alpha", a.token),
		bob = await subscribe("Bravo", b.token);
	try {
		const key = crypto.randomUUID(),
			payload = { receiver: "Bravo", content: "ordered", clientMessageId: key };
		let count = 0;
		bob.addEventListener("message", (e) => {
			if (typeof e.data === "string" && e.data.includes(key)) {
				count++;
			}
		});
		const receive = waitMessage(bob, key),
			sent = waitMessage(alice, key);
		emit(alice, "private-message", payload);
		await Promise.all([receive, sent]);
		const ack = waitMessage(alice, key);
		emit(alice, "private-message", payload);
		await ack;
		await api("/messages", "POST", payload, a.token);
		const data = await (
			await api("/messages/sync", "POST", { receiver: "Alpha" }, b.token)
		).json<{ messages: Array<Msg> }>();
		expect(data.messages.length).toBe(1);
		expect(count).toBe(1);
	} finally {
		alice.close();
		bob.close();
	}
});

it("scheduled upload cleanup aborts abandoned parts but preserves active, busy and published files", async () => {
	const a = (await signIn("Alpha")).token;
	await signIn("Bravo");
	const size = 5 * 1024 * 1024;
	const abandoned = await start(a, size),
		active = await start(a, size),
		busy = await start(a, size),
		sent = await start(a, size);
	for (const u of [abandoned, active, busy, sent]) {
		expect((await part(u.path, 1, a, new Uint8Array(size))).status).toBe(204);
	}
	expect((await api(sent.path + "/complete", "POST", {}, a)).status).toBe(200);
	const abandonedId = abandoned.path.split("/").at(-1),
		busyId = busy.path.split("/").at(-1);
	await env.DB.prepare("UPDATE media_upload SET expires_at=0 WHERE id IN (?,?)")
		.bind(abandonedId, busyId)
		.run();
	await env.DB.prepare("UPDATE media_upload SET busy_until=? WHERE id=?")
		.bind(Date.now() + 60_000, busyId)
		.run();
	const raw = await env.DB.prepare("SELECT upload_id FROM media_upload WHERE id=?")
		.bind(abandonedId)
		.first<string>("upload_id");
	await worker.scheduled(createScheduledController({ cron: "*/5 * * * *" }), env);
	expect(
		await env.DB.prepare("SELECT count(*) n FROM media_upload WHERE id=?")
			.bind(abandonedId)
			.first("n"),
	).toBe(0);
	expect(
		await env.DB.prepare("SELECT count(*) n FROM media_upload_part WHERE file_id=?")
			.bind(abandonedId)
			.first("n"),
	).toBe(0);
	expect((await api(abandoned.path + "/complete", "POST", {}, a)).status).toBe(404);
	expect(await env.DB.prepare("SELECT count(*) n FROM media_upload").first("n")).toBe(2);
	expect((await api(sent.url, "GET", undefined, a)).status).toBe(200);
	expect((await api(active.path + "/complete", "POST", {}, a)).status).toBe(200);
	expect(raw).toBeTruthy();
	await expect(
		env.MEDIA.resumeMultipartUpload("media/" + abandonedId, raw!).uploadPart(
			1,
			new Uint8Array(size),
		),
	).rejects.toThrow();
});
it("retries transient upload abort failures without losing the upload handle", async () => {
	const a = (await signIn("Alpha")).token;
	await signIn("Bravo");
	const u = await start(a, 5 * 1024 * 1024);
	await env.DB.prepare("UPDATE media_upload SET expires_at=0").run();
	const fail = vi.spyOn(env.MEDIA, "resumeMultipartUpload").mockImplementationOnce(
		() =>
			({
				abort: async () => {
					throw Error("temporary storage failure");
				},
			}) as unknown as R2MultipartUpload,
	);
	try {
		await expireUploads(env);
	} finally {
		fail.mockRestore();
	}
	expect(await env.DB.prepare("SELECT count(*) n FROM media_upload").first("n")).toBe(1);
	await env.DB.prepare("UPDATE media_upload SET busy_until=0").run();
	await expireUploads(env);
	expect(await env.DB.prepare("SELECT count(*) n FROM media_upload").first("n")).toBe(0);
	expect((await api(u.path + "/complete", "POST", {}, a)).status).toBe(404);
});

it("cleans an already-aborted or finalized-but-unpublished expired upload", async () => {
	const a = (await signIn("Alpha")).token;
	await signIn("Bravo");
	const size = 5 * 1024 * 1024,
		abandoned = await start(a, size),
		finalized = await start(a, size);
	const id1 = abandoned.path.split("/").at(-1),
		id2 = finalized.path.split("/").at(-1);
	const upload1 = await env.DB.prepare("SELECT upload_id FROM media_upload WHERE id=?")
		.bind(id1)
		.first<string>("upload_id");
	const upload2 = await env.DB.prepare("SELECT upload_id FROM media_upload WHERE id=?")
		.bind(id2)
		.first<string>("upload_id");
	await env.MEDIA.resumeMultipartUpload("media/" + id1, upload1!).abort();
	const up = env.MEDIA.resumeMultipartUpload("media/" + id2, upload2!);
	const part = await up.uploadPart(1, new Uint8Array(size));
	await up.complete([part]);
	expect(await env.MEDIA.head("media/" + id2)).not.toBeNull();
	await env.DB.prepare("UPDATE media_upload SET expires_at=0").run();
	await expireUploads(env);
	expect(await env.DB.prepare("SELECT count(*) n FROM media_upload").first("n")).toBe(0);
	expect(await env.MEDIA.head("media/" + id2)).toBeNull();
});
