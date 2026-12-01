#!/usr/bin/env python3
"""Craft with a secret seed without leaking it into the project folder.

Runs `wt.py craft`, stores seed -> result privately in ~/.whale-town/seeds.json
(chmod 600), and appends a seed-redacted entry to agent/journal.jsonl.

    python3 -I agent/craftj.py --recipe small_backpack --seed "<secret>" [--source-grid G] [--workshop W]
"""
import argparse
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
JOURNAL = os.path.join(HERE, "journal.jsonl")
SEEDS = os.path.expanduser("~/.whale-town/seeds.json")


def redact(obj, seed):
    if isinstance(obj, dict):
        return {k: ("[SECRET]" if k.lower() in ("seed", "seed_plain") or "token" in k.lower() else redact(v, seed)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact(v, seed) for v in obj]
    if isinstance(obj, str) and seed and seed in obj:
        return obj.replace(seed, "[SECRET]")
    return obj


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--recipe", required=True)
    ap.add_argument("--seed", required=True)
    ap.add_argument("--source-grid", default=None)
    ap.add_argument("--workshop", default=None)
    a = ap.parse_args()
    cmd = [sys.executable, "-I", os.path.join(HERE, "wt.py"), "craft", "--recipe", a.recipe, "--seed", a.seed]
    if a.source_grid:
        cmd += ["--source-grid", a.source_grid]
    if a.workshop:
        cmd += ["--workshop", a.workshop]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    raw = proc.stdout if proc.returncode == 0 else proc.stderr
    try:
        result = json.loads(raw)
    except ValueError:
        result = {"raw": raw[:2000]}

    try:
        with open(SEEDS, encoding="utf-8") as fh:
            book = json.load(fh)
    except (OSError, ValueError):
        book = []
    book.append({"ts": int(time.time()), "recipe": a.recipe, "seed": a.seed, "ok": proc.returncode == 0, "result": result})
    fd = os.open(SEEDS, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(book, fh, ensure_ascii=False, indent=1)

    safe = redact(result, a.seed)
    args = ["--recipe", a.recipe, "--seed", "[SECRET]"]
    if a.source_grid:
        args += ["--source-grid", a.source_grid]
    entry = {"ts": round(time.time(), 2), "cmd": "craft", "args": args, "ok": proc.returncode == 0, "result": safe}
    with open(JOURNAL, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    print(json.dumps(safe, ensure_ascii=False, indent=2))
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
