#!/usr/bin/env python3
"""Journaling wrapper around the official WhaleTown CLI (agent/wt.py).

Runs `wt.py <args>` unchanged, echoes its output, and appends one line per call
to agent/journal.jsonl so the game UI can replay what the local agent did.
Anything that looks like a credential is redacted before it is written, and the
secret seed of `craft` / `farm-discover` is replaced by [SECRET] in the journal
while the real seed -> result pair is kept privately in ~/.whale-town/seeds.json.

    python3 -I agent/wtj.py move --to 2,1
    python3 -I agent/wtj.py --after 40 gather-start --difficulty normal   # wait 40s first

A call rejected with a short cooldown (`retry_after_sec` <= 100) is retried once
automatically after waiting it out.
"""
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
JOURNAL = os.path.join(HERE, "journal.jsonl")
SEED_BOOK = os.path.expanduser("~/.whale-town/seeds.json")
SECRET_SEED_CMDS = ("craft", "farm-discover")
MAX_RESULT_BYTES = 12_000


def scrub(obj, secret):
    if isinstance(obj, dict):
        return {k: scrub(v, secret) for k, v in obj.items()}
    if isinstance(obj, list):
        return [scrub(v, secret) for v in obj]
    if isinstance(obj, str) and secret and secret in obj:
        return obj.replace(secret, "[SECRET]")
    return obj


def remember_seed(cmd, seed, ok, result):
    try:
        with open(SEED_BOOK, encoding="utf-8") as fh:
            book = json.load(fh)
    except (OSError, ValueError):
        book = []
    book.append({"ts": int(time.time()), "cmd": cmd, "seed": seed, "ok": ok, "result": result})
    os.makedirs(os.path.dirname(SEED_BOOK), exist_ok=True)
    fd = os.open(SEED_BOOK, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(book, fh, ensure_ascii=False, indent=1)


def redact(obj):
    if isinstance(obj, dict):
        return {k: ("[REDACTED]" if "token" in k.lower() else redact(v)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact(v) for v in obj]
    return obj


def run(args):
    return subprocess.run(
        [sys.executable, "-I", os.path.join(HERE, "wt.py"), *args],
        capture_output=True,
        text=True,
    )


def cooldown_of(proc):
    """Seconds to wait if the call was refused for a short cooldown, else 0."""
    if proc.returncode == 0:
        return 0
    try:
        err = json.loads(proc.stderr).get("error") or {}
        wait = float(err.get("retry_after_sec") or 0)
    except (ValueError, TypeError, AttributeError):
        return 0
    return wait if 0 < wait <= 100 else 0


def main():
    args = sys.argv[1:]
    if len(args) >= 2 and args[0] == "--after":
        time.sleep(max(0.0, min(110.0, float(args[1]))))
        args = args[2:]
    proc = run(args)
    wait = cooldown_of(proc)
    if wait:
        sys.stderr.write(f"[wtj] cooldown, waiting {wait:.0f}s then retrying once...\n")
        time.sleep(wait + 1)
        proc = run(args)
    sys.stdout.write(proc.stdout)
    sys.stderr.write(proc.stderr)

    cmd = args[0] if args else ""
    if cmd in ("apply", "verify", "watch", ""):
        return proc.returncode

    raw = proc.stdout if proc.returncode == 0 else proc.stderr
    try:
        result = redact(json.loads(raw))
    except (ValueError, TypeError):
        result = {"raw": raw[:2000]}
    if len(json.dumps(result, ensure_ascii=False).encode("utf-8")) > MAX_RESULT_BYTES:
        keep = {k: v for k, v in result.items() if not isinstance(v, (list, dict))} if isinstance(result, dict) else {}
        keep["_truncated"] = True
        result = keep

    shown = list(args[1:])
    if cmd in SECRET_SEED_CMDS and "--seed" in shown and shown.index("--seed") + 1 < len(shown):
        i = shown.index("--seed") + 1
        secret = shown[i]
        remember_seed(cmd, secret, proc.returncode == 0, result)
        shown[i] = "[SECRET]"
        result = scrub(result, secret)

    entry = {"ts": round(time.time(), 2), "cmd": cmd, "args": shown, "ok": proc.returncode == 0, "result": result}
    with open(JOURNAL, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
