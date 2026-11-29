import io
import json
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfo

import config
from api.analytics import histogram, label_hours
from transport.catalog import assign_directions, parse_route
from transport.schedules import ScheduleLoader, build_trips, parse_time, service_day
from transport.smarttransport import ProviderError, SmartTransport, with_retries
from transport.vehicles import freshness, latest_per_device, parse_vehicle

LOCAL = ZoneInfo("Asia/Yekaterinburg")
DAY = date(2026, 11, 28)


class ClientTests(unittest.TestCase):
    def test_login_and_documented_url(self):
        responses = iter([{"r": "ok", "data": {"token": "session"}}, {"r": "ok", "data": [{"id": 10}]}])
        sent = []

        def respond(request, timeout):
            sent.append((request.full_url, json.loads(request.data)))
            return io.BytesIO(json.dumps(next(responses)).encode())

        client = SmartTransport("https://example.test/api/v10/", 6, user="u", password="p", wuid=123456789012)
        with patch("transport.smarttransport.urlopen", side_effect=respond):
            self.assertEqual(list(client.pages("getRoutes.php", {})), [{"id": 10}])
        self.assertEqual(sent[0], ("https://example.test/api/v10/login",
                                   {"t": "", "ct": 0, "cd": "login", "reg": 6, "data": {"user": "u", "pass": "p"}}))
        self.assertEqual(sent[1][1]["data"], {"skip": 0, "take": 100, "wuid": 123456789012})

    def test_unpaginated_provider_returns_everything_once(self):
        client = SmartTransport("https://example.test", 6, token="t")
        with patch.object(client, "items", return_value=[{"id": n} for n in range(250)]) as items:
            self.assertEqual(len(list(client.pages("getRoutes.php", {}))), 250)
        self.assertEqual(items.call_count, 1)

    def test_retries_with_backoff_then_gives_up(self):
        delays, calls = [], []

        def failing():
            calls.append(1)
            raise ProviderError("down")
        with self.assertRaises(ProviderError):
            with_retries(failing, attempts=3, sleep=delays.append)
        self.assertEqual((len(calls), delays), (3, [1.0, 2.0]))
        self.assertEqual(with_retries(lambda: 5, sleep=delays.append), 5)


class CatalogTests(unittest.TestCase):
    def detail(self):
        stations = [{"id": 200, "name": "А", "lat": 61.25, "lng": 73.4, "direction": 90},
                    {"id": 201, "name": "Б", "lat": 61.26, "lng": 73.5}]
        return {"id": 32, "subroutes": [
            {"id": 71, "name": "обратно", "stations": stations[::-1], "points": [{"lat": 61.26, "lng": 73.5}, {"lat": 61.25, "lng": 73.4}]},
            {"id": 70, "name": "туда", "stations": stations, "points": []},
            {"id": 72, "stations": stations[:1]}]}

    def test_route_uses_real_geometry_and_skips_one_stop_variants(self):
        route = parse_route(86002, {"id": 32, "number": "10", "name": "Маршрут №10", "companyName": "ПАТП"}, self.detail())
        self.assertEqual((route["id"], route["number"], route["company"]), ("ST-86002-32", "10", "ПАТП"))
        self.assertEqual(len(route["subroutes"]), 2)
        self.assertEqual(route["subroutes"][0]["geometry"], [[73.5, 61.26], [73.4, 61.25]])
        self.assertEqual(route["subroutes"][1]["geometry"], [[73.4, 61.25], [73.5, 61.26]])  # fallback to stops
        self.assertEqual(route["subroutes"][0]["stations"][0]["id"], "ST-86002-201")

    def test_road_geometry_in_any_provider_shape(self):
        from transport.catalog import parse_geometry
        expected = [[73.4, 61.25], [73.41, 61.26]]
        for raw in ([{"lat": 61.25, "lng": 73.4}, {"lat": "61.26", "lng": "73.41"}],
                    [{"latitude": 61.25, "longitude": 73.4}, {"latitude": 61.26, "longitude": 73.41}],
                    [[61.25, 73.4], [61.26, 73.41]], [[73.4, 61.25], [73.41, 61.26]],
                    [61.25, 73.4, 61.26, 73.41], "61.25,73.4;61.26,73.41", "61.25 73.4, 61.26 73.41",
                    {"type": "LineString", "coordinates": expected}, {"points": [[61.25, 73.4], [61.26, 73.41]]}):
            self.assertEqual(parse_geometry(raw), expected, raw)
        encoded = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"  # Google example: (38.5,-120.2), (40.7,-120.95), (43.252,-126.453)
        self.assertEqual(parse_geometry(encoded)[0], [-120.2, 38.5])
        self.assertEqual(parse_geometry([{"lat": 61.25, "lng": 73.4}]), [])  # one point is not a line
        self.assertEqual(parse_geometry(None), [])

    def test_route_without_points_falls_back_and_is_flagged(self):
        detail = self.detail()
        route = parse_route(86002, {"id": 32}, detail)
        self.assertEqual([s["road_geometry"] for s in route["subroutes"]], [True, False])

    def test_directions_are_stable_and_new_variants_get_free_numbers(self):
        subs = [{"external_id": 70}, {"external_id": 71}, {"external_id": 90}]
        self.assertEqual(assign_directions({71: 0}, subs), {71: 0, 70: 1, 90: 2})
        self.assertEqual(assign_directions({}, subs[:2]), {70: 0, 71: 1})


