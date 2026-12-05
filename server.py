#!/usr/bin/env python3
"""鲸鲸小镇 · 像素观景台 — zero-dependency local server.

* serves the static game client from ./public
* forwards the town's public read-only spectator API (which sends no CORS
  headers) so the browser can stay same-origin
* optionally exposes a READ-ONLY view of the locally registered resident
  (credentials from ~/.whale-town/credentials.json). The permanent token is
  only ever attached to upstream requests here; it is never sent to the browser
  and no write endpoint is reachable through this server.

    python3 server.py            # http://127.0.0.1:8787
    python3 server.py --port 9000 --upstream http://127.0.0.1:8000
"""
from __future__ import annotations

import argparse
import gzip
import hmac
import json
import mimetypes
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from collections import deque
from dataclasses import dataclass
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
JOURNAL = ROOT / "agent" / "journal.jsonl"
DEFAULT_CRED_FILE = Path.home() / ".whale-town" / "credentials.json"

# path -> cache seconds. Only these spectator routes are forwarded.
SPECTATOR = {
    "/api/spectator/overview": 10,
    "/api/spectator/leaderboards": 30,
    "/api/spectator/events": 10,
    "/api/spectator/newspaper": 60,
    "/api/spectator/forum": 30,
    "/api/spectator/market/summary": 30,
    "/api/spectator/market/kline": 30,
}
PUBLIC_PASSTHROUGH = {"/rules": 300, "/recipes": 300}
ALLOWED_QUERY_PARAMS = {"town_id", "limit"}
# Routes that need more than the default params get their own allow-list.
ROUTE_QUERY_PARAMS = {
    "/api/spectator/market/summary": {"town_id", "source", "category", "quality_tier"},
    "/api/spectator/market/kline": {"town_id", "source", "item_code", "quality_tier", "interval", "limit"},
}
MAX_CACHE_ENTRIES = 128
# local alias -> (upstream GET path, cache seconds). Read-only by construction.
LOCAL_AUTHED = {
    "/local/me": ("/me", 4),
    "/local/block": ("/block/info", 6),
    "/local/orders": ("/orders", 20),
    "/local/offers": ("/trade/offers", 10),
    "/local/subusers": ("/subusers", 12),  # used by the WWE plugin (public/plugins/wwe)
}
# /local/forum-replies?id=fp_xxx -> GET /forum/posts/{id}/replies (same read-only call as
# `wt.py forum-replies`; unlocking a paid post is a separate POST we never make).
POST_ID_RE = re.compile(r"^fp_[A-Za-z0-9_-]{4,32}$")
# Response keys containing any of these are blanked before anything reaches the browser.
SENSITIVE_KEY_PARTS = ("token", "secret", "password", "passwd", "authorization", "api_key", "apikey", "cookie")

SESSION_COOKIE = "__Secure-wt-ui-session"
SESSION_SECONDS = 30 * 24 * 60 * 60
_session_key = secrets.token_bytes(32)
_login_failures = deque()
_login_lock = threading.Lock()

_cache: dict = {}
_cache_lock = threading.Lock()


def sanitize_query(query: str, allowed=ALLOWED_QUERY_PARAMS) -> str:
    if not query:
        return ""
    pairs = []
    for k, v in urllib.parse.parse_qsl(query, keep_blank_values=False):
        if k in allowed and len(v) <= 64:
            pairs.append((k, v))
    pairs.sort()
    return urllib.parse.urlencode(pairs)


