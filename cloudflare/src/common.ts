export class Failure extends Error {
	#internal = true;
	static is(v: unknown): v is Failure {
		return typeof v === "object" && v !== null && #internal in v && v.#internal;
	}
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}
export function check(value: unknown, status = 400, message = "Invalid request"): asserts value {
	if (!value) {
		throw new Failure(status, message);
	}
}
export const username = (s: unknown): s is string =>
	typeof s === "string" && /^[A-Za-z0-9_]{4,20}$/.test(s);
export const uuid = (s: unknown): s is string =>
	typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s);
export const id = (n: unknown): n is number =>
	typeof n === "number" && Number.isSafeInteger(n) && n > 0;
export const now = (offset = 0) => new Date(Date.now() + offset).toISOString();
export const hex = (bytes: Uint8Array) =>
	Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const digest = async (src: ArrayBuffer | string) =>
	hex(
		new Uint8Array(
			await crypto.subtle.digest(
				"SHA-256",
				typeof src === "string" ? new TextEncoder().encode(src) : src,
			),
		),
	);
export const noContent = () => new Response(null, { status: 204 });
// Validate each field at its handler boundary. The body is still untrusted JSON.
export type Data = {
	filename?: unknown;
	mediaType?: unknown;
	size?: unknown;
	username?: unknown;
	password?: unknown;
	refreshToken?: unknown;
	currentPassword?: unknown;
	newPassword?: unknown;
	receiver?: unknown;
	sender?: unknown;
	content?: unknown;
	replyToId?: unknown;
	clientMessageId?: unknown;
	throughId?: unknown;
	cursor?: unknown;
	beforeId?: unknown;
	peer?: unknown;
	displayName?: unknown;
	showLastSeen?: unknown;
	endpoint?: unknown;
	keys?: unknown;
	auth?: unknown;
	p256dh?: unknown;
	id?: unknown;
	enabled?: unknown;
	visible?: unknown;
};
export type Session = { user: string; sid: number; until: number };
export function record(v: unknown): v is Data {
	return !!v && typeof v === "object" && !Array.isArray(v);
}
export async function bounded(req: Request, max: number) {
	check(Number(req.headers.get("content-length") || 0) <= max, 413, "Request too large");
	const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = req.body?.getReader();
	check(reader);
	const chunks: Array<Uint8Array> = [];
	let size = 0;
	while (true) {
		const next = await reader.read();
		if (next.done) {
			break;
		}
		size += next.value.length;
		if (size > max) {
			await reader.cancel();
			throw new Failure(413, "Request too large");
		}
		chunks.push(next.value);
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const block of chunks) {
		bytes.set(block, at);
		at += block.byteLength;
	}
	return bytes;
}
export async function body(req: Request): Promise<Data> {
	check(/^application\/json(?:;|$)/i.test(req.headers.get("content-type") || ""), 415);
	const bytes = await bounded(req, 16_384);
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		throw new Failure(400, "Invalid JSON");
	}
	check(record(parsed));
	return parsed;
}
export const stmt = (db: D1Database, sql: string, ...args: Array<string | number | null>) =>
	db.prepare(sql).bind(...args);
export const first = <T>(db: D1Database, sql: string, ...args: Array<string | number | null>) =>
	stmt(db, sql, ...args).first<T>();
export function errResponse(e: unknown) {
	if (Failure.is(e)) {
		return Response.json({ message: e.message }, { status: e.status });
	}
	return Response.json({ message: "Service temporarily unavailable" }, { status: 503 });
}
