import { exports } from "cloudflare:workers";
import {
	body,
	bounded,
	check,
	digest,
	Failure,
	first,
	hex,
	id,
	now,
	stmt,
	username,
	uuid,
} from "./common.ts";
import { valid } from "./auth.ts";
import type { Data, Session } from "./common.ts";
const cols =
	"id,sender,receiver,content,timestamp,edited_at AS editedAt,status,reply_to_id AS replyToId,client_message_id AS clientMessageId";
const pair = "((sender=? AND receiver=?) OR (sender=? AND receiver=?))";
type Message = {
	id: number;
	sender: string;
	receiver: string;
	content: string;
	timestamp: string;
	editedAt: string | null;
	status: string;
	replyToId: number | null;
	clientMessageId: string | null;
};
const fileRef = /^attachment:([a-f0-9-]{36}):.+$/i;
const types = new Set([
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
	"audio/webm",
	"audio/ogg",
	"audio/mpeg",
	"audio/mp4",
	"audio/wav",
	"application/pdf",
	"text/plain",
]);
const inbox = (name: string) => exports.Inbox.getByName(name);
async function notify(a: string, b: string, topic: string, payload: unknown) {
	// A notification failure after commit must not make the send appear to have failed.
	await Promise.allSettled([inbox(a).publish(topic, payload), inbox(b).publish(topic, payload)]);
}
export async function conversations(db: D1Database, me: string) {
	const sql = `WITH mine AS (
    SELECT user2 AS peer,last_id FROM conversation WHERE user1=?
    UNION ALL SELECT user1,last_id FROM conversation WHERE user2=?)
    SELECT peer AS otherUser,COALESCE(NULLIF(u.display_name,''),peer) AS otherDisplayName,
    m.content AS lastMessage,m.timestamp AS lastMessageTime,
    (SELECT count(*) FROM message WHERE receiver=? AND sender=mine.peer AND status<>'READ') AS unreadCount
    FROM mine JOIN message m ON m.id=mine.last_id JOIN users u ON u.username=peer
    ORDER BY m.timestamp DESC,m.id DESC`;
	return (await stmt(db, sql, me, me, me).all()).results;
}
export async function history(db: D1Database, me: string, peer: unknown) {
	check(username(peer) && peer !== me);
	return (
		await stmt(
			db,
			"SELECT " + cols + " FROM message WHERE " + pair + " ORDER BY timestamp,id",
			me,
			peer,
			peer,
			me,
		).all<Message>()
	).results;
}
// Read the cursor and the rows from one snapshot. A changed or missing
// window is replaced after an unsend or a gap larger than one delta.
export async function syncThread(db: D1Database, session: Session, data: Data) {
	const { user: me, sid } = session;
	const { receiver: peer, cursor, beforeId } = data;
	check(username(peer) && peer !== me);
	const delta = cursor !== undefined;
	check(!delta || cursor === 0 || id(cursor));
	check(beforeId === undefined || (!delta && id(beforeId)));
	const [a, b] = [me, peer].sort();
	const pairArgs = [me, peer, peer, me];
	const limit = delta ? 180 : beforeId ? 160 : 60;
	// Merge two scans of chat_history in index order so the latest page
	// does not sort the entire conversation before applying LIMIT.
	const boundary = beforeId
		? " AND (timestamp,id)<(SELECT timestamp,id FROM message WHERE id=? AND " + pair + ")"
		: "";
	const anchor = beforeId ? [beforeId, ...pairArgs] : [];
	const direction = "SELECT " + cols + " FROM message WHERE sender=? AND receiver=?" + boundary;
	const select = delta
		? stmt(
				db,
				`SELECT ${cols} FROM message WHERE id IN (
   SELECT mid FROM thread_change WHERE a=? AND b=? AND seq>? ORDER BY seq LIMIT ?
 ) AND ${pair} ORDER BY timestamp,id`,
				a,
				b,
				cursor,
				limit + 1,
				...pairArgs,
			)
		: stmt(
				db,
				`${direction} UNION ALL ${direction} ORDER BY timestamp DESC,id DESC LIMIT ?`,
				me,
				peer,
				...anchor,
				peer,
				me,
				...anchor,
				limit + 1,
			);
	const [auth, clock, items] = await db.batch<Message & { head: number; reset: number }>([
		stmt(
			db,
			"SELECT 1 AS ok FROM refresh_token WHERE id=? AND username=? AND expiry_date>?",
			sid,
			me,
			now(),
		),
		stmt(
			db,
			`SELECT COALESCE((SELECT seq FROM thread_change WHERE a=? AND b=? ORDER BY seq DESC LIMIT 1),0) head,
   COALESCE((SELECT seq FROM thread_change WHERE a=? AND b=? AND mid IS NULL),0) reset`,
			a,
			b,
			a,
			b,
		),
		select,
	]);
	check(auth.results.length === 1 && session.until > Date.now(), 401, "Please sign in again");
	const { head, reset } = clock.results[0];
	const more = items.results.length > limit;
	if (delta && (more || cursor > head || cursor < reset)) {
		return { reset: true };
	}
	const messages = items.results.slice(0, limit);
	if (!delta) {
		messages.reverse();
	}
	return { messages, cursor: head, more };
}

