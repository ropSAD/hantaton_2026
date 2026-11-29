"""Real-time API for the map: catalogue, vehicle stream (SSE), vehicle and stop cards.

Browsers never call SmartTransport. Positions come from vehicles_live (written by the collector);
forecasts are proxied with a short shared cache so N open tabs cost one upstream request.
"""
import asyncio
import json
import threading
import time
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

import config


class TTLCache:
    """Small thread-safe cache with single-flight loading per key."""

    def __init__(self, ttl):
        self.ttl, self.data, self.locks, self.guard = ttl, {}, {}, threading.Lock()

    def get(self, key, load):
        hit = self.data.get(key)
        if hit and time.monotonic() - hit[0] < self.ttl:
            return hit[1]
        with self.guard:
            lock = self.locks.setdefault(key, threading.Lock())
        with lock:
            hit = self.data.get(key)
            if hit and time.monotonic() - hit[0] < self.ttl:
                return hit[1]
            value = load()
            self.data[key] = (time.monotonic(), value)
            if len(self.data) > 2000:
                self.data.clear()
            return value


VEHICLE_SQL = """
SELECT v.device, v.gos_num, v.route_id, v.direction, coalesce(v.route_number, r.number) AS route_number,
       r.name AS route_name, v.lon, v.lat, v.speed, v.heading, v.nav_time, v.big_jump, v.low_floor,
       v.wifi, v.air_conditioning, v.anim,
       d.delay, d.trip, d.service_date
FROM vehicles_live v JOIN routes r ON r.id=v.route_id
LEFT JOIN LATERAL (
  SELECT extract(epoch FROM c.actual_at-c.planned_at)::int AS delay, c.trip, c.service_date
  FROM stop_calls c WHERE c.vehicle=v.device AND c.actual_at > %(now)s - interval '30 minutes'
  ORDER BY c.actual_at DESC LIMIT 1) d ON true
WHERE v.nav_time > %(now)s - make_interval(secs => %(lost)s)
"""


def vehicle_rows(conn, now):
    rows = conn.execute(VEHICLE_SQL, dict(now=now, lost=config.LOST_SECONDS)).fetchall()
    result = []
    for row in rows:
        age = (now - row["nav_time"]).total_seconds()
        result.append(dict(
            id=row["device"], gos_num=row["gos_num"], route_id=row["route_id"], direction=row["direction"],
            route_number=row["route_number"], route_name=row["route_name"], lon=row["lon"], lat=row["lat"],
            speed=row["speed"], heading=row["heading"], nav_time=row["nav_time"].isoformat(),
            stale=age > config.STALE_SECONDS, big_jump=row["big_jump"], low_floor=row["low_floor"], wifi=row["wifi"],
            air_conditioning=row["air_conditioning"],
            anim=row["anim"], delay=row["delay"], trip=row["trip"], service_date=row["service_date"],
            delay_class="unknown" if age > config.STALE_SECONDS else config.classify(row["delay"])))
    return result


class LiveFeed:
    """One DB poll per interval for all SSE clients."""

    def __init__(self, database, interval=1):
        self.database, self.interval = database, interval
        self.snapshot, self.version, self.error = [], 0, None
        self.changed = asyncio.Event()
        self.task = None

    def ensure_started(self):
        if self.task is None or self.task.done():
            self.task = asyncio.get_running_loop().create_task(self.run())

    def load(self):
        with self.database() as conn:
            return vehicle_rows(conn, datetime.now(timezone.utc))

    async def run(self):
        while True:
            try:
                rows = await asyncio.to_thread(self.load)
                self.error = None
                if rows != self.snapshot:
                    self.snapshot, self.version = rows, self.version + 1
                    self.changed.set()
                    self.changed = asyncio.Event()
            except Exception as error:  # noqa: BLE001 - reported to clients, retried next tick
                self.error = str(getattr(error, "detail", error))
            await asyncio.sleep(self.interval)


