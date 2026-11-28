"""Load published Surgut city bus stop sequences from the Bustime catalogue."""
import json
import os
import re
import time
from html import unescape
from urllib.request import urlopen

import psycopg
from import_data import save_package

BASE = "https://ru.busti.me/surgut/"

def page(path):
    with urlopen(BASE + path, timeout=18) as response:
        return response.read().decode("utf8")

def package(number, html):
    stops, sequence = {}, {}
    points = {}
    for entry in re.finditer(r'(\d+):\s*\{\s*id:\s*\d+,\s*name:\s*("(?:\\.|[^"\\])*").*?\bx\s*:\s*([\d.]+),\s*y:\s*([\d.]+)\s*\}', html, re.S):
        key, name, lon, lat = entry.groups()
        points[key] = (unescape(json.loads(name)), float(lon), float(lat))
    for direction in (0, 1):
        match = re.search(r'var route'+str(direction)+r'\s*=\s*\[([\d,\s]*)\]', html)
        if not match:
            raise ValueError("Missing route sequence")
        for seq, key in enumerate(re.findall(r'\d+', match[1])):
            stop_id = "bustime-" + key
            stops[stop_id] = points[key]
            sequence[direction, seq] = stop_id
    if len(sequence) < 2:
        raise ValueError("Incomplete stop list")
    return ({"id":"BT-"+number,"name":"Автобус №"+number,"source":"archive"}, stops, sequence, {}, [], {})

if __name__ == "__main__":
    numbers = sorted(set(re.findall(r'href="/surgut/bus-(\d+[a-z]*)/"', page("timetable/"))))
    if not numbers:
        raise SystemExit("Catalogue unavailable")
    failed = []
    for number in numbers:
        try:
            data = package(number, page("bus-"+number+"/"))
            with psycopg.connect(os.environ["DATABASE_URL"]) as connection:
                save_package(connection, data)
            print(number, len(data[2]), flush=True)
        except Exception as error:
            failed.append(number)
            print(number, type(error).__name__, flush=True)
        time.sleep(.3)
    if failed:
        raise SystemExit("Unavailable routes: " + ", ".join(failed))
