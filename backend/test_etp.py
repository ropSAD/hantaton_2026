import json
import unittest
from io import BytesIO
from unittest.mock import patch

from etp import fetch_positions


class EtpTest(unittest.TestCase):
    def test_snapshot_uses_supplier_route_and_keeps_navigation_time(self):
        vehicle = dict(deviceCode=7, rid=123, rnum="10", lat=61.25, lng=73.4, navTime="12:00:00")
        with patch("etp.urlopen", return_value=BytesIO(json.dumps(
                {"r": "ok", "data": {"anims": [vehicle]}}).encode())) as send:
            result = fetch_positions(123, "operator-token", "operator-uid")
        body = json.loads(send.call_args.args[0].data)
        self.assertEqual(body["data"], {"wuid": "operator-uid", "rids": "123", "curk": 0})
        self.assertEqual(result[0]["nav_time"], "12:00:00")
        self.assertEqual(result[0]["lon"], 73.4)

    def test_empty_snapshot(self):
        with patch("etp.urlopen", return_value=BytesIO(b'{"r":"ok","data":{"anims":[]}}')):
            self.assertEqual(fetch_positions(123, "token", "uid"), [])

    def test_documented_array_without_web_user_id(self):
        with patch("etp.urlopen", return_value=BytesIO(b'{"r":"ok","data":[]}')) as send:
            self.assertEqual(fetch_positions(123, "token", None), [])
        self.assertNotIn("wuid", json.loads(send.call_args.args[0].data)["data"])

    def test_rejected_request_is_an_error(self):
        with patch("etp.urlopen", return_value=BytesIO(b'{"r":"fail"}')):
            with self.assertRaises(ValueError):
                fetch_positions(123, "token", "uid")