class VehicleTests(unittest.TestCase):
    NOW = datetime(2026, 11, 28, 8, 0, tzinfo=LOCAL)
    DIRS = {71: ("ST-86002-32", 1)}

    def row(self, **extra):
        return dict({"srid": 71, "rid": 32, "deviceCode": "dev1", "gosNum": "А123АА86", "lat": 61.25, "lng": 73.4,
                     "speed": 20, "dir": 370, "navTime": "2026-11-28 07:59:50", "rnum": "10", "bigJump": False}, **extra)

    def test_parse_bus(self):
        with patch.object(config, "NAV_TIMEZONE", LOCAL):
            v = parse_vehicle(self.row(), self.DIRS, self.NOW)
        self.assertEqual((v["route_id"], v["direction"], v["heading"], v["gos_num"]), ("ST-86002-32", 1, 10, "А123АА86"))
        self.assertEqual(v["nav_time"], datetime(2026, 11, 28, 7, 59, 50, tzinfo=LOCAL))

    def test_surgut_utc_fix_without_offset_is_fresh(self):
        with patch.object(config, "NAV_TIMEZONE", timezone.utc):
            v = parse_vehicle(self.row(navTime="2026-11-28T02:59:50"), self.DIRS, self.NOW)
        self.assertEqual(v["nav_time"], self.NOW - timedelta(seconds=10))
        self.assertEqual(freshness(v["nav_time"], self.NOW), "fresh")

    def test_vehicle_equipment_flags_and_legacy_wifi(self):
        with patch.object(config, "NAV_TIMEZONE", LOCAL):
            equipped = parse_vehicle(self.row(flags=21, wifi=False), self.DIRS, self.NOW)
            no_equipment = parse_vehicle(self.row(flags=0), self.DIRS, self.NOW)
            legacy = parse_vehicle(self.row(wifi=True), self.DIRS, self.NOW)
        self.assertEqual((equipped["air_conditioning"], equipped["wifi"]), (True, True))
        self.assertEqual((no_equipment["air_conditioning"], no_equipment["wifi"]), (False, False))
        self.assertEqual((legacy["air_conditioning"], legacy["wifi"]), (None, True))

    def test_unknown_subroute_zero_coordinates_and_future_clock_are_dropped(self):
        self.assertIsNone(parse_vehicle(self.row(srid=5), self.DIRS, self.NOW))  # trolleybus or uncatalogued
        self.assertIsNone(parse_vehicle(self.row(lat=0, lng=0), self.DIRS, self.NOW))
        self.assertIsNone(parse_vehicle(self.row(navTime="2026-11-28 09:00:00"), self.DIRS, self.NOW))
        self.assertIsNone(parse_vehicle(self.row(navTime=None), self.DIRS, self.NOW))

    def test_gps_jump_flag_accepts_numeric_and_string_values(self):
        cases = ((0, False), ("0", False), (1, True), ("1", True), (None, False))
        for flag, expected in cases:
            with self.subTest(flag=flag), patch.object(config, "NAV_TIMEZONE", LOCAL):
                vehicle = parse_vehicle(self.row(bigJump=flag), self.DIRS, self.NOW)
                self.assertIs(vehicle["big_jump"], expected)

    def test_bad_animation_points_do_not_discard_the_fix(self):
        cases = (
            [{"lng": 73.4, "lat": "unknown"}],
            [{"lng": 73.4, "lat": float("nan")}],
            {"lng": 73.4, "lat": 61.25},
        )
        for points in cases:
            with self.subTest(points=points), patch.object(config, "NAV_TIMEZONE", LOCAL):
                vehicle = parse_vehicle(self.row(animPoints=points), self.DIRS, self.NOW)
                self.assertIsNotNone(vehicle)
                self.assertIsNone(vehicle["anim"])

    def test_latest_fix_per_device_and_freshness(self):
        a = dict(device="d", nav_time=self.NOW - timedelta(seconds=30))
        b = dict(device="d", nav_time=self.NOW - timedelta(seconds=5))
        self.assertIs(latest_per_device([a, b])[0], b)
        self.assertEqual(freshness(self.NOW - timedelta(seconds=30), self.NOW), "fresh")
        self.assertEqual(freshness(self.NOW - timedelta(seconds=config.STALE_SECONDS + 1), self.NOW), "stale")
        self.assertEqual(freshness(self.NOW - timedelta(seconds=config.LOST_SECONDS + 1), self.NOW), "lost")


