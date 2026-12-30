"""Settings from the environment (GitHub Actions secrets in production, an env file locally).

Database credentials are server-side only: the collector connects directly to the Employer project (which owns all
job listings) and reads ZIP code centres from the Website project. Nothing here is ever sent to a browser.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _read_env_file(path: str) -> dict[str, str]:
    """KEY=VALUE lines (the same format as server/.env). Quotes around values are removed."""
    out: dict[str, str] = {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        out[key.strip()] = value
    return out


@dataclass(frozen=True)
class Settings:
    employer_db_url: str
    website_db_url: str
    jooble_api_key: str
    user_agent: str
    usajobs_api_key: str = ""
    usajobs_email: str = ""          # USAJOBS asks for the email the key was issued to as the User-Agent
    http_timeout: float = 20.0
    min_host_interval: float = 1.0     # seconds between requests to the same host
    max_runtime: float = 900.0         # stop starting new sources after this many seconds
    process_grace: float = 240.0       # a source already downloaded may keep saving this much longer (job limit: 25 min)
    source_slice: float = 300.0        # one source saves for at most this long per run; the rest waits for the next run
    jooble_daily_budget: int = 90      # Jooble allows 100 requests a day per key; keep a margin
    agent_data_api_key: str = ""       # agent-data.dev key for the Bandana jobs API
    bandana_daily_budget: int = 30     # agent-data's free plan: 1,000 calls every 30 days (30 a day = 900)
    apify_api_token: str = ""          # Apify API token for the ATS Jobs Scraper source (sources/apify.py)


def load(env_file: str | None = None) -> Settings:
    env = dict(os.environ)
    path = env_file or env.get("COLLECTOR_ENV_FILE")
    if path:
        env = {**_read_env_file(path), **{k: v for k, v in os.environ.items() if k.startswith("COLLECTOR_")}}

    def pick(*names: str) -> str:
        for n in names:
            if env.get(n, "").strip():
                return env[n].strip()
        return ""

    test = env.get("COLLECTOR_TEST") == "1"
    employer = pick("EMPLOYER_DB_URL_TEST") if test else pick("COLLECTOR_EMPLOYER_DB_URL", "EMPLOYER_MIGRATION_DB_URL", "EMPLOYER_DB_URL")
    website = pick("WEBSITE_DB_URL_TEST") if test else pick("COLLECTOR_WEBSITE_DB_URL", "WEBSITE_MIGRATION_DB_URL", "WEBSITE_DB_URL")
    site = pick("APP_URL", "COLLECTOR_SITE_URL") or "https://skiledjob.com"
    return Settings(
        employer_db_url=employer,
        website_db_url=website,
        jooble_api_key="" if test else pick("JOOBLE_API_KEY"),
        user_agent=f"SkiledJobCollector/1.0 (+{site.rstrip('/')}/about.html)",
        usajobs_api_key="" if test else pick("USAJOBS_API_KEY"),
        usajobs_email="" if test else pick("USAJOBS_EMAIL"),
        max_runtime=float(pick("COLLECTOR_MAX_RUNTIME") or 900),
        process_grace=float(pick("COLLECTOR_PROCESS_GRACE") or 240),
        source_slice=float(pick("COLLECTOR_SOURCE_SLICE") or 300),
        jooble_daily_budget=int(pick("JOOBLE_DAILY_BUDGET") or 90),
        agent_data_api_key="" if test else pick("AGENT_DATA_API_KEY"),
        bandana_daily_budget=int(pick("BANDANA_DAILY_BUDGET") or 30),
        apify_api_token="" if test else pick("APIFY_API_TOKEN", "APIFY_TOKEN"),
    )
