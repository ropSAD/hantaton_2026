"""Current map positions for one provider route in Surgut."""
import json
from urllib.request import Request, urlopen


def fetch_positions(route_id, token, uid):
    command = "getVehiclesAnimation.php"
    body = {"ct": 26, "cd": command, "reg": 86002, "t": token,
            "data": {"rids": str(route_id), "curk": 0}}
    if uid:
        body["data"]["wuid"] = uid
    req = Request("https://bus.admsurgut.ru/php/apiRequest.php?" + command,
                  data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=10) as response:
        payload = json.load(response)
    if payload["r"] != "ok":
        raise ValueError("ETP request rejected")
    data = payload["data"]
    rows = data["anims"] if isinstance(data, dict) else data
    if not isinstance(rows, list):
        raise ValueError("Invalid ETP snapshot")
    positions = []
    for row in rows:
        if str(row["rid"]) != str(route_id):
            continue
        lat, lon = float(row["lat"]), float(row["lng"])
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("Invalid ETP coordinates")
        positions.append(dict(id=str(row["deviceCode"]), route_id=route_id, route=row["rnum"],
                              lat=lat, lon=lon, nav_time=row.get("navTime")))
    return positions