def stop_sequence(sequence, names, calls, forecasts):
    """Ordered stops of the vehicle's direction: passed (fact), next (first forecast), future.
    Plan, fact and forecast are shown only where they exist; nothing is filled with zeros."""
    by_seq = {c["seq"]: c for c in calls}
    forecast_by_stop = {}
    for f in forecasts:
        forecast_by_stop.setdefault(f["stop_id"], f)
    last_passed = max((c["seq"] for c in calls if c["actual_at"]), default=-1)
    result, next_marked = [], False
    for seq, stop_id in enumerate(sequence):
        call, forecast = by_seq.get(seq), forecast_by_stop.get(stop_id) if seq > last_passed else None
        status = "passed" if seq <= last_passed else "future"
        if status == "future" and forecast and not next_marked:
            status, next_marked = "next", True
        planned = call["planned_at"] if call else None
        actual = call["actual_at"] if call else None
        result.append(dict(seq=seq, stop_id=stop_id, name=names.get(stop_id, stop_id), status=status,
                           planned_at=planned.isoformat() if planned else None, actual_at=actual.isoformat() if actual else None,
                           delay=int((actual - planned).total_seconds()) if actual and planned else None,
                           forecast_at=forecast["forecast_at"] if forecast else None,
                           forecast_delay=forecast["forecast_delay"] if forecast else None))
    return result


def _client():
    from transport.smarttransport import client_from_config
    try:
        return client_from_config()
    except ValueError as error:
        raise HTTPException(503, f"SmartTransport не настроен: {error}") from None


