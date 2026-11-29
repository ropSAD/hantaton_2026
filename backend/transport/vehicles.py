"""Vehicle positions from getVehiclesAnimation: parsing, freshness and storage."""
import json
from datetime import datetime, timedelta, timezone

import config
from transport.smarttransport import parse_nav_time

# Equipment bits used by the Surgut SmartTransport portal.
WIFI_FLAG = 1 << 2
AIR_CONDITIONING_FLAG = 1 << 4


def _bool(value):
    return None if value is None else bool(value)


def parse_vehicle(item, directions, now):
    """One API row -> dict, or None when it cannot be placed on a known route.

    directions: {subroute external id: (route id, direction)}; rows of other transport types or unknown
    subroutes are dropped, so only catalogued buses appear on the map.
    """
    try:
        srid = int(item["srid"])
        route_id, direction = directions[srid]
        device = str(item["deviceCode"]).strip()
        if not device:
            return None
        lat, lon = float(item["lat"]), float(item["lng"])
        if not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
            return None
        observed = parse_nav_time(item.get("navTime"), config.NAV_TIMEZONE, now)
    except (KeyError, TypeError, ValueError):
        return None
    if observed > now + timedelta(minutes=5):
        return None  # device clock in the future: cannot be trusted
    flags = item.get("flags")
    flags = flags if type(flags) is int and flags >= 0 else None
    wifi = _bool(item.get("wifi"))
    air_conditioning = None
    if flags is not None:
        wifi = bool(flags & WIFI_FLAG) or bool(wifi)
        air_conditioning = bool(flags & AIR_CONDITIONING_FLAG)
    anim = item.get("animPoints")
    if isinstance(anim, list):
        try:
            anim = [[float(p["lng"]), float(p["lat"])] for p in anim]
        except (KeyError, TypeError, ValueError, OverflowError):
            anim = None
        if anim and any(not (-180 <= lng <= 180 and -90 <= lat <= 90) for lng, lat in anim):
            anim = None
    else:
        anim = None
    return dict(device=device, gos_num=(item.get("gosNum") or "").strip() or None, route_id=route_id,
                direction=direction, route_number=str(item.get("rnum") or "") or None, lon=lon, lat=lat,
                speed=float(item["speed"]) if item.get("speed") is not None else None,
                heading=int(item["dir"]) % 360 if item.get("dir") is not None else None,
                nav_time=observed, big_jump=item.get("bigJump") in (1, "1"), state_id=item.get("stateId"),
                low_floor=_bool(item.get("lowFloor")), wifi=wifi, air_conditioning=air_conditioning, anim=anim or None)


def latest_per_device(vehicles):
    best = {}
    for v in vehicles:
        if v["device"] not in best or best[v["device"]]["nav_time"] < v["nav_time"]:
            best[v["device"]] = v
    return list(best.values())


def freshness(nav_time, now):
    """fresh | stale (last known position) | lost (hidden from the map)."""
    age = (now - nav_time).total_seconds()
    return "fresh" if age <= config.STALE_SECONDS else "stale" if age <= config.LOST_SECONDS else "lost"


def save(conn, vehicles, received_at=None):
    received_at = received_at or datetime.now(timezone.utc)
    rows = [(v["device"], v["gos_num"], v["route_id"], v["direction"], v["route_number"], v["lon"], v["lat"],
             v["speed"], v["heading"], v["nav_time"], received_at, v["big_jump"], v["state_id"], v["low_floor"],
             v["wifi"], v.get("air_conditioning"), json.dumps(v["anim"]) if v["anim"] else None) for v in vehicles]
    cur = conn.cursor()
    cur.executemany("""INSERT INTO vehicles_live(device,gos_num,route_id,direction,route_number,lon,lat,speed,heading,
        nav_time,received_at,big_jump,state_id,low_floor,wifi,air_conditioning,anim)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
        ON CONFLICT(device) DO UPDATE SET gos_num=excluded.gos_num, route_id=excluded.route_id, direction=excluded.direction,
        route_number=excluded.route_number, lon=excluded.lon, lat=excluded.lat, speed=excluded.speed, heading=excluded.heading,
        nav_time=excluded.nav_time, received_at=excluded.received_at, big_jump=excluded.big_jump, state_id=excluded.state_id,
        low_floor=excluded.low_floor, wifi=excluded.wifi, air_conditioning=excluded.air_conditioning, anim=excluded.anim
        WHERE vehicles_live.nav_time <= excluded.nav_time""", rows)
    # History: a repeated navTime of one device is the same fix, not a new observation.
    cur.executemany("""INSERT INTO gps_points(vehicle,route_id,direction,observed_at,geom,speed,heading,big_jump)
        VALUES (%s,%s,%s,%s,point(%s,%s),%s,%s,%s) ON CONFLICT DO NOTHING""",
                    [(v["device"], v["route_id"], v["direction"], v["nav_time"], v["lon"], v["lat"], v["speed"],
                      v["heading"], v["big_jump"]) for v in vehicles])
    return len(rows)


def poll(conn, client, directions, now=None):
    """One snapshot of all catalogued routes. Returns (saved, skipped)."""
    now = now or datetime.now(timezone.utc)
    route_ids = sorted({int(r) for (r,) in conn.execute("SELECT external_id FROM routes WHERE external_id IS NOT NULL")})
    parsed, skipped = [], 0
    for offset in range(0, len(route_ids), 50):
        rows = client.items("getVehiclesAnimation.php", {"rids": ",".join(map(str, route_ids[offset:offset + 50])), "curk": 0})
        for item in rows:
            vehicle = parse_vehicle(item, directions, now)
            if vehicle is None:
                skipped += 1
            else:
                parsed.append(vehicle)
    vehicles = latest_per_device(parsed)
    with conn.transaction():
        save(conn, vehicles, now)
    return len(vehicles), skipped
