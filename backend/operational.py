"""Optional operational data accompanying authoritative per-trip CSV snapshots."""
from datetime import date, datetime, timezone
from math import asin, cos, radians, sin, sqrt
from pathlib import Path

def migrate(connection):
    for name in ("operational.sql", "realtime.sql"):
        connection.execute(Path(__file__).with_name(name).read_text(encoding="utf-8-sig"))


def distance_metres(a, b):
    lon, lat = map(radians, a)
    lon2, lat2 = map(radians, b)
    h = sin((lat2-lat)/2)**2 + cos(lat)*cos(lat2)*sin((lon2-lon)/2)**2
    return 12742000 * asin(sqrt(min(1, h)))


def extract_arrivals(points, targets, radius=35):
    """Emit the first sample in each stop circle in route order for an assigned trip."""
    if not 25 <= radius <= 50:
        raise ValueError("GPS stop radius must be between 25 and 50 m")
    found = {}
    next_seq = 0
    previous = None
    for stamp, coords in sorted(points):
        if previous and previous[0] == stamp:
            if previous[1] != coords:
                raise ValueError("Conflicting positions at one timestamp")
            continue
        inside = [seq for seq in range(next_seq, len(targets))
                  if distance_metres(coords, targets[seq]) <= radius]
        if inside:
            seq = inside[0]
            # Loops may revisit the same coordinates. Do not assign a second call until exit.
            if previous is None or distance_metres(previous[1], targets[seq]) > radius:
                found[seq] = stamp
                next_seq = seq+1
        previous = stamp, coords
    return found


def read_operations(folder, route, stops, sequence, trips):
    from import_data import rows, instant, position
    def optional(name, fields):
        return rows(folder, name, fields) if (folder/(name+".csv")).exists() else []
    bridges = {}
    for row in optional("identifiers", "source kind external_id internal_id"):
        key = row["source"], row["kind"], row["external_id"]
        if not all(row.values()) or key in bridges:
            raise ValueError("Invalid or duplicate identifier bridge")
        bridges[key] = row["internal_id"]
    calendars = {}
    for row in optional("calendars","version valid_from valid_to weekdays"):
        start,end = map(date.fromisoformat,(row["valid_from"],row["valid_to"]))
        version,week = row["version"],row["weekdays"]
        if not version or version in calendars or start>end or not week or set(week)-set("1234567"):
            raise ValueError("Invalid schedule calendar")
        calendars[version] = start,end,week
    exceptions = {}
    for row in optional("exceptions","version service_date runs"):
        key = row["version"],date.fromisoformat(row["service_date"])
        if key[0] not in calendars or key in exceptions or row["runs"] not in ("0","1"):
            raise ValueError("Invalid calendar exception")
        exceptions[key] = row["runs"]=="1"
    def trip_key(row):
        key = date.fromisoformat(row["service_date"]),int(row["direction"]),row["trip"]
        if key not in trips:
            raise ValueError(f"Unknown trip {key}")
        return key
    versions, flagged = {}, {}
    for row in optional("trip_status","service_date direction trip version status"):
        key=trip_key(row)
        ver=row["version"]
        if ver not in calendars or key in versions or row["status"] not in ("scheduled","cancelled","duplicate"):
            raise ValueError("Invalid trip status/version")
        start,end,week=calendars[ver]
        day=key[0]
        if not start<=day<=end or not exceptions.get((ver,day),str(day.isoweekday()) in week):
            raise ValueError(f"Trip outside calendar {key}")
        flagged[key],versions[key]=row["status"],ver
    if calendars and set(versions)!=set(trips):
        raise ValueError("Every listed trip must specify a schedule version")
    forecasts={}
    for row in optional("forecasts","service_date direction trip seq forecast_at"):
        key=trip_key(row)
        seq=int(row["seq"])
        if seq not in trips[key] or (key,seq) in forecasts:
            raise ValueError("Unknown or duplicate forecast stop")
        forecasts[key,seq]=instant(row["forecast_at"])
    gps={}
    for row in optional("gps","service_date direction source external_trip lon lat observed_at"):
        external=(row["source"],"trip",row["external_trip"])
        if external not in bridges:
            raise ValueError("Unmapped source trip identifier")
        key=trip_key(dict(row,trip=bridges[external]))
        gps.setdefault(key,[]).append((instant(row["observed_at"]),position(row)))
    estimates={}
    quality={}
    for key,signals in gps.items():
        way=key[1]
        targets=[stops[sequence[way,seq]][1:] for seq in sorted(seq for w,seq in sequence if w==way)]
        usable, quality[key] = inspect_signals(signals,targets)
        for seq,stamp in extract_arrivals(usable,targets).items():
            if seq in trips[key] and trips[key][seq][1] is None:
                trips[key][seq]=trips[key][seq][0],stamp
                estimates[key,seq]=True
    return dict(calendars=calendars,exceptions=exceptions,bridges=bridges,flagged=flagged,
                versions=versions,forecasts=forecasts,estimates=estimates,quality=quality)


