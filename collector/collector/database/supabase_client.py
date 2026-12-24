"""Connections to the Supabase Postgres projects, with server-side credentials only.

Employer project: owns every job listing (direct and aggregated), sources, runs and settings. Read and written.
Website project:  ZIP code centres for placing listings on the map. Read only.
Prepared statements are off so the connection works through Supabase's transaction pooler too.
"""
from __future__ import annotations

import re

import psycopg
from psycopg.rows import dict_row


def _is_local(url: str) -> bool:
    return bool(re.search(r"@(localhost|127\.0\.0\.1|\[::1\])[:/]", url))


def connect(url: str, *, readonly: bool = False) -> psycopg.Connection:
    if not url:
        raise RuntimeError("A database URL is missing. See collector/README.md.")
    conn = psycopg.connect(
        url,
        autocommit=True,
        row_factory=dict_row,
        prepare_threshold=None,
        application_name="cjb-collector",
        sslmode="disable" if _is_local(url) else "require",
        connect_timeout=20,
    )
    conn.execute("SET search_path TO public, extensions")
    if readonly:
        conn.execute("SET default_transaction_read_only = on")
    return conn
