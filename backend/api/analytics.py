"""Dashboard analytics on accumulated real data: live KPIs, working-hours timeline, delay
distribution, stop and vehicle drill-downs.

Methodology (shown in the UI):
  delay = actual arrival - planned arrival of the matched trip (match_gps), seconds;
  a bus "on schedule" has a known delay within [-early, on_time]; buses without a matched trip are
  "unknown" and are excluded from both the on-schedule and the delayed share;
  the timeline only contains hours with planned service or observations. Each hour is labelled:
  no_service (nothing planned), ok, no_vehicles (planned, collector fine, no bus seen),
  api_error (most vehicle polls of that hour failed) — missing data is never shown as zero delay.
"""
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException

import config
from api.punctuality import Filters

BINS = (-600, -300, -60, 0, 60, 180, 300, 600, 900, 1200, 1800)


def histogram(values, bins=BINS):
    """Counts per interval: (-inf, b0), [b0, b1), ..., [bn, inf)."""
    counts = [0] * (len(bins) + 1)
    for value in values:
        index = sum(1 for edge in bins if value >= edge)
        counts[index] += 1
    labels = [f"< {bins[0] // 60}"] + [f"{a // 60}…{b // 60}" for a, b in zip(bins, bins[1:])] + [f"≥ {bins[-1] // 60}"]
    return [dict(label=label, count=count) for label, count in zip(labels, counts)]


def label_hours(rows):
    """rows: dict hour, planned, observed, vehicles, polls_ok, polls_failed. Keeps the service window only."""
    active = [r for r in rows if r["planned"] or r["observed"] or r["vehicles"]]
    if not active:
        return []
    first, last = min(r["hour"] for r in active), max(r["hour"] for r in active)
    result = []
    for row in rows:
        if not first <= row["hour"] <= last:
            continue
        if row["polls_failed"] and row["polls_failed"] >= row["polls_ok"]:
            state = "api_error"
        elif not row["planned"] and not row["observed"]:
            state = "no_service"
        elif row["planned"] and not row["vehicles"] and not row["observed"]:
            state = "no_vehicles"
        else:
            state = "ok"
        result.append(dict(row, state=state))
    return result