class ScheduleTests(unittest.TestCase):
    def test_surgut_schedule_uses_published_route_number_and_cyrillic_type(self):
        points = [{"stationId": 101, "time": "08:12:00"}]
        client = Mock(region=86002)
        client.raw.return_value = {"type": "byTrips", "points": points}
        self.assertEqual(ScheduleLoader(client).fetch(101, 32, DAY, number="10", route_type=1), points)
        client.raw.assert_called_once_with(
            "getStationSchedulesFull.php", {"sid": 101, "rnum": "10", "rtype": "А", "date": DAY.isoformat()}
        )

    def test_published_direction_keeps_opposite_trips_separate(self):
        rows = [
            dict(route_id="R", stop_id=stop, planned_at=parse_time(stamp, DAY), element_id="1", direction=direction)
            for direction, stop, stamp in [(0, "A", "08:00"), (0, "B", "08:10"), (1, "B", "09:00"), (1, "A", "09:10")]
        ]
        calls, unplaced = build_trips(rows, {("R", 0): ["A", "B"], ("R", 1): ["B", "A"]})
        self.assertEqual([(call[1], call[3]) for call in calls], [(0, 0), (0, 1), (1, 0), (1, 1)])
        self.assertEqual(unplaced, 0)

    def test_time_shapes(self):
        at = lambda h, m, d=0: datetime(2026, 11, 28, h, m, tzinfo=LOCAL) + timedelta(days=d)
        self.assertEqual(parse_time("07:05", DAY), at(7, 5))
        self.assertEqual(parse_time("07:05:00", DAY), at(7, 5))
        self.assertEqual(parse_time({"hours": 7, "minutes": 5}, DAY), at(7, 5))
        self.assertEqual(parse_time(425, DAY), at(7, 5))          # minutes of day
        self.assertEqual(parse_time(25500, DAY), at(7, 5))        # seconds of day
        self.assertEqual(parse_time("00:20", DAY), at(0, 20, 1))  # after midnight: same service day
        self.assertEqual(parse_time("24:20", DAY), at(0, 20, 1))
        self.assertIsNone(parse_time({}, DAY))
        self.assertIsNone(parse_time("утро", DAY))

    def test_service_day_rolls_over_at_three(self):
        self.assertEqual(service_day(datetime(2026, 11, 29, 2, 30, tzinfo=LOCAL)), DAY)
        self.assertEqual(service_day(datetime(2026, 11, 29, 3, 0, tzinfo=LOCAL)), date(2026, 11, 29))

    def test_trips_from_schedule_elements_cross_midnight(self):
        seq = {("R", 0): ["A", "B", "C"], ("R", 1): ["C", "B", "A"]}
        t = lambda v: parse_time(v, DAY)
        rows = [dict(route_id="R", stop_id="A", planned_at=t("23:50"), element_id="9"),
                dict(route_id="R", stop_id="B", planned_at=t("23:58"), element_id="9"),
                dict(route_id="R", stop_id="C", planned_at=t("00:06"), element_id="9")]
        calls, unplaced = build_trips(rows, seq)
        self.assertEqual(unplaced, 0)
        self.assertEqual([(c[1], c[2], c[3]) for c in calls], [(0, "e-9", 0), (0, "e-9", 1), (0, "e-9", 2)])
        self.assertEqual(calls[2][4], datetime(2026, 11, 29, 0, 6, tzinfo=LOCAL))

    def test_without_element_ids_each_row_is_a_station_trip(self):
        calls, _ = build_trips([dict(route_id="R", stop_id="B", planned_at=parse_time("08:00", DAY), element_id=None)],
                               {("R", 0): ["A", "B"]})
        self.assertEqual(calls[0][1:4], (0, "s-B-0800", 1))
        self.assertEqual(calls[0][5], "station")


