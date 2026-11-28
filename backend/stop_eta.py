"""Short-range arrival estimates when the provider has no stop forecasts."""

from datetime import timedelta
from math import atan2, cos, degrees, hypot, isfinite, radians


def projections(line, point, heading=None):
    """Return (distance from line, distance along line) in metres."""
    lon, lat = point
    scale = 111_195 * cos(radians(lat))
    points = [((x - lon) * scale, (y - lat) * 111_195) for x, y in line]
    length, candidates = 0.0, []
    for (x, y), (end_x, end_y) in zip(points, points[1:]):
        dx, dy = end_x - x, end_y - y
        segment = hypot(dx, dy)
        if not segment:
            continue
        fraction = max(0, min(1, -(x * dx + y * dy) / (segment * segment)))
        bearing = degrees(atan2(dx, dy))
        if heading is None or abs((bearing - heading + 180) % 360 - 180) <= 65:
            distance = hypot(x + fraction * dx, y + fraction * dy)
            if distance <= 65:
                candidates.append((distance, length + fraction * segment))
        length += segment
    if not candidates:
        return []
    best = min(distance for distance, _ in candidates)
    return sorted(along for distance, along in candidates if distance <= best + 10)


def estimates(vehicles, point, now):
    arrivals = []
    for v in vehicles:
        line = v["geometry"]
        speed = v["speed"]
        if not line or speed is None or not isfinite(speed) or speed < 5 or v["heading"] is None:
            continue
        bus = projections(line, (v["lon"], v["lat"]), v["heading"])
        if not bus or bus[-1] - bus[0] > 100:
            continue  # overlapping branches leave the bus position ambiguous
        position = (bus[0] + bus[-1]) / 2
        stops = projections(line, point)
        ahead = next((offset - position for offset in stops if offset >= position - 15), None)
        if ahead is None:
            continue
        seconds = max(0, ahead) / (min(speed, 30) / 3.6)
        if seconds > 20 * 60:
            continue
        arrivals.append(dict(route_id=v["route_id"], route_number=v["number"], where=v["direction_name"],
                             device=v["device"], forecast_at=(now + timedelta(seconds=seconds)).isoformat(),
                             at_terminal=False, planned_at=None, forecast_delay=None, source="gps"))
    return arrivals
