"""SmartTransport station timetables and planned calls for one service date.

The PDF leaves the request date format and the shape of "time" open, so both are handled defensively:
the date is tried as YYYY-MM-DD and then DD.MM.YYYY; "time" may be "HH:MM[:SS]", seconds or minutes of
the day, an ISO timestamp or an object with hours/minutes. Unknown shapes are counted, never guessed.

Trips: rows of one route sharing scheduleElementId form one trip (ordered by time, overnight wrap
adds a day). Without element ids every row becomes a single-stop trip: matching then works per stop
and is marked with version "station" so analytics can tell it apart.
"""
import logging
import time as time_module
from datetime import date, datetime, time, timedelta, timezone

import config

log = logging.getLogger("schedules")
SERVICE_DAY_START = time(3)  # times before 03:00 belong to the previous service day
DATE_FORMATS = ("%Y-%m-%d", "%d.%m.%Y")
SURGUT_ROUTE_TYPES = {1: "А", 3: "М"}


def parse_time(value, day):
    """Planned local time on service day `day`, or None if the shape is unknown."""
    if isinstance(value, dict):
        for key in ("time", "value", "t"):
            if key in value:
                return parse_time(value[key], day)
        hours = value.get("hours", value.get("h", value.get("hour")))
        minutes = value.get("minutes", value.get("m", value.get("minute", 0)))
        if hours is None:
            return None
        return parse_time(f"{int(hours)}:{int(minutes):02d}", day)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        seconds = int(value) if value >= 1440 else int(value) * 60  # minutes of day when small
        return datetime.combine(day, time(0), config.LOCAL) + timedelta(seconds=seconds)
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if "T" in text or (len(text) > 10 and "-" in text):
        try:
            stamp = datetime.fromisoformat(text.replace(" ", "T", 1))
        except ValueError:
            return None
        return stamp if stamp.tzinfo else stamp.replace(tzinfo=config.LOCAL)
    parts = text.split(":")
    if len(parts) not in (2, 3) or not all(p.isdigit() for p in parts):
        return None
    hours, minutes = int(parts[0]), int(parts[1])
    seconds = int(parts[2]) if len(parts) == 3 else 0
    if minutes > 59 or seconds > 59 or hours > 47:
        return None
    offset = timedelta(hours=hours, minutes=minutes, seconds=seconds)
    if hours < SERVICE_DAY_START.hour:
        offset += timedelta(days=1)  # 00:30 of a service day is the night after it
    return datetime.combine(day, time(0), config.LOCAL) + offset


def build_trips(rows, sequences):
    """rows: dicts route_id, stop_id, planned_at, element_id. sequences: {(route, direction): [stop ids]}.

    Returns list of (route_id, direction, trip, seq, planned_at, version)."""
    calls, unplaced = [], 0
    by_trip = {}
    for row in rows:
        if row.get("element_id"):
            key = (row["route_id"], row["element_id"], row.get("direction"))
        else:
            key = (row["route_id"], None, row["stop_id"], row["planned_at"])
        by_trip.setdefault(key, []).append(row)
    for key, items in by_trip.items():
        route_id = key[0]
        items.sort(key=lambda r: r["planned_at"])
        stops = [r["stop_id"] for r in items]
        # Direction whose stop list contains most of these stops in order.
        best, best_hits = None, 0
        for (route, direction), sequence in sequences.items():
            if route != route_id:
                continue
            if items[0].get("direction") is not None and direction != items[0]["direction"]:
                continue
            hits = sum(1 for s in stops if s in sequence)
            if hits > best_hits:
                best, best_hits = direction, hits
        if best is None:
            unplaced += len(items)
            continue
        sequence = sequences[route_id, best]
        single = key[1] is None
        trip = (f"s-{items[0]['stop_id']}-{items[0]['planned_at']:%H%M}" if single else f"e-{key[1]}")
        position = -1
        for row in items:
            candidates = [i for i, s in enumerate(sequence) if s == row["stop_id"] and i > position]
            if not candidates:
                unplaced += 1
                continue
            position = candidates[0]
            calls.append((route_id, best, trip, position, row["planned_at"], "station" if single else "element"))
    return calls, unplaced


