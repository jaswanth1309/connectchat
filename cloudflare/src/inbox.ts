import { DurableObject, exports } from "cloudflare:workers";
import { authorized, valid } from "./auth.ts";
import { active, push } from "./bell.ts";
import { deliver, read, send } from "./chat.ts";
import { check, first, record, username } from "./common.ts";
import type { Session, Data } from "./common.ts";

type Pending = { at: number; key: string; connection: string; user: string };
type SocketState = {
	name: string;
	connection: string;
	deadline: number;
	session?: Session;
	topics: Record<string, string>;
	viewing?: string;
	viewUntil?: number;
	visibleUntil?: number;
	readyAt?: number;
	resetAt: number;
	frameCount: number;
};
const topics = new Set([
	"messages",
	"read-receipts",
	"typing",
	"viewing",
	"bell",
	"message-changes",
]);
function isState(v: unknown): v is SocketState {
	return (
		typeof v === "object" &&
		v !== null &&
		"name" in v &&
		username(v.name) &&
		"connection" in v &&
		typeof v.connection === "string" &&
		"deadline" in v &&
		typeof v.deadline === "number" &&
		"topics" in v &&
		record(v.topics) &&
		"frameCount" in v &&
		typeof v.frameCount === "number" &&
		"resetAt" in v &&
		typeof v.resetAt === "number"
	);
}
function state(ws: WebSocket): SocketState {
	// Written only by this object through serializeAttachment, never by the client.
	const v: unknown = ws.deserializeAttachment();
	check(isState(v));
	return v;
}
function packet(ws: WebSocket, t: string, payload: unknown): boolean {
	const a = state(ws),
		sub = a.topics[t];
	if (ws.readyState !== WebSocket.OPEN || !sub || !a.session || a.session.until <= Date.now()) {
		return false;
	}
	try {
		ws.send(
			"MESSAGE\ndestination:/user/queue/" +
				t +
				"\nsubscription:" +
				sub +
				"\nmessage-id:" +
				crypto.randomUUID() +
				"\ncontent-type:application/json\n\n" +
				JSON.stringify(payload) +
				"\0",
		);
		return true;
	} catch {
		return false;
	}
}
const inbox = (user: string) => exports.Inbox.getByName(user);
// One object per account keeps tabs together. Only this user's authenticated
// sockets can receive the private topics. Attachments survive hibernation.
export class Inbox extends DurableObject<Env> {
	private pendingFrames = new Map<WebSocket, Promise<void>>();
	async fetch(req: Request): Promise<Response> {
		const name = new URL(req.url).searchParams.get("as");
		check(username(name));
		const [client, server] = Object.values(new WebSocketPair());
		const a: SocketState = {
			name,
			connection: crypto.randomUUID(),
			deadline: Date.now() + 12_000,
			topics: {},
			resetAt: 0,
			frameCount: 0,
		};
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment(a);
		await this.arm();
		return new Response(null, {
			status: 101,
			webSocket: client,
			headers: { "Sec-WebSocket-Protocol": "v12.stomp" },
		});
	}
	private sockets(): Array<WebSocket> {
		return this.ctx
			.getWebSockets()
			.filter(
				(ws) => ws.readyState === WebSocket.OPEN && (state(ws).session?.until ?? 0) > Date.now(),
			);
	}
	connected(): boolean {
		return this.sockets().some((ws) => !!state(ws).topics.messages);
	}
	publish(topic: string, data: unknown): boolean {
		let delivered = false;
		if (topics.has(topic)) {
			for (const ws of this.sockets()) {
				delivered = packet(ws, topic, data) || delivered;
			}
		}
		return delivered;
	}
	revoke(sid: number): void {
		for (const ws of this.sockets()) {
			if (state(ws).session?.sid === sid) {
				this.depart(ws);
				ws.close(1008, "Signed out");
			}
		}
	}
	// Online means at least one visible, authenticated tab. A live socket can
	// still receive messages or bells while its tab is hidden.
	online(): boolean {
		return this.sockets().some((ws) => {
			const a = state(ws);
			return !!a.topics.messages && (a.visibleUntil === undefined || a.visibleUntil > Date.now());
		});
	}
	isViewing(peer: string): boolean {
		return this.sockets().some((ws) => {
			const a = state(ws);
			return a.viewing === peer && (a.viewUntil ?? 0) > Date.now();
		});
	}
	// Only a tab currently viewing this peer gets its status. No list of
	// viewers is exposed to the user or stored in D1.
	showPeer(sender: string, online: boolean, active: boolean): void {
		for (const ws of this.sockets()) {
			const a = state(ws);
			if (a.viewing === sender && (a.viewUntil ?? 0) > Date.now()) {
				packet(ws, "viewing", { sender, online, active: online && active });
			}
		}
	}
	// A heartbeat renews the subscription after hibernation, even if all
	// in-memory subscriptions on this object have been evicted.
	private watchers = new Map<string, number>();
	private pruneWatchers() {
		for (const [user, until] of this.watchers) {
			if (until <= Date.now()) {
				this.watchers.delete(user);
			}
		}
	}
	observe(from: string, requested: boolean, online: boolean) {
		this.pruneWatchers();
		if (requested) {
			this.watchers.set(from, Date.now() + 18_000);
		} else {
			this.watchers.delete(from);
		}
		const active = this.isViewing(from);
		if (active) {
			this.showPeer(from, online, requested);
		}
		return { online: this.online(), active: requested && active };
	}
	private announce(me: string, online: boolean, except?: string, old?: string) {
		this.pruneWatchers();
		const updates = [];
		for (const user of this.watchers.keys()) {
			if (user !== except && user !== old) {
				updates.push(inbox(user).showPeer(me, online, this.isViewing(user)));
			}
		}
		if (updates.length) {
			this.ctx.waitUntil(Promise.allSettled(updates));
		}
	}
	private async view(ws: WebSocket, a: SocketState, peer: unknown, visible: unknown) {
		const old = a.viewing,
			was = this.online(),
			first = a.visibleUntil === undefined;
		const foreground = visible !== false;
		const until = Date.now() + (visible === undefined ? 32_000 : 11_000);
		// Old clients did not send heartbeats from the conversation list.
		a.visibleUntil = visible === undefined ? undefined : foreground ? until : 0;
		a.viewing = foreground && username(peer) && peer !== a.name ? peer : undefined;
		a.viewUntil = a.viewing ? until : 0;
		ws.serializeAttachment(a);
		const online = this.online();
		if (first || was !== online) {
			this.announce(a.name, online, a.viewing, old);
		}
		if (old && old !== a.viewing && !this.isViewing(old)) {
			this.ctx.waitUntil(
				inbox(old)
					.observe(a.name, false, online)
					.catch(() => undefined),
			);
		}
		if (a.viewing) {
			const sender = a.viewing;
			const result = await inbox(sender).observe(a.name, true, online);
			if (state(ws).viewing === sender) {
				packet(ws, "viewing", { sender, ...result });
			}
		}
	}
	private depart(ws: WebSocket) {
		const a = state(ws);
		if (!a.session) {
			return;
		}
		const old = a.viewing;
		a.viewing = undefined;
		a.viewUntil = 0;
		a.visibleUntil = 0;
		ws.serializeAttachment(a);
		const online = this.online();
		if (old && !this.isViewing(old)) {
			this.ctx.waitUntil(
				inbox(old)
					.observe(a.name, false, online)
					.catch(() => undefined),
			);
		}
		if (!online) {
			this.announce(a.name, false, undefined, old);
		}
	}
	private async arm() {
		const pending = await this.ctx.storage.get<Pending>("pending");
		const deadlines = this.ctx
			.getWebSockets()
			.filter((ws) => ws.readyState === WebSocket.OPEN)
			.map((ws) => state(ws).deadline);
		if (pending) {
			deadlines.push(pending.at);
		}
		if (!deadlines.length) {
			await this.ctx.storage.deleteAlarm();
			return;
		}
		const next = Math.min(...deadlines);
		if ((await this.ctx.storage.getAlarm()) !== next) {
			await this.ctx.storage.setAlarm(next);
		}
	}
	async alarm() {
		for (const ws of this.ctx.getWebSockets()) {
			if (state(ws).deadline <= Date.now()) {
				ws.close(1008, "Session expired");
			}
		}
		const p = await this.ctx.storage.get<Pending>("pending");
		if (p && p.at <= Date.now()) {
			await this.ctx.storage.delete("pending");
			this.ctx.waitUntil(push(this.env, p.user).catch(() => undefined));
		}
		await this.arm();
	}
	private cooldown(name: string): boolean {
		const sql = this.ctx.storage.sql;
		sql.exec("CREATE TABLE IF NOT EXISTS cooldown (k TEXT PRIMARY KEY, until_ms INTEGER NOT NULL)");
		const time = Date.now();
		return (
			sql
				.exec(
					"INSERT INTO cooldown(k,until_ms) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET until_ms=excluded.until_ms WHERE until_ms<=? RETURNING k",
					name,
					time + 3000,
					time,
				)
				.toArray().length === 1
		);
	}
	async ring(from: string, to: string): Promise<void> {
		if (
			!(await first(
				this.env.DB,
				"SELECT 1 FROM message WHERE sender=? AND receiver=? LIMIT 1",
				to,
				from,
			))
		) {
			return;
		}
		const background = await active(this.env, to);
		const ws = this.sockets()
			.filter((s) => (state(s).readyAt ?? 0) > Date.now() - 35_000 && state(s).topics.bell)
			.sort((a, b) => (state(b).readyAt ?? 0) - (state(a).readyAt ?? 0))[0];
		if ((!ws && !background) || !this.cooldown("received")) {
			return;
		}
		if (!ws) {
			this.ctx.waitUntil(push(this.env, to).catch(() => undefined));
			return;
		}
		if (!background) {
			packet(ws, "bell", { sound: "ting" });
			return;
		}
		const key = crypto.randomUUID();
		await this.ctx.storage.put("pending", {
			at: Date.now() + 1200,
			key,
			connection: state(ws).connection,
			user: to,
		});
		await this.arm();
		packet(ws, "bell", { sound: "ting", id: key });
	}
	private async action(ws: WebSocket, a: SocketState, command: string, d: Data) {
		const me = a.name,
			peer = d.receiver;
		switch (command) {
			case "inbox":
				this.ctx.waitUntil(deliver(this.env.DB, me));
				break;
			case "read-messages":
				await read(this.env.DB, me, d);
				break;
			case "viewing":
				await this.view(ws, a, peer, d.visible);
				break;
			case "typing":
				if (username(peer) && peer !== me) {
					this.ctx.waitUntil(
						inbox(peer)
							.publish("typing", { sender: me })
							.catch(() => undefined),
					);
				}
				break;
			case "bell-ready":
				a.readyAt = d.enabled === true ? Date.now() : 0;
				ws.serializeAttachment(a);
				break;
			case "bell":
				if (username(peer) && peer !== me && this.cooldown("sent")) {
					await inbox(peer).ring(me, peer);
				}
				break;
			case "bell-heard": {
				const p = await this.ctx.storage.get<Pending>("pending");
				if (p && p.key === d.id && p.connection === a.connection) {
					await this.ctx.storage.delete("pending");
					await this.arm();
				}
				break;
			}
			default:
				throw new Error("Invalid destination");
		}
	}
	// This is the STOMP 1.2 subset used by public/chat.js. No broker wildcards.
	private async handle(ws: WebSocket, data: string | ArrayBuffer) {
		check(typeof data === "string" && data.length <= 16_384 && data.endsWith("\0"));
		const frames = data.slice(0, -1).split("\0");
		check(frames.length <= 16);
		for (const raw of frames) {
			const a = state(ws);
			if (a.resetAt < Date.now()) {
				a.resetAt = Date.now() + 10_000;
				a.frameCount = 0;
			}
			check(++a.frameCount <= 120 && a.deadline > Date.now());
			ws.serializeAttachment(a);
			const normalized = raw.replaceAll("\r\n", "\n");
			const stop = normalized.indexOf("\n\n");
			check(stop > 0);
			const [cmd, ...entries] = normalized.slice(0, stop).split("\n");
			const fields = new Map<string, string>();
			for (const line of entries) {
				const i = line.indexOf(":");
				check(i > 0 && !fields.has(line.slice(0, i)));
				fields.set(line.slice(0, i), line.slice(i + 1));
			}
			if (cmd === "CONNECT") {
				check(!a.session);
				const s = await authorized(this.env, fields.get("Authorization") || null);
				check(s.user === a.name && ws.readyState === WebSocket.OPEN);
				a.session = s;
				a.deadline = s.until;
				ws.serializeAttachment(a);
				await this.arm();
				ws.send("CONNECTED\nversion:1.2\nx-connect-ack:1\nheart-beat:0,0\n\n\0");
				continue;
			}
			check(a.session && a.session.until > Date.now());
			if (cmd === "SUBSCRIBE") {
				const dest = fields.get("destination") || "",
					sub = fields.get("id") || "";
				const topic = dest.slice("/user/queue/".length);
				check(dest.startsWith("/user/queue/") && topics.has(topic) && /^[\w.-]{1,48}$/.test(sub));
				a.topics[topic] = sub;
				ws.serializeAttachment(a);
				continue;
			}
			if (cmd === "DISCONNECT") {
				ws.close(1000);
				return;
			}
			const route = fields.get("destination") || "";
			check(cmd === "SEND" && route.startsWith("/app/"));
			const obj: unknown = JSON.parse(normalized.slice(stop + 2));
			check(record(obj));
			if (route === "/app/private-message") {
				// send() verifies the current session in the same statement as the write.
				await send(this.env, a.session, obj, this.ctx, (saved) => this.publish("messages", saved));
			} else {
				check(await valid(this.env, a.session));
				await this.action(ws, a, route.slice(5), obj);
			}
		}
	}
	async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
		const next = (this.pendingFrames.get(ws) ?? Promise.resolve())
			.then(() => this.handle(ws, data))
			.catch(() => {
				if (ws.readyState === WebSocket.OPEN) {
					ws.close(1008, "Invalid or expired session");
				}
			});
		this.pendingFrames.set(ws, next);
		await next;
		if (this.pendingFrames.get(ws) === next) {
			this.pendingFrames.delete(ws);
		}
	}
	async webSocketClose(ws: WebSocket) {
		this.depart(ws);
		await this.arm();
	}
	async webSocketError(ws: WebSocket) {
		await this.webSocketClose(ws);
	}
}
