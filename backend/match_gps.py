"""Derive actual stop arrivals of planned trips from collected GPS tracks (plan vs fact).

Input: stop_calls filled by import_plan.py and gps_points filled by collector.py.
A vehicle track is cut into runs, defective samples are dropped by inspect_signals, stop entries
(25-50 m circle) are found by extract_arrivals, and each run is matched to the planned trip of the
same direction with the smallest median deviation. A second vehicle on an already served trip is a
duplicate run ("сдвоенный рейс"); a run without a plan within the window stays unmatched.
"""
import argparse
import os
from datetime import date, datetime, time, timedelta, timezone
from statistics import median
from zoneinfo import ZoneInfo

import config
from database.operational import distance_metres, extract_arrivals, inspect_signals

LOCAL = config.LOCAL
RUN_GAP = timedelta(minutes=20)
MATCH_WINDOW = 30 * 60
DUPLICATE_WINDOW = 5 * 60
RADIUS = config.STOP_RADIUS_METRES


def split_runs(points):
    """points: (vehicle, direction, stamp, (lon, lat)). A run ends on a direction change or a long gap."""
    runs, current = [], None
    for vehicle, way, stamp, coords in sorted(points, key=lambda p: (p[0], p[2])):
        if current and current["vehicle"] == vehicle and current["direction"] == way \
                and stamp - current["points"][-1][0] <= RUN_GAP:
            current["points"].append((stamp, coords))
        else:
            current = dict(vehicle=vehicle, direction=way, points=[(stamp, coords)])
            runs.append(current)
    return runs


def departure_time(points, target, entered):
    """The first stop is a departure: take the last sample of the stay inside the circle."""
    last = entered
    for stamp, coords in points:
        if stamp < entered:
            continue
        if distance_metres(coords, target) > RADIUS:
            break
        last = stamp
    return last


def trip_segments(points, targets):
    """Several consecutive trips in one direction (no gap) are split at the terminal stop."""
    segments, rest = [], list(points)
    while rest:
        found = extract_arrivals(rest, targets, RADIUS)
        if not found:
            break
        if 0 in found:
            found[0] = departure_time(rest, targets[0], found[0])
        if len(found) >= 2:  # a single stop touch is not a trip
            segments.append(found)
        if max(found) != len(targets) - 1:
            break
        end = found[max(found)]
        # Skip the layover at the terminal before looking for the next trip.
        remaining = [p for p in rest if p[0] > end]
        while remaining and distance_metres(remaining[0][1], targets[-1]) <= RADIUS:
            remaining.pop(0)
        if len(remaining) == len(rest):
            break
        rest = remaining
    return segments


EARLY_PENALTY = 3


def score(arrivals, plan):
    """Median deviation; running ahead costs 3x, so a bus 12 min late at a 20 min headway stays on its
    own trip instead of being read as the next trip 8 min early ("выбежавший вперёд")."""
    deltas = [(stamp - plan[seq]).total_seconds() for seq, stamp in arrivals.items() if seq in plan]
    return median(d if d >= 0 else -d * EARLY_PENALTY for d in deltas) if deltas else None


def assign(segments, plans):
    """segments: dicts with direction and arrivals {seq: stamp}; plans: {(direction, trip): {seq: planned}}.
    Returns matched {(direction, trip): segment}, duplicates [(key, segment)] and unmatched segments."""
    pairs = []
    for index, segment in enumerate(segments):
        for key, plan in plans.items():
            if key[0] != segment["direction"]:
                continue
            value = score(segment["arrivals"], plan)
            if value is not None and value <= MATCH_WINDOW:
                pairs.append((value, index, key))
    matched, used = {}, set()
    for value, index, key in sorted(pairs, key=lambda p: (p[0], p[1], p[2])):
        if index in used or key in matched:
            continue
        matched[key] = segments[index]
        used.add(index)
    duplicates, unmatched = [], []
    for index, segment in enumerate(segments):
        if index in used:
            continue
        close = [(value, key) for value, i, key in pairs if i == index and key in matched
                 and (score(segment["arrivals"], {s: t for s, t in matched[key]["arrivals"].items()}) or 1e9)
                 <= DUPLICATE_WINDOW]
        if close:
            duplicates.append((min(close)[1], segment))
        else:
            unmatched.append(segment)
    return matched, duplicates, unmatched


def service_window(day):
    start = datetime.combine(day, time(3), LOCAL)
    return start, start + timedelta(days=1)


