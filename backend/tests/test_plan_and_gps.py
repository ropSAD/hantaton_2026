import io
import json
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

from import_plan import applies, day_kind, plan_calls, resolve
from transport.smarttransport import SmartTransport, parse_nav_time
from match_gps import assign, split_runs, trip_segments

LOCAL = ZoneInfo("Asia/Yekaterinburg")
T0 = datetime(2026, 11, 28, 8, 0, tzinfo=LOCAL)
# Three stops about 1 km apart along a meridian near Surgut.
STOPS = [(73.40, 61.250), (73.40, 61.259), (73.40, 61.268)]


def drive(start, vehicle="bus", way=0, minutes_per_stop=3, dwell=1):
    """A vehicle sampled every 30 s that stops `dwell` minutes at each stop."""
    points, stamp = [], start
    for index, (lon, lat) in enumerate(STOPS):
        for _ in range(dwell * 2):
            points.append((vehicle, way, stamp, (lon, lat)))
            stamp += timedelta(seconds=30)
        if index + 1 < len(STOPS):
            nlon, nlat = STOPS[index + 1]
            steps = minutes_per_stop * 2
            for step in range(1, steps):
                points.append((vehicle, way, stamp, (lon, lat + (nlat - lat) * step / steps)))
                stamp += timedelta(seconds=30)
    return points


class PlanTests(unittest.TestCase):
    def test_day_kinds_and_holiday_fallback(self):
        holidays = {date(2026, 11, 4)}
        self.assertEqual(day_kind(date(2026, 11, 4), holidays), "holiday")
        self.assertEqual(day_kind(date(2026, 11, 28), holidays), "saturday")
        self.assertTrue(applies("sunday", "holiday", has_holiday_rows=False))
        self.assertFalse(applies("sunday", "holiday", has_holiday_rows=True))
        self.assertTrue(applies("weekend", "saturday", False))
        self.assertFalse(applies("workday", "holiday", False))

    def test_bridge_and_stop_name_resolve_to_sequence(self):
        plan = [dict(route="10", direction=0, trip="t1", stop="Финский", offset=timedelta(hours=8), day_type="workday"),
                dict(route="10", direction=0, trip="t1", stop="ЖД вокзал", offset=timedelta(hours=8, minutes=9),
                     day_type="workday"),
                dict(route="99", direction=0, trip="x", stop="A", offset=timedelta(hours=8), day_type="daily")]
        bridge = {("admin", "route", "10"): "ST-1-10", ("admin", "stop", "Финский"): "ST-1-200"}
        sequences = {("ST-1-10", 0): ["ST-1-200", "ST-1-201", "ST-1-202"]}
        names = {"ST-1-202": "ЖД вокзал"}
        resolved, problems = resolve(plan, "admin", bridge, sequences, names)
        self.assertEqual(resolved[("ST-1-10", 0, "t1", "workday")],
                         [(0, timedelta(hours=8)), (2, timedelta(hours=8, minutes=9))])
        self.assertEqual(len(problems), 1)
        calls = list(plan_calls(resolved, date(2026, 11, 27), date(2026, 11, 28), set(),
                                now=datetime(2026, 11, 27, 8, 5, tzinfo=LOCAL)))
        self.assertEqual(len(calls), 2)  # Friday only, Saturday has no workday trips
        self.assertEqual(calls[0][5], datetime(2026, 11, 27, 8, tzinfo=LOCAL))
        self.assertEqual(calls[0][7], "missing")
        self.assertEqual(calls[1][7], "scheduled")


class GpsMatchTests(unittest.TestCase):
    def plans(self, *starts):
        return {(0, f"trip-{i}"): {seq: start + timedelta(minutes=4 * seq) for seq in range(3)}
                for i, start in enumerate(starts)}

    def segments(self, points):
        found = []
        for run in split_runs(points):
            for arrivals in trip_segments(run["points"], STOPS):
                found.append(dict(direction=run["direction"], vehicle=run["vehicle"], arrivals=arrivals))
        return found

    def test_late_bus_matches_its_trip_and_first_stop_is_departure(self):
        segments = self.segments(drive(T0 + timedelta(minutes=12)))
        self.assertEqual(len(segments), 1)
        arrivals = segments[0]["arrivals"]
        self.assertEqual(sorted(arrivals), [0, 1, 2])
        self.assertEqual(arrivals[0], T0 + timedelta(minutes=12, seconds=30))  # leaves after the dwell
        matched, duplicates, unmatched = assign(segments, self.plans(T0, T0 + timedelta(minutes=20)))
        self.assertIn((0, "trip-0"), matched)
        self.assertFalse(duplicates or unmatched)

    def test_second_vehicle_on_same_slot_is_duplicate(self):
        points = drive(T0, "a") + drive(T0 + timedelta(minutes=1), "b")
        matched, duplicates, unmatched = assign(self.segments(points), self.plans(T0))
        self.assertEqual(len(matched), 1)
        self.assertEqual(duplicates[0][0], (0, "trip-0"))

    def test_back_to_back_trips_of_one_vehicle_are_split(self):
        points = drive(T0) + drive(T0 + timedelta(minutes=20))
        # Teleport back to the first stop between runs, as after a turn at the terminal.
        self.assertEqual(len(self.segments(points)), 2)


class SmartTransportPortalTests(unittest.TestCase):
    def test_portal_dispatcher_url_and_wrapped_animation_rows(self):
        sent = []

        def respond(request, timeout):
            sent.append(request.full_url)
            return io.BytesIO(json.dumps({"r": "ok", "data": {"anims": [{"rid": 1}]}}).encode())

        client = SmartTransport("https://bus.example/php/apiRequest.php", 86002, token="t")
        with patch("transport.smarttransport.urlopen", side_effect=respond):
            self.assertEqual(client.items("getVehiclesAnimation.php", {}), [{"rid": 1}])
        self.assertEqual(sent, ["https://bus.example/php/apiRequest.php?getVehiclesAnimation.php"])

    def test_single_object_response_becomes_one_item(self):
        client = SmartTransport("https://bus.example/php/apiRequest.php", 86002, token="t")
        with patch("transport.smarttransport.urlopen", return_value=io.BytesIO(b'{"r":"ok","data":{"id":32,"subroutes":[]}}')):
            self.assertEqual(client.items("getRouteById.php", {"id": 32}), [{"id": 32, "subroutes": []}])

    def test_bare_nav_time_uses_local_day(self):
        now = datetime(2026, 11, 28, 0, 5, tzinfo=LOCAL)
        self.assertEqual(parse_nav_time("23:59:30", LOCAL, now), datetime(2026, 11, 27, 23, 59, 30, tzinfo=LOCAL))
        self.assertEqual(parse_nav_time("00:04:00", LOCAL, now), datetime(2026, 11, 28, 0, 4, tzinfo=LOCAL))
        with self.assertRaises(ValueError):
            parse_nav_time("12:00:00", None, now)
        self.assertEqual(parse_nav_time("2026-11-28T12:00:00+05:00", None).utcoffset(), timedelta(hours=5))


if __name__ == "__main__":
    unittest.main()
