import { buildPushPayload } from "@block65/webcrypto-web-push";
import { base64url } from "jose";
import { body, check, first, noContent, now, record, stmt } from "./common.ts";
import type { Session } from "./common.ts";
type Sub = {
	username: string;
	session_id: number;
	endpoint: string;
	p256dh: string;
	auth: string;
	updated_at: string;
};
const enabled = (e: Env) => !!(e.BELL_VAPID_PUBLIC && e.BELL_VAPID_PRIVATE);
export function allowed(value: unknown): value is string {
	if (typeof value !== "string" || value.length > 2048) {
		return false;
	}
	const u = URL.parse(value);
	if (!u || u.protocol !== "https:" || u.port || u.username || u.password || u.hash) {
		return false;
	}
	return (
		(u.hostname === "fcm.googleapis.com" && /^\/(fcm\/send|wp)\//.test(u.pathname)) ||
		(u.hostname === "updates.push.services.mozilla.com" && u.pathname.startsWith("/wpush/")) ||
		u.hostname === "web.push.apple.com"
	);
}
export async function active(e: Env, user: string) {
	if (!enabled(e)) {
		return null;
	}
	return first<Sub>(
		e.DB,
		`SELECT b.* FROM bell_subscription b JOIN refresh_token r ON r.id=b.session_id
    AND r.username=b.username WHERE b.username=? AND r.expiry_date>? AND r.token LIKE 'web:%'`,
		user,
		now(),
	);
}
export async function pushRoute(e: Env, s: Session, req: Request) {
	if (req.method === "GET") {
		const sub = await active(e, s.user);
		return Response.json({
			publicKey: enabled(e) ? e.BELL_VAPID_PUBLIC : "",
			enabled: sub?.session_id === s.sid,
			selectedElsewhere: !!sub && sub.session_id !== s.sid,
		});
	}
	if (req.method === "DELETE") {
		await stmt(
			e.DB,
			"DELETE FROM bell_subscription WHERE username=? AND session_id=?",
			s.user,
			s.sid,
		).run();
		return noContent();
	}
	check(req.method === "POST", 405);
	check(enabled(e), 503, "Push not configured");
	check(
		await first(
			e.DB,
			"SELECT 1 FROM refresh_token WHERE id=? AND username=? AND token LIKE 'web:%' AND expiry_date>?",
			s.sid,
			s.user,
			now(),
		),
		403,
	);
	const { endpoint, keys } = await body(req);
	check(
		allowed(endpoint) &&
			record(keys) &&
			typeof keys.p256dh === "string" &&
			typeof keys.auth === "string" &&
			keys.p256dh.length <= 100 &&
			keys.auth.length <= 40,
	);
	let ok = false;
	try {
		const pub = base64url.decode(keys.p256dh);
		if (pub.length === 65 && pub[0] === 4 && base64url.decode(keys.auth).length === 16) {
			await crypto.subtle.importKey(
				"raw",
				new Uint8Array(pub),
				{ name: "ECDH", namedCurve: "P-256" },
				false,
				[],
			);
			ok = true;
		}
	} catch {
		/* Malformed browser subscription. */
	}
	check(ok);
	await stmt(
		e.DB,
		`INSERT INTO bell_subscription(username,session_id,endpoint,p256dh,auth,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(username) DO UPDATE SET session_id=excluded.session_id,endpoint=excluded.endpoint,p256dh=excluded.p256dh,auth=excluded.auth,updated_at=excluded.updated_at`,
		s.user,
		s.sid,
		endpoint,
		keys.p256dh,
		keys.auth,
		now(),
	).run();
	return noContent();
}
export async function push(e: Env, user: string) {
	const row = await active(e, user);
	if (!row || !allowed(row.endpoint)) {
		return;
	}
	const prepared = await buildPushPayload(
		{ data: { type: "bell" }, options: { ttl: 15, topic: "connect-bell", urgency: "high" } },
		{ endpoint: row.endpoint, expirationTime: null, keys: { p256dh: row.p256dh, auth: row.auth } },
		{
			publicKey: e.BELL_VAPID_PUBLIC,
			privateKey: e.BELL_VAPID_PRIVATE,
			subject: e.FRONTEND_ORIGIN,
		},
	);
	const response = await fetch(row.endpoint, {
		...prepared,
		body: new Uint8Array(prepared.body),
		redirect: "manual",
		signal: AbortSignal.timeout(8000),
	});
	if (response.status === 404 || response.status === 410) {
		await stmt(
			e.DB,
			"DELETE FROM bell_subscription WHERE username=? AND updated_at=? AND endpoint=?",
			row.username,
			row.updated_at,
			row.endpoint,
		).run();
	}
	await response.body?.cancel();
}
