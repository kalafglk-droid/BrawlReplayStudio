#!/usr/bin/env python3
"""Patch the pinned 11.00 research harness to expose per-tick fighter positions.

This changes only the user's local checkout of the third-party research source.
It does not inject into or modify the Brawlhalla process or game files.
"""
from __future__ import annotations

import argparse
from pathlib import Path

INIT_OLD = '''        players.append({"e": e, "body": body, "drone": d, "f": None, "lives": lives, "kos": [], "let_go": [],
                        "weapon": None})'''
INIT_NEW = '''        players.append({"e": e, "body": body, "drone": d, "f": None, "lives": lives, "kos": [], "let_go": [],
                        "weapon": None, "trace": []})'''

TRACE_ANCHOR = '''        if all(p["body"]["state"] == 7 for p in players):'''
TRACE_BLOCK = '''        # Brawl Replay Studio: capture the local research simulator's estimated position per tick.
        for p in players:
            f, body = p["f"], p["body"]
            x = f.x if f is not None else body["x"]
            y = f.y if f is not None else body["y"]
            airborne = bool(f is None or f.ground is None)
            facing_left = bool(f.facing_left) if f is not None else False
            action = f.power.get("name") if f is not None and f.power is not None else None
            p["trace"].append((t, float(x), float(y), airborne, facing_left, action))

''' + TRACE_ANCHOR

RETURN_OLD = '''    return {p["e"]["id"]: {"kos": p["kos"], "let_go": p["let_go"], "hits": p.get("hits", []),
                           "items": p.get("items", [])} for p in players}'''
RETURN_NEW = '''    return {p["e"]["id"]: {"kos": p["kos"], "let_go": p["let_go"], "hits": p.get("hits", []),
                           "items": p.get("items", []), "trace": p["trace"]} for p in players}'''


def patch_text(text: str) -> tuple[str, bool]:
    if "Brawl Replay Studio: capture the local research simulator's estimated position per tick." in text:
        return text, False
    for old, new, label in (
        (INIT_OLD, INIT_NEW, "player trace initialization"),
        (TRACE_ANCHOR, TRACE_BLOCK, "per-tick trace capture"),
        (RETURN_OLD, RETURN_NEW, "trace return value"),
    ):
        if old not in text:
            raise RuntimeError(f"Could not locate expected 11.00 harness anchor: {label}. Upstream source changed; refusing to patch.")
        text = text.replace(old, new, 1)
    compile(text, "harness.py", "exec")
    return text, True


def patch_file(path: Path) -> bool:
    source = path.read_text(encoding="utf-8")
    updated, changed = patch_text(source)
    if changed:
        backup = path.with_suffix(path.suffix + ".brs-backup")
        if not backup.exists():
            backup.write_text(source, encoding="utf-8")
        path.write_text(updated, encoding="utf-8")
    return changed


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True, type=Path)
    args = ap.parse_args()
    target = args.repo / "tools" / "bh" / "harness.py"
    if not target.is_file():
        raise SystemExit(f"Harness not found: {target}")
    changed = patch_file(target)
    print("patched" if changed else "already-patched")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
