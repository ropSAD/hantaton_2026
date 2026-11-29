import os
from contextlib import contextmanager

import psycopg
from fastapi import FastAPI, HTTPException
from psycopg.rows import dict_row

from api.analytics import analytics_router
from api.live import live_router
from api.losses import losses_router
from api.punctuality import report_router

app = FastAPI(title="Рейс · Сургут", version="0.2.0")


@contextmanager
def database():
    try:
        with psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row, connect_timeout=5) as conn:
            with conn.transaction():
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                yield conn
    except (psycopg.OperationalError, psycopg.errors.UndefinedTable, psycopg.errors.UndefinedColumn) as exc:
        raise HTTPException(503, "Хранилище данных недоступно или не обновлено (запустите сборщик для миграции)") from exc


@app.get("/api/health")
def health():
    with database() as conn:
        conn.execute("SELECT id FROM routes LIMIT 0")
    return {"status": "ok"}


app.include_router(report_router(database))
app.include_router(analytics_router(database))
app.include_router(live_router(database))
app.include_router(losses_router(database))
