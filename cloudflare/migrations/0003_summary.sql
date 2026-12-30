-- Retain the original conversation update instant during the import.
-- The previous app used a separate clock read after writing the message.
ALTER TABLE conversation ADD COLUMN imported_summary_at TEXT;
CREATE TRIGGER summary_advanced AFTER UPDATE OF last_id ON conversation
 WHEN OLD.last_id <> NEW.last_id AND NEW.imported_summary_at IS NOT NULL
 BEGIN
   UPDATE conversation SET imported_summary_at=NULL WHERE id=NEW.id;
 END;
