"""Import one route and its stop observations in a single PostgreSQL transaction."""
import argparse
import csv
import os
from datetime import date, datetime
from pathlib import Path




def rows(folder, name, fields):
    with (folder / (name + ".csv")).open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != fields.split():
            raise ValueError(f"{name}.csv: expected columns {fields}")
        for row in reader:
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"{name}.csv:{reader.line_num}: incorrect column count")
            yield {key: value.strip() for key, value in row.items()}


def required(value, label):
    if not value:
        raise ValueError(f"Missing {label}")
    return value


def direction(row):
    value = int(row["direction"])
    if value not in (0, 1):
        raise ValueError("direction must be 0 or 1")
    return value


def position(row):
    lon, lat = float(row["lon"]), float(row["lat"])
    if not (-180 <= lon <= 180 and -90 <= lat <= 90):
        raise ValueError("Invalid WGS84 position")
    return lon, lat


def instant(value):
    parsed = datetime.fromisoformat(value)
    if parsed.utcoffset() is None:
        raise ValueError("Timestamp requires UTC offset")
    return parsed


def read_package(folder):
    routes = list(rows(folder, "route", "id name source"))
    if len(routes) != 1 or routes[0]["source"] not in ("demo", "archive", "live"):
        raise ValueError("Expected one route with source demo, archive or live")
    route = routes[0]
    route_id = required(route["id"], "route id")
    required(route["name"], "route name")
    stops, sequence = {}, {}
    for row in rows(folder, "stops", "direction seq stop_id name lon lat"):
        seq = int(row["seq"])
        key = direction(row), seq
        stop_id = required(row["stop_id"], "stop id")
        stop = required(row["name"], "stop name"), *position(row)
        if key in sequence or (stop_id in stops and stops[stop_id] != stop):
            raise ValueError(f"Inconsistent stop {key}")
        stops[stop_id] = stop
        sequence[key] = stop_id
    if not sequence:
        raise ValueError("Missing route stops")
    for way in {key[0] for key in sequence}:
        indices = sorted(i for d, i in sequence if d == way)
        if len(indices) < 2 or indices != list(range(len(indices))):
            raise ValueError(f"Expected contiguous stop sequence from zero for direction {way}")

    from database.operational import normalize_package_ids
    stops, sequence = normalize_package_ids(folder, route, stops, sequence)
    route_id = route["id"]
    trips = {}
    for row in rows(folder, "arrivals", "service_date direction trip seq planned_at actual_at"):
        day = date.fromisoformat(row["service_date"])
        way = direction(row)
        seq = int(row["seq"])
        trip = required(row["trip"], "trip")
        observations = trips.setdefault((day, way, trip), {})
        if (way, seq) not in sequence or seq in observations:
            raise ValueError(f"Unknown or duplicate stop {way}/{seq} in trip {trip}")
        planned = instant(row["planned_at"])
        actual = instant(row["actual_at"]) if row["actual_at"] else None
        observations[seq] = planned, actual
    from database.operational import read_operations
    ops = read_operations(folder, route, stops, sequence, trips)
    passages = []
    for (day, way, trip), observations in trips.items():
        if ops["flagged"].get((day, way, trip)) in ("cancelled", "duplicate"):
            continue
        for seq, (planned, actual) in observations.items():
            if seq - 1 not in observations:
                continue
            previous_plan, previous_actual = observations[seq - 1]
            planned_seconds = (planned - previous_plan).total_seconds()
            if planned_seconds <= 0:
                raise ValueError(f"Non-increasing schedule for {trip} at {seq}")
            if actual is None or previous_actual is None:
                continue
            actual_seconds = (actual - previous_actual).total_seconds()
            if actual_seconds <= 0:
                raise ValueError(f"Non-increasing arrival times for {trip} at {seq}")
            passages.append((route_id, way, day, trip, seq, int(planned_seconds), int(actual_seconds), actual))

    vehicles = {}
    for row in rows(folder, "vehicles", "id direction lon lat observed_at"):
        vehicle = required(row["id"], "vehicle id")
        way = direction(row)
        if (way, 0) not in sequence:
            raise ValueError(f"Unknown direction for {vehicle}")
        point = (vehicle, route_id, way, *position(row), instant(row["observed_at"]))
        if vehicle not in vehicles or point[-1] > vehicles[vehicle][-1]:
            vehicles[vehicle] = point
    return route, stops, sequence, trips, passages, vehicles, ops


