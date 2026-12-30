import { DurableObject, exports } from "cloudflare:workers";
import { hashSync, compareSync } from "bcryptjs";
import { jwtVerify, SignJWT } from "jose";
import {
	body,
	check,
	digest,
	first,
	hex,
	id,
	now,
	stmt,
	username,
	uuid,
	Failure,
} from "./common.ts";
import type { Session } from "./common.ts";

// BCrypt belongs in a separate CPU budget from the HTTP router.
// Only an internal binding can call these methods. Never expose hashes to clients.
export class Passwords extends DurableObject<Env> {
	encode(password: string): string {
		return hashSync(password, 10);
	}
	matches(password: string, encoded: string): boolean {
		return compareSync(password, encoded);
	}
}
const day = 86_400_000;
const encode = (v: string) => new TextEncoder().encode(v);
const passwordRule = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,72}$/;
const deviceName = "cc-device";
const cookie = (token: string, secure: boolean) =>
	deviceName +
	"=" +
	token +
	"; Path=/auth/session; Max-Age=" +
	(token ? 31_536_000 : 0) +
	"; HttpOnly; SameSite=Strict" +
	(secure ? "; Secure" : "");
const reject = "Please sign in again";
function key(e: Env) {
	const bytes = encode(e.JWT_SECRET || "");
	check(bytes.length >= 64, 503, "Session signing not configured");
	return bytes;
}
// Only the atomic send and sync operations in chat.ts may use verified claims without a separate
// session read. All other endpoints must use authorized().
export async function verifyAccess(env: Env, authorization: string | null): Promise<Session> {
	check(
		authorization && authorization.startsWith("Bearer ") && authorization.length < 4096,
		401,
		reject,
	);
	const jwtKey = key(env);
	const claims = await jwtVerify(authorization.slice(7), jwtKey, {
		algorithms: ["HS512"],
		requiredClaims: ["exp", "sub", "sid", "type"],
	}).catch(() => null);
	const p = claims?.payload;
	check(p && p.type === "access" && username(p.sub) && id(p.sid) && p.exp, 401, reject);
	return { user: p.sub, sid: p.sid, until: p.exp * 1000 };
}
export async function authorized(env: Env, authorization: string | null): Promise<Session> {
	const s = await verifyAccess(env, authorization);
	check(await valid(env, s), 401, reject);
	return s;
}
export async function valid(env: Env, s: Session) {
	if (s.until <= Date.now()) {
		return false;
	}
	return !!(await first(
		env.DB,
		"SELECT 1 FROM refresh_token WHERE id=? AND username=? AND expiry_date>?",
		s.sid,
		s.user,
		now(),
	));
}
async function sign(env: Env, user: string, sid: number) {
	return new SignJWT({ type: "access", sid })
		.setSubject(user)
		.setProtectedHeader({ alg: "HS512" })
		.setIssuedAt()
		.setExpirationTime("1h")
		.sign(key(env));
}
type Row = { id: number; username: string };
type User = { password: string; provider: string };
async function account(env: Env, user: string) {
	return first<User>(env.DB, "SELECT password,provider FROM users WHERE username=?", user);
}
export async function changePassword(req: Request, env: Env, s: Session) {
	const { currentPassword: p, newPassword: n } = await body(req);
	check(
		typeof p === "string" &&
			!!p.trim() &&
			encode(p).length <= 72 &&
			typeof n === "string" &&
			passwordRule.test(n),
		400,
		"Enter a valid current and new password",
	);
	const row = await account(env, s.user);
	check(
		row?.provider === "LOCAL" && !/^Guest_[0-9a-f]{10}$/.test(s.user),
		403,
		"Registered accounts only",
	);
	const passwords = exports.Passwords.getByName(s.user);
	check(await passwords.matches(p, row.password), 400, "Current password is incorrect");
	check(p !== n, 400, "Choose a different new password");
	const update = await stmt(
		env.DB,
		"UPDATE users SET password=? WHERE username=? AND password=?",
		await passwords.encode(n),
		s.user,
		row.password,
	).run();
	check(update.meta.changes === 1, 409, "Account changed. Try again.");
	return new Response(null, { status: 204 });
}
export async function auth(req: Request, env: Env, path: string): Promise<Response> {
	const web = path.startsWith("/auth/session/");
	if (web) {
		check(req.headers.get("X-ConnectChat") === "web", 403, "Browser session only");
	}
	const action = path.slice(web ? 14 : 6);
	const data = await body(req);
	const device =
		req.headers.get("Cookie")?.match(/(?:^|;\s*)cc-device=([a-f0-9]{64})(?:;|$)/)?.[1] || "";
	const secure = env.FRONTEND_ORIGIN.startsWith("https://");
	const db = env.DB;
	const ref = data.refreshToken;
	const deviceKey = device ? "web:" + (await digest(device)) : "";
	const previous = typeof ref === "string" && uuid(ref) ? "guest:" + (await digest(ref)) : "";
	const headers = new Headers();
	const remove = async (value: string) => {
		if (!value) {
			return;
		}
		const row = await first<Row>(
			db,
			"DELETE FROM refresh_token WHERE token=? RETURNING id,username",
			value,
		);
		if (row) {
			await exports.Inbox.getByName(row.username).revoke(row.id);
		}
	};
	if (action === "logout") {
		await remove(web ? deviceKey : previous);
		if (web) {
			headers.set("Set-Cookie", cookie("", secure));
		}
		return web
			? new Response(null, { status: 204, headers })
			: Response.json({ message: "Logged out successfully" });
	}
	key(env);
	const expires = now((web ? 365 : 7) * day);
	const issue = async (row: Row, raw: string) => {
		const accessToken = await sign(env, row.username, row.id);
		if (web) {
			headers.set("Set-Cookie", cookie(raw, secure));
		}
		return Response.json(
			web
				? {
						me: row.username,
						accessToken,
						cacheKey: await digest("connectchat:tab-cache:v1:" + raw),
					}
				: { accessToken, refreshToken: raw },
			{ headers },
		);
	};
	if (web && action === "restore") {
		check(deviceKey, 401, reject);
		const row = await first<Row>(
			db,
			"UPDATE refresh_token SET expiry_date=? WHERE token=? AND expiry_date>? RETURNING id,username",
			expires,
			deviceKey,
			now(),
		);
		check(row, 401, reject);
		return issue(row, device);
	}
	const raw = web ? hex(crypto.getRandomValues(new Uint8Array(32))) : crypto.randomUUID();
	const stored = (web ? "web:" : "guest:") + (await digest(raw));
	if ((web && action === "upgrade") || (!web && action === "refresh")) {
		check(previous, 401, reject);
		// DELETE + INSERT SELECT in the same transaction. A replay cannot create a new session.
		const results = await db.batch<Row>([
			stmt(
				db,
				"INSERT INTO refresh_token(username,token,expiry_date) SELECT username,?,? FROM refresh_token WHERE token=? AND expiry_date>? RETURNING id,username",
				stored,
				expires,
				previous,
				now(),
			),
			stmt(db, "DELETE FROM refresh_token WHERE token=? RETURNING id,username", previous),
		]);
		const row = results[0].results[0],
			old = results[1].results[0];
		check(row && old, 401, reject);
		await exports.Inbox.getByName(old.username).revoke(old.id);
		if (web) {
			await remove(deviceKey);
		}
		return issue(row, raw);
	}
	if (!(action === "login" || (!web && action === "register"))) {
		throw new Failure(404, "Unknown endpoint");
	}
	const { username: name, password } = data;
	check(
		username(name) && typeof password === "string" && !!password && encode(password).length <= 72,
	);
	const passwords = exports.Passwords.getByName(name);
	if (action === "register") {
		check(passwordRule.test(password), 400, "Invalid password");
		const encoded = await passwords.encode(password);
		const result = await stmt(
			db,
			"INSERT INTO users(username,password,provider) VALUES(?,?,'LOCAL') ON CONFLICT(username) DO NOTHING",
			name,
			encoded,
		).run();
		check(result.meta.changes === 1, 409, "Username already exists");
		return Response.json({ message: "User registered successfully" }, { status: 201 });
	}
	const row = await account(env, name);
	check(
		row?.provider === "LOCAL" && (await passwords.matches(password, row.password)),
		401,
		"Invalid credentials",
	);
	if (web) {
		await remove(deviceKey);
	}
	const session = await first<Row>(
		db,
		"INSERT INTO refresh_token(username,token,expiry_date) VALUES(?,?,?) RETURNING id,username",
		name,
		stored,
		expires,
	);
	check(session, 503);
	return issue(session, raw);
}
