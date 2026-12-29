import base64
import hashlib
import json
import unittest
import uuid

from rehearse import COLUMNS, GateError, rehearse

TS = "2026-01-15T12:00:00.123456+05:30"


def fixture():
    def user(key, name):
        return dict(id=key, username=name, display_name=None, last_seen=TS, hide_last_seen=True,
                    password="$2a$10$" + "." * 53, provider="LOCAL")
    file_id = str(uuid.uuid4())
    text = f"attachment:{file_id}:image.png"
    payload = b"synthetic media content"
    return [
        ("users", user(1, "Alpha")), ("users", user(2, "Bravo")),
        ("refresh_token", dict(id=3, username="Alpha", token="web:" + "f"*64, expiry_date=TS)),
        ("refresh_token", dict(id=4, username="Bravo", token=str(uuid.uuid4()), expiry_date=TS)),
        ("bell_subscription", dict(username="Alpha", session_id=3, endpoint="https://example.invalid",
                                   p256dh="synthetic", auth="synthetic", updated_at=TS)),
        ("chat_attachment", dict(id=file_id, sender="Alpha", receiver="Bravo", media_type="image/png",
                                 byte_length=len(payload), sha256=hashlib.sha256(payload).hexdigest(),
                                 payload_base64=base64.encodebytes(payload).decode())),
        ("message", dict(id=9, sender="Alpha", receiver="Bravo", content=text, timestamp=TS,
                         edited_at=None, status="DELIVERED", reply_to_id=8, client_message_id=None)),
        ("conversation", dict(id=19, user1="Bravo", user2="Alpha", last_message=text,
                              last_message_time=TS, unread_count_user1=1, unread_count_user2=0)),
    ]


def stream(rows, complete=True):
    counts = dict.fromkeys(COLUMNS, 0)
    for table, row in rows:
        counts[table] = counts.get(table, 0) + 1
        yield json.dumps({"table":table, "row":row})
    if complete:
        yield json.dumps({"table":"end", "row":counts})


class MigrationTests(unittest.TestCase):
    def test_valid_snapshot_and_reply_to_unsent_original(self):
        stats = rehearse(stream(fixture()))
        self.assertEqual((stats["users"], stats["message"], stats["refresh_token"]), (2, 1, 2))
        self.assertEqual(stats["media_bytes"], len(b"synthetic media content"))

    def test_independent_summary_clock_is_flagged(self):
        data = fixture()
        data[7][1]["last_message_time"] = "2026-01-15T12:00:00.125000+05:30"
        self.assertEqual(rehearse(stream(data))["summary_time_offsets"], 1)

    def test_wrong_table(self):
        with self.assertRaisesRegex(GateError, "approved"):
            rehearse(stream([("other", {})]))

    def test_unexpected_column(self):
        data = fixture()
        data[0][1]["other"] = True
        with self.assertRaisesRegex(GateError, "columns"):
            rehearse(stream(data))

    def test_incomplete(self):
        with self.assertRaisesRegex(GateError, "manifest"):
            rehearse(stream(fixture(), False))

    def test_corrupt_media(self):
        data = fixture()
        data[5][1]["sha256"] = "0"*64
        with self.assertRaisesRegex(GateError, "Damaged"):
            rehearse(stream(data))

    def test_wrong_media_owner(self):
        data = fixture()
        data[5][1].update(sender="Bravo",receiver="Alpha")
        with self.assertRaisesRegex(GateError, "owner"):
            rehearse(stream(data))

    def test_unread_drift(self):
        data = fixture()
        data[7][1]["unread_count_user1"] = 0
        with self.assertRaisesRegex(GateError, "Unread"):
            rehearse(stream(data))

    def test_legacy_google_account_stops_rehearsal(self):
        data = fixture()
        data[0][1]["provider"] = "GOOGLE"
        with self.assertRaisesRegex(GateError, "provider"):
            rehearse(stream(data))

    def test_never_silently_drop_subscription(self):
        data = fixture()
        data[4][1]["session_id"] = 4
        with self.assertRaisesRegex(GateError, "push session"):
            rehearse(stream(data))


if __name__ == "__main__":
    unittest.main()
