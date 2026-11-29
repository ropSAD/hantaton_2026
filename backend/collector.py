"""Background collector: runs without any browser and is the only process that talks to SmartTransport.

Tasks (each logged to collector_runs):
  catalog   - routes, subroutes with geometry and stations, every COLLECTOR_CATALOG_SECONDS
  vehicles  - one snapshot of every bus, every COLLECTOR_POLL_SECONDS
  schedule  - timetable of the service day, at start and when the service day rolls over at 03:00
  match     - GPS track -> stop arrivals of planned trips, every COLLECTOR_MATCH_SECONDS
  housekeep - hourly activity aggregate and GPS retention, hourly
Failures back off exponentially (poll * 2^n, at most COLLECTOR_MAX_BACKOFF) and never stop other tasks.
"""
import json
import logging
import os
import time
from datetime import datetime, timedelta, timezone
from threading import Thread

import psycopg

import config
from transport.smarttransport import ProviderError, client_from_config

log = logging.getLogger("collector")


class Task:
    def __init__(self, name, interval, action):
        self.name, self.interval, self.action = name, interval, action
        self.next_run, self.failures = 0.0, 0

    def due(self, clock):
        return clock >= self.next_run

    def done(self, clock, ok):
        self.failures = 0 if ok else self.failures + 1
        delay = self.interval if ok else min(config.MAX_BACKOFF_SECONDS, max(self.interval, config.POLL_SECONDS) * 2 ** self.failures)
        self.next_run = clock + delay
        return delay


def record(conn, task, started, ok, items=0, error=None):
    conn.execute("INSERT INTO collector_runs(started_at,task,ok,items,error,duration_ms) VALUES (%s,%s,%s,%s,%s,%s)",
                 (started, task, ok, items, (error or "")[:500] or None,
                  int((datetime.now(timezone.utc) - started).total_seconds() * 1000)))


def save_sample(conn_factory):
    def capture(command, request, response):
        with conn_factory() as conn:
            conn.execute("""INSERT INTO api_samples(command,captured_at,request,response) VALUES (%s,now(),%s,%s)
                ON CONFLICT(command) DO UPDATE SET captured_at=excluded.captured_at, request=excluded.request,
                response=excluded.response""",
                         (command, json.dumps({k: v for k, v in request.items() if k != "wuid"}), json.dumps(response)[:200000]))
    return capture


def housekeep(conn, now=None):
    now = now or datetime.now(timezone.utc)
    hour = now.replace(minute=0, second=0, microsecond=0)
    conn.execute("""INSERT INTO vehicle_activity_hourly(hour,route_id,vehicles,samples,avg_speed)
        SELECT date_trunc('hour',observed_at), route_id, count(DISTINCT vehicle), count(*), avg(speed)
        FROM gps_points WHERE observed_at >= %s AND observed_at < %s GROUP BY 1,2
        ON CONFLICT(hour,route_id) DO UPDATE SET vehicles=excluded.vehicles, samples=excluded.samples, avg_speed=excluded.avg_speed""",
                 (hour - timedelta(hours=3), hour))
    deleted = conn.execute("DELETE FROM gps_points WHERE observed_at < %s", (now - timedelta(days=config.RETENTION_DAYS),)).rowcount
    conn.execute("DELETE FROM collector_runs WHERE started_at < %s", (now - timedelta(days=90),))
    return deleted


def main():
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(name)s %(levelname)s %(message)s")
    from transport.catalog import directions_by_subroute, sync
    from match_gps import match_all
    from database.operational import migrate
    from transport.schedules import ScheduleLoader, has_plan, service_day
    from transport import vehicles

    def connect():
        return psycopg.connect(os.environ["DATABASE_URL"], autocommit=True)

    with connect() as conn:
        migrate(conn)
    try:
        client = client_from_config(save_sample(connect))
        vehicle_client = client_from_config(save_sample(connect))
    except ValueError as error:
        raise SystemExit(f"SmartTransport is not configured: {error}. Fill .env.smarttransport") from None
    loader = ScheduleLoader(client)
    schedule_day = None

    def run_catalog(conn):
        saved, warnings = sync(conn, client, config.ROUTE_IDS, config.ROUTE_TYPES)
        if not saved:
            raise ProviderError("catalog is empty")
        return saved

    def run_vehicles(conn):
        directions = directions_by_subroute(conn)
        if not directions:
            raise ProviderError("catalog is empty")
        saved, skipped = vehicles.poll(conn, vehicle_client, directions)
        if skipped:
            log.debug("vehicles skipped: %s", skipped)
        return saved

    def run_schedule(conn):
        nonlocal schedule_day
        day = service_day()  # rolls over at 03:00 local, so the new timetable is fetched every night
        if schedule_day == day:
            return 0
        if has_plan(conn, day):
            schedule_day = day
            return 0
        result = loader.load_day(conn, day)
        log.info("schedule %s", result)
        if not result["calls"]:
            raise ProviderError(f"no planned calls built: {result}")
        if result["failed"]:
            raise ProviderError(f"part of the timetable could not be loaded: {result}")
        schedule_day = day
        return result["calls"]

    def run_match(conn):
        now = datetime.now(timezone.utc)
        day = service_day(now)
        results = match_all(conn, day, since=now - timedelta(hours=3))
        return sum(r["calls"] for r in results)

    def run_full_match(conn):
        # Re-match the previous service day completely once the night is over.
        return sum(r["calls"] for r in match_all(conn, service_day() - timedelta(days=1)))

    tasks = [Task("catalog", config.CATALOG_SECONDS, run_catalog),
             Task("schedule", 600, run_schedule), Task("match", config.MATCH_SECONDS, run_match),
             Task("match_day", 6 * 3600, run_full_match), Task("housekeep", 3600, housekeep)]
    tasks[3].next_run = time.monotonic() + 1800
    # Keep the position feed moving while a catalogue or timetable request is slow.
    maintenance = Thread(target=run_tasks, args=(connect, tasks), name="catalog-and-schedule", daemon=True)
    maintenance.start()
    log.info("collector started: poll %ss, region %s", config.POLL_SECONDS, config.REGION)
    run_tasks(connect, [Task("vehicles", config.POLL_SECONDS, run_vehicles)], maintenance)


def run_tasks(connect, tasks, companion=None):
    while True:
        if companion is not None and not companion.is_alive():
            raise RuntimeError("Catalogue and timetable worker stopped")
        for task in tasks:
            clock = time.monotonic()
            if not task.due(clock):
                continue
            started = datetime.now(timezone.utc)
            try:
                with connect() as conn:
                    items = task.action(conn)
                    record(conn, task.name, started, True, items or 0)
                ok = True
            except (ProviderError, psycopg.Error, ValueError, KeyError, TypeError) as error:
                ok = False
                log.warning("%s failed: %s", task.name, error)
                try:
                    with connect() as conn:
                        record(conn, task.name, started, False, 0, str(error))
                except psycopg.Error:
                    pass
            delay = task.done(time.monotonic(), ok)
            if not ok:
                log.info("%s retry in %ss", task.name, int(delay))
        time.sleep(1)


if __name__ == "__main__":
    main()
