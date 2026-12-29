"""Offline compatibility rehearsal. Reads a restricted JSONL stream from stdin.
No database/network credentials, cloud writes, retained media, or row-level output.
"""

import base64
import hashlib
import json
import re
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

COLUMNS = {
    "users": "id username display_name last_seen hide_last_seen password provider",
    "refresh_token": "id username token expiry_date",
    "bell_subscription": "username session_id endpoint p256dh auth updated_at",
    "chat_attachment": "id sender receiver media_type byte_length sha256 payload_base64",
    "message": "id sender receiver content timestamp edited_at status reply_to_id client_message_id",
    "conversation": "id user1 user2 last_message last_message_time unread_count_user1 unread_count_user2",
}
UUID = r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}"
TIMES = {"last_seen", "expiry_date", "updated_at", "timestamp", "edited_at", "last_message_time"}


class GateError(ValueError):
    pass


def require(condition, reason):
    if not condition:
        raise GateError(reason)


def stamp(value):
    dt = datetime.fromisoformat(value)
    require(dt.tzinfo is not None, "Time zone must be confirmed")
    return dt.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def normalize(table, row, stats):
    require(isinstance(row, dict) and set(row) == set(COLUMNS[table].split()), "Unexpected columns")
    for key in row.keys() & TIMES:
        if row[key] is not None:
            row[key] = stamp(row[key])
    for key in ("id", "reply_to_id", "session_id"):
        if row.get(key) is not None and table != "chat_attachment":
            require(type(row[key]) is int and 0 < row[key] < 2**53, "Unsafe numeric ID")
    if table == "users":
        require(row["provider"] == "LOCAL", "Legacy login provider requires review")
        require(re.fullmatch(r"[A-Za-z0-9_]{4,20}", row["username"]), "Legacy username requires review")
        require(re.fullmatch(r"\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}", row["password"]), "Review hash type")
    elif table == "refresh_token":
        token = row["token"]
        if re.fullmatch(UUID, token):
            row["token"] = "guest:" + hashlib.sha256(token.encode()).hexdigest()
        else:
            require(re.fullmatch(r"web:[0-9a-f]{64}", token), "Unknown session format")
    elif table == "chat_attachment":
        require(re.fullmatch(UUID, row["id"]), "Invalid attachment ID")
        payload = base64.b64decode(row.pop("payload_base64").replace("\n", ""), validate=True)
        require(0 < len(payload) == row["byte_length"] <= 900000, "Invalid file length")
        require(hashlib.sha256(payload).hexdigest() == row["sha256"], "Damaged media")
        row["object_key"] = "media/" + row["id"]
        stats["media_bytes"] += len(payload)
    elif table == "message":
        retry = row["client_message_id"]
        require(retry is None or re.fullmatch(UUID, retry), "Invalid message retry ID")
        ref = re.fullmatch(r"attachment:(" + UUID + r"):.+", row["content"])
        require(ref or not row["content"].startswith("attachment:"), "Review attachment reference")
        row["attachment_id"] = ref[1] if ref else None


def compare_conversation(db, row, counters):
    a, b = row["user1"], row["user2"]
    expected = db.execute("""
        SELECT m.content,m.timestamp FROM conversation c JOIN message m ON m.id=c.last_id
        WHERE c.user1=? AND c.user2=?""", tuple(sorted((a, b)))).fetchone()
    require(expected and expected[0] == row["last_message"], "Inconsistent summary")
    # The Java service uses a separate Instant.now() for the conversation.
    # Count these offsets for review and preserve the source snapshot.
    if expected[1] != row["last_message_time"]:
        counters["summary_time_offsets"] += 1
    for sender, recipient, key in ((a, b, "unread_count_user2"), (b, a, "unread_count_user1")):
        unread = db.execute("""SELECT COUNT(*) FROM message
            WHERE sender=? AND receiver=? AND status <> 'READ'""", (sender, recipient)).fetchone()[0]
        require(unread == row[key], "Unread count differs")
    db.execute("INSERT INTO pairs VALUES(?,?,?)", (*sorted((a, b)), row["id"]))


def rehearse(stream):
    stats = dict.fromkeys(COLUMNS, 0)
    counters = {"media_bytes": 0, "summary_time_offsets": 0}
    complete = False
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("PRAGMA temp_store=MEMORY")
        db.execute("PRAGMA foreign_keys=ON")
        for migration in sorted((Path(__file__).resolve().parents[1] / "migrations").glob("*.sql")):
            db.executescript(migration.read_text(encoding="utf8"))
        db.execute("CREATE TEMP TABLE pairs(a TEXT,b TEXT,source_id INTEGER UNIQUE,PRIMARY KEY(a,b))")
        for line in stream:
            require(not complete, "Extra records after manifest")
            item = json.loads(line)
            require(set(item) == {"table", "row"}, "Unexpected input")
            table, row = item["table"], item["row"]
            if table == "end":
                require(row == stats, "Source count mismatch")
                complete = True
                continue
            require(table in COLUMNS, "Outside the approved table list")
            normalize(table, row, counters)
            if table == "conversation":
                compare_conversation(db, row, counters)
            else:
                # Names have already been matched to a fixed allowlist. Bind all values.
                columns = ",".join(row)
                placeholders = ",".join("?" for _ in row)
                db.execute(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", tuple(row.values()))
            stats[table] += 1
        require(complete, "Missing end manifest")
        for table, count in stats.items():
            require(db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == count, "Row count differs")
        require(not db.execute("PRAGMA foreign_key_check").fetchone(), "Foreign key check failed")
        require(not db.execute("""SELECT 1 FROM message m JOIN chat_attachment a ON a.id=m.attachment_id
            WHERE m.sender<>a.sender OR m.receiver<>a.receiver LIMIT 1""").fetchone(), "Wrong media owner")
        require(not db.execute("""SELECT 1 FROM message m JOIN message r ON r.id=m.reply_to_id
            WHERE NOT ((m.sender=r.sender AND m.receiver=r.receiver) OR
            (m.sender=r.receiver AND m.receiver=r.sender)) LIMIT 1""").fetchone(), "Cross-chat reply")
        require(not db.execute("""SELECT 1 FROM bell_subscription s LEFT JOIN refresh_token t
            ON t.id=s.session_id AND t.username=s.username
            WHERE t.id IS NULL OR t.token NOT LIKE 'web:%' LIMIT 1""").fetchone(), "Review push session")
        size = db.execute("SELECT page_size*page_count FROM pragma_page_size,pragma_page_count").fetchone()[0]
        require(size < 500_000_000, "D1 Free size gate")
        require(counters["media_bytes"] < 10_000_000_000, "R2 free storage estimate exceeded")
        return {**stats, **counters, "estimated_db_bytes": size}


if __name__ == "__main__":
    try:
        print(json.dumps(rehearse(sys.stdin), sort_keys=True))
    except Exception as error:
        # Database errors can quote private data. Never echo details or the input.
        reason = str(error) if isinstance(error, GateError) else type(error).__name__
        sys.exit("Rehearsal stopped. Check the source and schema privately. " + reason)
