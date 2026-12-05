#!/usr/bin/env python3
"""Local nested-subpath preview server for the Bilibili Toy build.

Mounts dist/toy/ under /toy/<slug>/index.html (matching Bilibili Toy's runtime
subpath) and exposes /__toy_api/* (both static JSON snapshot routes and
/api/spectator/* proxy routes) with CORS headers for local end-to-end testing.

Usage:
    python3 toy/build.py --local-preview --api-style static
    python3 toy/preview_server.py
    # Open http://127.0.0.1:8788/toy/whale-town/index.html
"""
from __future__ import annotations

import argparse
import gzip
import json
import mimetypes
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

STATIC_TO_UPSTREAM = {
    "/overview.json": ("/api/spectator/overview", "", 15),
    "/events.json": ("/api/spectator/events", "limit=100", 15),
    "/leaderboards.json": ("/api/spectator/leaderboards", "", 45),
    "/newspaper.json": ("/api/spectator/newspaper", "", 120),
    "/forum.json": ("/api/spectator/forum", "limit=30", 60),
}

PROXY_TTLS = {
    "/api/spectator/overview": 15,
    "/api/spectator/events": 15,
    "/api/spectator/leaderboards": 45,
    "/api/spectator/newspaper": 120,
    "/api/spectator/forum": 60,
}

_cache: dict[str, tuple[float, int, bytes]] = {}
_lock = threading.Lock()


class PreviewConfig:
    dist_dir = ROOT / "dist" / "toy"
    slug = "whale-town"
    upstream = "https://whaletown.gerdor.top"
    static_dir: Path | None = None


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


def fetch_upstream(path: str, query: str, ttl: int) -> tuple[int, bytes]:
    key = f"{path}?{query}"
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1], hit[2]
    url = PreviewConfig.upstream.rstrip("/") + path + (f"?{query}" if query else "")
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
            "User-Agent": "whale-town-toy-preview/1.0",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            status, body = resp.status, _maybe_gunzip(resp.read(), getattr(resp, "headers", None))
    except urllib.error.HTTPError as exc:
        status, body = exc.code, _maybe_gunzip(exc.read(), getattr(exc, "headers", None))
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        with _lock:
            stale = _cache.get(key)
        if stale:
            return stale[1], stale[2]
        return 502, json.dumps({"error": "UPSTREAM_UNREACHABLE", "detail": str(exc)}).encode("utf-8")
    if status == 200:
        with _lock:
            _cache[key] = (now, status, body)
    return status, body


class PreviewHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send(self, status: int, body: bytes, ctype: str, extra: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path, query = parsed.path, parsed.query
        prefix = f"/toy/{PreviewConfig.slug}/"

        if path in ("/", f"/toy/{PreviewConfig.slug}"):
            self.send_response(302)
            self.send_header("Location", f"{prefix}index.html")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        if path.startswith("/__toy_api/"):
            sub = path[len("/__toy_api"):]
            cors = {
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "public, max-age=15",
            }
            if PreviewConfig.static_dir and sub in STATIC_TO_UPSTREAM:
                target = (PreviewConfig.static_dir / sub.lstrip("/")).resolve()
                if target.is_file():
                    return self._send(200, target.read_bytes(), "application/json; charset=utf-8", cors)
            if sub in STATIC_TO_UPSTREAM:
                up_path, up_q, ttl = STATIC_TO_UPSTREAM[sub]
                status, body = fetch_upstream(up_path, up_q, ttl)
                return self._send(status, body, "application/json; charset=utf-8", cors)
            if sub in PROXY_TTLS:
                status, body = fetch_upstream(sub, query, PROXY_TTLS[sub])
                return self._send(status, body, "application/json; charset=utf-8", cors)
            return self._send(404, b'{"error":"NOT_FOUND"}', "application/json; charset=utf-8", cors)

        if not path.startswith(prefix):
            # Intentionally reject root-level asset requests so subpath bugs fail loudly.
            return self._send(
                404,
                f"Not found outside Toy subpath {prefix}: {path}\n".encode("utf-8"),
                "text/plain; charset=utf-8",
            )

        rel = urllib.parse.unquote(path[len(prefix):])
        if not rel or rel.endswith("/"):
            # Mirror Bilibili Toy: bare directory URLs are not guaranteed to resolve.
            return self._send(
                404,
                f"Use explicit {prefix}index.html (Bilibili Toy requires /index.html)\n".encode("utf-8"),
                "text/plain; charset=utf-8",
            )

        base = PreviewConfig.dist_dir.resolve()
        target = (base / rel).resolve()
        if target != base and base not in target.parents:
            return self._send(403, b"Forbidden", "text/plain; charset=utf-8")
        if not target.is_file():
            return self._send(404, b"Not Found", "text/plain; charset=utf-8")

        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype, {"Cache-Control": "no-store"})


def main() -> int:
    ap = argparse.ArgumentParser(description="鲸鲸小镇 B 站 Toy 嵌套子路径本地预览服务")
    ap.add_argument("--dist", default=str(ROOT / "dist" / "toy"), help="Toy 构建目录（默认 dist/toy）")
    ap.add_argument("--slug", default="whale-town", help="模拟的 Toy slug（默认 whale-town）")
    ap.add_argument("--port", type=int, default=8788)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--upstream", default="https://whaletown.gerdor.top")
    ap.add_argument("--static-dir", default="", help="可选：直接从本地 sync_static.py 输出目录提供 *.json")
    args = ap.parse_args()

    PreviewConfig.dist_dir = Path(args.dist).resolve()
    PreviewConfig.slug = args.slug
    PreviewConfig.upstream = args.upstream
    PreviewConfig.static_dir = Path(args.static_dir).resolve() if args.static_dir else None
    mimetypes.add_type("application/javascript", ".js")

    if not (PreviewConfig.dist_dir / "index.html").is_file():
        raise SystemExit(f"Build not found at {PreviewConfig.dist_dir}. Run `python3 toy/build.py --local-preview` first.")

    httpd = ThreadingHTTPServer((args.host, args.port), PreviewHandler)
    httpd.daemon_threads = True
    print(f"Bilibili Toy 子路径预览: http://{args.host}:{args.port}/toy/{args.slug}/index.html")
    print(f"  dist: {PreviewConfig.dist_dir}")
    print(f"  API 源: {PreviewConfig.static_dir or PreviewConfig.upstream}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