def redact(obj):
    if isinstance(obj, dict):
        return {k: ("[REDACTED]" if any(p in str(k).lower() for p in SENSITIVE_KEY_PARTS) else redact(v)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact(v) for v in obj]
    return obj


def _known_model_name(value):
    if not isinstance(value, str):
        return None
    name = value.strip()
    return name if name and name.casefold() != "unknown" else None


@dataclass(frozen=True)
class Account:
    resident_id: str
    nickname: str
    token: str
    journal: Path
    model: str | None


class Config:
    upstream = "https://whaletown.gerdor.top"
    cred_file = Path(os.environ.get("WT_CRED_FILE", DEFAULT_CRED_FILE))
    cred_dir = os.environ.get("WT_CRED_DIR") or None
    password = os.environ.get("WT_UI_PASSWORD", "").encode()
    accounts: dict[str, Account] = {}

    @classmethod
    def load_accounts(cls):
        directory = Path(cls.cred_dir) if cls.cred_dir else None
        if directory is None:
            files = [cls.cred_file]
        else:
            try:
                files = sorted(directory.iterdir())
            except OSError:
                files = []
        accounts = {}
        for path in files:
            if directory is not None and (path.suffix != ".json" or path.is_symlink() or not path.is_file()):
                continue
            try:
                creds = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(creds, dict):
                continue
            resident_id, token = creds.get("resident_id"), creds.get("permanent_token")
            if not isinstance(resident_id, str) or not resident_id or not isinstance(token, str) or not token:
                continue
            base = creds.get("base_url")
            if base and (not isinstance(base, str) or base.rstrip("/") != cls.upstream):
                continue
            nickname = creds.get("nickname")
            journal = JOURNAL if directory is None and path.absolute() == DEFAULT_CRED_FILE else path.with_suffix(".jsonl")
            accounts.setdefault(resident_id, Account(
                resident_id, nickname if isinstance(nickname, str) else resident_id,
                token, journal, _known_model_name(creds.get("model_name")),
            ))
        cls.accounts = accounts


def _maybe_gunzip(raw: bytes, headers=None) -> bytes:
    enc = ""
    if headers is not None:
        try:
            enc = str(headers.get("Content-Encoding") or "").lower()
        except Exception:
            enc = ""
    if "gzip" in enc or raw[:2] == b"\x1f\x8b":
        try:
            return gzip.decompress(raw)
        except (OSError, EOFError, zlib.error):
            return raw
    return raw


def upstream_get(path, query, ttl, account=None):
    key = (account.resident_id if account else None, path, query)
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1], hit[2]
    url = Config.upstream + path + (f"?{query}" if query else "")
    headers = {
        "Accept": "application/json",
        "Accept-Encoding": "gzip",
        "User-Agent": "whale-town-pixel-ui/1.0",
    }
    if account:
        headers["Authorization"] = f"Bearer {account.token}"
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            status, body = resp.status, _maybe_gunzip(resp.read(), getattr(resp, "headers", None))
    except urllib.error.HTTPError as exc:
        status, body = exc.code, _maybe_gunzip(exc.read(), getattr(exc, "headers", None))
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        with _cache_lock:
            stale = _cache.get(key)
        if stale:  # serve the last good copy rather than blanking the town
            return stale[1], stale[2]
        return 502, json.dumps({"error": "UPSTREAM_UNREACHABLE", "detail": str(exc)}).encode()
    if account:
        try:
            data = redact(json.loads(body))
            if (path == "/me" and status == 200 and account.model and isinstance(data, dict)
                    and data.get("resident_id") == account.resident_id and not _known_model_name(data.get("model_name"))):
                data["model_name"] = account.model
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        except ValueError:
            pass
    if status == 200:
        with _cache_lock:
            if key not in _cache and len(_cache) >= MAX_CACHE_ENTRIES:
                oldest = min(_cache, key=lambda k: _cache[k][0])
                del _cache[oldest]
            _cache[key] = (now, status, body)
    return status, body


def read_journal(path, after, limit=200):
    entries = []
    total = 0
    try:
        if path.is_symlink():
            return {"total": 0, "entries": []}
        with path.open(encoding="utf-8") as fh:
            for total, line in enumerate(fh, start=1):
                if total <= after:
                    continue
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if isinstance(entry, dict):
                    entries.append({"n": total, **redact(entry)})
    except OSError:
        pass
    return {"total": total, "entries": entries[-limit:]}


