"""Prepare a validated small chat snapshot in memory. No I/O or credentials."""
import json
from rehearse import COLUMNS, normalize, rehearse, require


def prepare(lines):
    """Only accept complete chat exports. Preserve IDs, reply links and summary times."""
    lines = list(lines)
    stats = rehearse(lines)
    rows = {name: [] for name in COLUMNS}
    media = {}
    latest = {}
    counters = {"media_bytes": 0}
    for line in lines:
        item = json.loads(line)
        name, row = item["table"], item["row"]
        if name == "end":
            break
        if name == "chat_attachment":
            media[row["id"]] = row["payload_base64"].replace("\n", "")
        normalize(name, row, counters)
        if name == "users" and row["hide_last_seen"] is not None:
            require(type(row["hide_last_seen"]) is bool, "Unknown privacy setting")
            row["hide_last_seen"] = int(row["hide_last_seen"])
        if name == "message":
            pair = tuple(sorted((row["sender"], row["receiver"])))
            latest[pair] = max(latest.get(pair, ("", 0)), (row["timestamp"], row["id"]))
        elif name == "conversation":
            a, b = sorted((row["user1"], row["user2"]))
            row = dict(id=row["id"], user1=a, user2=b, last_id=latest[(a, b)][1],
                       imported_summary_at=row["last_message_time"])
        rows[name].append(row)
    require(len(media) == stats["chat_attachment"], "Duplicate media")
    require(counters["media_bytes"] == stats["media_bytes"], "Media size differs")
    return {"tables": rows, "media": media, "counts": stats}