def save_calls(cur, route, trips, ops):
    rid = route["id"]
    for version,(start,end,days) in ops.get("calendars",{}).items():
        cur.execute("""INSERT INTO schedule_versions VALUES(%s,%s,%s,%s,%s)
            ON CONFLICT(route_id,version) DO UPDATE SET valid_from=excluded.valid_from,
            valid_to=excluded.valid_to,weekdays=excluded.weekdays""",(rid,version,start,end,days))
        cur.execute("DELETE FROM calendar_exceptions WHERE route_id=%s AND version=%s",(rid,version))
    cur.executemany("INSERT INTO calendar_exceptions VALUES (%s,%s,%s,%s)",
        [(rid,*key,runs) for key,runs in ops.get("exceptions",{}).items()])
    cur.executemany("""INSERT INTO identifier_bridge VALUES (%s,%s,%s,%s)
        ON CONFLICT(source,kind,external_id) DO UPDATE SET internal_id=excluded.internal_id""",
        [(*key,value) for key,value in ops.get("bridges",{}).items()])
    calls=[]
    for key, observations in trips.items():
        day,way,trip=key
        cur.execute("DELETE FROM stop_calls WHERE route_id=%s AND direction=%s AND service_date=%s AND trip=%s",
                    (rid,way,day,trip))
        cur.execute("DELETE FROM gps_quality WHERE route_id=%s AND direction=%s AND service_date=%s AND trip=%s",
                    (rid,way,day,trip))
        cur.executemany("INSERT INTO gps_quality VALUES (%s,%s,%s,%s,%s,%s,%s)",
                        [(rid,way,day,trip,*flag) for flag in ops.get("quality",{}).get(key,[])])
        last_delay = None
        now = datetime.now(timezone.utc)
        for seq,(plan,actual) in sorted(observations.items()):
            flag=ops.get("flagged",{}).get(key)
            forecast=ops.get("forecasts",{}).get((key,seq))
            if flag in ("cancelled","duplicate"):
                status=flag
                actual=forecast=None
            elif actual is not None:
                status="early" if actual<plan else "observed"
                last_delay = actual - plan
            else:
                status="scheduled" if route["source"]=="live" and (forecast or plan) >= now else "missing"
                if forecast is None and status=="scheduled" and last_delay is not None:
                    forecast=plan+last_delay
            source="gps" if (key,seq) in ops.get("estimates",{}) else route["source"]
            calls.append((rid,way,day,trip,seq,plan,actual,forecast,ops.get("versions",{}).get(key),status,source))
    cur.executemany("""INSERT INTO stop_calls(route_id,direction,service_date,trip,seq,
        planned_at,actual_at,forecast_at,version,status,source) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",calls)

def normalize_package_ids(folder, route, stops, sequence):
    """Translate supplier route/stop keys only when a package declares a namespace."""
    from import_data import rows
    if not (folder/"identifier_source.csv").exists():
        return stops, sequence
    declaration = list(rows(folder, "identifier_source", "source"))
    if len(declaration) != 1 or not declaration[0]["source"]:
        raise ValueError("Expected one identifier source")
    namespace = declaration[0]["source"]
    mapping = {(r["kind"], r["external_id"]): r["internal_id"]
               for r in rows(folder,"identifiers","source kind external_id internal_id")
               if r["source"] == namespace}
    def to_internal(kind, external):
        try:
            return mapping[kind, external]
        except KeyError:
            raise ValueError(f"Missing {kind} mapping for {namespace}/{external}") from None
    route["id"] = to_internal("route",route["id"])
    converted = {}
    for original,stop in stops.items():
        canonical = to_internal("stop",original)
        if canonical in converted and converted[canonical]!=stop:
            raise ValueError("Conflicting locations mapped to one stop")
        converted[canonical]=stop
    return converted,{key:to_internal("stop", stop_id) for key,stop_id in sequence.items()}


def line_distance_metres(coords, targets):
    """Distance to the stop-to-stop polyline, locally projected near the received position."""
    lng, lat = coords
    k = 111320 * cos(radians(lat))
    points = [((lon-lng)*k,(y-lat)*111320) for lon,y in targets]
    best = float("inf")
    for (ax,ay),(bx,by) in zip(points,points[1:]):
        dx,dy=bx-ax,by-ay
        length2=dx*dx+dy*dy
        t=max(0,min(1,-(ax*dx+ay*dy)/length2)) if length2 else 0
        best=min(best,((ax+t*dx)**2+(ay+t*dy)**2)**0.5)
    return best


def inspect_signals(points,targets):
    """Split gaps at 3 min and report frozen/off-line samples separately from missing service."""
    flags=[]
    usable=[]
    last=None
    anchor=None
    for stamp,coords in sorted(points):
        if last and last[0]==stamp:
            if last[1]!=coords:
                raise ValueError("Conflicting positions at one timestamp")
            continue
        if last and (stamp-last[0]).total_seconds()>180:
            flags.append((stamp,"gap",f"{int((stamp-last[0]).total_seconds())} s without a signal"))
            anchor=None
        if anchor is None or distance_metres(coords,anchor[1])>15:
            anchor=stamp,coords
        frozen=(stamp-anchor[0]).total_seconds()>=300
        if frozen:
            flags.append((stamp,"stuck","within 15 m for at least 300 s"))
        distance=line_distance_metres(coords,targets)
        outside=distance>250
        if outside:
            flags.append((stamp,"off_route",f"{round(distance)} m from reference polyline"))
        if not frozen and not outside:
            usable.append((stamp,coords))
        last=stamp,coords
    return usable,flags

