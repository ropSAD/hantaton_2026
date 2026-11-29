"""Run the built web client and API with an isolated local PostgreSQL instance."""
import os
import secrets
import shutil
import subprocess
import sys
from pathlib import Path

import psycopg
import uvicorn
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "backend"))
# SmartTransport settings must be in the environment before config.py is imported.
_env = ROOT / ".env.smarttransport"
if _env.exists():
    for _line in _env.read_text(encoding="utf-8").splitlines():
        if "=" in _line and not _line.lstrip().startswith("#"):
            _key, _value = _line.split("=", 1)
            if _value.strip():
                os.environ.setdefault(_key.strip(), _value.strip())
from main import app
from database.operational import migrate


def run():
    dist = ROOT / "frontend" / "dist"
    if not (dist / "index.html").exists():
        raise SystemExit("Build frontend first: npm ci && npm run build")
    state = ROOT / ".local"
    state.mkdir(exist_ok=True)
    bindir = Path(os.environ.get("PG_BIN", Path(shutil.which("pg_ctl") or
        r"C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe").parent))
    cluster = state / "pgdata"
    secret = state / "password"
    if not secret.exists():
        secret.write_text(secrets.token_hex(24), encoding="ascii")
    if not (cluster / "PG_VERSION").exists():
        subprocess.run([bindir / "initdb", "-D", cluster, "-U", "reis", "--auth=scram-sha-256",
                        "--pwfile", secret, "--encoding=UTF8", "--locale=C"], check=True)
    subprocess.run([bindir / "pg_ctl", "-D", cluster, "-l", state / "postgres.log",
                    "-o", "-p 55438 -h 127.0.0.1", "start"], check=True)
    try:
        os.environ["DATABASE_URL"] = "postgresql://reis:" + secret.read_text().strip() + "@127.0.0.1:55438/postgres"
        with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
            if not conn.execute("SELECT to_regclass('public.routes')").fetchone()[0]:
                conn.execute((ROOT / "backend/database/schema.sql").read_text(encoding="utf-8-sig"))
            migrate(conn)
        # The collector runs in the same process locally; in Docker it is a separate service.
        if os.environ.get("SMARTTRANSPORT_TOKEN"):
            import threading
            from collector import main as collect
            threading.Thread(target=collect, name="collector", daemon=True).start()
        else:
            print("SMARTTRANSPORT_TOKEN is empty: the map stays empty until .env.smarttransport is filled")
        app.mount("/", StaticFiles(directory=dist, html=True), name="client")
        uvicorn.run(app, host="127.0.0.1", port=8080)
    finally:
        subprocess.run([bindir / "pg_ctl", "-D", cluster, "stop", "-m", "fast"])


if __name__ == "__main__":
    run()

