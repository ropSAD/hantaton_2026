"""Read-only punctuality reports over stop calls. The map's travel-time loss is a separate metric."""
import csv
from datetime import date
from io import BytesIO, StringIO
from typing import Literal
from xml.sax.saxutils import escape
from zipfile import ZipFile, ZIP_DEFLATED

from fastapi import APIRouter, Depends, HTTPException, Query, Response

import config


class Filters:
    def __init__(self, start: date | None = None, end: date | None = None,
                 route_id: str | None = None, direction: int | None = Query(None, ge=0, le=99),
                 vehicle: str | None = None, company: str | None = None,
                 stop_id: str | None = None, day_type: Literal["all", "workday", "weekend", "holiday"] = "all",
                 hour_from: int = Query(0, ge=0, le=23), hour_to: int = Query(23, ge=0, le=23),
                 early_seconds: int = Query(config.EARLY_SECONDS, ge=0, le=86400),
                 late_seconds: int = Query(config.ON_TIME_SECONDS, ge=0, le=86400),
                 sort: Literal["abs_desc", "abs_asc"] = "abs_desc"):
        if start and end and start > end:
            raise HTTPException(422, "Дата начала позже даты окончания")
        self.params = dict(start=start, end=end, route_id=route_id, direction=direction, vehicle=vehicle, company=company,
                           stop_id=stop_id, day_type=day_type, hour_from=hour_from, hour_to=hour_to,
                           early_seconds=early_seconds, late_seconds=late_seconds)
        self.sort = sort

    def base(self):
        filters = []
        for name, expression in (
            ("start", "c.service_date >= %(start)s"), ("end", "c.service_date <= %(end)s"),
            ("route_id", "c.route_id = %(route_id)s"), ("direction", "c.direction = %(direction)s"),
            ("stop_id", "s.id = %(stop_id)s"), ("vehicle", "c.vehicle = %(vehicle)s"),
            ("company", "r.company = %(company)s"),
        ):
            if self.params[name] is not None:
                filters.append(expression)
        holiday = "EXISTS (SELECT 1 FROM holidays h WHERE h.day=c.service_date)"
        if self.params["day_type"] == "workday":
            filters.append(f"extract(isodow FROM c.service_date) <= 5 AND NOT {holiday}")
        if self.params["day_type"] == "weekend":
            filters.append(f"extract(isodow FROM c.service_date) >= 6 AND NOT {holiday}")
        if self.params["day_type"] == "holiday":
            filters.append(holiday)
        hour = "extract(hour FROM c.planned_at AT TIME ZONE 'Asia/Yekaterinburg')::int"
        if self.params["hour_from"] <= self.params["hour_to"]:
            filters.append(f"{hour} BETWEEN %(hour_from)s AND %(hour_to)s")
        else:
            filters.append(f"({hour} >= %(hour_from)s OR {hour} <= %(hour_to)s)")
        where = " AND ".join(filters)
        return f"""
            SELECT c.route_id, r.name AS route_name, c.direction, c.service_date, c.trip,
                   c.seq, s.id AS stop_id, s.name AS stop_name, c.status, c.source,
                   c.planned_at,c.actual_at,c.forecast_at,{hour} AS hour,c.vehicle,
                   to_char(c.service_date,'YYYY-MM') AS month,
                   CASE WHEN c.status IN ('observed','early') THEN
                       extract(epoch FROM c.actual_at - c.planned_at)::float8 END AS delta
            FROM stop_calls c JOIN routes r ON r.id=c.route_id
            JOIN route_stops rs USING(route_id,direction,seq)
            JOIN stops s ON s.id=rs.stop_id WHERE {where}
        """


