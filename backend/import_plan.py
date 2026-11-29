"""Load the administration timetable ("план") into stop_calls for a date range.

plan.csv: route,direction,trip,stop,time,day_type
  route/stop  - identifiers of the plan source (route number, stop name) or internal ids;
                they are translated through identifier_bridge (the "мост") for --source.
  time        - local HH:MM, values over 24:00 (e.g. 24:35) belong to the same service day.
  day_type    - workday | saturday | sunday | weekend | holiday | daily.
bridge.csv (optional): source,kind,external_id,internal_id with kind route or stop.
A holiday uses "holiday" rows of the route, otherwise its "sunday"/"weekend" rows.
"""
import argparse
import os
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from import_data import rows

LOCAL = ZoneInfo("Asia/Yekaterinburg")
DAY_TYPES = {"workday": "12345", "saturday": "6", "sunday": "7", "weekend": "67", "holiday": "1234567",
             "daily": "1234567"}


def day_kind(day, holidays):
    if day in holidays:
        return "holiday"
    return "workday" if day.isoweekday() <= 5 else ("saturday" if day.isoweekday() == 6 else "sunday")


def applies(day_type, kind, has_holiday_rows):
    if day_type in ("daily", kind):
        return True
    if day_type == "weekend":
        return kind in ("saturday", "sunday") or (kind == "holiday" and not has_holiday_rows)
    return kind == "holiday" and day_type == "sunday" and not has_holiday_rows


def clock(value):
    hours, minutes = map(int, value.split(":")[:2])
    if not (0 <= hours < 30 and 0 <= minutes < 60):
        raise ValueError(f"Invalid plan time {value}")
    return timedelta(hours=hours, minutes=minutes)


def read_plan(path):
    plan = []
    for row in rows(path.parent, path.stem, "route direction trip stop time day_type"):
        if row["day_type"] not in DAY_TYPES:
            raise ValueError(f"Unknown day_type {row['day_type']}")
        if row["direction"] not in ("0", "1") or not row["trip"] or not row["stop"] or not row["route"]:
            raise ValueError(f"Incomplete plan row {row}")
        plan.append(dict(row, direction=int(row["direction"]), offset=clock(row["time"])))
    return plan


def resolve(plan, source, bridge, sequences, stop_names):
    """Translate plan identifiers to internal (route_id, direction, seq) using the bridge."""
    resolved, problems = {}, set()
    trips = {}
    for row in plan:
        trips.setdefault((row["route"], row["direction"], row["trip"], row["day_type"]), []).append(row)
    for (route, way, trip, day_type), stops in trips.items():
        route_id = bridge.get((source, "route", route), route)
        sequence = sequences.get((route_id, way))
        if not sequence:
            problems.add(f"route {route}/{way}: no mapping to a route with stops")
            continue
        position = -1
        calls = []
        for row in sorted(stops, key=lambda r: r["offset"]):
            stop_id = bridge.get((source, "stop", row["stop"]), row["stop"])
            if stop_id not in sequence:
                named = [s for s in sequence if stop_names.get(s, "").casefold() == row["stop"].casefold()]
                stop_id = named[0] if len(set(named)) == 1 else None
            seqs = [i for i, s in enumerate(sequence) if s == stop_id and i > position]
            if not seqs:
                problems.add(f"route {route}/{way}: stop '{row['stop']}' not found in the bridge or route")
                break
            position = seqs[0]
            calls.append((position, row["offset"]))
        else:
            resolved[route_id, way, trip, day_type] = calls
    return resolved, sorted(problems)


def plan_calls(resolved, first, last, holidays, now):
    routes_with_holiday = {key[0] for key in resolved if key[3] == "holiday"}
    day = first
    while day <= last:
        kind = day_kind(day, holidays)
        midnight = datetime.combine(day, time(0), LOCAL)
        for (route_id, way, trip, day_type), calls in resolved.items():
            if not applies(day_type, kind, route_id in routes_with_holiday):
                continue
            for seq, offset in calls:
                planned = midnight + offset
                yield (route_id, way, day, trip, seq, planned, f"plan-{day_type}",
                       "scheduled" if planned >= now else "missing")
        day += timedelta(days=1)


def save(conn, plan_path, source, first, last, bridge_path=None, now=None):
    now = now or datetime.now(timezone.utc)
    if bridge_path:
        conn.cursor().executemany("""INSERT INTO identifier_bridge VALUES (%s,%s,%s,%s)
            ON CONFLICT(source,kind,external_id) DO UPDATE SET internal_id=excluded.internal_id""",
            [(r["source"], r["kind"], r["external_id"], r["internal_id"])
             for r in rows(bridge_path.parent, bridge_path.stem, "source kind external_id internal_id")])
    bridge = {(s, k, e): i for s, k, e, i in conn.execute("SELECT source,kind,external_id,internal_id FROM identifier_bridge")}
    sequences, names = {}, {}
    for route_id, way, stop_id, name in conn.execute("""SELECT rs.route_id,rs.direction,rs.stop_id,s.name
            FROM route_stops rs JOIN stops s ON s.id=rs.stop_id ORDER BY rs.route_id,rs.direction,rs.seq"""):
        sequences.setdefault((route_id, way), []).append(stop_id)
        names[stop_id] = name
    resolved, problems = resolve(read_plan(plan_path), source, bridge, sequences, names)
    holidays = {d for (d,) in conn.execute("SELECT day FROM holidays WHERE day BETWEEN %s AND %s", (first, last))}
    for route_id, _, _, day_type in resolved:
        conn.execute("""INSERT INTO schedule_versions VALUES (%s,%s,%s,%s,%s) ON CONFLICT(route_id,version) DO UPDATE
            SET valid_from=least(schedule_versions.valid_from,excluded.valid_from),
                valid_to=greatest(schedule_versions.valid_to,excluded.valid_to)""",
                     (route_id, f"plan-{day_type}", first, last, DAY_TYPES[day_type]))
    calls = list(plan_calls(resolved, first, last, holidays, now))
    conn.cursor().executemany("""INSERT INTO stop_calls(route_id,direction,service_date,trip,seq,planned_at,version,status,source)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'plan')
        ON CONFLICT(route_id,direction,service_date,trip,seq) DO UPDATE
        SET planned_at=excluded.planned_at, version=excluded.version""", calls)
    return len(calls), problems


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("plan", type=Path)
    parser.add_argument("--from", dest="first", type=date.fromisoformat, required=True)
    parser.add_argument("--to", dest="last", type=date.fromisoformat, required=True)
    parser.add_argument("--source", default="admin", help="Namespace of plan identifiers in the bridge")
    parser.add_argument("--bridge", type=Path)
    args = parser.parse_args()
    if args.first > args.last:
        raise SystemExit("--from is after --to")
    import psycopg
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        from database.operational import migrate
        migrate(conn)
        count, problems = save(conn, args.plan, args.source, args.first, args.last, args.bridge)
    for problem in problems:
        print("Skipped:", problem)
    print(f"Planned stop calls: {count}")


if __name__ == "__main__":
    main()