def live_router(database):
    router = APIRouter(prefix="/api")
    feed = LiveFeed(database)
    forecasts = TTLCache(15)
    catalog_cache = TTLCache(300)
    client_holder = {}

    def client():
        if "c" not in client_holder:
            client_holder["c"] = _client()
        return client_holder["c"]

    def upstream(command, data):
        from transport.smarttransport import ProviderError
        try:
            return client().items(command, data)
        except ProviderError as error:
            raise HTTPException(502, f"Источник данных недоступен: {error}") from None

    @router.get("/config")
    def settings():
        return config.public_settings()

    @router.get("/catalog")
    def catalog():
        def load():
            with database() as conn:
                routes = conn.execute("""SELECT id, external_id, number, name, from_station, to_station, company, route_type
                    FROM routes WHERE external_id IS NOT NULL ORDER BY
                    (substring(number from '^[0-9]+'))::int NULLS LAST, number""").fetchall()
                subs = conn.execute("""SELECT s.route_id, s.direction, s.name, s.geometry,
                    ARRAY(SELECT stop_id FROM route_stops rs WHERE rs.route_id=s.route_id AND rs.direction=s.direction ORDER BY seq) AS stops
                    FROM subroutes s ORDER BY s.route_id, s.direction""").fetchall()
                stops = conn.execute("""SELECT id, name, description, azimuth, geom[0] AS lon, geom[1] AS lat,
                    ARRAY(SELECT DISTINCT route_id FROM route_stops rs WHERE rs.stop_id=s.id) AS routes
                    FROM stops s WHERE external_id IS NOT NULL ORDER BY name, id""").fetchall()
            by_route = {}
            for sub in subs:
                by_route.setdefault(sub["route_id"], []).append(dict(direction=sub["direction"], name=sub["name"],
                                                                    geometry=sub["geometry"], stops=sub["stops"]))
            return dict(routes=[dict(r, directions=by_route.get(r["id"], [])) for r in routes], stops=stops)
        return catalog_cache.get("catalog", load)

    @router.get("/live/vehicles")
    def vehicles():
        with database() as conn:
            return vehicle_rows(conn, datetime.now(timezone.utc))

    @router.get("/live/stream")
    async def stream():
        feed.ensure_started()

        async def events():
            sent = -1
            yield "retry: 5000\n\n"
            while True:
                if feed.version != sent and feed.version:
                    sent = feed.version
                    yield "event: vehicles\ndata: " + json.dumps(feed.snapshot, default=str) + "\n\n"
                elif feed.error:
                    yield "event: problem\ndata: " + json.dumps({"error": feed.error}) + "\n\n"
                try:
                    await asyncio.wait_for(feed.changed.wait(), timeout=20)
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        return StreamingResponse(events(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @router.get("/live/status")
    def status():
        with database() as conn:
            tasks = conn.execute("""SELECT DISTINCT ON (task) task, started_at, ok, items, error FROM collector_runs
                ORDER BY task, started_at DESC""").fetchall()
            last_ok = conn.execute("""SELECT task, max(started_at) AS at FROM collector_runs WHERE ok GROUP BY task""").fetchall()
            hour = conn.execute("""SELECT count(*) FILTER (WHERE ok) AS ok, count(*) FILTER (WHERE NOT ok) AS failed
                FROM collector_runs WHERE task='vehicles' AND started_at > now()-interval '1 hour'""").fetchone()
        return dict(tasks=tasks, last_ok={r["task"]: r["at"] for r in last_ok}, vehicles_last_hour=hour,
                    poll_seconds=config.POLL_SECONDS)

    @router.get("/live/vehicle/{device}")
    def vehicle(device: str):
        now = datetime.now(timezone.utc)
        with database() as conn:
            row = next((v for v in vehicle_rows(conn, now) if v["id"] == device), None)
            if row is None:
                raise HTTPException(404, "Автобус не на линии или данные устарели")
            company = conn.execute("""SELECT r.company, r.from_station, r.to_station, s.name AS direction_name FROM routes r
                LEFT JOIN subroutes s ON s.route_id=r.id AND s.direction=%s WHERE r.id=%s""", (row["direction"], row["route_id"])).fetchone()
            calls = conn.execute("""SELECT c.seq, c.stop_id, s.name, c.planned_at, c.actual_at,
                    extract(epoch FROM c.actual_at-c.planned_at)::int AS delay
                FROM (SELECT sc.*, rs.stop_id FROM stop_calls sc JOIN route_stops rs USING(route_id,direction,seq)
                      WHERE sc.service_date=%s AND sc.trip=%s AND sc.route_id=%s) c
                JOIN stops s ON s.id=c.stop_id ORDER BY c.seq""",
                                 (row.get("service_date") or now.date(), row["trip"], row["route_id"])).fetchall() if row["trip"] else []
            sequence = [r["stop_id"] for r in conn.execute(
                "SELECT stop_id FROM route_stops WHERE route_id=%s AND direction=%s ORDER BY seq",
                (row["route_id"], row["direction"]))]
            names = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM stops WHERE id = ANY(%s)", (sequence,))}
        problem = None
        try:
            raw = forecasts.get(("vehicle", device), lambda: upstream("getVehicleForecasts.php", {"deviceCode": device}))
        except HTTPException as error:
            raw, problem = [], error.detail
        planned = {c["stop_id"]: c for c in calls}
        upcoming = []
        for item in raw:
            try:
                stop_id = f"ST-{config.REGION}-{int(item['stid'])}"
                eta = now + timedelta(seconds=int(item["arrt"]))
            except (KeyError, TypeError, ValueError):
                continue
            plan = planned.get(stop_id)
            upcoming.append(dict(stop_id=stop_id, name=names.get(stop_id) or item.get("stname"), forecast_at=eta.isoformat(),
                                 planned_at=plan["planned_at"].isoformat() if plan else None,
                                 forecast_delay=int((eta - plan["planned_at"]).total_seconds()) if plan else None))
        upcoming.sort(key=lambda u: u["forecast_at"])
        passed = [c for c in calls if c["actual_at"]]
        stops_list = stop_sequence(sequence, names, calls, upcoming)
        return dict(vehicle=row, company=company["company"] if company else None,
                    route_from=company["from_station"] if company else None, route_to=company["to_station"] if company else None,
                    direction_name=company["direction_name"] if company else None, stops=stops_list,
                    last_stop=passed[-1]["name"] if passed else None,
                    next_stop=upcoming[0]["name"] if upcoming else None,
                    trip_calls=calls, forecasts=upcoming, forecast_error=problem,
                    delay_note=None if row["trip"] else "Рейс не сопоставлен с расписанием: задержка не определена")

    schedule_cache = TTLCache(3600)

    @router.get("/live/stop/{stop_id}/schedule")
    def stop_schedule(stop_id: str, day: date | None = None, route_id: str | None = None):
        """Collected plan, current provider schedule and published municipal departures."""
        from transport.municipal_timetable import departures, timetable
        from transport.schedules import ScheduleLoader, parse_time, service_day
        from transport.smarttransport import ProviderError
        day = day or service_day()
        with database() as conn:
            stop = conn.execute("SELECT id, external_id FROM stops WHERE id=%s", (stop_id,)).fetchone()
            if not stop:
                raise HTTPException(404, "Остановка не найдена")
            routes = conn.execute("""SELECT DISTINCT r.id, r.external_id, r.number, r.route_type FROM route_stops rs JOIN routes r ON r.id=rs.route_id
                WHERE rs.stop_id=%s AND r.external_id IS NOT NULL ORDER BY r.number""", (stop_id,)).fetchall()
            rows = conn.execute("""SELECT c.route_id, r.number, c.trip, c.planned_at, c.actual_at, c.status,
                    extract(epoch FROM c.actual_at-c.planned_at)::int AS delay
                FROM stop_calls c JOIN route_stops rs USING(route_id,direction,seq) JOIN routes r ON r.id=c.route_id
                WHERE rs.stop_id=%s AND c.service_date=%s ORDER BY c.planned_at""", (stop_id, day)).fetchall()
            holiday = conn.execute("SELECT name FROM holidays WHERE day=%s", (day,)).fetchone()
        if route_id:
            rows = [row for row in rows if row["route_id"] == route_id]
        sources = {"collected"} if rows else set()
        covered = {row["route_id"] for row in rows}
        remaining = [r for r in routes if r["id"] not in covered and (not route_id or r["id"] == route_id)]
        schedule_error = None
        if stop["external_id"]:
            for r in remaining:
                def load():
                    loader = ScheduleLoader(client(), sleep=lambda s: None)
                    return loader.fetch(int(stop["external_id"]), int(r["external_id"]), day,
                                        number=r["number"], route_type=r["route_type"])

                try:
                    items = schedule_cache.get((stop_id, r["id"], day), load)
                except (HTTPException, ProviderError, ValueError, OSError):
                    schedule_error = "Расписание для части маршрутов недоступно."
                    continue
                for item in items:
                    planned = parse_time(item.get("time"), day)
                    if planned:
                        rows.append(dict(route_id=r["id"], number=r["number"], trip=None, planned_at=planned,
                                         actual_at=None, status="planned", delay=None,
                                         destination=(item.get("lastStation") or {}).get("name")))
                        sources.add("api")
                        covered.add(r["id"])
        municipal = departures(stop_id, [r for r in remaining if r["id"] not in covered], day, holiday is not None)
        rows.extend(municipal)
        if municipal:
            sources.add("municipal")
        kind = "праздник" if holiday else "будний день" if day.isoweekday() <= 5 else "выходной"
        source = "mixed" if len(sources) > 1 else next(iter(sources), "api")
        return dict(day=day.isoformat(), day_kind=kind, holiday=holiday["name"] if holiday else None,
                    source=source, municipal_url=timetable()["source_url"], schedule_error=schedule_error,
                    routes=routes, rows=sorted(rows, key=lambda row: row["planned_at"]))

    @router.get("/live/stop/{stop_id}")
    def stop(stop_id: str):
        now = datetime.now(timezone.utc)
        from transport.schedules import service_day
        from transport.stop_eta import estimates
        day = service_day(now)
        with database() as conn:
            info = conn.execute("SELECT id, name, description, external_id, geom[0] AS lon, geom[1] AS lat FROM stops WHERE id=%s",
                                (stop_id,)).fetchone()
            if not info:
                raise HTTPException(404, "Остановка не найдена")
            routes = conn.execute("""SELECT DISTINCT r.id, r.number, r.name, rs.direction, sr.name AS direction_name
                FROM route_stops rs JOIN routes r ON r.id=rs.route_id
                LEFT JOIN subroutes sr ON sr.route_id=rs.route_id AND sr.direction=rs.direction
                WHERE rs.stop_id=%s ORDER BY r.number""", (stop_id,)).fetchall()
            schedule = conn.execute("""SELECT c.route_id, r.number, c.trip, c.planned_at, c.actual_at, c.vehicle, v.gos_num,
                    extract(epoch FROM c.actual_at-c.planned_at)::int AS delay, c.status
                FROM stop_calls c JOIN route_stops rs USING(route_id,direction,seq) JOIN routes r ON r.id=c.route_id
                LEFT JOIN vehicles_live v ON v.device=c.vehicle
                WHERE rs.stop_id=%s AND c.service_date=%s ORDER BY c.planned_at""", (stop_id, day)).fetchall()
            history = conn.execute("""SELECT r.number, count(c.actual_at) AS arrivals,
                    avg(extract(epoch FROM c.actual_at-c.planned_at))::int AS avg_delay,
                    100.0*count(*) FILTER (WHERE extract(epoch FROM c.actual_at-c.planned_at) BETWEEN -%s AND %s)
                      / nullif(count(c.actual_at),0) AS on_time_pct
                FROM stop_calls c JOIN route_stops rs USING(route_id,direction,seq) JOIN routes r ON r.id=c.route_id
                WHERE rs.stop_id=%s AND c.service_date > %s - 30 GROUP BY r.number ORDER BY r.number""",
                                   (config.EARLY_SECONDS, config.ON_TIME_SECONDS, stop_id, day)).fetchall()
            trips = {}
            for device, trip in conn.execute("""SELECT DISTINCT ON (vehicle) vehicle, trip FROM stop_calls
                    WHERE vehicle IS NOT NULL AND service_date=%s ORDER BY vehicle, actual_at DESC""", (day,)):
                trips[device] = trip
        problem, raw, measured_at = None, [], now
        if info["external_id"]:
            try:
                def load_forecasts():
                    received = upstream("getStationForecasts.php", {"sid": int(info["external_id"])})
                    return datetime.now(timezone.utc), received

                measured_at, raw = forecasts.get(("stop", stop_id), load_forecasts)
            except HTTPException as error:
                problem = error.detail
        plan_by = {(s["route_id"], s["trip"]): s for s in schedule}
        arrivals = []
        for item in raw:
            try:
                eta = measured_at + timedelta(seconds=int(item["arrivalTimeInSec"]))
                route_id = f"ST-{config.REGION}-{int(item['routeId'])}" if item.get("routeId") else None
            except (KeyError, OverflowError, TypeError, ValueError):
                continue
            if eta < now - timedelta(seconds=15):
                continue
            plan = plan_by.get((route_id, trips.get(str(item.get("deviceCode")))))
            arrivals.append(dict(route_id=route_id, route_number=item.get("routeNumber") or item.get("routeShortName"),
                                 where=item.get("whereGo"), device=item.get("deviceCode"), forecast_at=eta.isoformat(),
                                 at_terminal=item.get("typeId") == 2, planned_at=plan["planned_at"].isoformat() if plan else None,
                                 forecast_delay=int((eta - plan["planned_at"]).total_seconds()) if plan else None,
                                 source="provider"))
        if not arrivals and info["lon"] is not None and info["lat"] is not None:
            with database() as conn:
                active = conn.execute("""SELECT v.device, v.route_id, coalesce(v.route_number, r.number) AS number,
                    v.lon, v.lat, v.speed, v.heading, sr.name AS direction_name, sr.geometry
                    FROM vehicles_live v JOIN subroutes sr USING(route_id,direction) JOIN routes r ON r.id=v.route_id
                    WHERE v.nav_time BETWEEN %s AND %s AND NOT v.big_jump
                    AND EXISTS (SELECT 1 FROM route_stops rs
                        WHERE rs.stop_id=%s AND rs.route_id=v.route_id AND rs.direction=v.direction)
                    """, (now - timedelta(seconds=60), now + timedelta(seconds=10), stop_id)).fetchall()
            arrivals = estimates(active, (info["lon"], info["lat"]), now)
        arrivals.sort(key=lambda a: a["forecast_at"])
        return dict(stop=info, routes=routes, forecasts=arrivals, forecast_error=problem, schedule=schedule,
                    history=history, service_date=day.isoformat())

    return router
