import io
import json
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

from import_smarttransport import ProviderError, SmartTransport, load_catalog, load_vehicles


class SmartTransportTests(unittest.TestCase):
    def test_login_and_catalog_request_follow_documented_contract(self):
        responses = iter([{"r": "ok", "data": {"token": "session"}}, {"r": "ok", "data": [{"id": 10}]}])
        requests = []

        def respond(request, timeout):
            requests.append((request.get_method(), request.full_url, json.loads(request.data)))
            return io.BytesIO(json.dumps(next(responses)).encode())

        client = SmartTransport("https://example.test/api/v10/", 6, user="example", password="test")
        with patch("import_smarttransport.urlopen", side_effect=respond):
            self.assertEqual(list(client.pages("getRoutes.php", {})), [{"id": 10}])
        self.assertEqual(requests, [
            ("POST", "https://example.test/api/v10/login", {
                "t": "", "ct": 0, "cd": "login", "reg": 6, "data": {"user": "example", "pass": "test"},
            }),
            ("POST", "https://example.test/api/v10/getRoutes.php", {
                "t": "session", "ct": 26, "cd": "getRoutes.php", "reg": 6, "data": {"skip": 0, "take": 100},
            }),
        ])

    def test_pagination_stops_when_provider_repeats_page(self):
        client = SmartTransport("https://example.test", 6, token="test")
        with patch.object(client, "items", return_value=[{"id": n} for n in range(100)]):
            with self.assertRaisesRegex(ProviderError, "did not advance"):
                list(client.pages("getRoutes.php", {}))

    def test_catalog_and_vehicles_use_provider_subroute_and_timestamp(self):
        client = Mock(region=6)
        stations = [
            {"id": 200, "name": "A", "lat": 61.25, "lng": 73.4},
            {"id": 201, "name": "B", "lat": 61.26, "lng": 73.5},
        ]
        client.items.return_value = [{"id": 10, "name": "Route 10", "subroutes": [
            {"id": 71, "stations": stations[::-1]}, {"id": 70, "stations": stations},
        ]}]
        packages, directions = load_catalog(client, [10])
        self.assertEqual(packages[0][2][0, 0], "ST-6-200")
        self.assertEqual(packages[0][2][1, 0], "ST-6-201")

        item = {"rid": 10, "srid": 71, "deviceCode": "vehicle", "lng": 73.4, "lat": 61.25}
        client.pages.return_value = [
            dict(item, navTime="2026-11-28T12:02:00+05:00"),
            dict(item, navTime="2026-11-28T12:00:00+05:00"),
            dict(item, navTime="2026-11-28T12:03:00"),
            dict(item, navTime="2026-11-28T12:03:00+05:00", srid=999),
        ]
        vehicles, skipped = load_vehicles(client, directions, None)
        self.assertEqual(skipped, 2)
        self.assertEqual(len(vehicles), 1)
        vehicle = next(iter(vehicles.values()))
        self.assertEqual(vehicle[1:5], ("ST-6-10", 1, 73.4, 61.25))
        self.assertEqual(vehicle[-1], datetime(2026, 11, 28, 7, 2, tzinfo=timezone.utc))
        client.pages.assert_called_once_with("getVehiclesAnimation.php", {"rids": "10"})


if __name__ == "__main__":
    unittest.main()
