"""Published departure times from the Surgut administration winter workbooks."""

import json
from functools import lru_cache
from pathlib import Path

from transport.schedules import parse_time


@lru_cache(maxsize=1)
def timetable():
    return json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))


def departures(stop_id, routes, day, holiday):
    data = timetable()
    kind = ("holiday" if holiday else "saturday" if day.weekday() == 5 else
            "sunday" if day.weekday() == 6 else "weekday")
    day_key = day.isoformat()
    route_numbers = {route["id"]: route["number"] for route in routes}
    times = set()
    for period in data["periods"]:
        route = period["route"]
        if route not in route_numbers or period["stop"] != stop_id:
            continue
        if kind not in period["days"] or not period["valid_from"] <= day_key <= period["valid_to"]:
            continue
        for value in period["times"]:
            stamp = parse_time(value, day)
            if stamp is not None:
                times.add((route, stamp))
    return [dict(route_id=route, number=route_numbers[route], trip=None, planned_at=stamp,
                 actual_at=None, status="planned", delay=None, source="municipal") for route, stamp in sorted(times)]
