"""Synchronise routes, subroutes (directions with real geometry) and stations from SmartTransport.

IDs: route "ST-<reg>-<rid>", station "ST-<reg>-<sid>". A subroute keeps its direction number for
its whole life, new variants get the next free number. A station list that changed for a direction
already referenced by planned calls is kept and reported, because stop_calls point at its sequence.
"""
import json
import logging
from datetime import datetime, timezone

log = logging.getLogger("catalog")


def route_key(region, rid):
    return f"ST-{region}-{int(rid)}"


def stop_key(region, sid):
    return f"ST-{region}-{int(sid)}"


def _float(value):
    number = float(value)
    if number != number:
        raise ValueError("NaN coordinate")
    return number


GEOMETRY_KEYS = ("points", "path", "geometry", "line", "polyline", "track", "coords", "coordinates")


def _pair(a, b):
    """Two numbers of unknown order -> (lon, lat). Surgut-like regions: latitude 40..80, longitude 20..180."""
    a, b = _float(a), _float(b)
    # Lat comes first in the portal API ({lat, lng}); keep that order unless the first value cannot be a latitude
    # or the second one clearly is (|lat| <= 90 and smaller than the longitude, as in Surgut 61 / 73).
    if abs(a) > 90:
        return a, b
    if abs(b) > 90 or abs(a) < abs(b):
        return b, a
    return a, b


