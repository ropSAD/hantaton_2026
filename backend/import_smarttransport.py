"""Import routes, stops and current vehicle positions from SmartTransport API v10."""
import argparse
import json
import os
import time
from datetime import datetime
from hashlib import sha256
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from import_data import position, save_package, save_vehicle_positions


class ProviderError(Exception):
    pass


class SmartTransport:
    def __init__(self, base_url, region, token="", user="", password=""):
        url = urlsplit(base_url)
        if url.scheme not in {"http", "https"} or not url.hostname or url.query or url.fragment or url.username:
            raise ValueError("Set SMARTTRANSPORT_API_URL to the API base URL without credentials or parameters")
        if not token and not (user and password):
            raise ValueError("Set SMARTTRANSPORT_TOKEN or SMARTTRANSPORT_USER and SMARTTRANSPORT_PASSWORD")
        self.base_url = base_url.rstrip("/")
        self.region = region
        self.fixed_token = token
        self.session_token = token
        self.user = user
        self.password = password

    def request(self, controller, command, data):
        body = {"t": self.session_token, "ct": controller, "cd": command, "reg": self.region, "data": data}
        request = Request(f"{self.base_url}/{command}", json.dumps(body).encode(),
                          {"Content-Type": "application/json", "Accept": "application/json"})
        try:
            with urlopen(request, timeout=20) as response:
                message = json.load(response)
        except HTTPError as error:
            raise ProviderError(f"{command}: HTTP {error.code}") from None
        except (URLError, TimeoutError, ValueError) as error:
            raise ProviderError(f"{command}: {type(error).__name__}") from None
        if not isinstance(message, dict) or message.get("r") not in ("ok", "fail", "denied", "no auth"):
            raise ProviderError(f"{command}: unexpected API response")
        return message

    def login(self):
        self.session_token = ""
        message = self.request(0, "login", {"user": self.user, "pass": self.password})
        data = message.get("data")
        if message["r"] != "ok" or not isinstance(data, dict) or not isinstance(data.get("token"), str) or not data["token"]:
            raise ProviderError(f"login: {message['r']} without a session token")
        self.session_token = data["token"]

    def items(self, command, data):
        if not self.session_token:
            self.login()
        message = self.request(26, command, data)
        if message["r"] == "no auth" and not self.fixed_token:
            self.login()
            message = self.request(26, command, data)
        if message["r"] != "ok":
            raise ProviderError(f"{command}: API status {message['r']}")
        items = message.get("data")
        if not isinstance(items, list) or any(not isinstance(item, dict) for item in items):
            raise ProviderError(f"{command}: expected an array of objects")
        return items

    def pages(self, command, data):
        size = 100
        previous = None
        for skip in range(0, size * 1000, size):
            page = self.items(command, dict(data, skip=skip, take=size))
            if len(page) > size or (page and page == previous):
                raise ProviderError(f"{command}: provider did not advance pagination")
            yield from page
            if len(page) < size:
                return
            previous = page
        raise ProviderError(f"{command}: pagination limit exceeded")


def route_package(region, route):
    route_id = f"ST-{region}-{int(route['id'])}"
    name = route.get("name") or route.get("shortName") or route.get("number") or route_id
    directions, stops, sequence = {}, {}, {}
    subroutes = sorted(route["subroutes"], key=lambda entry: int(entry["id"]))
    if not 1 <= len(subroutes) <= 2:
        raise ValueError("Expected one or two subroutes")
    for way, subroute in enumerate(subroutes):
        subroute_id = int(subroute["id"])
        if subroute_id in directions or len(subroute["stations"]) < 2:
            raise ValueError("Incomplete or repeated subroute")
        directions[subroute_id] = way
        for seq, item in enumerate(subroute["stations"]):
            stop_id = f"ST-{region}-{int(item['id'])}"
            stop = (item["name"], *position({"lon": item["lng"], "lat": item["lat"]}))
            if not isinstance(stop[0], str) or not stop[0].strip():
                raise ValueError("Missing station name")
            if stop_id in stops and stops[stop_id] != stop:
                raise ValueError("Inconsistent station data")
            stops[stop_id] = stop
            sequence[way, seq] = stop_id
    package = {"id": route_id, "name": str(name), "source": "live"}, stops, sequence, {}, [], {}
    return package, directions