# Every aggregate uses the same call population, tolerance and trip identity.
# Group names are internal constants; filter values are driver parameters.
def grouped(conn, f, dimensions=(), top_n=None):
    keys = ", ".join(dimensions)
    prefix = keys + ", " if keys else ""
    trip_partition = prefix + "route_id, direction, service_date, trip"
    by = f"GROUP BY {keys}" if keys else ""
    order = "ORDER BY avg_abs_delta DESC NULLS LAST, count DESC, " + keys if top_n else ""
    limit = "LIMIT %(top_n)s" if top_n else ""
    query = f"""
        WITH base AS ({f.base()}), tagged AS (
          SELECT *, delta BETWEEN -%(early_seconds)s AND %(late_seconds)s AS ok
          FROM base WHERE status <> 'duplicate'
        ), trips AS (
          -- Trip punctuality is judged at the terminal: the last observed stop must be one of the last
          -- three of the trip, otherwise the trip is not assessed (its denominator is separate).
          SELECT *, row_number() OVER (PARTITION BY {trip_partition} ORDER BY seq) AS n,
              max(seq) OVER (PARTITION BY {trip_partition}) AS last_seq,
              max(seq) FILTER (WHERE delta IS NOT NULL) OVER (PARTITION BY {trip_partition}) AS last_obs_seq,
              first_value(delta) OVER (PARTITION BY {trip_partition} ORDER BY delta IS NULL, seq DESC) AS final_delta,
              bool_and(status='cancelled') OVER (PARTITION BY {trip_partition}) AS cancelled,
              -- Planned in the past and not a single stop reached: possibly not operated (GPS gap is possible).
              bool_and(status='missing') OVER (PARTITION BY {trip_partition}) AS unobserved
          FROM tagged
        ), judged AS (
          SELECT *, coalesce(last_obs_seq >= last_seq - 2, false) AS assessed FROM trips
        )
        SELECT {prefix}count(delta) AS count, count(*) AS scheduled,
               count(*) FILTER (WHERE ok) AS within,
               100.0::float8 * count(*) FILTER (WHERE ok) / nullif(count(delta),0) AS within_pct,
               avg(greatest(0,delta)) FILTER (WHERE delta IS NOT NULL) / 60 AS avg_delay,
               avg(delta) / 60 AS avg_signed,
               avg(delta) FILTER (WHERE delta > %(late_seconds)s) / 60 AS avg_late,
               count(*) FILTER (WHERE delta > %(late_seconds)s) AS late_count,
               count(*) FILTER (WHERE delta < -%(early_seconds)s) AS early_count,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY greatest(0,delta))
                   FILTER (WHERE delta IS NOT NULL) / 60 AS median_delay,
               avg(abs(delta)) / 60 AS avg_abs_delta,
               count(*) FILTER (WHERE n=1) AS planned_trips,
               count(*) FILTER (WHERE n=1 AND assessed) AS trips,
               count(*) FILTER (WHERE n=1 AND assessed AND final_delta BETWEEN -%(early_seconds)s AND %(late_seconds)s) AS trips_within,
               count(*) FILTER (WHERE n=1 AND assessed AND final_delta > %(late_seconds)s) AS late_trips,
               count(*) FILTER (WHERE n=1 AND assessed AND final_delta < -%(early_seconds)s) AS early_trips,
               100.0::float8 * count(*) FILTER (WHERE n=1 AND assessed AND final_delta BETWEEN -%(early_seconds)s AND %(late_seconds)s)
                   / nullif(count(*) FILTER (WHERE n=1 AND assessed),0) AS trip_within_pct,
               count(*) FILTER (WHERE n=1 AND cancelled) AS dropped_trips,
               count(*) FILTER (WHERE n=1 AND unobserved AND NOT cancelled) AS possible_dropped
        FROM judged {by} {order} {limit}
    """
    # A group with no observed calls cannot rank as a worst location.
    if top_n:
        query = query.replace(f"{by} {order}", f"{by} HAVING count(delta)>0 {order}")
    rows = conn.execute(query, {**f.params, "top_n": top_n}).fetchall()
    for row in rows:
        for key in ("stop_name", "route_name"):
            if key in row:
                row["name"] = row.pop(key)
    return rows


