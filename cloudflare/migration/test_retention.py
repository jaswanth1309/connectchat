import sqlite3
import unittest
import uuid
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path


class RetentionTest(unittest.TestCase):
    def test_legacy_attachments_use_send_time_and_rolling_upgrade_is_idempotent(self):
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("PRAGMA foreign_keys=ON")
            for migration in sorted(migrations.glob("000[1-4]_*.sql")):
                db.executescript(migration.read_text())
            for user in ["Alpha", "Bravo"]:
                db.execute("INSERT INTO users(username,password,provider) VALUES(?,'dummy','LOCAL')", (user,))
            now = datetime.now(timezone.utc).replace(microsecond=123000)
            expected = {}
            for media_type, age in [("video/mp4", 8), ("image/jpeg", 6), ("application/pdf", 0)]:
                key = str(uuid.uuid4())
                db.execute("INSERT INTO chat_attachment VALUES(?,'Alpha','Bravo',?,?,1,'dummy')",
                           (key, media_type, "media/" + key))
                sent = now - timedelta(days=age)
                expected[key] = round((sent + timedelta(days=7)).timestamp() * 1000)
                db.execute("""INSERT INTO message(sender,receiver,content,timestamp,status,attachment_id)
                    VALUES('Alpha','Bravo',?,?,'SENT',?)""", ("attachment:" + key + ":file", sent.isoformat(), key))
            sql = (migrations / "0005_media_retention.sql").read_text()
            db.executescript(sql)
            db.executescript(sql)
            self.assertEqual(dict(db.execute("SELECT file_id,expires_at FROM media_deadline")), expected)
            self.assertEqual(db.execute("SELECT count(*) FROM media_deadline WHERE expires_at<=?",
                                        (now.timestamp() * 1000,)).fetchone()[0], 1)
            db.execute("DELETE FROM message WHERE id=1")
            self.assertEqual(db.execute("SELECT count(*) FROM media_deadline").fetchone()[0], 2)
            self.assertEqual(db.execute("SELECT count(*) FROM media_gc").fetchone()[0], 1)
