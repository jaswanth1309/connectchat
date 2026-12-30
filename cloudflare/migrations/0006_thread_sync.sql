-- One change pointer per affected message. No copy of message content.
-- One reset marker per chat replaces the deleted ids on unsend.
CREATE TABLE IF NOT EXISTS thread_change (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 a TEXT NOT NULL, b TEXT NOT NULL, mid INTEGER UNIQUE
);
CREATE INDEX IF NOT EXISTS thread_scan ON thread_change(a,b,seq);
CREATE UNIQUE INDEX IF NOT EXISTS thread_reset ON thread_change(a,b) WHERE mid IS NULL;
CREATE TRIGGER IF NOT EXISTS thread_added AFTER INSERT ON message BEGIN
 INSERT INTO thread_change(a,b,mid) VALUES(MIN(NEW.sender,NEW.receiver),MAX(NEW.sender,NEW.receiver),NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS thread_changed AFTER UPDATE OF status,content,edited_at,attachment_id ON message BEGIN
 DELETE FROM thread_change WHERE mid=NEW.id;
 INSERT INTO thread_change(a,b,mid) VALUES(MIN(NEW.sender,NEW.receiver),MAX(NEW.sender,NEW.receiver),NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS thread_deleted AFTER DELETE ON message BEGIN
 DELETE FROM thread_change WHERE mid=OLD.id;
 DELETE FROM thread_change WHERE a=MIN(OLD.sender,OLD.receiver) AND b=MAX(OLD.sender,OLD.receiver) AND mid IS NULL;
 INSERT INTO thread_change(a,b,mid) VALUES(MIN(OLD.sender,OLD.receiver),MAX(OLD.sender,OLD.receiver),NULL);
END;
