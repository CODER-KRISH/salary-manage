"""PostgreSQL connection handling (one connection per request)."""
import os
from pathlib import Path

import psycopg
from flask import g
from psycopg.rows import dict_row

SCHEMA_FILE = Path(__file__).with_name("schema.sql")


def _connect():
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise RuntimeError("DATABASE_URL is not set. Copy server/.env.example to server/.env and fill it in.")
    # Autocommit: writes that must be atomic use an explicit `with db.transaction():`.
    return psycopg.connect(url, row_factory=dict_row, autocommit=True)


def get_db():
    if "db" not in g:
        g.db = _connect()
    return g.db


def close_db(_exc=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    with _connect() as conn:
        conn.execute(SCHEMA_FILE.read_text(encoding="utf-8"))