def save_package(connection, package):
    route, stops, sequence, trips, passages, vehicles = package[:6]
    ops = package[6] if len(package)>6 else {}
    route_id = route["id"]
    with connection.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (route_id,))
        cur.execute("SELECT source FROM routes WHERE id=%s", (route_id,))
        current = cur.fetchone()
        if current and current[0] != route["source"]:
            raise ValueError("Route already exists with a different source")
        cur.execute("""INSERT INTO routes(id,name,source) VALUES (%s,%s,%s)
                    ON CONFLICT(id) DO UPDATE SET name=excluded.name""",
                    (route_id, route["name"], route["source"]))
        cur.execute("SELECT direction,seq,stop_id FROM route_stops WHERE route_id=%s", (route_id,))
        old = {(d, seq): stop for d, seq, stop in cur.fetchall()}
        if old and old != sequence:
            raise ValueError("Changed route stop sequence requires a new route ID")
        cur.executemany("""INSERT INTO stops(id,name,geom) VALUES (%s,%s,point(%s,%s))
                        ON CONFLICT(id) DO UPDATE SET name=excluded.name,geom=excluded.geom""",
                        [(key, *stops[key]) for key in sorted(stops)])
        cur.executemany("""INSERT INTO route_stops(route_id,direction,seq,stop_id) VALUES (%s,%s,%s,%s)
                        ON CONFLICT(route_id,direction,seq) DO NOTHING""",
                        [(route_id, d, seq, stop) for (d, seq), stop in sequence.items()])
        from database.operational import save_calls
        save_calls(cur, route, trips, ops)
        # Each listed trip is a complete replacement, including corrections to missing observations.
        cur.executemany("DELETE FROM passages WHERE route_id=%s AND direction=%s AND service_date=%s AND trip=%s",
                        [(route_id, d, day, trip) for day, d, trip in trips])
        cur.executemany("""INSERT INTO passages(route_id,direction,service_date,trip,to_seq,planned_seconds,
                        actual_seconds,arrived_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""", passages)
        save_vehicle_positions(cur, vehicles.values())


def save_vehicle_positions(cursor, vehicles):
    cursor.executemany("""INSERT INTO vehicles(id,route_id,direction,geom,observed_at)
                         VALUES (%s,%s,%s,point(%s,%s),%s)
                         ON CONFLICT(id) DO UPDATE SET route_id=excluded.route_id,direction=excluded.direction,
                         geom=excluded.geom,observed_at=excluded.observed_at
                         WHERE vehicles.observed_at < excluded.observed_at""", vehicles)


def save_track_points(cursor, vehicles):
    """Keep every received position: arrivals at stops are derived from the history, not the last point."""
    cursor.executemany("""INSERT INTO gps_points(vehicle,route_id,direction,observed_at,geom)
                         VALUES (%s,%s,%s,%s,point(%s,%s)) ON CONFLICT DO NOTHING""",
                       [(v, route, way, observed, lon, lat) for v, route, way, lon, lat, observed in vehicles])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--check", action="store_true", help="Validate files without writing to PostgreSQL")
    args = parser.parse_args()
    package = read_package(args.folder)
    if not args.check:
        import psycopg
        with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
            save_package(conn, package)
    print(f"{package[0]['id']}: trips={len(package[3])}, passages={len(package[4])}, positions={len(package[5])}")


if __name__ == "__main__":
    main()




