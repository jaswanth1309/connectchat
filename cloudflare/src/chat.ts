import { exports } from "cloudflare:workers";
import { bounded, check, digest, Failure, first, id, now, stmt, username, uuid } from "./common.ts";
import type { Data } from "./common.ts";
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
export async function send(
	env: Env,
	me: string,
	data: Data,
	upload?: { link: D1PreparedStatement; objectKey: string; fileId: string },
): Promise<Message> {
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
	check(!!upload || !fileRef.test(content.trim()), 400, "Upload attachments using media/send");
	const db = env.DB;
	const prior = () =>
		first<Message>(
			db,
			"SELECT " + cols + " FROM message WHERE sender=? AND receiver=? AND client_message_id=?",
			me,
			peer,
			key,
		);
	if (key) {
		const prev = await prior();
		if (prev) {
			return prev;
		}
	}
	await target(db, me, peer, reply);
	const connected = await inbox(peer).connected();
	// If the reply disappeared after validation, NOT NULL aborts the whole D1 batch.
	const insert = stmt(
		db,
		`INSERT INTO message(sender,receiver,content,timestamp,status,reply_to_id,client_message_id,attachment_id)
    VALUES(?,?,CASE WHEN ? IS NULL OR EXISTS(SELECT 1 FROM message WHERE id=? AND ${pair}) THEN ? END,?,?,?,?,?)
    ON CONFLICT(sender,receiver,client_message_id) WHERE client_message_id IS NOT NULL DO NOTHING RETURNING ${cols}`,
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
		key,
		upload?.fileId ?? null,
	);
	const batch = upload
		? [upload.link, stmt(db, "DELETE FROM media_gc WHERE object_key=?", upload.objectKey), insert]
		: [insert];
	const results = await db.batch<Message>(batch);
	const saved = results.at(-1)?.results[0];
	if (!saved) {
		const prev = await prior();
		check(prev, 409, "Try again");
		return prev;
	}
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
	const bytes = await bounded(req, 930_000);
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
			file.size <= 900_000 &&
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
	const link = stmt(
		db,
		"INSERT INTO chat_attachment(id,sender,receiver,media_type,object_key,byte_length,sha256) VALUES(?,?,?,?,?,?,?)",
		fileId,
		me,
		peer,
		mime,
		objectKey,
		file.size,
		sha,
	);
	// Staged objects are private and unreachable. Recover interrupted writes after an hour.
	await stmt(db, "INSERT INTO media_gc VALUES(?,?)", objectKey, Date.now() + 3_600_000).run();
	await env.MEDIA.put(objectKey, bytesBody, { sha256: sha, httpMetadata: { contentType: mime } });
	try {
		if (!sendNow) {
			await db.batch([link, stmt(db, "DELETE FROM media_gc WHERE object_key=?", objectKey)]);
			return { id: fileId };
		}
		const name =
			file.name
				.replaceAll(/[\r\n\0]/g, " ")
				.trim()
				.slice(0, 100) || "Attachment";
		return await send(
			env,
			me,
			{ receiver: peer, replyToId: reply, content: "attachment:" + fileId + ":" + name },
			{ link, objectKey, fileId },
		);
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
		"SELECT object_key,media_type FROM chat_attachment WHERE id=? AND (sender=? OR receiver=?)",
		fileId,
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
	await env.DB.batch(
		rows.results.map((x) => stmt(env.DB, "DELETE FROM media_gc WHERE object_key=?", x.object_key)),
	);
}