def load_catalog(client, requested_ids):
    route_ids = requested_ids or sorted({int(item["id"]) for item in client.pages("getRoutes.php", {})})
    packages, directions = [], {}
    for external_id in route_ids:
        details = client.items("getRouteById.php", {"id": external_id})
        try:
            route = next(item for item in details if int(item["id"]) == external_id)
            package, ways = route_package(client.region, route)
        except (KeyError, StopIteration, TypeError, ValueError):
            print(f"Skipped route {external_id}: missing or unsupported station sequence", flush=True)
            continue
        packages.append(package)
        directions[external_id] = package[0]["id"], ways
    if not packages:
        raise ProviderError("No routes with usable station sequences")
    return packages, directions


def load_vehicles(client, directions, timezone):
    vehicles = {}
    skipped = 0
    route_ids = sorted(directions)
    for offset in range(0, len(route_ids), 50):
        routes = ",".join(map(str, route_ids[offset:offset + 50]))
        for item in client.pages("getVehiclesAnimation.php", {"rids": routes}):
            try:
                route_id, ways = directions[int(item["rid"])]
                way = ways[int(item["srid"])]
                device = item["deviceCode"]
                if not isinstance(device, str) or not device.strip():
                    raise ValueError("Missing device code")
                observed = datetime.fromisoformat(item["navTime"])
                if observed.utcoffset() is None:
                    if timezone is None:
                        raise ValueError("Provider timestamp requires an offset or a configured time zone")
                    observed = observed.replace(tzinfo=timezone)
                lon, lat = position({"lon": item["lng"], "lat": item["lat"]})
            except (KeyError, TypeError, ValueError):
                skipped += 1
                continue
            key = f"ST-{client.region}-{sha256(device.encode()).hexdigest()[:24]}"
            if key not in vehicles or vehicles[key][-1] < observed:
                vehicles[key] = key, route_id, way, lon, lat, observed
    return vehicles, skipped


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--watch", action="store_true", help="Update vehicle positions every 30 seconds")
    args = parser.parse_args()
    try:
        region = int(os.environ.get("SMARTTRANSPORT_REG", ""))
        client = SmartTransport(os.environ.get("SMARTTRANSPORT_API_URL", ""), region,
                                os.environ.get("SMARTTRANSPORT_TOKEN", ""), os.environ.get("SMARTTRANSPORT_USER", ""),
                                os.environ.get("SMARTTRANSPORT_PASSWORD", ""))
        ids = sorted({int(value) for value in os.environ.get("SMARTTRANSPORT_ROUTE_IDS", "").split(",") if value.strip()})
        zone = os.environ.get("SMARTTRANSPORT_NAV_TZ")
        timezone = ZoneInfo(zone) if zone else None
    except (ValueError, ZoneInfoNotFoundError) as error:
        raise SystemExit(f"Invalid SmartTransport configuration. Check .env.smarttransport. {error}") from None

    import psycopg

    try:
        packages, directions = load_catalog(client, ids)
        with psycopg.connect(os.environ["DATABASE_URL"]) as connection:
            for package in packages:
                save_package(connection, package)
        print(f"Routes imported: {len(packages)}", flush=True)
        while True:
            try:
                vehicles, skipped = load_vehicles(client, directions, timezone)
                with psycopg.connect(os.environ["DATABASE_URL"]) as connection, connection.cursor() as cursor:
                    save_vehicle_positions(cursor, vehicles.values())
                print(f"Positions received: {len(vehicles)}. Skipped: {skipped}", flush=True)
            except (ProviderError, psycopg.OperationalError) as error:
                if not args.watch:
                    raise
                print(f"Position update failed: {error}", flush=True)
            if not args.watch:
                break
            time.sleep(30)
    except (ProviderError, ValueError, psycopg.OperationalError) as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