def detail_sql(f):
    ordering = "DESC" if f.sort == "abs_desc" else "ASC"
    return f"""WITH base AS ({f.base()})
            SELECT route_id,route_name,stop_id,stop_name,trip,direction,service_date,vehicle,
                   seq,planned_at,actual_at,forecast_at,status,source,delta / 60 AS delta_minutes
            FROM base ORDER BY abs(delta) {ordering} NULLS LAST,
                               service_date DESC,route_id,direction,trip,seq"""


EXPORT_COLUMNS = {
    "route_id": "ID маршрута", "route_name": "Маршрут", "direction": "Направление",
    "stop_id": "ID остановки", "stop_name": "Остановка", "trip": "Рейс",
    "service_date": "Дата движения", "planned_at": "План (ISO 8601)", "actual_at": "Факт (ISO 8601)",
    "forecast_at": "Прогноз (ISO 8601)", "delta_minutes": "Дельта, мин",
    "status": "Статус", "source": "Источник", "vehicle": "Устройство"
}


def export_values(record):
    for key in EXPORT_COLUMNS:
        value = record[key]
        yield value.isoformat() if isinstance(value, date) else value


def render_csv(rows):
    output = StringIO(newline="")
    writer = csv.writer(output, delimiter=";")
    writer.writerow(EXPORT_COLUMNS.values())
    for row in rows:
        values = list(export_values(row))
        # Spreadsheet apps evaluate formula-like text even in a quoted CSV cell.
        writer.writerow(["'" + v if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@"))
                         else v for v in values])
    return output.getvalue().encode("utf-8-sig")