export async function read(db: D1Database, me: string, data: Data) {
	const { sender, throughId } = data;
	check(username(sender) && sender !== me && id(throughId));
	const result = await stmt(
		db,
		"UPDATE message SET status='READ' WHERE sender=? AND receiver=? AND id<=? AND status<>'READ'",
		sender,
		me,
		throughId,
	).run();
	if (result.meta.changes) {
		await inbox(sender).publish("read-receipts", {
			sender,
			receiver: me,
			throughId,
			status: "READ",
		});
	}
}
export async function deliver(db: D1Database, me: string) {
	const rows = await stmt(
		db,
		"UPDATE message SET status='DELIVERED' WHERE receiver=? AND status='SENT' RETURNING id,sender",
		me,
	).all<{ sender: string; id: number }>();
	const high = new Map<string, number>();
	for (const r of rows.results) {
		high.set(r.sender, Math.max(r.id, high.get(r.sender) || 0));
	}
	await Promise.allSettled(
		Array.from(high, ([sender, throughId]) =>
			inbox(sender).publish("read-receipts", {
				sender,
				receiver: me,
				throughId,
				status: "DELIVERED",
			}),
		),
	);
}
async function target(db: D1Database, me: string, peer: string, reply: number | null) {
	check(me !== peer);
	check(await first(db, "SELECT 1 FROM users WHERE username=?", peer), 404, "Unknown recipient");
	if (reply !== null) {
		check(
			await first(db, "SELECT 1 FROM message WHERE id=? AND " + pair, reply, me, peer, peer, me),
			404,
			"Original message not found in this chat",
		);
	}
}
// Keep both broadcasts off the HTTP response path. Only a successful send to
// a subscribed socket can advance delivery. A concurrent READ always wins.
async function deliverText(db: D1Database, saved: Message) {
	const { sender, receiver, id: messageId } = saved;
	const received = await inbox(receiver).publish("messages", { ...saved, status: "DELIVERED" });
	if (!received) {
		return;
	}
	const marked = await stmt(
		db,
		"UPDATE message SET status='DELIVERED' WHERE id=? AND status='SENT'",
		messageId,
	).run();
	if (marked.meta.changes) {
		await inbox(sender).publish("read-receipts", {
			sender,
			receiver,
			fromId: messageId,
			throughId: messageId,
			status: "DELIVERED",
		});
	}
}
export async function send(
	env: Env,
	session: Session,
	data: Data,
	ctx: Pick<ExecutionContext, "waitUntil">,
	onCommit?: (message: Message) => void,
): Promise<Message> {
	const { user: me, sid, until } = session,
		db = env.DB;
	const { receiver: peer, content } = data;
	const reply = data.replyToId ?? null,
		key = data.clientMessageId ?? null;
	check(
		username(peer) &&
			peer !== me &&
			typeof content === "string" &&
			content.trim() &&
			content.length <= 1000 &&
			!content.includes("\0"),
	);
	check((reply === null || id(reply)) && (key === null || uuid(key)));

	check(!fileRef.test(content.trim()), 400, "Upload attachments using media/send");
	check(until > Date.now(), 401, "Please sign in again");
	// D1 enforces session revocation, recipient, reply ownership and deduplication
	// at commit time. Normal sends require a single trip to the database.
	const stamp = now();
	const saved = await first<Message>(
		db,
		`INSERT INTO message(sender,receiver,content,timestamp,status,reply_to_id,client_message_id)
 SELECT ?,?,?,?,'SENT',?,?
 WHERE EXISTS (SELECT 1 FROM refresh_token WHERE id=? AND username=? AND expiry_date>?)
 AND EXISTS (SELECT 1 FROM users WHERE username=?)
 AND (? IS NULL OR EXISTS (SELECT 1 FROM message WHERE id=? AND ${pair}))
 ON CONFLICT(sender,receiver,client_message_id) WHERE client_message_id IS NOT NULL DO NOTHING RETURNING ${cols}`,
		me,
		peer,
		content,
		stamp,
		reply,
		key,
		sid,
		me,
		stamp,
		peer,
		reply,
		reply,
		me,
		peer,
		peer,
		me,
	);
	if (saved) {
		ctx.waitUntil(
			Promise.allSettled([
				deliverText(db, saved),
				onCommit ? undefined : inbox(me).publish("messages", saved),
			]),
		);
		onCommit?.(saved);
		return saved;
	}
	// Only replays and invalid sends need further reads. Check the session before
	// returning any prior message, even when a request repeats its exact UUID.
	check(await valid(env, session), 401, "Please sign in again");
	if (key) {
		const prev = await first<Message>(
			db,
			"SELECT " + cols + " FROM message WHERE sender=? AND receiver=? AND client_message_id=?",
			me,
			peer,
			key,
		);
		if (prev) {
			onCommit?.(prev);
			return prev;
		}
	}
	await target(db, me, peer, reply);
	throw new Failure(409, "Try again");
}

