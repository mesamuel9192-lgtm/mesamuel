"""A polite HTTP client: identifies itself, spaces requests to each host, honours robots.txt for web pages and feeds,
retries rate limits and server errors with backoff (and Retry-After), and never follows a request it isn't allowed.

Documented job-board APIs (Greenhouse, Lever, Ashby, Jooble) are made for programs to read, so they are called
directly; robots.txt applies to everything else (RSS feeds, career pages, availability checks of listing pages).
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from dataclasses import dataclass, field

MAX_BODY = 8 * 1024 * 1024
# Official job board APIs of large employers return every job with its description in one answer (one board is
# over 40 MB), so those calls may ask for more, up to this.
MAX_BODY_LARGE = 64 * 1024 * 1024


class FetchError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class NotAllowed(FetchError):
    """robots.txt disallows the URL for this user agent."""


@dataclass
class Response:
    status: int
    url: str
    body: bytes
    headers: dict = field(default_factory=dict)

    def text(self) -> str:
        charset = "utf-8"
        ctype = self.headers.get("content-type", "")
        if "charset=" in ctype:
            charset = ctype.split("charset=", 1)[1].split(";")[0].strip() or "utf-8"
        return self.body.decode(charset, errors="replace")

    def json(self):
        return json.loads(self.body.decode("utf-8", errors="replace"))


class PoliteClient:
    def __init__(self, user_agent: str, timeout: float = 20.0, min_interval: float = 1.0, max_attempts: int = 3, sleep=time.sleep):
        self.user_agent = user_agent
        self.timeout = timeout
        self.min_interval = min_interval
        self.max_attempts = max_attempts
        self.sleep = sleep
        self.requests = 0
        self._last: dict[str, float] = {}
        self._robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}

    # ---------- robots.txt ----------
    def allowed(self, url: str) -> bool:
        parts = urllib.parse.urlsplit(url)
        origin = f"{parts.scheme}://{parts.netloc}"
        if origin not in self._robots:
            rp = urllib.robotparser.RobotFileParser()
            try:
                res = self._send("GET", origin + "/robots.txt", None, {}, robots=False, retry=False)
                if res.status >= 400:
                    rp = None          # no robots.txt (or not readable as one): no restrictions published
                else:
                    rp.parse(res.text().splitlines())
            except FetchError:
                rp = None
            self._robots[origin] = rp
        rp = self._robots[origin]
        return True if rp is None else rp.can_fetch(self.user_agent, url)

    # ---------- requests ----------
    def get(self, url: str, *, robots: bool = True, headers: dict | None = None, max_body: int = MAX_BODY) -> Response:
        return self._send("GET", url, None, headers or {}, robots=robots, max_body=max_body)

    def get_json(self, url: str, *, robots: bool = False, headers: dict | None = None, max_body: int = MAX_BODY):
        res = self.get(url, robots=robots, headers={"Accept": "application/json", **(headers or {})}, max_body=min(max_body, MAX_BODY_LARGE))
        if res.status >= 400:
            raise FetchError(f"HTTP {res.status} from {urllib.parse.urlsplit(url).netloc}", res.status)
        try:
            return res.json()
        except ValueError as e:
            raise FetchError(f"Not JSON from {urllib.parse.urlsplit(url).netloc}: {e}") from e

    def post_json(self, url: str, payload: dict, *, robots: bool = False, redact: str | None = None, headers: dict | None = None):
        body = json.dumps(payload).encode()
        res = self._send("POST", url, body, {"Content-Type": "application/json", "Accept": "application/json", **(headers or {})}, robots=robots, redact=redact)
        if res.status >= 400:
            raise FetchError(f"HTTP {res.status} from {urllib.parse.urlsplit(url).netloc}", res.status)
        try:
            return res.json()
        except ValueError as e:
            raise FetchError(f"Not JSON from {urllib.parse.urlsplit(url).netloc}: {e}") from e

    def _wait_for_host(self, host: str) -> None:
        last = self._last.get(host)
        if last is not None:
            gap = self.min_interval - (time.monotonic() - last)
            if gap > 0:
                self.sleep(gap)
        self._last[host] = time.monotonic()

    def _send(self, method, url, body, headers, *, robots=True, retry=True, redact=None, max_body=MAX_BODY) -> Response:
        if not url.startswith(("https://", "http://")):
            raise FetchError("Only http(s) addresses are fetched.")
        shown = url.replace(redact, "***") if redact else url
        if robots and not self.allowed(url):
            raise NotAllowed(f"robots.txt does not allow {shown}")
        host = urllib.parse.urlsplit(url).netloc
        attempts = self.max_attempts if retry else 1
        for attempt in range(1, attempts + 1):
            self._wait_for_host(host)
            req = urllib.request.Request(url, data=body, method=method, headers={"User-Agent": self.user_agent, **headers})
            self.requests += 1
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as r:
                    data = r.read(max_body + 1)
                    if len(data) > max_body:
                        raise FetchError(f"Response too large from {host}")
                    return Response(r.status, r.geturl(), data, {k.lower(): v for k, v in r.headers.items()})
            except urllib.error.HTTPError as e:
                status = e.code
                if retry and status in (429, 500, 502, 503, 504) and attempt < attempts:
                    self.sleep(self._retry_after(e.headers.get("Retry-After"), attempt))
                    continue
                data = e.read(64 * 1024) if hasattr(e, "read") else b""
                return Response(status, url, data, {k.lower(): v for k, v in (e.headers or {}).items()})
            except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
                if retry and attempt < attempts:
                    self.sleep(self._retry_after(None, attempt))
                    continue
                reason = getattr(e, "reason", e)
                raise FetchError(f"Could not reach {host}: {str(reason).replace(redact, '***') if redact else reason}") from None
        raise FetchError(f"Could not reach {host}")

    @staticmethod
    def _retry_after(header: str | None, attempt: int) -> float:
        try:
            return min(60.0, max(1.0, float(header)))
        except (TypeError, ValueError):
            return min(60.0, 2.0 ** attempt)
