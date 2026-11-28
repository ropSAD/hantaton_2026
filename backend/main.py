import os
from contextlib import contextmanager
from datetime import date

import psycopg
from fastapi import FastAPI, HTTPException, Query
from psycopg.rows import dict_row

from analytics import summarize
from etp import fetch_positions
from punctuality import report_router

app = FastAPI(title="Рейс · Сургут", version="0.1.0")


@contextmanager
def database():
    try:
        with psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row, connect_timeout=5) as conn:
            with conn.transaction():
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                yield conn
    except (psycopg.OperationalError, psycopg.errors.UndefinedTable) as exc:
        raise HTTPException(503, "Хранилище данных недоступно") from exc


@app.get("/api/health")
def health():
    with database() as conn:
        conn.execute("SELECT id FROM routes LIMIT 0")
    return {"status": "ok"}


@app.get("/api/routes")
def routes():
    with database() as conn:
        return conn.execute("""
            SELECT r.*, ARRAY(SELECT DISTINCT direction FROM route_stops
                               WHERE route_id=r.id ORDER BY direction) AS directions,
                   ARRAY(SELECT service_date FROM passages
                         WHERE route_id=r.id UNION SELECT service_date FROM stop_calls WHERE route_id=r.id ORDER BY service_date DESC) AS dates
            FROM routes r ORDER BY r.name,r.id
        """).fetchall()


def require_route(conn, route_id):
    if not conn.execute("SELECT 1 FROM routes WHERE id=%s", (route_id,)).fetchone():
        raise HTTPException(404, "Маршрут не найден")


@app.get("/api/analytics")
def analytics(route_id: str, service_date: date, direction: int = Query(0, ge=0, le=1),
              hour: int = Query(9, ge=0, le=23)):
    with database() as conn:
        require_route(conn, route_id)
        stops = conn.execute("""
            SELECT s.id,s.name,s.geom[0] AS lon,s.geom[1] AS lat
            FROM route_stops rs JOIN stops s ON s.id=rs.stop_id
            WHERE rs.route_id=%s AND rs.direction=%s ORDER BY rs.seq
        """, (route_id, direction)).fetchall()
        records = conn.execute("""
            SELECT a.stop_id AS from_id,b.stop_id AS to_id,p.trip,p.planned_seconds,p.actual_seconds,
                   extract(hour FROM p.arrived_at AT TIME ZONE 'Asia/Yekaterinburg')::int AS hour
            FROM passages p
            JOIN route_stops b USING(route_id,direction)
            JOIN route_stops a ON a.route_id=b.route_id AND a.direction=b.direction AND a.seq=b.seq-1
            WHERE b.seq=p.to_seq AND p.route_id=%s AND p.direction=%s AND p.service_date=%s
            ORDER BY p.arrived_at DESC, p.trip,p.to_seq
        """, (route_id, direction, service_date))
        return {"stops": stops, **summarize(records, hour)}


@app.get("/api/vehicles")
def vehicles(route_id: str, direction: int = Query(0, ge=0, le=1)):
    with database() as conn:
        require_route(conn, route_id)
        return conn.execute("""
            SELECT v.id,v.geom[0] AS lon,v.geom[1] AS lat,v.observed_at,
                   (v.observed_at < now()-interval '2 minutes') AS stale
            FROM vehicles v JOIN routes r ON r.id=v.route_id
            WHERE v.route_id=%s AND v.direction=%s AND r.source='live'
            ORDER BY v.id
        """, (route_id, direction)).fetchall()


app.include_router(report_router(database))


@app.get("/api/etp/vehicles")
def etp_vehicles(route_id: int = Query(gt=0)):
    token, uid = os.environ.get("ETP_TOKEN"), os.environ.get("ETP_WUID")
    if not token:
        raise HTTPException(503, "Задайте ETP_TOKEN для доступа к ЕТП")
    try:
        return fetch_positions(route_id, token, uid)
    except (ValueError, KeyError, TypeError, OSError) as exc:
        raise HTTPException(502, "ЕТП недоступен или вернул неожиданный ответ") from exc

