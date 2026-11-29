"""Check SmartTransport access from .env.smarttransport: routes, one route's stops and live vehicles.

Run from the repository root:  python backend/check_etp.py
Or in Docker:                  docker compose run --rm smarttransport python check_etp.py
"""
import os
import sys
from pathlib import Path

from transport.smarttransport import ProviderError, SmartTransport


def load_env(path):
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                key, value = line.split("=", 1)
                os.environ.setdefault(key.strip(), value.strip())


def main():
    load_env(Path(__file__).resolve().parents[1] / ".env.smarttransport")
    try:
        client = SmartTransport(os.environ.get("SMARTTRANSPORT_API_URL", ""), int(os.environ.get("SMARTTRANSPORT_REG") or 0),
                                os.environ.get("SMARTTRANSPORT_TOKEN", ""), os.environ.get("SMARTTRANSPORT_USER", ""),
                                os.environ.get("SMARTTRANSPORT_PASSWORD", ""), os.environ.get("SMARTTRANSPORT_WUID"))
        routes = list(client.pages("getRoutes.php", {}))
        print(f"OK getRoutes: {len(routes)} routes")
        for route in routes[:5]:
            print(f"  id={route.get('id')} number={route.get('number')} name={route.get('name')}")
        if not routes:
            return
        first = int(routes[0]["id"])
        try:
            details = client.items("getRouteById.php", {"id": first})
            route = details[0] if details else {}
            print(f"OK getRouteById {first}: keys={sorted(route)}")
            subroutes = route.get("subroutes") or []
            for sub in subroutes[:2]:
                stations = sub.get("stations") or []
                from transport.catalog import GEOMETRY_KEYS, parse_geometry
                raw = next((sub.get(k) for k in GEOMETRY_KEYS if sub.get(k)), None)
                parsed = parse_geometry(raw)
                print(f"  subroute id={sub.get('id')} name={sub.get('name')} stations={len(stations)} keys={sorted(sub)}")
                print(f"    road geometry: {len(parsed)} points parsed from {type(raw).__name__}; sample={repr(raw)[:160]}")
                if not parsed:
                    print("    !! no road geometry: the map would draw this direction stop-to-stop. Send this output to the team.")
                if stations:
                    print(f"    station keys={sorted(stations[0])}")
        except ProviderError as error:
            print(f"FAILED getRouteById: {error}")
        try:
            vehicles = client.items("getVehiclesAnimation.php", {"rids": ",".join(str(r["id"]) for r in routes[:50]), "curk": 0})
            print(f"OK getVehiclesAnimation: {len(vehicles)} vehicles on the first 50 routes")
            if vehicles:
                sample = vehicles[0]
                print(f"  keys={sorted(sample)}")
                print(f"  sample navTime={sample.get('navTime')!r} rid={sample.get('rid')} srid={sample.get('srid')}")
        except ProviderError as error:
            print(f"FAILED getVehiclesAnimation: {error}")
    except (ProviderError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"FAILED: {error}. Check SMARTTRANSPORT_TOKEN and SMARTTRANSPORT_API_URL in .env.smarttransport")


if __name__ == "__main__":
    main()