async function sendAttachment(
	env: Env,
	me: string,
	peer: string,
	reply: number | null,
	content: string,
	upload: { link: D1PreparedStatement; objectKey: string; fileId: string },
): Promise<Message> {
	const db = env.DB;
	await target(db, me, peer, reply);
	const connected = await inbox(peer).connected();
	// If the reply disappeared after validation, NOT NULL aborts the whole D1 batch.
	const insert = stmt(
		db,
		`INSERT INTO message(sender,receiver,content,timestamp,status,reply_to_id,client_message_id,attachment_id)
    VALUES(?,?,CASE WHEN ? IS NULL OR EXISTS(SELECT 1 FROM message WHERE id=? AND ${pair}) THEN ? END,?,?,?,?,?)
    RETURNING ${cols}`,
		me,
		peer,
		reply,
		reply,
		me,
		peer,
		peer,
		me,
		content,
		now(),
		connected ? "DELIVERED" : "SENT",
		reply,
		null,
		upload.fileId,
	);

	const results = await db.batch<Message>([
		upload.link,
		stmt(db, "DELETE FROM media_gc WHERE object_key=?", upload.objectKey),
		insert,
	]);
	const saved = results.at(-1)?.results[0];
	check(saved, 409, "Try again");
	await notify(me, peer, "messages", saved);
	return saved;
}
export async function change(env: Env, me: string, messageId: number, edit: string | null) {
	check(id(messageId));
	const db = env.DB;
	const msg = await first<Message>(
		db,
		"SELECT " + cols + " FROM message WHERE id=? AND sender=?",
		messageId,
		me,
	);
	check(msg, 404, "Message unavailable");
	const timestamp = now();
	if (edit !== null) {
		check(
			edit.trim() &&
				edit.length <= 1000 &&
				!fileRef.test(edit.trim()) &&
				!fileRef.test(msg.content) &&
				!edit.includes("\0"),
			400,
			"Only text messages can be edited",
		);
	}
	const sql =
		(edit === null ? "DELETE FROM message" : "UPDATE message SET content=?,edited_at=?") +
		" WHERE id=? AND sender=? AND julianday(timestamp)>julianday(?)-300.0/86400";
	const args = edit === null ? [] : [edit.trim(), timestamp];
	const result = await stmt(db, sql, ...args, messageId, me, timestamp).run();
	check(result.meta.changes, 410, "The 5-minute window has closed.");
	const update = {
		id: messageId,
		sender: me,
		receiver: msg.receiver,
		content: edit?.trim() ?? null,
		editedAt: timestamp,
		removed: edit === null,
	};
	await notify(me, msg.receiver, "message-changes", update);
	if (edit === null && fileRef.test(msg.content)) {
		await cleanup(env).catch(() => undefined);
	}
	return update;
}
export async function media(env: Env, me: string, req: Request, sendNow: boolean) {
	check(env.MEDIA, 503, "File storage is not enabled on this preview");
	const type = req.headers.get("content-type") || "";
	check(/^multipart\/form-data;/i.test(type), 415);
	// Keep the old form route for small uploads. Large files use streaming multipart requests.
	const bytes = await bounded(req, 8 * 1024 * 1024);
	const form = await new Response(bytes, { headers: { "content-type": type } })
		.formData()
		.catch(() => null);
	check(form);
	const file = form.get("file"),
		peer = form.get("receiver");
	const reply = form.get("replyToId") ? Number(form.get("replyToId")) : null;
	check(
		file !== null &&
			typeof file !== "string" &&
			file.size > 0 &&
			username(peer) &&
			(reply === null || id(reply)),
	);
	const mime = file.type.split(";")[0].toLowerCase();
	check(types.has(mime), 415);
	const db = env.DB;
	await target(db, me, peer, reply);
	const existing = await first<{ n: number }>(
		db,
		"SELECT count(*) n FROM chat_attachment WHERE sender=?",
		me,
	);
	check(existing && existing.n < 20, 429, "20-file limit reached");
	const fileId = crypto.randomUUID(),
		objectKey = "media/" + fileId;
	const bytesBody = await file.arrayBuffer();
	const sha = await digest(bytesBody);
	// Staged objects are private and unreachable. Recover interrupted writes after an hour.
	await stmt(db, "INSERT INTO media_gc VALUES(?,?)", objectKey, Date.now() + 3_600_000).run();
	await env.MEDIA.put(objectKey, bytesBody, { sha256: sha, httpMetadata: { contentType: mime } });
	return publishFile(env, me, peer, reply, fileId, file.name, mime, file.size, sha, sendNow);
}
async function publishFile(
	env: Env,
	me: string,
	peer: string,
	reply: number | null,
	fileId: string,
	filename: string,
	mime: string,
	length: number,
	sha: string,
	sendNow: boolean,
) {
	const db = env.DB,
		objectKey = "media/" + fileId;
	const link = stmt(
		db,
		"INSERT INTO chat_attachment(id,sender,receiver,media_type,object_key,byte_length,sha256) VALUES(?,?,?,?,?,?,?)",
		fileId,
		me,
		peer,
		mime,
		objectKey,
		length,
		sha,
	);
	try {
		if (!sendNow) {
			await db.batch([link, stmt(db, "DELETE FROM media_gc WHERE object_key=?", objectKey)]);
			return { id: fileId };
		}
		const name =
			filename
				.replaceAll(/[\r\n\0]/g, " ")
				.trim()
				.slice(0, 100) || "Attachment";
		return await sendAttachment(env, me, peer, reply, "attachment:" + fileId + ":" + name, {
			link,
			objectKey,
			fileId,
		});
	} catch (error) {
		// On an ambiguous commit, confirm the object is unreferenced before deleting.
		await stmt(db, "UPDATE media_gc SET due_at=0 WHERE object_key=?", objectKey)
			.run()
			.catch(() => undefined);
		await cleanup(env).catch(() => undefined);
		if (String(error).includes("attachment_quota")) {
			throw new Failure(429, "20-file limit reached");
		}
		throw error;
	}
}
export async function download(env: Env, me: string, fileId: string) {
	check(env.MEDIA, 503, "File storage is not enabled on this preview");
	check(uuid(fileId), 404);
	const row = await first<{ object_key: string; media_type: string }>(
		env.DB,
		`SELECT a.object_key,a.media_type FROM chat_attachment a
     JOIN media_deadline d ON d.file_id=a.id
     WHERE a.id=? AND d.expires_at>? AND (a.sender=? OR a.receiver=?)`,
		fileId,
		Date.now(),
		me,
		me,
	);
	check(row, 404, "File not found");
	const file = await env.MEDIA.get(row.object_key);
	check(file, 404, "File not found");
	return new Response(file.body, {
		headers: {
			"Content-Type": row.media_type,
			"Content-Disposition": "attachment",
			"Content-Security-Policy": "default-src 'none'; sandbox",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
// Attachments have their own expiry index. Keep message ids, replies, text,
// read state and conversation ordering intact. Both statements see one batch.
export async function expireMedia(env: Env) {
	const db = env.DB,
		cutoff = Date.now();
	const due = "SELECT file_id FROM media_deadline WHERE expires_at<=? ORDER BY expires_at LIMIT 12";
	const [changed] = await db.batch<{ id: number; sender: string; receiver: string }>([
		stmt(
			db,
			`UPDATE message SET content='Attachment expired',attachment_id=NULL
     WHERE attachment_id IN (${due}) AND substr(content,1,48)='attachment:'||attachment_id||':'
     RETURNING id,sender,receiver`,
			cutoff,
		),
		stmt(
			db,
			`DELETE FROM chat_attachment WHERE id IN (${due})
     AND NOT EXISTS(SELECT 1 FROM message m WHERE m.attachment_id=chat_attachment.id)`,
			cutoff,
		),
	]);
	// unlinked_file adds the private object key to media_gc transactionally.
	// If R2 fails, the next scheduled run drains the same queue.
	await Promise.all([
		cleanup(env),
		...changed.results.map(({ id, sender, receiver }) =>
			notify(sender, receiver, "message-changes", {
				id,
				sender,
				receiver,
				content: "Attachment expired",
				editedAt: null,
				removed: false,
				expired: true,
			}),
		),
	]);
}

export async function cleanup(env: Env) {
	if (!env.MEDIA) {
		return;
	}
	const rows = await stmt(
		env.DB,
		"SELECT object_key FROM media_gc WHERE due_at<=? AND NOT EXISTS(SELECT 1 FROM chat_attachment a WHERE a.object_key=media_gc.object_key) LIMIT 16",
		Date.now(),
	).all<{ object_key: string }>();
	if (!rows.results.length) {
		return;
	}
	await env.MEDIA.delete(rows.results.map((x) => x.object_key));
	const keys = rows.results.map((row) => row.object_key);
	await stmt(
		env.DB,
		`DELETE FROM media_gc WHERE object_key IN (${keys.map(() => "?").join(",")})`,
		...keys,
	).run();
}

// Keep the R2 upload handle private. Every request rechecks the signed-in sender.
const MiB = 1024 * 1024;
const uploadLife = 24 * 60 * 60 * 1000;
type Upload = {
	id: string;
	sender: string;
	receiver: string;
	filename: string;
	media_type: string;
	byte_length: number;
	part_size: number;
	reply_to_id: number | null;
	upload_id: string;
	expires_at: number;
	busy_until: number;
};
async function discard(env: Env, row: Upload) {
	const key = "media/" + row.id;
	await env.MEDIA.resumeMultipartUpload(key, row.upload_id)
		.abort()
		.catch(() => undefined);
	// A complete request may have succeeded before its response was lost.
	await stmt(env.DB, "UPDATE media_gc SET due_at=0 WHERE object_key=?", key).run();
	await cleanup(env);
}
// A scheduled run also sweeps abandoned uploads, even when nobody sends a
// new attachment. Claim a bounded batch so a concurrent finish or sweep
// cannot discard the same upload. On transient R2 failure keep the row and
// retry after the lease instead of forgetting its multipart upload handle.
export async function expireUploads(env: Env) {
	if (!env.MEDIA) return;
	const cutoff = Date.now(),
		lease = cutoff + 5 * 60_000;
	const expired = await stmt(
		env.DB,
		`UPDATE media_upload SET busy_until=? WHERE id IN (
		SELECT id FROM media_upload WHERE expires_at<=? AND busy_until<=?
		ORDER BY expires_at LIMIT 4) RETURNING *`,
		lease,
		cutoff,
		cutoff,
	).all<Upload>();
	await Promise.all(
		expired.results.map(async (row) => {
			const key = "media/" + row.id;
			try {
				await env.MEDIA.resumeMultipartUpload(key, row.upload_id).abort();
			} catch (error) {
				// An upload may already have been aborted by R2's lifecycle policy,
				// or completed before a lost response. Only accept a known missing
				// upload or a confirmed final object; transient failures retry.
				if (
					!/NoSuchUpload|specified multipart upload does not exist|multipart upload (?:does not exist|not found)/i.test(
						String(error),
					) &&
					!(await env.MEDIA.head(key))
				)
					return;
			}
			await env.DB.batch([
				stmt(
					env.DB,
					`INSERT INTO media_gc(object_key,due_at)
				SELECT ?,0 WHERE EXISTS(SELECT 1 FROM media_upload WHERE id=? AND busy_until=?)
				ON CONFLICT(object_key) DO UPDATE SET due_at=0`,
					key,
					row.id,
					lease,
				),
				stmt(env.DB, "DELETE FROM media_upload WHERE id=? AND busy_until=?", row.id, lease),
			]);
		}),
	);
	if (expired.results.length) await cleanup(env);
}
async function startUpload(env: Env, me: string, req: Request) {
	const { receiver, filename, mediaType, size, replyToId } = await body(req);
	const reply = replyToId ?? null;
	check(
		username(receiver) &&
			typeof filename === "string" &&
			filename.length <= 512 &&
			id(size) &&
			(reply === null || id(reply)),
	);
	check(typeof mediaType === "string" && types.has(mediaType), 415, "Unsupported file type");
	await target(env.DB, me, receiver, reply);
	await expireUploads(env);
	// R2 accepts at most 10,000 parts. Normal uploads only need an 8 MiB slice at a time.
	const partSize = Math.max(8 * MiB, Math.ceil(size / 10_000));
	const fileId = crypto.randomUUID(),
		key = "media/" + fileId;
	const up = await env.MEDIA.createMultipartUpload(key, {
		httpMetadata: { contentType: mediaType },
	});
	try {
		const result = await stmt(
			env.DB,
			`INSERT INTO media_upload(id,sender,receiver,filename,media_type,byte_length,part_size,reply_to_id,upload_id,expires_at)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE
      (SELECT count(*) FROM chat_attachment WHERE sender=?)+(SELECT count(*) FROM media_upload WHERE sender=? AND expires_at>?)<20`,
			fileId,
			me,
			receiver,
			filename,
			mediaType,
			size,
			partSize,
			reply,
			up.uploadId,
			Date.now() + uploadLife,
			me,
			me,
			Date.now(),
		).run();
		check(result.meta.changes === 1, 429, "20-file limit reached");
	} catch (error) {
		await up.abort().catch(() => undefined);
		throw error;
	}
	return Response.json({ id: fileId, partSize });
}
export async function uploadRoute(
	env: Env,
	me: string,
	req: Request,
	path: string,
): Promise<Response> {
	check(env.MEDIA, 503);
	if (path === "/media/uploads" && req.method === "POST") {
		return startUpload(env, me, req);
	}
	const [, fileId, action] =
		/^\/media\/uploads\/([a-f0-9-]{36})(?:\/(complete|[1-9][0-9]{0,4}))?$/.exec(path) || [];
	check(uuid(fileId), 404);
	const db = env.DB,
		key = "media/" + fileId;
	const row = await first<Upload>(
		db,
		"SELECT * FROM media_upload WHERE id=? AND sender=? AND expires_at>?",
		fileId,
		me,
		Date.now(),
	);
	const finish = action === "complete" && req.method === "POST";
	if (!row && finish) {
		const saved = await first<Message>(
			db,
			"SELECT " + cols + " FROM message WHERE attachment_id=? AND sender=?",
			fileId,
			me,
		);
		check(saved, 404);
		return Response.json(saved);
	}
	check(row, 404);
	check(row.busy_until <= Date.now(), 409, "Finishing upload");
	if (!action && req.method === "DELETE") {
		const removed = await stmt(
			db,
			"DELETE FROM media_upload WHERE id=? AND sender=? AND busy_until<=?",
			fileId,
			me,
			Date.now(),
		).run();
		// Cascading part removals also count as changes.
		check(removed.meta.changes > 0, 409);
		await discard(env, row);
		return new Response(null, { status: 204 });
	}
	const up = env.MEDIA.resumeMultipartUpload(key, row.upload_id);
	const count = Math.ceil(row.byte_length / row.part_size);
	if (req.method === "PUT") {
		const n = Number(action);
		check(id(n) && n <= count);
		const length = n === count ? row.byte_length - (n - 1) * row.part_size : row.part_size;
		check(
			req.body && Number(req.headers.get("Content-Length")) === length,
			400,
			"Incorrect part length",
		);
		// Refresh the expiry before streaming so cleanup cannot claim a live part.
		const at = Date.now();
		const keep = await stmt(
			db,
			"UPDATE media_upload SET expires_at=? WHERE id=? AND sender=? AND expires_at>? AND busy_until<=?",
			at + uploadLife,
			fileId,
			me,
			at,
			at,
		).run();
		check(keep.meta.changes === 1, 409, "Upload expired or finishing");
		const part = await up.uploadPart(n, req.body);
		await db.batch([
			stmt(
				db,
				"INSERT INTO media_upload_part VALUES(?,?,?) ON CONFLICT(file_id,part_number) DO UPDATE SET etag=excluded.etag",
				fileId,
				n,
				part.etag,
			),
			stmt(
				db,
				"UPDATE media_upload SET expires_at=? WHERE id=? AND sender=?",
				Date.now() + uploadLife,
				fileId,
				me,
			),
		]);
		return new Response(null, { status: 204 });
	}
	check(finish, 404);
	const parts = await stmt(
		db,
		"SELECT part_number AS partNumber,etag FROM media_upload_part WHERE file_id=? ORDER BY part_number",
		fileId,
	).all<R2UploadedPart>();
	check(
		parts.results.length === count && parts.results.every((p, i) => p.partNumber === i + 1),
		409,
		"Incomplete upload",
	);
	await target(db, me, row.receiver, row.reply_to_id);
	const lock = await stmt(
		db,
		"UPDATE media_upload SET busy_until=? WHERE id=? AND sender=? AND busy_until<=? AND expires_at>?",
		Date.now() + 3_600_000,
		fileId,
		me,
		Date.now(),
		Date.now(),
	).run();
	check(lock.meta.changes === 1, 409, "Finishing upload");
	try {
		await stmt(
			db,
			"INSERT INTO media_gc VALUES(?,?) ON CONFLICT(object_key) DO UPDATE SET due_at=excluded.due_at",
			key,
			Date.now() + uploadLife,
		).run();
		let object = await env.MEDIA.get(key);
		if (!object) {
			await up.complete(parts.results);
			object = await env.MEDIA.get(key);
		}
		check(object && object.size === row.byte_length, 409, "Uploaded size differs");
		// Hash the finalized bytes without buffering a complete attachment in Worker memory.
		const digestStream = new crypto.DigestStream("SHA-256");
		await object.body.pipeTo(digestStream);
		const sha = hex(new Uint8Array(await digestStream.digest));
		const saved = await publishFile(
			env,
			me,
			row.receiver,
			row.reply_to_id,
			fileId,
			row.filename,
			row.media_type,
			row.byte_length,
			sha,
			true,
		);
		return Response.json(saved);
	} catch (error) {
		await stmt(
			db,
			"UPDATE media_upload SET busy_until=0 WHERE id=? AND sender=?",
			fileId,
			me,
		).run();
		throw error;
	}
}
