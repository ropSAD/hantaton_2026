"""Refresh the verified municipal workbook for winter service on route 10."""
import argparse
from datetime import datetime, time
from io import BytesIO
import json
from pathlib import Path
import re
from urllib.parse import quote
from urllib.request import urlopen

from openpyxl import load_workbook

URL = "https://admsurgut.ru/upload/iblock/cc7/1yc1gphlfflpb5baofjwo4evmfnd0uez/" + quote("маршрут № 10  зима  01.09.2026.xlsx")
OUTPUT = Path(__file__).resolve().parents[1] / ".local/official-plan.json"


def parse(content):
    sheet = load_workbook(BytesIO(content), data_only=True, read_only=True).active
    rows = list(sheet.values)
    if "№ 10 " not in str(rows[1][4]):
        raise ValueError("Unexpected route workbook")
    periods = []
    for column, label in [(1, "Будни"), (7, "Суббота"), (13, "Воскресенье")]:
        if "отправления" not in str(rows[7][column]) or "Финский" not in str(rows[8][column]):
            raise ValueError("Unexpected stop or event type")
        first, last = re.findall(r"\d{2}\.\d{2}\.\d{4}", rows[6][column])
        times = sorted(v.strftime("%H:%M") for row in rows[9:]
                       for v in row[column:column+4] if isinstance(v, time))
        if not times:
            raise ValueError("Empty timetable")
        periods.append(dict(label=label, valid_from=datetime.strptime(first,"%d.%m.%Y").date().isoformat(),
                            valid_to=datetime.strptime(last,"%d.%m.%Y").date().isoformat(), times=times))
    return dict(url=URL, route="10", stop="пос. Финский", event="departure", periods=periods)


def plan_rows(payload):
    """Rows for import_plan.py: departures from the terminal stop, one trip per departure."""
    kinds = {"Будни": "workday", "Суббота": "saturday", "Воскресенье": "sunday"}
    for period in payload["periods"]:
        kind = kinds[period["label"]]
        for value in period["times"]:
            yield dict(route=payload["route"], direction=0, trip=f"{payload['route']}-{kind}-{value.replace(':', '')}",
                       stop=payload["stop"], time=value, day_type=kind)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path)
    parser.add_argument("--plan-csv", type=Path, help="Also write plan.csv for import_plan.py")
    args = parser.parse_args()
    if args.file:
        content = args.file.read_bytes()
    else:
        with urlopen(URL, timeout=25) as response:
            content = response.read()
    payload = parse(content)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf8")
    print([len(p["times"]) for p in payload["periods"]])
    if args.plan_csv:
        import csv
        with args.plan_csv.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(stream, ["route", "direction", "trip", "stop", "time", "day_type"])
            writer.writeheader()
            writer.writerows(plan_rows(payload))
