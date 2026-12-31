import { exports } from "cloudflare:workers";
import { auth, authorized, changePassword, verifyAccess } from "./auth.ts";
import { pushRoute } from "./bell.ts";
import {
	change,
	cleanup,
	conversations,
	download,
	expireMedia,
	expireUploads,
	history,
	media,
	read,
	send,
	syncThread,
	uploadRoute,
} from "./chat.ts";
import {
	body,
	check,
	errResponse,
	Failure,
	first,
	noContent,
	now,
	stmt,
	username,
} from "./common.ts";
export { Passwords } from "./auth.ts";
export { Inbox } from "./inbox.ts";

function onlineQuery(db: D1Database) {
	return stmt(
		db,
		"SELECT username FROM users WHERE last_seen>? ORDER BY last_seen DESC LIMIT 512",
		now(-30_000),
	);
}
async function online(db: D1Database) {
	const rows = await onlineQuery(db).all<{ username: string }>();
	return rows.results.map((row) => row.username);
}
async function presence(db: D1Database, me: string, peer: unknown) {
	check(!peer || username(peer));
	const batch = [
		stmt(
			db,
			"UPDATE users SET last_seen=? WHERE username=? AND (last_seen IS NULL OR last_seen<?)",
			now(),
			me,
			now(-12_000),
		),
		onlineQuery(db),
	];
	if (username(peer) && peer !== me) {
		batch.push(
			stmt(
				db,
				`SELECT last_seen,COALESCE(hide_last_seen,0)=0 AND
    EXISTS(SELECT 1 FROM message WHERE sender=? AND receiver=? LIMIT 1) AS allowed FROM users WHERE username=?`,
				peer,
				me,
				peer,
			),
		);
	}
	const [[, active, details], connected] = await Promise.all([
		db.batch<{ username: string; last_seen: string | null; allowed: number }>(batch),
		username(peer) && peer !== me ? exports.Inbox.getByName(peer).online() : false,
	]);
	const onlineUsers = active.results.map((item) => item.username);
	if (!username(peer) || peer === me) {
		return { onlineUsers, peer: null };
	}
	const row = details.results[0];
	return {
		onlineUsers,
		peer: {
			username: peer,
			online: connected,
			lastSeen: !connected && row?.allowed ? row.last_seen : null,
		},
	};
}
async function route(req: Request, e: Env, ctx: ExecutionContext): Promise<Response> {
	const url = new URL(req.url),
		p = url.pathname,
		m = req.method,
		origin = req.headers.get("Origin");
	check(!origin || origin === e.FRONTEND_ORIGIN, 403, "Origin not allowed");
	if (m === "OPTIONS") {
		return noContent();
	}
	if (m === "GET" && p === "/actuator/health") {
		await e.DB.prepare("SELECT 1 FROM users LIMIT 1").first();
		return Response.json({ status: "UP" });
	}
	if (p === "/ws-native") {
		check(
			m === "GET" &&
				origin === e.FRONTEND_ORIGIN &&
				req.headers.get("Upgrade")?.toLowerCase() === "websocket" &&
				req.headers.get("Sec-WebSocket-Protocol") === "v12.stomp",
			403,
		);
		const as = url.searchParams.get("as");
		check(username(as));
		return exports.Inbox.getByName(as).fetch(req);
	}
	if (["/auth/register", "/auth/login", "/auth/session/login", "/users/me/password"].includes(p)) {
		const limit = await e.LOGIN_LIMIT.limit({
			key: req.headers.get("CF-Connecting-IP") || "local",
		});
		check(limit.success, 429, "Try again later");
	}
	if (p.startsWith("/auth/") && m === "POST") {
		return auth(req, e, p);
	}
	if (p === "/messages/sync" && m === "POST") {
		const session = await verifyAccess(e, req.headers.get("Authorization"));
		return Response.json(await syncThread(e.DB, session, await body(req)));
	}
	if (p === "/messages" && m === "POST") {
		const s = await verifyAccess(e, req.headers.get("Authorization"));
		return Response.json(await send(e, s, await body(req), ctx));
	}
	const s = await authorized(e, req.headers.get("Authorization")),
		me = s.user,
		db = e.DB;
	if (p === "/users/me/password" && m === "PUT") {
		return changePassword(req, e, s);
	}
	if (p === "/users/me" && (m === "GET" || m === "PUT")) {
		if (m === "PUT") {
			const { displayName } = await body(req);
			check(
				typeof displayName === "string" &&
					displayName.length <= 60 &&
					!/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(displayName),
			);
			await stmt(
				db,
				"UPDATE users SET display_name=? WHERE username=?",
				displayName.trim() || null,
				me,
			).run();
		}
		return Response.json(
			await first(
				db,
				"SELECT username,COALESCE(NULLIF(display_name,''),username) AS displayName FROM users WHERE username=?",
				me,
			),
		);
	}
	if (p === "/users/me/privacy" && (m === "GET" || m === "PUT")) {
		if (m === "PUT") {
			const { showLastSeen } = await body(req);
			check(typeof showLastSeen === "boolean");
			await stmt(
				db,
				"UPDATE users SET hide_last_seen=? WHERE username=?",
				showLastSeen ? 0 : 1,
				me,
			).run();
		}
		const privacy = await first<{ hide_last_seen: number | null }>(
			db,
			"SELECT hide_last_seen FROM users WHERE username=?",
			me,
		);
		return Response.json({ showLastSeen: !privacy?.hide_last_seen });
	}
	if (p === "/users/me/presence" && m === "POST") {
		return Response.json(await presence(db, me, (await body(req)).peer));
	}
	if ((p === "/users/online" || p === "/messages/online-users") && m === "GET") {
		return Response.json(await online(db));
	}
	if (p === "/users/search" && m === "GET") {
		const needle = url.searchParams.get("keyword")?.trim();
		check(needle && needle.length <= 60);
		const rows = await stmt(
			db,
			`SELECT username,COALESCE(NULLIF(display_name,''),username) AS displayName,last_seen> ? AS online
      FROM users WHERE username<>? AND (instr(lower(username),lower(?)) OR instr(lower(display_name),lower(?))) ORDER BY username LIMIT 10`,
			now(-30_000),
			me,
			needle,
			needle,
		).all<{ username: string; displayName: string; online: number }>();
		return Response.json(rows.results.map((x) => ({ ...x, online: !!x.online })));
	}
	if (p === "/conversations" && m === "GET") {
		return Response.json(await conversations(db, me));
	}
	if (p === "/messages/history" && m === "GET") {
		return Response.json(await history(db, me, url.searchParams.get("receiver")));
	}
	if (p === "/messages/read" && m === "POST") {
		await read(db, me, await body(req));
		return noContent();
	}
	if (/^\/messages\/[0-9]+$/.test(p) && (m === "PUT" || m === "DELETE")) {
		const text = m === "PUT" ? (await body(req)).content : null;
		check(m === "DELETE" || typeof text === "string");
		return Response.json(
			await change(e, me, Number(p.split("/")[2]), typeof text === "string" ? text : null),
		);
	}
	if (p === "/media/uploads" || p.startsWith("/media/uploads/")) {
		if (p === "/media/uploads") {
			ctx.waitUntil(cleanup(e).catch(() => undefined));
		}
		return uploadRoute(e, me, req, p);
	}
	if ((p === "/media/send" || p === "/media") && m === "POST") {
		ctx.waitUntil(cleanup(e).catch(() => undefined));
		return Response.json(await media(e, me, req, p === "/media/send"));
	}
	if (p.startsWith("/media/") && m === "GET") {
		return download(e, me, p.slice(7));
	}
	if (p === "/bell/push") {
		return pushRoute(e, s, req);
	}
	throw new Failure(404, "Not found");
}
export default {
	async scheduled(_event: ScheduledController, e: Env): Promise<void> {
		// Both sweeps must get a chance even if one storage operation fails.
		try {
			await expireMedia(e);
		} finally {
			await expireUploads(e);
		}
	},
	async fetch(req: Request, e: Env, ctx: ExecutionContext): Promise<Response> {
		const r = await route(req, e, ctx).catch(errResponse);
		if (r.status === 101) {
			return r;
		}
		const response = new Response(r.body, r);
		const headers = response.headers;
		headers.set("Cache-Control", "private, no-store");
		headers.set("X-Content-Type-Options", "nosniff");
		headers.set("Vary", "Origin");
		if (req.headers.get("Origin") === e.FRONTEND_ORIGIN) {
			headers.set("Access-Control-Allow-Origin", e.FRONTEND_ORIGIN);
			headers.set("Access-Control-Allow-Credentials", "true");
			headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-ConnectChat");
			headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
			headers.set("Access-Control-Expose-Headers", "Date");
			headers.set("Access-Control-Max-Age", "3600");
		}
		return response;
	},
} satisfies ExportedHandler<Env>;