class ScheduleLoader:
    def __init__(self, client, sleep=time_module.sleep):
        self.client = client
        self.sleep = sleep
        self.date_format = None

    def fetch(self, sid, rid, day, *, number=None, route_type=None):
        route_code = SURGUT_ROUTE_TYPES.get(route_type if route_type is not None else 1)
        if self.client.region == 86002 and number and route_code:
            self.date_format = DATE_FORMATS[0]
            result = self.client.raw("getStationSchedulesFull.php", {
                "sid": sid, "rnum": number, "rtype": route_code, "date": day.isoformat(),
            })
            if isinstance(result, dict) and isinstance(result.get("points"), list):
                return result["points"]
            return []
        formats = [self.date_format] if self.date_format else DATE_FORMATS
        last = None
        for fmt in formats:
            try:
                rows = self.client.items("getStationSchedules.php", {"sid": sid, "rid": rid, "date": day.strftime(fmt)})
                self.date_format = fmt
                return rows
            except Exception as error:  # noqa: BLE001 - provider rejects an unknown format with r=fail
                last = error
        raise last

    def load_day(self, conn, day, now=None):
        """Download the timetable of `day` for every catalogued (route, station) and rebuild planned calls."""
        now = now or datetime.now(timezone.utc)
        pairs = conn.execute("""SELECT DISTINCT r.id, r.external_id, s.id, s.external_id, r.number, r.route_type FROM route_stops rs
            JOIN routes r ON r.id=rs.route_id JOIN stops s ON s.id=rs.stop_id
            WHERE r.external_id IS NOT NULL AND s.external_id IS NOT NULL ORDER BY 1,3""").fetchall()
        directions = {(route, external): direction for route, external, direction in conn.execute(
            "SELECT route_id, external_id, direction FROM subroutes")}
        rows, unknown, failed = [], 0, 0
        pause = 1 / max(1, config.SCHEDULE_REQUESTS_PER_SECOND)
        for route_id, rid, stop_id, sid, number, route_type in pairs:
            try:
                items = self.fetch(sid, rid, day, number=number, route_type=route_type)
            except Exception as error:  # noqa: BLE001
                failed += 1
                log.warning("schedule %s/%s: %s", rid, sid, error)
                continue
            finally:
                self.sleep(pause)
            for item in items:
                planned = parse_time(item.get("time"), day)
                if planned is None:
                    unknown += 1
                    continue
                element = item.get("scheduleElementId")
                subroute = (item.get("subroute") or {}).get("id")
                rows.append(dict(route_id=route_id, stop_id=stop_id, planned_at=planned,
                                 element_id=str(element) if element not in (None, "", 0) else None,
                                 direction=directions.get((route_id, subroute)), ord=item.get("ord")))
        sequences = {}
        for route, direction, stop in conn.execute("SELECT route_id,direction,stop_id FROM route_stops ORDER BY route_id,direction,seq"):
            sequences.setdefault((route, direction), []).append(stop)
        calls, unplaced = build_trips(rows, sequences)
        if calls:
            with conn.transaction():
                if not failed:
                    conn.execute("DELETE FROM station_schedules WHERE service_date=%s", (day,))
                    conn.execute("""DELETE FROM stop_calls WHERE service_date=%s AND source='api' AND actual_at IS NULL""", (day,))
                conn.cursor().executemany("""INSERT INTO station_schedules(service_date,route_id,stop_id,planned_at,element_id,ord)
                VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                                          [(day, r["route_id"], r["stop_id"], r["planned_at"], r["element_id"], r["ord"]) for r in rows])
                conn.cursor().executemany("""INSERT INTO stop_calls(route_id,direction,service_date,trip,seq,planned_at,status,source,version)
                VALUES (%s,%s,%s,%s,%s,%s,%s,'api',NULL) ON CONFLICT(route_id,direction,service_date,trip,seq)
                DO UPDATE SET planned_at=excluded.planned_at WHERE stop_calls.source='api' AND stop_calls.actual_at IS NULL""",
                                          [(route, direction, day, trip, seq, planned, "scheduled" if planned >= now else "missing")
                                           for route, direction, trip, seq, planned, _ in calls])
        kinds = {c[5] for c in calls}
        return dict(day=day.isoformat(), pairs=len(pairs), rows=len(rows), calls=len(calls), unknown_time=unknown,
                    unplaced=unplaced, failed=failed, trip_mode="/".join(sorted(kinds)) or "none",
                    date_format=self.date_format)


def has_plan(conn, day):
    start = datetime.combine(day, SERVICE_DAY_START, config.LOCAL)
    return conn.execute("""SELECT EXISTS(SELECT 1 FROM station_schedules WHERE service_date=%s)
        AND EXISTS(SELECT 1 FROM collector_runs WHERE task='schedule' AND ok AND items>0
                   AND started_at >= %s AND started_at < %s)""",
                        (day, start, start + timedelta(days=1))).fetchone()[0]


def service_day(now=None):
    local = (now or datetime.now(timezone.utc)).astimezone(config.LOCAL)
    return (local - timedelta(hours=SERVICE_DAY_START.hour)).date()