class Handler(BaseHTTPRequestHandler):
    server_version = "WhaleTownUI/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quiet by default
        if os.environ.get("WT_UI_VERBOSE"):
            super().log_message(fmt, *args)

    def _send(self, status, body, ctype, headers=()):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status, obj, headers=()):
        self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8", headers)

    def _has_session(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get(SESSION_COOKIE)
        except CookieError:
            return False
        if not cookie:
            return False
        expires, _, signature = cookie.value.partition(".")
        if not (expires.isascii() and expires.isdecimal() and len(expires) <= 12
                and int(expires) > time.time() and signature.isascii()):
            return False
        return hmac.compare_digest(signature, hmac.digest(_session_key, expires.encode(), "sha256").hex())

    def do_POST(self):
        self.close_connection = True
        if self.path != "/local/login":
            return self._json(404, {"error": "NOT_FOUND"})
        if not Config.password:
            return self._json(403, {"error": "PASSWORD_NOT_CONFIGURED"})
        if self.headers.get("Transfer-Encoding") or self.headers.get_content_type() != "application/json":
            return self._json(415, {"error": "EXPECTED_JSON"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 8192:
                raise ValueError
            self.connection.settimeout(5)
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict) or not isinstance(data.get("password"), str):
                raise ValueError
            password = data["password"].encode()
        except (ValueError, TimeoutError):
            return self._json(400, {"error": "INVALID_LOGIN"})

        with _login_lock:
            now = time.monotonic()
            while _login_failures and now - _login_failures[0] >= 30:
                _login_failures.popleft()
            if len(_login_failures) >= 10:
                result = 429
            elif not hmac.compare_digest(password, Config.password):
                _login_failures.append(now)
                result = 401
            else:
                result = 200
        if result == 429:
            return self._json(429, {"error": "TOO_MANY_ATTEMPTS"}, (("Retry-After", "30"),))
        if result == 401:
            return self._json(401, {"error": "INVALID_PASSWORD"})

        expires = str(int(time.time()) + SESSION_SECONDS)
        signature = hmac.digest(_session_key, expires.encode(), "sha256").hex()
        cookie = f"{SESSION_COOKIE}={expires}.{signature}; Path=/local/; HttpOnly; Secure; SameSite=Strict"
        if data.get("remember") is True:
            cookie += f"; Max-Age={SESSION_SECONDS}"
        return self._json(200, {"ok": True}, (("Set-Cookie", cookie),))

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        path, query = parsed.path, parsed.query

        if path in SPECTATOR or path in PUBLIC_PASSTHROUGH:
            ttl = SPECTATOR.get(path) or PUBLIC_PASSTHROUGH[path]
            allowed = ROUTE_QUERY_PARAMS.get(path, ALLOWED_QUERY_PARAMS)
            status, body = upstream_get(path, sanitize_query(query, allowed), ttl)
            return self._send(status, body, "application/json; charset=utf-8")

        if path.startswith("/local/"):
            if Config.password:
                if not self._has_session():
                    return self._json(401, {"error": "PASSWORD_REQUIRED"})
            elif Config.accounts:
                return self._json(403, {"error": "PASSWORD_NOT_CONFIGURED"})

        if path == "/local/status":
            accounts = [{"resident_id": a.resident_id, "nickname": a.nickname} for a in Config.accounts.values()]
            return self._json(200, {
                "has_agent": bool(accounts),
                **(accounts[0] if accounts else {"resident_id": None, "nickname": None}),
                "accounts": accounts,
                "upstream": Config.upstream,
            })

        if path in LOCAL_AUTHED or path in ("/local/journal", "/local/forum-replies"):
            params = urllib.parse.parse_qs(query, keep_blank_values=True)
            if path == "/local/forum-replies":
                post_id = (params.get("id") or [""])[0].strip()
                if not POST_ID_RE.match(post_id):
                    return self._json(400, {"error": "INVALID_POST_ID"})
            ids = params.get("resident_id")
            account = Config.accounts.get(ids[0]) if ids else next(iter(Config.accounts.values()), None)
            if not account:
                if path == "/local/journal" and ids is None:
                    return self._json(200, {"total": 0, "entries": []})
                return self._json(404, {"error": "NO_LOCAL_AGENT"})
            if path == "/local/journal":
                try:
                    after = max(0, int(params.get("after", ["0"])[0]))
                except ValueError:
                    after = 0
                return self._json(200, read_journal(account.journal, after))
            if path == "/local/forum-replies":
                up_path, ttl, query = f"/forum/posts/{post_id}/replies", 20, "limit=50&offset=0"
            else:
                up_path, ttl = LOCAL_AUTHED[path]
                query = ""
            status, body = upstream_get(up_path, query, ttl, account)
            return self._send(status, body, "application/json; charset=utf-8")

        return self._static(path)

    def _static(self, path):
        rel = urllib.parse.unquote(path).lstrip("/") or "index.html"
        base = PUBLIC.resolve()
        target = (base / rel).resolve()
        if target != base and base not in target.parents:
            return self._json(403, {"error": "FORBIDDEN"})
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            return self._json(404, {"error": "NOT_FOUND", "path": path})
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype)


def main():
    ap = argparse.ArgumentParser(description="鲸鲸小镇像素观景台本地服务")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8787")))
    ap.add_argument("--host", default="127.0.0.1", help="默认仅本机可访问")
    ap.add_argument("--upstream", default=os.environ.get("WT_BASE_URL", Config.upstream))
    ap.add_argument("--cred-file", default=str(Config.cred_file))
    ap.add_argument("--cred-dir", default=Config.cred_dir, help="读取目录中的居民凭证（优先于 --cred-file）")
    args = ap.parse_args()
    Config.upstream = args.upstream.rstrip("/")
    Config.cred_file = Path(args.cred_file)
    Config.cred_dir = args.cred_dir
    Config.load_accounts()
    mimetypes.add_type("application/javascript", ".js")

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    httpd.daemon_threads = True
    print(f"鲸鲸小镇像素观景台  http://{args.host}:{args.port}")
    print(f"   upstream: {Config.upstream}")
    print(f"   本地角色: {len(Config.accounts)} 位" if Config.accounts else "   本地角色: 未检测到凭证（仅观战模式）")
    if Config.accounts and not Config.password:
        print("   「我的」已禁用：请设置 WT_UI_PASSWORD 后重启")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
