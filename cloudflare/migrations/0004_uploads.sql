-- Only in-flight uploads are stored here. Existing files keep their keys and permissions.
CREATE TABLE media_upload (
 id TEXT PRIMARY KEY, sender TEXT NOT NULL, receiver TEXT NOT NULL,
 filename TEXT NOT NULL, media_type TEXT NOT NULL,
 byte_length INTEGER NOT NULL CHECK(byte_length>0),
 part_size INTEGER NOT NULL CHECK(part_size>=5242880),
 reply_to_id INTEGER, upload_id TEXT NOT NULL,
 expires_at INTEGER NOT NULL, busy_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX media_upload_expiry ON media_upload(expires_at);
CREATE INDEX media_upload_sender ON media_upload(sender);
CREATE TABLE media_upload_part (
 file_id TEXT NOT NULL REFERENCES media_upload(id) ON DELETE CASCADE,
 part_number INTEGER NOT NULL CHECK(part_number BETWEEN 1 AND 10000),
 etag TEXT NOT NULL, PRIMARY KEY(file_id,part_number)
);
CREATE TRIGGER media_upload_published AFTER INSERT ON chat_attachment
 BEGIN DELETE FROM media_upload WHERE id=NEW.id; END;
