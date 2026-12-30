import base64
import hashlib
import unittest
from copy import deepcopy
from prepare import prepare
from rehearse import GateError
from test_rehearse import fixture, stream


class PrivateTransferTests(unittest.TestCase):
    def test_deterministic_retry_and_summary_identity(self):
        data = fixture()
        snapshot = prepare(stream(data))
        self.assertEqual(snapshot, prepare(stream(data)))
        rows = snapshot["tables"]
        self.assertEqual(rows["conversation"], [
            dict(id=19, user1="Alpha", user2="Bravo", last_id=9,
                 imported_summary_at="2026-01-15T06:30:00.123456Z")
        ])
        self.assertEqual(rows["message"][0]["reply_to_id"], 8)
        self.assertEqual(rows["bell_subscription"][0]["session_id"], 3)
        self.assertEqual(rows["users"][0]["hide_last_seen"], 1)
        self.assertEqual(rows["refresh_token"][0]["token"], data[2][1]["token"])
        self.assertEqual(rows["refresh_token"][1]["token"], "guest:" +
                         hashlib.sha256(data[3][1]["token"].encode()).hexdigest())

    def test_bucket_bytes_separate_from_rows(self):
        result = prepare(stream(fixture()))
        f = result["tables"]["chat_attachment"][0]
        self.assertNotIn("payload_base64", f)
        self.assertEqual(result["tables"]["message"][0]["attachment_id"], f["id"])
        self.assertEqual(f["object_key"], "media/" + f["id"])
        b = base64.b64decode(result["media"][f["id"]], validate=True)
        self.assertEqual(hashlib.sha256(b).hexdigest(), f["sha256"])

    def test_large_replay_uses_id_for_equal_timestamps(self):
        data = fixture()
        summary = data.pop()
        for i in range(10, 650):
            m = deepcopy(data[6][1])
            m.update(id=i, content=f"line {i}\nnext", status="READ")
            data.append(("message", m))
        summary[1]["last_message"] = data[-1][1]["content"]
        data.append(summary)
        rows = prepare(stream(data))["tables"]
        self.assertEqual(len(rows["message"]), 641)
        self.assertEqual(rows["conversation"][0]["last_id"], 649)

    def test_reject_invalid_input_before_preparation(self):
        with self.assertRaises(GateError):
            prepare(stream(fixture(), complete=False))
