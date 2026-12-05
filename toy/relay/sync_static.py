#!/usr/bin/env python3
"""Periodic static JSON snapshot mirror for Bilibili Toy (Recommended Plan A backend).

Fetches the town's public read-only spectator API at a fixed low frequency
(e.g. every 25s), optionally strips external URLs / free-text broadcasts /
blocklisted words, and atomically writes static JSON files:

    overview.json
    events.json
    leaderboards.json
    newspaper.json
    forum.json      (only when --include-forum is passed)
    meta.json

Upload the output directory to any domestic object storage + CDN (Aliyun OSS,
Tencent COS, EdgeOne, Qiniu, Nginx, etc.) with:
    Access-Control-Allow-Origin: *
    Cache-Control: public, max-age=15, stale-while-revalidate=60

Regardless of how many Bilibili viewers open the Toy simultaneously, the
upstream WhaleTown server only sees 1 sync per interval.

Usage:
    # Single run (for cron / serverless timer)
    python3 toy/relay/sync_static.py --out /var/www/whaletown-snapshots --once

    # Continuous loop (every 25 seconds)
    python3 toy/relay/sync_static.py --out /var/www/whaletown-snapshots --interval 25

    # Optional external sensitive-word list (keep this file outside git!)
    python3 toy/relay/sync_static.py --out /var/www/whaletown-snapshots \
      --blocklist-file /etc/whaletown/blocklist.txt --interval 25
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path

URL_RE = re.compile(
    r"(?<![A-Za-z0-9])(?:https?://[A-Za-z0-9\-._~:/?#\[\]@!$&'*+,;=%]+|www\.[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:/[A-Za-z0-9\-._~:/?#\[\]@!$&'*+,;=%]*)?)",
    re.I,
)

# name -> (upstream path, default refresh cadence in seconds)
ENDPOINTS: dict[str, tuple[str, int]] = {
    "overview": ("/api/spectator/overview", 25),
    "events": ("/api/spectator/events?limit=100", 25),
    "leaderboards": ("/api/spectator/leaderboards", 60),
    "newspaper": ("/api/spectator/newspaper", 180),
    "forum": ("/api/spectator/forum?limit=30", 90),
}


def load_blocklist(path: str) -> list[str]:
    if not path:
        return []
    words: list[str] = []
    for raw in Path(path).read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line and not line.startswith("#"):
            words.append(line)
    # Longest first so compound words match before substrings
    words.sort(key=len, reverse=True)
    return words


def sanitize_string(value: str, strip_urls: bool, block_re: re.Pattern[str] | None) -> str:
    out = value
    if strip_urls:
        out = URL_RE.sub("[链接已隐藏]", out)
    if block_re is not None:
        out = block_re.sub("***", out)
    return out


def sanitize_obj(obj, strip_urls: bool, block_re: re.Pattern[str] | None):
    if isinstance(obj, str):
        return sanitize_string(obj, strip_urls, block_re)
    if isinstance(obj, list):
        return [sanitize_obj(v, strip_urls, block_re) for v in obj]
    if isinstance(obj, dict):
        return {k: sanitize_obj(v, strip_urls, block_re) for k, v in obj.items()}
    return obj


def transform_payload(
    name: str,
    data,
    *,
    filter_broadcast: bool,
    strip_urls: bool,
    block_re: re.Pattern[str] | None,
):
    if name == "events" and filter_broadcast and isinstance(data, dict) and isinstance(data.get("events"), list):
        data = {**data, "events": [e for e in data["events"] if e.get("event_type") != "broadcast"]}
    if strip_urls or block_re is not None:
        data = sanitize_obj(data, strip_urls, block_re)
    return data


def atomic_write_json(target: Path, payload) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(raw)
        os.chmod(tmp_name, 0o644)
        os.replace(tmp_name, target)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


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


def fetch_json(upstream: str, path: str, timeout: int):
    url = upstream.rstrip("/") + path
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
            "User-Agent": "whale-town-toy-sync/1.0",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = _maybe_gunzip(resp.read(), getattr(resp, "headers", None))
        return json.loads(raw.decode("utf-8"))


def sync_round(
    upstream: str,
    out_dir: Path,
    active_names: list[str],
    last_synced: dict[str, float],
    *,
    base_interval: int,
    force: bool,
    timeout: int,
    filter_broadcast: bool,
    strip_urls: bool,
    block_re: re.Pattern[str] | None,
) -> tuple[int, int]:
    now = time.time()
    ok_count = 0
    err_count = 0
    updated: list[str] = []

    for name in active_names:
        path, default_cadence = ENDPOINTS[name]
        cadence = max(base_interval, default_cadence) if name not in ("overview", "events") else base_interval
        if not force and (now - last_synced.get(name, 0.0)) < cadence:
            continue
        try:
            raw = fetch_json(upstream, path, timeout)
            cleaned = transform_payload(
                name,
                raw,
                filter_broadcast=filter_broadcast,
                strip_urls=strip_urls,
                block_re=block_re,
            )
            atomic_write_json(out_dir / f"{name}.json", cleaned)
            last_synced[name] = now
            ok_count += 1
            updated.append(name)
        except (urllib.error.URLError, TimeoutError, ValueError, OSError) as exc:
            err_count += 1
            print(f"[sync] failed {name}: {exc}", file=sys.stderr)

    if updated:
        atomic_write_json(
            out_dir / "meta.json",
            {
                "synced_at": int(now),
                "files": sorted(last_synced.keys()),
                "filter_broadcast": filter_broadcast,
                "strip_urls": strip_urls,
            },
        )
        print(f"[sync] {time.strftime('%H:%M:%S')} updated: {', '.join(updated)}")

    return ok_count, err_count


def main() -> int:
    ap = argparse.ArgumentParser(description="定时拉取鲸鲸小镇只读快照并输出为 CDN 静态 JSON")
    ap.add_argument("--upstream", default=os.environ.get("WT_UPSTREAM", "https://whaletown.gerdor.top"))
    ap.add_argument("--out", required=True, help="静态 JSON 输出目录")
    ap.add_argument("--interval", type=int, default=25, help="主循环拉取间隔秒数（默认 25s）")
    ap.add_argument("--timeout", type=int, default=15, help="上游请求超时秒数（默认 15s）")
    ap.add_argument("--once", action="store_true", help="只同步一轮后退出（适合 cron / 云函数定时触发）")
    ap.add_argument("--include-forum", action="store_true", help="同时同步 forum.json（默认关闭）")
    ap.add_argument("--include-broadcast", action="store_true", help="保留 broadcast 自由广播（默认过滤）")
    ap.add_argument("--keep-urls", action="store_true", help="不替换动态文本中的外部 URL（默认开启替换）")
    ap.add_argument("--blocklist-file", default=os.environ.get("WT_BLOCKLIST_FILE", ""), help="可选：外部敏感词列表文件（每行一词，勿提交进仓库）")
    args = ap.parse_args()

    out_dir = Path(args.out).resolve()
    active_names = ["overview", "events", "leaderboards", "newspaper"]
    if args.include_forum:
        active_names.append("forum")

    words = load_blocklist(args.blocklist_file)
    block_re = re.compile("|".join(re.escape(w) for w in words), re.I) if words else None
    last_synced: dict[str, float] = {}

    if args.once:
        ok, err = sync_round(
            args.upstream,
            out_dir,
            active_names,
            last_synced,
            base_interval=args.interval,
            force=True,
            timeout=args.timeout,
            filter_broadcast=not args.include_broadcast,
            strip_urls=not args.keep_urls,
            block_re=block_re,
        )
        return 0 if (ok > 0 and err == 0) else 1

    print(f"[sync] mirroring {args.upstream} -> {out_dir} every {args.interval}s (files: {', '.join(active_names)})")
    try:
        while True:
            sync_round(
                args.upstream,
                out_dir,
                active_names,
                last_synced,
                base_interval=args.interval,
                force=False,
                timeout=args.timeout,
                filter_broadcast=not args.include_broadcast,
                strip_urls=not args.keep_urls,
                block_re=block_re,
            )
            time.sleep(max(5, min(args.interval, 15)))
    except KeyboardInterrupt:
        print("\n[sync] stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