class ZoneAndAnalyticsTests(unittest.TestCase):
    def test_loss_is_difference_of_deviations(self):
        from api.losses import segment_losses
        t = lambda m: datetime(2026, 11, 28, 8, 0, tzinfo=LOCAL) + timedelta(minutes=m)
        call = lambda trip, seq, plan, fact: dict(route_id="R", direction=0, service_date=DAY, trip=trip, seq=seq,
                                                  planned_at=t(plan), actual_at=t(fact))
        calls = [call("a", 1, 0, 7), call("a", 2, 5, 15),      # 7 late at A, 10 late at B: lost 3, not 10
                 call("b", 1, 20, 22), call("b", 2, 25, 26),   # made up 1 minute: -60 kept
                 call("c", 1, 40, 40), call("c", 3, 50, 70),   # skipped stop: not a segment
                 call("d", 1, 60, 60), call("d", 2, 65, 200)]  # absurd jump: excluded
        result, excluded = segment_losses(calls)
        self.assertEqual(sorted(result[("R", 0, 2)]), [-60, 180])
        self.assertNotIn(("R", 0, 3), result)
        self.assertEqual(excluded, 1)

    def test_vehicle_stop_list_marks_passed_next_future(self):
        from api.live import stop_sequence
        t = lambda m: datetime(2026, 11, 28, 8, 0, tzinfo=LOCAL) + timedelta(minutes=m)
        calls = [dict(seq=0, planned_at=t(0), actual_at=t(2)), dict(seq=1, planned_at=t(5), actual_at=t(9)),
                 dict(seq=2, planned_at=t(10), actual_at=None), dict(seq=3, planned_at=t(15), actual_at=None)]
        forecasts = [dict(stop_id="C", forecast_at=t(13).isoformat(), forecast_delay=180)]
        rows = stop_sequence(["A", "B", "C", "D"], {"A": "А"}, calls, forecasts)
        self.assertEqual([r["status"] for r in rows], ["passed", "passed", "next", "future"])
        self.assertEqual((rows[1]["delay"], rows[2]["forecast_delay"], rows[3]["forecast_at"], rows[3]["delay"]), (240, 180, None, None))

    def test_loss_levels_and_min_sample(self):
        levels = [config.loss_level(v, 5) for v in (-30, 59, 60, 179, 180, 299, 300, 599, 600)]
        self.assertEqual(levels, ["free", "free", "slow", "slow", "busy", "busy", "jam", "jam", "standstill"])
        self.assertEqual(config.loss_level(900, config.LOSS_MIN_OBSERVATIONS - 1), "none")
        self.assertEqual(config.loss_level(None, 10), "none")

    def test_timeline_keeps_service_window_and_separates_gaps(self):
        row = lambda h, planned=0, observed=0, vehicles=0, ok=360, failed=0: dict(
            hour=h, planned=planned, observed=observed, vehicles=vehicles, polls_ok=ok, polls_failed=failed)
        hours = label_hours([row(4), row(5, 10, 8, 3), row(6, 10, 0, 0), row(7, 10, 0, 0, 10, 300), row(8), row(9, 5, 5, 2), row(23)])
        self.assertEqual([h["hour"] for h in hours], [5, 6, 7, 8, 9])  # night hours without service are cut
        self.assertEqual([h["state"] for h in hours], ["ok", "no_vehicles", "api_error", "no_service", "ok"])
        self.assertEqual(label_hours([row(1)]), [])

    def test_delay_classes_and_histogram(self):
        self.assertEqual([config.classify(v) for v in (None, -61, -60, 180, 181, 299, 300, 599, 600)],
                         ["unknown", "early", "on_time", "on_time", "small", "small", "significant", "significant", "critical"])
        bins = histogram([-700, 0, 59, 120, 2000])
        self.assertEqual(sum(b["count"] for b in bins), 5)
        self.assertEqual(bins[0]["count"], 1)
        self.assertEqual(bins[-1]["count"], 1)


if __name__ == "__main__":
    unittest.main()