def render_xlsx(rows):
    """Write one typed worksheet without dependencies or formula evaluation."""
    stream = BytesIO()
    ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    package = "http://schemas.openxmlformats.org/package/2006/relationships"
    with ZipFile(stream, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
        archive.writestr("_rels/.rels", f'<Relationships xmlns="{package}"><Relationship Id="rId1" Type="{office}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        archive.writestr("xl/workbook.xml", f'<workbook xmlns="{ns}" xmlns:r="{office}"><sheets><sheet name="Пунктуальность" sheetId="1" r:id="rId1"/></sheets></workbook>')
        archive.writestr("xl/_rels/workbook.xml.rels", f'<Relationships xmlns="{package}"><Relationship Id="rId1" Type="{office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        with archive.open("xl/worksheets/sheet1.xml", "w") as sheet:
            sheet.write(f'<worksheet xmlns="{ns}"><sheetData>'.encode())
            from itertools import chain
            for n, values in enumerate(chain([EXPORT_COLUMNS.values()], map(export_values, rows)), start=1):
                if n > 1048576:
                    raise HTTPException(422, "Превышен лимит строк листа XLSX. Сузьте период или выгрузите CSV.")
                cells = []
                for i, value in enumerate(values):
                    address = f'{chr(65+i)}{n}'
                    if isinstance(value, (int, float)):
                        cells.append(f'<c r="{address}"><v>{value}</v></c>')
                    elif value is not None:
                        text = escape("".join(c for c in str(value) if ord(c)>=32 or c in "\t\r\n"))
                        cells.append(f'<c r="{address}" t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>')
                sheet.write(f'<row r="{n}">{"".join(cells)}</row>'.encode())
            sheet.write(b'</sheetData></worksheet>')
    return stream.getvalue()


def report_router(database):
    router = APIRouter(prefix="/api/punctuality")

    @router.get("/options")
    def options(route_id: str | None = None):
        with database() as conn:
            routes = conn.execute("SELECT id,name,source FROM routes ORDER BY name,id").fetchall()
            params = (route_id,) if route_id else ()
            cond = "WHERE route_id=%s" if route_id else ""
            stops = conn.execute(f"""SELECT DISTINCT s.id,s.name FROM route_stops rs
                                     JOIN stops s ON s.id=rs.stop_id {cond} ORDER BY s.name,s.id""", params).fetchall()
            months = conn.execute(f"""SELECT DISTINCT to_char(service_date,'YYYY-MM') AS month
                                    FROM stop_calls {cond} ORDER BY month DESC""", params).fetchall()
            return dict(routes=routes, stops=stops, months=[m["month"] for m in months])

    @router.get("")
    def report(f: Filters = Depends(), top_n: int = Query(10, ge=1, le=100),
               offset: int=Query(0, ge=0), limit: int=Query(100, ge=1, le=1000)):
        with database() as conn:
            summary = grouped(conn, f)[0]
            total = conn.execute(f"SELECT count(*) AS n FROM ({f.base()}) b", f.params).fetchone()["n"]
            rows = conn.execute(detail_sql(f) + " LIMIT %(limit)s OFFSET %(offset)s",
                                {**f.params, "limit":limit,"offset":offset}).fetchall()
            daily = conn.execute(f"""
                SELECT service_date, count(*) AS count, avg(delta) / 60 AS avg_signed,
                       percentile_cont(0.5) WITHIN GROUP (ORDER BY greatest(0, delta)) / 60 AS median_delay
                FROM ({f.base()}) calls
                WHERE delta IS NOT NULL AND status <> 'duplicate'
                GROUP BY service_date ORDER BY service_date DESC LIMIT 14
            """, f.params).fetchall()
            return dict(summary=summary, total_rows=total, rows=rows, daily=daily[::-1],
                        monthly=sorted(grouped(conn,f,("month",)),key=lambda r:r["month"]),
                        top_routes=grouped(conn,f,("route_id","route_name"),top_n),
                        top_stops=grouped(conn,f,("stop_id","stop_name"),top_n),
                        stop_hour=grouped(conn,f,("stop_id","stop_name","hour")),
                        route_hour=grouped(conn,f,("route_id","route_name","hour")))

    @router.get("/quality")
    def quality(f: Filters = Depends()):
        """Defective data: GPS gaps, frozen points, off-route vehicles, duplicate runs, schedule changes."""
        p = f.params
        cond = ["(%(start)s::date IS NULL OR q.service_date >= %(start)s)",
                "(%(end)s::date IS NULL OR q.service_date <= %(end)s)",
                "(%(route_id)s::text IS NULL OR q.route_id = %(route_id)s)",
                "(%(direction)s::int IS NULL OR q.direction = %(direction)s)"]
        with database() as conn:
            flags = conn.execute(f"""SELECT flag, count(*) AS events,
                    count(DISTINCT (route_id,direction,service_date,trip)) AS trips
                FROM gps_quality q WHERE {' AND '.join(cond)} GROUP BY flag ORDER BY flag""", p).fetchall()
            versions = conn.execute("""SELECT v.route_id, r.name AS route_name, v.version, v.valid_from, v.valid_to
                FROM schedule_versions v JOIN routes r ON r.id=v.route_id
                WHERE (%(route_id)s::text IS NULL OR v.route_id=%(route_id)s)
                  AND (%(end)s::date IS NULL OR v.valid_from <= %(end)s)
                  AND (%(start)s::date IS NULL OR v.valid_to >= %(start)s)
                ORDER BY v.valid_from, v.route_id, v.version""", p).fetchall()
            return dict(flags=flags, versions=versions)

    @router.get("/export")
    def export(format: Literal["csv","xlsx"], f: Filters = Depends()):
        with database() as conn, conn.cursor(name="export_rows") as cursor:
            cursor.execute(detail_sql(f), f.params)
            if format == "csv":
                content, mime = render_csv(cursor), "text/csv; charset=utf-8"
            else:
                content = render_xlsx(cursor)
                mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            return Response(content, media_type=mime, headers={
                "Content-Disposition": f'attachment; filename="punctuality.{format}"'
            })
    return router

