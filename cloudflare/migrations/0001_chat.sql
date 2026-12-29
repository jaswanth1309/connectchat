-- One private Connect Chat database. Time values are UTC ISO strings with
-- fractional seconds. Keep existing numeric ids and hyphenated UUIDs intact.
CREATE TABLE users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 username TEXT NOT NULL UNIQUE COLLATE BINARY,
 display_name TEXT,
 last_seen TEXT,
 hide_last_seen INTEGER CHECK (hide_last_seen IN (0,1)),
 password TEXT NOT NULL,
 provider TEXT NOT NULL
);
CREATE TABLE refresh_token (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 token TEXT NOT NULL UNIQUE,
 username TEXT NOT NULL REFERENCES users(username),
 expiry_date TEXT NOT NULL
);
CREATE INDEX sessions_expiry ON refresh_token(expiry_date);
CREATE INDEX sessions_owner ON refresh_token(username);
CREATE TABLE bell_subscription (
 username TEXT PRIMARY KEY REFERENCES users(username),
 session_id INTEGER NOT NULL,
 endpoint TEXT NOT NULL,
 p256dh TEXT NOT NULL,
 auth TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE chat_attachment (
 id TEXT PRIMARY KEY,
 sender TEXT NOT NULL REFERENCES users(username),
 receiver TEXT NOT NULL REFERENCES users(username),
 media_type TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE,
 byte_length INTEGER NOT NULL CHECK(byte_length>0),
 sha256 TEXT NOT NULL,
 CHECK(sender<>receiver)
);
CREATE INDEX attachment_owner ON chat_attachment(sender);
CREATE TABLE message (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 sender TEXT NOT NULL REFERENCES users(username),
 receiver TEXT NOT NULL REFERENCES users(username),
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 1000),
 timestamp TEXT NOT NULL,
 edited_at TEXT,
 status TEXT NOT NULL CHECK(status IN ('SENT','DELIVERED','READ')),
 -- Replies can outlive an unsent original. Never cascade-delete a reply.
 reply_to_id INTEGER,
 client_message_id TEXT,
 attachment_id TEXT REFERENCES chat_attachment(id),
 CHECK(sender<>receiver)
);
CREATE UNIQUE INDEX retry_key ON message(sender,receiver,client_message_id) WHERE client_message_id IS NOT NULL;
CREATE INDEX chat_history ON message(sender,receiver,timestamp,id);
CREATE INDEX pending_inbox ON message(receiver,sender,id) WHERE status='SENT';
CREATE INDEX unread_for ON message(receiver,sender,id) WHERE status<>'READ';
CREATE INDEX media_refs ON message(attachment_id) WHERE attachment_id IS NOT NULL;
-- Summary is a projection. Import original ids and rebuild precisely one row
-- per pair even if the older installation contains duplicate summaries.
CREATE TABLE conversation (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user1 TEXT NOT NULL REFERENCES users(username),
 user2 TEXT NOT NULL REFERENCES users(username),
 last_id INTEGER NOT NULL,
 UNIQUE(user1,user2),
 CHECK(user1<user2)
);
CREATE INDEX conversation_user2 ON conversation(user2,user1);
CREATE TRIGGER new_message AFTER INSERT ON message BEGIN
 INSERT INTO conversation(user1,user2,last_id)
 VALUES(MIN(NEW.sender,NEW.receiver),MAX(NEW.sender,NEW.receiver),NEW.id)
 ON CONFLICT(user1,user2) DO UPDATE SET last_id=NEW.id
 WHERE (NEW.timestamp,NEW.id)>=(SELECT timestamp,id FROM message WHERE id=conversation.last_id);
END;
CREATE TRIGGER unsent_message AFTER DELETE ON message BEGIN
 DELETE FROM conversation WHERE last_id=OLD.id AND NOT EXISTS (
  SELECT 1 FROM message WHERE (sender=OLD.sender AND receiver=OLD.receiver) OR (sender=OLD.receiver AND receiver=OLD.sender));
 UPDATE conversation SET last_id=(SELECT id FROM message WHERE
  (sender=OLD.sender AND receiver=OLD.receiver) OR (sender=OLD.receiver AND receiver=OLD.sender)
  ORDER BY timestamp DESC,id DESC LIMIT 1) WHERE last_id=OLD.id;
 DELETE FROM chat_attachment WHERE id=OLD.attachment_id AND NOT EXISTS
  (SELECT 1 FROM message WHERE attachment_id=OLD.attachment_id);
END;
CREATE TABLE media_gc (object_key TEXT PRIMARY KEY, due_at INTEGER NOT NULL);
CREATE INDEX gc_due ON media_gc(due_at);
CREATE TRIGGER unlinked_file AFTER DELETE ON chat_attachment BEGIN
 INSERT OR IGNORE INTO media_gc(object_key,due_at) VALUES(OLD.object_key,0);
END;
CREATE TRIGGER file_quota BEFORE INSERT ON chat_attachment
 WHEN (SELECT count(*) FROM chat_attachment WHERE sender=NEW.sender)>=20
 BEGIN SELECT RAISE(ABORT,'attachment_quota'); END;
CREATE TRIGGER end_subscription AFTER DELETE ON refresh_token BEGIN
 DELETE FROM bell_subscription WHERE session_id=OLD.id AND username=OLD.username;
END;