def analytics_router(database):
    router = APIRouter(prefix="/api/analytics")

    @router.get("/live")
    def live():
        """KPIs for this moment. Methodology in the module docstring."""
        from api.live import vehicle_rows
        from transport.schedules import service_day
        now = datetime.now(timezone.utc)
        day = service_day(now)
        with database() as conn:
            buses = [v for v in vehicle_rows(conn, now) if not v["stale"]]
            passed = conn.execute("""SELECT count(*) AS n FROM stop_calls WHERE service_date=%s AND actual_at IS NOT NULL""",
                                  (day,)).fetchone()["n"]
            planned_now = conn.execute("""SELECT count(DISTINCT route_id) AS n FROM stop_calls
                WHERE planned_at BETWEEN %s AND %s""", (now - timedelta(minutes=30), now + timedelta(minutes=30))).fetchone()["n"]
            polls = conn.execute("""SELECT count(*) FILTER (WHERE ok) AS ok, count(*) AS total, max(started_at) FILTER (WHERE ok) AS last_ok
                FROM collector_runs WHERE task='vehicles' AND started_at > %s""", (now - timedelta(hours=1),)).fetchone()
            catalog_routes = conn.execute("SELECT count(*) AS n FROM routes WHERE external_id IS NOT NULL").fetchone()["n"]
        known = [v for v in buses if v["delay_class"] != "unknown"]
        delays = [v["delay"] for v in known]
        on_time = [v for v in known if v["delay_class"] in ("on_time",)]
        late = [v for v in known if v["delay_class"] in ("small", "significant", "critical")]
        by_route = {}
        for v in known:
            by_route.setdefault(v["route_number"] or v["route_id"], []).append(v["delay"])
        expected = config.POLL_SECONDS and 3600 / max(config.POLL_SECONDS, 1)
        return dict(
            active_vehicles=len(buses), active_routes=len({v["route_id"] for v in buses}), routes_planned_now=planned_now,
            catalog_routes=catalog_routes, known_delay=len(known), unknown_delay=len(buses) - len(known),
            delayed=len(late), early=len([v for v in known if v["delay_class"] == "early"]),
            avg_delay=sum(delays) / len(delays) if delays else None, max_delay=max(delays) if delays else None,
            on_time_pct=100 * len(on_time) / len(known) if known else None,
            delayed_pct=100 * len(late) / len(known) if known else None,
            passings_today=passed,
            worst_routes=sorted(({"route": r, "avg_delay": sum(d) / len(d), "buses": len(d)} for r, d in by_route.items()),
                                key=lambda r: -r["avg_delay"])[:5],
            data=dict(polls_ok=polls["ok"], polls_expected=int(expected), last_ok=polls["last_ok"],
                      completeness_pct=min(100, 100 * polls["ok"] / expected) if expected else None))

    @router.get("/timeline")
    def timeline(f: Filters = Depends()):
        """Hourly series inside the service window of the selection (see label_hours)."""
        p = f.params
        with database() as conn:
            base = f.base()
            calls = conn.execute(f"""SELECT date_trunc('hour', planned_at AT TIME ZONE 'Asia/Yekaterinburg') AS hour,
                    count(*) AS planned, count(delta) AS observed, avg(delta) AS avg_delay,
                    count(DISTINCT vehicle) FILTER (WHERE delta IS NOT NULL) AS matched_vehicles
                FROM ({base}) b GROUP BY 1""", p).fetchall()
            hours = [c["hour"] for c in calls]
            if not hours:
                return dict(hours=[], methodology=__doc__)
            lo, hi = min(hours), max(hours) + timedelta(hours=1)
            route_cond = "AND route_id = %(route_id)s" if p["route_id"] else ""
            activity = {r["hour"]: r["vehicles"] for r in conn.execute(f"""
                SELECT date_trunc('hour', observed_at AT TIME ZONE 'Asia/Yekaterinburg') AS hour, count(DISTINCT vehicle) AS vehicles
                FROM gps_points WHERE observed_at >= (%(lo)s::timestamp AT TIME ZONE 'Asia/Yekaterinburg')
                  AND observed_at < (%(hi)s::timestamp AT TIME ZONE 'Asia/Yekaterinburg') {route_cond} GROUP BY 1""",
                dict(p, lo=lo, hi=hi))}
            for r in conn.execute(f"""SELECT hour AT TIME ZONE 'Asia/Yekaterinburg' AS hour, sum(vehicles) AS vehicles
                FROM vehicle_activity_hourly WHERE hour >= (%(lo)s::timestamp AT TIME ZONE 'Asia/Yekaterinburg')
                  AND hour < (%(hi)s::timestamp AT TIME ZONE 'Asia/Yekaterinburg') {route_cond} GROUP BY 1""", dict(p, lo=lo, hi=hi)):
                activity.setdefault(r["hour"], r["vehicles"])
            polls = {r["hour"]: r for r in conn.execute("""
                SELECT date_trunc('hour', started_at AT TIME ZONE 'Asia/Yekaterinburg') AS hour,
                    count(*) FILTER (WHERE ok) AS ok, count(*) FILTER (WHERE NOT ok) AS failed
                FROM collector_runs WHERE task='vehicles' AND started_at >= (%(lo)s::timestamp AT TIME ZONE 'Asia/Yekaterinburg')
                  AND started_at < (%(hi)s::timestamp AT TIME ZONE 'Asia/Yekaterinburg') GROUP BY 1""", dict(lo=lo, hi=hi))}
        by_hour = {c["hour"]: c for c in calls}
        rows, hour = [], lo
        while hour < hi:
            c = by_hour.get(hour, {})
            poll = polls.get(hour, {})
            rows.append(dict(hour=hour.isoformat(), planned=c.get("planned", 0), observed=c.get("observed", 0),
                             avg_delay=c.get("avg_delay"), vehicles=activity.get(hour, 0),
                             polls_ok=poll.get("ok", 0), polls_failed=poll.get("failed", 0)))
            hour += timedelta(hours=1)
        return dict(hours=label_hours(rows))

    @router.get("/weekly-matrix")
    def weekly_matrix(entity: Literal["route", "stop"], f: Filters = Depends()):
        start, end = f.params["start"], f.params["end"]
        if not start or not end or (end - start).days >= 7:
            raise HTTPException(422, "Выберите период от одного до семи дней")
        # The dimension comes from the two allowed enum values. Dates and filters stay bound.
        with database() as conn:
            return conn.execute(f"""
                SELECT {entity}_id AS id, {entity}_name AS name, service_date AS day,
                       count(delta) AS observations,
                       percentile_cont(0.5) WITHIN GROUP (ORDER BY delta) AS seconds
                FROM ({f.base()}) calls WHERE status <> 'duplicate'
                GROUP BY 1, 2, 3 ORDER BY 2, 1, 3
            """, f.params).fetchall()

    @router.get("/distribution")
    def distribution(f: Filters = Depends()):
        with database() as conn:
            values = [r["delta"] for r in conn.execute(f"SELECT delta FROM ({f.base()}) b WHERE delta IS NOT NULL", f.params)]
        return dict(bins=histogram(values), total=len(values))

    @router.get("/stop/{stop_id}")
    def stop(stop_id: str, f: Filters = Depends()):
        f.params["stop_id"] = stop_id
        with database() as conn:
            base = f.base()
            summary = conn.execute(f"""SELECT count(delta) AS arrivals, count(*) AS planned, avg(delta) AS avg_delay,
                    percentile_cont(0.5) WITHIN GROUP (ORDER BY delta) FILTER (WHERE delta IS NOT NULL) AS median_delay,
                    max(delta) AS max_delay,
                    100.0 * count(*) FILTER (WHERE delta BETWEEN -%(early_seconds)s AND %(late_seconds)s) / nullif(count(delta),0) AS on_time_pct
                FROM ({base}) b""", f.params).fetchone()
            if summary["planned"] == 0:
                name = conn.execute("SELECT name FROM stops WHERE id=%s", (stop_id,)).fetchone()
                if not name:
                    raise HTTPException(404, "Остановка не найдена")
            by_route = conn.execute(f"""SELECT route_id, route_name, count(*) AS planned, count(delta) AS arrivals,
                    avg(delta) AS avg_delay, max(delta) AS max_delay,
                    100.0 * count(*) FILTER (WHERE delta BETWEEN -%(early_seconds)s AND %(late_seconds)s) / nullif(count(delta),0) AS on_time_pct
                FROM ({base}) b GROUP BY 1,2 ORDER BY avg(delta) DESC NULLS LAST""", f.params).fetchall()
            by_hour = conn.execute(f"""SELECT hour, count(*) AS planned, count(delta) AS arrivals, avg(delta) AS avg_delay
                FROM ({base}) b GROUP BY 1 ORDER BY 1""", f.params).fetchall()
            history = conn.execute(f"""SELECT b.route_name, b.trip, b.vehicle, v.gos_num, b.planned_at, b.actual_at,
                    b.forecast_at, b.delta, b.status
                FROM ({base}) b LEFT JOIN vehicles_live v ON v.device=b.vehicle
                ORDER BY b.planned_at DESC LIMIT 300""", f.params).fetchall()
        return dict(summary=summary, by_route=by_route, by_hour=by_hour, history=history)

    @router.get("/vehicle/{device}")
    def vehicle(device: str, f: Filters = Depends()):
        """Delay of one bus at every stop it passed in the period."""
        f.params["vehicle"] = device
        with database() as conn:
            rows = conn.execute(f"""SELECT service_date, route_name, trip, seq, stop_name, planned_at, actual_at, delta
                FROM ({f.base()}) b WHERE delta IS NOT NULL ORDER BY actual_at LIMIT 1000""", f.params).fetchall()
            gos = conn.execute("SELECT gos_num FROM vehicles_live WHERE device=%s", (device,)).fetchone()
        return dict(device=device, gos_num=gos["gos_num"] if gos else None, calls=rows)

    @router.get("/vehicles")
    def vehicles(f: Filters = Depends()):
        """Vehicles that served the selection, for the vehicle filter."""
        with database() as conn:
            return conn.execute(f"""SELECT b.vehicle AS id, max(v.gos_num) AS gos_num, count(*) AS arrivals
                FROM ({f.base()}) b LEFT JOIN vehicles_live v ON v.device=b.vehicle
                WHERE b.vehicle IS NOT NULL GROUP BY b.vehicle ORDER BY 2 NULLS LAST, 1 LIMIT 500""", f.params).fetchall()

    return router
