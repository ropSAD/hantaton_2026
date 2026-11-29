"""Time loss on route segments ("Потери времени").

For one matched trip and consecutive observed stops A -> B (seq B = seq A + 1):
    planned run = planned(B) - planned(A); actual run = actual(B) - actual(A)
    loss        = actual run - planned run = deviation(B) - deviation(A)
A bus 7 min late at A and 10 min late at B lost 3 minutes on this segment, not 10; a negative loss
means it made up time. Negative values are kept in the aggregate. The metric includes the dwell at A,
because the source gives arrivals only (no departures); it is therefore not a pure road delay.
Pairs with |loss| > LOSS_MAX_ABS_SECONDS are treated as matching errors and excluded (counted).
Only GPS/operator facts are used, never forecasts. Directions are separate segments.
"""
from datetime import date, datetime, time, timedelta, timezone
from statistics import median

from fastapi import APIRouter, HTTPException, Query

import config

PERIODS = {"15m": timedelta(minutes=15), "1h": timedelta(hours=1), "today": None, "7d": timedelta(days=7)}


def segment_losses(calls):
    """calls: dicts route_id, direction, service_date, trip, seq, planned_at, actual_at (observed only).
    Returns {(route, direction, seq): [loss seconds, ...]} and the number of excluded pairs."""
    by_trip, result, excluded = {}, {}, 0
    for c in calls:
        by_trip.setdefault((c["route_id"], c["direction"], c["service_date"], c["trip"]), []).append(c)
    for key, items in by_trip.items():
        items.sort(key=lambda c: c["seq"])
        for a, b in zip(items, items[1:]):
            if b["seq"] != a["seq"] + 1:
                continue  # a skipped stop: the pair spans two segments, not comparable
            loss = ((b["actual_at"] - a["actual_at"]) - (b["planned_at"] - a["planned_at"])).total_seconds()
            if abs(loss) > config.LOSS_MAX_ABS_SECONDS:
                excluded += 1
                continue
            result.setdefault((key[0], key[1], b["seq"]), []).append(loss)
    return result, excluded


def window(period, start, end, now=None):
    now = now or datetime.now(timezone.utc)
    if start or end:
        first = start or end
        last = end or start
        if first > last or (last - first).days > 92:
            raise HTTPException(422, "Период: начало не позже конца, не больше 92 дней")
        return datetime.combine(first, time(3), config.LOCAL), datetime.combine(last + timedelta(days=1), time(3), config.LOCAL)
    if period not in PERIODS:
        raise HTTPException(422, "period: 15m, 1h, today или 7d")
    if period == "today":
        from transport.schedules import service_day
        return datetime.combine(service_day(now), time(3), config.LOCAL), now
    return now - PERIODS[period], now


SQL = """
WITH observed AS (
  SELECT c.route_id, c.direction, c.service_date, c.trip, c.seq, c.planned_at, c.actual_at, c.vehicle,
         lag(c.seq) OVER w AS prev_seq, lag(c.planned_at) OVER w AS prev_planned, lag(c.actual_at) OVER w AS prev_actual
  FROM stop_calls c
  WHERE c.actual_at IS NOT NULL AND c.status IN ('observed','early')
    AND c.actual_at >= %(lo)s - interval '3 hours' AND c.actual_at < %(hi)s {extra}
  WINDOW w AS (PARTITION BY c.route_id, c.direction, c.service_date, c.trip ORDER BY c.seq)
), pairs AS (
  SELECT *, extract(epoch FROM (actual_at - prev_actual) - (planned_at - prev_planned)) AS loss,
            extract(epoch FROM planned_at - prev_planned) AS planned_run, extract(epoch FROM actual_at - prev_actual) AS actual_run
  FROM observed WHERE prev_seq = seq - 1 AND actual_at >= %(lo)s
)
SELECT p.route_id, r.number AS route_number, p.direction, p.seq, a.id AS from_id, a.name AS from_name, b.id AS to_id, b.name AS to_name,
       count(*) FILTER (WHERE abs(loss) <= %(cap)s) AS observations,
       count(*) FILTER (WHERE abs(loss) > %(cap)s) AS excluded,
       count(DISTINCT vehicle) FILTER (WHERE abs(loss) <= %(cap)s) AS vehicles,
       avg(loss) FILTER (WHERE abs(loss) <= %(cap)s) AS avg_loss,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY loss) FILTER (WHERE abs(loss) <= %(cap)s) AS median_loss,
       avg(planned_run) FILTER (WHERE abs(loss) <= %(cap)s) AS planned_run,
       avg(actual_run) FILTER (WHERE abs(loss) <= %(cap)s) AS actual_run,
       max(actual_at) AS last_seen
FROM pairs p JOIN routes r ON r.id = p.route_id
JOIN route_stops ra ON ra.route_id = p.route_id AND ra.direction = p.direction AND ra.seq = p.seq - 1 JOIN stops a ON a.id = ra.stop_id
JOIN route_stops rb ON rb.route_id = p.route_id AND rb.direction = p.direction AND rb.seq = p.seq JOIN stops b ON b.id = rb.stop_id
GROUP BY 1,2,3,4,5,6,7,8
"""


def losses_router(database):
    router = APIRouter(prefix="/api/analytics")

    @router.get("/losses")
    def losses(period: str = "1h", start: date | None = None, end: date | None = None,
               route_id: str | None = None, direction: int | None = Query(None, ge=0, le=99),
               top_n: int | None = Query(None, ge=1, le=200)):
        """Per-segment time loss for the map layer and the dashboard ranking. Methodology: module docstring."""
        lo, hi = window(period, start, end)
        extra = ""
        params = dict(lo=lo, hi=hi, cap=config.LOSS_MAX_ABS_SECONDS)
        if route_id:
            extra += " AND c.route_id = %(route_id)s"
            params["route_id"] = route_id
        if direction is not None:
            extra += " AND c.direction = %(direction)s"
            params["direction"] = direction
        with database() as conn:
            rows = conn.execute(SQL.format(extra=extra), params).fetchall()
        for row in rows:
            row["level"] = config.loss_level(row["median_loss"], row["observations"])
            row["low_sample"] = row["observations"] < config.LOSS_MIN_OBSERVATIONS
        if top_n:
            rows = sorted((r for r in rows if not r["low_sample"]), key=lambda r: -(r["median_loss"] or 0))[:top_n]
        return dict(period=period if not (start or end) else "custom", start=lo, end=hi, segments=rows,
                    min_observations=config.LOSS_MIN_OBSERVATIONS, thresholds=list(config.LOSS_THRESHOLDS),
                    methodology=__doc__)

    return router