def _decode_polyline(text, precision=5):
    """Google encoded polyline -> [(lon, lat)]."""
    coords, index, lat, lon, factor = [], 0, 0, 0, 10 ** precision
    while index < len(text):
        for axis in (0, 1):
            shift = result = 0
            while True:
                byte = ord(text[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            delta = ~(result >> 1) if result & 1 else result >> 1
            if axis == 0:
                lat += delta
            else:
                lon += delta
        coords.append((lon / factor, lat / factor))
    return coords


def parse_geometry(value):
    """Road geometry in any shape the provider may use -> [[lon, lat], ...]; [] when unusable.
    Accepts lists of {lat,lng}/{lat,lon}/{latitude,longitude}, [lat,lng] pairs, a flat [lat,lng,lat,lng] list,
    "lat,lng;lat,lng" / "lat lng, lat lng" strings, GeoJSON LineString objects and encoded polylines."""
    if value is None:
        return []
    if isinstance(value, dict):
        if value.get("type") == "LineString":
            return [[float(x), float(y)] for x, y in value.get("coordinates", [])]
        for key in GEOMETRY_KEYS:
            if key in value:
                return parse_geometry(value[key])
        return []
    points = []
    try:
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return []
            if any(ch.isalpha() or ch in "?@^_`{|}~" for ch in text.replace("e-", "").replace("E-", "")):
                return [[lon, lat] for lon, lat in _decode_polyline(text)]
            sep = ";" if ";" in text else None
            parts = [p for p in (text.split(sep) if sep else text.replace(",", " ").split()) if p.strip()]
            if sep:
                pairs = [p.replace(",", " ").split() for p in parts]
            else:
                pairs = [parts[i:i + 2] for i in range(0, len(parts) - 1, 2)]
            points = [_pair(a, b) for a, b in pairs]
        elif isinstance(value, list) and value and all(isinstance(v, (int, float, str)) for v in value):
            points = [_pair(value[i], value[i + 1]) for i in range(0, len(value) - 1, 2)]
        elif isinstance(value, list):
            for p in value:
                if isinstance(p, dict):
                    lat = p.get("lat", p.get("latitude", p.get("y")))
                    lon = p.get("lng", p.get("lon", p.get("long", p.get("longitude", p.get("x")))))
                    if lat is not None and lon is not None:
                        points.append((_float(lon), _float(lat)))
                elif isinstance(p, (list, tuple)) and len(p) >= 2:
                    points.append(_pair(p[0], p[1]))
    except (TypeError, ValueError, IndexError):
        return []
    good = [[lon, lat] for lon, lat in points if -180 <= lon <= 180 and -90 <= lat <= 90 and (lon, lat) != (0, 0)]
    return good if len(good) >= 2 else []


def parse_route(region, summary, detail):
    """Normalise one getRoutes row plus its getRouteById object. Raises ValueError on unusable data."""
    rid = int(detail.get("id") or summary["id"])
    subroutes = []
    for sub in detail.get("subroutes") or []:
        stations = []
        for item in sub.get("stations") or []:
            lat, lon = _float(item["lat"]), _float(item["lng"])
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError("Invalid station coordinates")
            stations.append(dict(id=stop_key(region, item["id"]), external_id=int(item["id"]),
                                 name=str(item.get("name") or "").strip() or f"Остановка {item['id']}",
                                 description=item.get("description"), azimuth=item.get("direction"), lon=lon, lat=lat))
        points = next((g for g in (parse_geometry(sub.get(k)) for k in GEOMETRY_KEYS) if g), [])
        if len(stations) >= 2:
            subroutes.append(dict(external_id=int(sub["id"]), name=sub.get("name"), stations=stations,
                                  road_geometry=bool(points), geometry=points or [[s["lon"], s["lat"]] for s in stations]))
    if not subroutes:
        raise ValueError("Route without usable subroutes")
    pick = lambda *keys: next((summary.get(k) or detail.get(k) for k in keys if summary.get(k) or detail.get(k)), None)
    return dict(id=route_key(region, rid), external_id=rid, number=str(pick("number", "shortName") or rid),
                name=str(pick("name", "shortName", "number") or rid), from_station=pick("fromStation"),
                to_station=pick("toStation"), company=pick("companyName"), route_type=summary.get("routeTypeId"),
                subroutes=subroutes)


def assign_directions(existing, subroutes):
    """existing: {subroute external id: direction}. Keep known numbers, give new variants the next free one."""
    result, used = {}, set(existing.values())
    for sub in sorted(subroutes, key=lambda s: s["external_id"]):
        if sub["external_id"] in existing:
            result[sub["external_id"]] = existing[sub["external_id"]]
    for sub in sorted(subroutes, key=lambda s: s["external_id"]):
        if sub["external_id"] not in result:
            direction = next(n for n in range(100) if n not in used)
            used.add(direction)
            result[sub["external_id"]] = direction
    return result


def save_route(conn, route):
    """Upsert one parsed route. Returns a list of human readable warnings."""
    now = datetime.now(timezone.utc)
    warnings = []
    conn.execute("""INSERT INTO routes(id,name,source,external_id,number,from_station,to_station,company,route_type,synced_at)
        VALUES (%s,%s,'live',%s,%s,%s,%s,%s,%s,%s) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
        external_id=excluded.external_id, number=excluded.number, from_station=excluded.from_station,
        to_station=excluded.to_station, company=excluded.company, route_type=excluded.route_type, synced_at=excluded.synced_at""",
                 (route["id"], route["name"], route["external_id"], route["number"], route["from_station"],
                  route["to_station"], route["company"], route["route_type"], now))
    existing = {ext: d for ext, d in conn.execute(
        "SELECT external_id, direction FROM subroutes WHERE route_id=%s", (route["id"],))}
    directions = assign_directions(existing, route["subroutes"])
    for sub in route["subroutes"]:
        direction = directions[sub["external_id"]]
        for stop in sub["stations"]:
            conn.execute("""INSERT INTO stops(id,name,geom,external_id,description,azimuth) VALUES (%s,%s,point(%s,%s),%s,%s,%s)
                ON CONFLICT(id) DO UPDATE SET name=excluded.name, geom=excluded.geom, description=excluded.description,
                azimuth=excluded.azimuth, external_id=excluded.external_id""",
                         (stop["id"], stop["name"], stop["lon"], stop["lat"], stop["external_id"], stop["description"],
                          stop["azimuth"] if isinstance(stop["azimuth"], int) else None))
        conn.execute("""INSERT INTO subroutes(route_id,direction,external_id,name,geometry,synced_at) VALUES (%s,%s,%s,%s,%s,%s)
            ON CONFLICT(route_id,direction) DO UPDATE SET name=excluded.name, geometry=excluded.geometry, synced_at=excluded.synced_at""",
                     (route["id"], direction, sub["external_id"], sub["name"], json.dumps(sub["geometry"]), now))
        wanted = [s["id"] for s in sub["stations"]]
        current = [s for (s,) in conn.execute(
            "SELECT stop_id FROM route_stops WHERE route_id=%s AND direction=%s ORDER BY seq", (route["id"], direction))]
        if current == wanted:
            continue
        referenced = conn.execute("""SELECT EXISTS(SELECT 1 FROM stop_calls WHERE route_id=%s AND direction=%s)
            OR EXISTS(SELECT 1 FROM passages WHERE route_id=%s AND direction=%s)""",
                                  (route["id"], direction, route["id"], direction)).fetchone()[0]
        if current and referenced:
            warnings.append(f"{route['number']}/{sub['external_id']}: stop list changed, kept the old one "
                            f"because planned calls refer to it")
            continue
        conn.execute("DELETE FROM route_stops WHERE route_id=%s AND direction=%s", (route["id"], direction))
        conn.cursor().executemany("INSERT INTO route_stops(route_id,direction,seq,stop_id) VALUES (%s,%s,%s,%s)",
                                  [(route["id"], direction, seq, stop) for seq, stop in enumerate(wanted)])
    return warnings


def sync(conn, client, route_ids=(), route_types=None):
    """Download the catalogue. Returns (number of routes saved, warnings)."""
    from transport.smarttransport import with_retries
    summaries = list(with_retries(lambda: list(client.pages("getRoutes.php", {}))))
    if route_ids:
        summaries = [s for s in summaries if int(s["id"]) in set(route_ids)]
    if route_types:
        buses = [s for s in summaries if s.get("routeTypeId") in (None, *route_types)]
        if summaries and not buses:
            log.warning("no route has routeTypeId in %s; keeping all %s routes (check SMARTTRANSPORT_ROUTE_TYPES)",
                        sorted(route_types), len(summaries))
        else:
            summaries = buses
    saved, warnings = 0, []
    for summary in summaries:
        try:
            details = with_retries(lambda: client.items("getRouteById.php", {"id": int(summary["id"])}))
            detail = next((d for d in details if int(d.get("id") or summary["id"]) == int(summary["id"])), None)
            if detail is None:
                raise ValueError("no route object")
            route = parse_route(client.region, summary, detail)
            sub_keys = {int(s["id"]): list(s) for s in detail.get("subroutes") or [] if "id" in s}
        except (KeyError, TypeError, ValueError) as error:
            warnings.append(f"route {summary.get('id')}: skipped ({error})")
            continue
        with conn.transaction():
            warnings += save_route(conn, route)
        for sub in route["subroutes"]:
            if not sub["road_geometry"]:
                warnings.append(f"route {route['number']} subroute {sub['external_id']}: no road geometry in getRouteById, "
                                f"drawn stop-to-stop (keys: {sorted(k for k in sub_keys.get(sub['external_id'], []))})")
        saved += 1
    for warning in warnings:
        log.warning(warning)
    return saved, warnings


def directions_by_subroute(conn):
    """{subroute external id: (route id, direction)} for mapping vehicles (srid) to directions."""
    return {ext: (route, direction) for ext, route, direction in
            conn.execute("SELECT external_id, route_id, direction FROM subroutes")}