def match_day(conn, route_id, day, now=None, since=None):
    """since: only look at GPS after this moment (online mode); trips already matched keep their facts."""
    now = now or datetime.now(timezone.utc)
    targets = {}
    for way, lon, lat in conn.execute("""SELECT rs.direction, s.geom[0], s.geom[1] FROM route_stops rs
            JOIN stops s ON s.id=rs.stop_id WHERE rs.route_id=%s ORDER BY rs.direction, rs.seq""", (route_id,)):
        targets.setdefault(way, []).append((lon, lat))
    plans, existing = {}, {}
    for way, trip, seq, planned, actual, source in conn.execute("""SELECT direction,trip,seq,planned_at,actual_at,source
            FROM stop_calls WHERE route_id=%s AND service_date=%s AND status NOT IN ('cancelled','duplicate')""",
                                                                  (route_id, day)):
        plans.setdefault((way, trip), {})[seq] = planned
        existing[way, trip, seq] = actual, source
    start, end = service_window(day)
    if since and since > start:
        start = since
    points = [(v, way, stamp, (lon, lat)) for v, way, stamp, lon, lat in conn.execute(
        """SELECT vehicle,direction,observed_at,geom[0],geom[1] FROM gps_points
           WHERE route_id=%s AND observed_at>=%s AND observed_at<%s AND NOT big_jump""", (route_id, start, end))]
    segments = []
    for run in split_runs(points):
        line = targets.get(run["direction"])
        if not line or len(line) < 2:
            continue
        usable, flags = inspect_signals(run["points"], line)
        for arrivals in trip_segments(usable, line):
            segments.append(dict(direction=run["direction"], vehicle=run["vehicle"], arrivals=arrivals, flags=flags))
    matched, duplicates, unmatched = assign(segments, plans)
    updated = 0
    for (way, trip), segment in matched.items():
        conn.execute("DELETE FROM gps_quality WHERE route_id=%s AND direction=%s AND service_date=%s AND trip=%s",
                     (route_id, way, day, trip))
        lo, hi = min(segment["arrivals"].values()), max(segment["arrivals"].values())
        flags = {(stamp, flag): details for stamp, flag, details in segment["flags"] if lo <= stamp <= hi}
        for (stamp, flag), details in flags.items():
            conn.execute("INSERT INTO gps_quality VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                         (route_id, way, day, trip, stamp, flag, details))
        for seq, stamp in segment["arrivals"].items():
            actual, source = existing.get((way, trip, seq), (None, None))
            if (way, trip, seq) not in existing or (actual is not None and source != "gps"):
                continue  # an operator's own fact has priority over the GPS estimate
            planned = plans[way, trip][seq]
            conn.execute("""UPDATE stop_calls SET actual_at=%s, status=%s, source='gps', vehicle=%s
                WHERE route_id=%s AND direction=%s AND service_date=%s AND trip=%s AND seq=%s""",
                         (stamp, "early" if stamp < planned else "observed", segment["vehicle"], route_id, way, day, trip, seq))
            updated += 1
    for (way, trip), segment in duplicates:
        stamp = min(segment["arrivals"].values())
        conn.execute("INSERT INTO gps_quality VALUES (%s,%s,%s,%s,%s,'duplicate_run',%s) ON CONFLICT DO NOTHING",
                     (route_id, way, day, trip, stamp, f"second vehicle {segment['vehicle']} on the same trip"))
    # Past planned calls without a fact are no longer "scheduled".
    conn.execute("""UPDATE stop_calls SET status='missing' WHERE route_id=%s AND service_date=%s
        AND status='scheduled' AND actual_at IS NULL AND planned_at < %s""",
                 (route_id, day, now - timedelta(minutes=30)))
    return dict(route=route_id, day=day.isoformat(), runs=len(segments), matched=len(matched),
                duplicates=len(duplicates), unmatched=len(unmatched), calls=updated)


def match_all(conn, day, since=None):
    start, end = service_window(day)
    if since and since > start:
        start = since
    routes = [r for (r,) in conn.execute("SELECT DISTINCT route_id FROM gps_points WHERE observed_at>=%s AND observed_at<%s",
                                         (start, end))]
    results = []
    for route in sorted(routes):
        with conn.transaction():
            results.append(match_day(conn, route, day, since=since))
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--date", type=date.fromisoformat, help="Service date, default today in Surgut")
    parser.add_argument("--route", help="Internal route id, default every route with GPS points")
    args = parser.parse_args()
    import psycopg
    day = args.date or datetime.now(LOCAL).date()
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        from database.operational import migrate
        migrate(conn)
        results = [match_day(conn, args.route, day)] if args.route else match_all(conn, day)
    for result in results:
        print(result)


if __name__ == "__main__":
    main()
