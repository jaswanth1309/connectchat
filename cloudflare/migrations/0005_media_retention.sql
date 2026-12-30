-- Deadlines belong to stored objects, never to text messages. Existing imports
-- use the last time the attachment was sent, independent of the migration date.
CREATE TABLE IF NOT EXISTS media_deadline (
 file_id TEXT PRIMARY KEY REFERENCES chat_attachment(id) ON DELETE CASCADE,
 expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_deadline_due ON media_deadline(expires_at);
INSERT OR IGNORE INTO media_deadline(file_id,expires_at)
 SELECT a.id, CAST(ROUND((COALESCE(MAX(julianday(m.timestamp)),julianday('now'))-2440587.5)*86400000) AS INTEGER)+604800000
 FROM chat_attachment a LEFT JOIN message m ON m.attachment_id=a.id GROUP BY a.id;
-- Standalone uploads also expire if no chat message is created.
CREATE TRIGGER IF NOT EXISTS media_uploaded AFTER INSERT ON chat_attachment
 BEGIN
 INSERT INTO media_deadline VALUES(NEW.id,CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)+604800000);
 END;
CREATE TRIGGER IF NOT EXISTS media_sent AFTER INSERT ON message
 WHEN NEW.attachment_id IS NOT NULL AND julianday(NEW.timestamp) IS NOT NULL
 BEGIN
 UPDATE media_deadline SET expires_at=CAST(ROUND((julianday(NEW.timestamp)-2440587.5)*86400000) AS INTEGER)+604800000
 WHERE file_id=NEW.attachment_id;
 END;
