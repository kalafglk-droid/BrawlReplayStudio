#!/usr/bin/env python3
"""Run the experimental, patch-11.00 1v1 movement harness on one local replay."""
from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import subprocess
import sys


def fail(message: str, code: str = "SIMULATION_UNAVAILABLE") -> None:
    print(json.dumps({"ok": False, "code": code, "message": message}, ensure_ascii=False))
    raise SystemExit(2)


def run_checked(command: list[str], cwd: Path, timeout: int = 300) -> str:
    try:
        result = subprocess.run(command, cwd=str(cwd), text=True, capture_output=True, timeout=timeout)
    except FileNotFoundError as exc:
        fail(f"تعذر العثور على Python أو أداة التشغيل: {exc}", "PYTHON_NOT_FOUND")
    except subprocess.TimeoutExpired:
        fail("انتهت مهلة تجهيز بيانات اللعبة المحلية. أعد المحاولة.", "PREP_TIMEOUT")
    if result.returncode != 0:
        details = (result.stderr or result.stdout or "").strip()
        fail("فشل تجهيز بيانات اللعبة المحلية: " + details[-1800:], "GAME_DATA_ERROR")
    return result.stdout.strip()


def ensure_swz(repo: Path, game: Path) -> Path:
    work_swz = repo / "work" / "swz"
    needed = [
        work_swz / "Game.swz" / "HeroTypes.xml",
        work_swz / "Game.swz" / "RuneTypes.xml",
        work_swz / "Init.swz" / "LevelTypes.xml",
    ]
    if all(p.is_file() for p in needed):
        return work_swz

    bht = repo / "tools" / "bht.py"
    if not bht.is_file():
        fail("نسخة محرك البحث المحلي غير مكتملة.", "ENGINE_MISSING")
    # The tool extracts code/data from the user's own Brawlhalla installation.
    # Nothing is uploaded or copied into this application package.
    key_text = run_checked([sys.executable, "-I", str(bht), "swz-key", "--game", str(game), "--suffix", "1100"], repo, 600)
    tokens = [line.strip() for line in key_text.splitlines() if line.strip().isdigit()]
    if not tokens:
        fail("لم أستطع استخراج مفتاح SWZ من ملفات اللعبة المحلية. قد تكون نسخة اللعبة أحدث من 11.00.", "SWZ_KEY_NOT_FOUND")
    key = tokens[-1]
    run_checked([sys.executable, "-I", str(bht), "swz-dump", "--game", str(game), "--key", key], repo, 900)
    if not all(p.is_file() for p in needed):
        fail("اكتمل فك الأرشيف لكن ملفات البيانات المطلوبة غير موجودة.", "SWZ_DATA_INCOMPLETE")
    return work_swz


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True, type=Path)
    ap.add_argument("--game", required=True, type=Path)
    ap.add_argument("--replay", required=True, type=Path)
    args = ap.parse_args()
    repo, game, replay_path = args.repo.resolve(), args.game.resolve(), args.replay.resolve()

    if not replay_path.is_file():
        fail("ملف Replay غير موجود.", "REPLAY_NOT_FOUND")
    if not (repo / "tools" / "bh" / "replay.py").is_file():
        fail("لم يتم تثبيت محرك البحث المحلي. شغّل setup_local_engine_windows.bat أولاً.", "ENGINE_MISSING")
    if sys.version_info < (3, 10):
        fail("محرك الحركة يحتاج Python 3.10 أو أحدث.", "PYTHON_VERSION_UNSUPPORTED")
    if not game.is_dir() or not (game / "BrawlhallaAir.swf").is_file():
        fail("حدد مجلد تثبيت Brawlhalla الصحيح أولاً.", "GAME_FOLDER_INVALID")

    # Apply a narrow, anchor-checked patch to the local research harness only.
    from patch_harness import patch_file
    harness_path = repo / "tools" / "bh" / "harness.py"
    try:
        patch_file(harness_path)
    except Exception as exc:
        fail(str(exc), "HARNESS_PATCH_MISMATCH")

    sys.path.insert(0, str(repo / "tools"))
    try:
        from bh import replay as replaymod
        from bh import replay_setup, harness, render
        from bh.replay_setup import Swz
        raw = replay_path.read_bytes()
        rep = replaymod.parse(raw)
        if rep.get("version") != 271:
            fail(f"صيغة Replay هي {rep.get('version')} ({rep.get('patch') or 'غير معروفة'}). المحاكي البحثي المتاح مثبت على 271 / Patch 11.00 فقط؛ لن نخمن توافق صيغة أحدث.", "UNSUPPORTED_REPLAY_VERSION")
        if len(rep.get("entities", [])) != 2:
            fail(f"هذا النموذج الأولي يدعم مباريات 1v1 فقط، والملف يحتوي {len(rep.get('entities', []))} لاعبين.", "UNSUPPORTED_PLAYER_COUNT")
        # Verify the exact bytecode anchor set before extracting or trusting simulation data.
        bht = repo / "tools" / "bht.py"
        run_checked([sys.executable, "-I", str(bht), "abc-extract", "--game", str(game)], repo, 600)
        verify = run_checked([sys.executable, "-I", str(bht), "movement-verify"], repo, 300)
        if "mismatches 0" not in verify.lower():
            fail("ملفات Brawlhalla لا تطابق بصمات كود Patch 11.00 المطلوبة للمحاكي. غالباً لديك تحديث أحدث.", "GAME_BUILD_MISMATCH")
        swz_root = ensure_swz(repo, game)

        swz = Swz(str(swz_root))
        setup = replay_setup.setup(rep, swz)
        length_ms = int(rep.get("length_ms") or rep.get("settings", {}).get("duration", 0) * 1000 or 60000)
        ticks = max(1, min(37500, math.ceil(length_ms / harness.STEP_MS) + 100))
        lives = rep.get("settings", {}).get("starting_lives", 0)
        simulated = harness.play(
            rep["entities"], rep["random_seed"], setup["points"], setup["drone_camera"], setup["grid"],
            (setup["cam"], setup["kill"]), setup["stats"], rep["inputs"], setup["cells"],
            lives=lives, lives_mode=lives > 0, ticks=ticks, dodge_rows=swz.dodge_rows,
            moves_by_id=setup["moves"], hurtbox=swz.hurtbox, world=setup["world"], weapon_slots=swz.items
        )
        level_name, level_xml = swz.level(rep["level_id"])
        if not level_xml:
            fail("لم يتم العثور على بيانات المرحلة في ملفات اللعبة المحلية.", "LEVEL_DATA_MISSING")
        level = render.parse_level(level_xml)
        players = []
        for index, entity in enumerate(rep["entities"]):
            result = simulated.get(entity["id"], {})
            hero = entity.get("heroes", [{}])[0]
            trace = result.get("trace", [])
            players.append({
                "index": index,
                "name": f"P{index + 1}",
                "hero": swz.names.get(hero.get("hero_id"), f"Hero #{hero.get('hero_id')}"),
                "heroId": hero.get("hero_id"),
                "trace": trace,
                "kos": result.get("kos", []),
                "letGo": result.get("let_go", []),
                "hits": result.get("hits", []),
            })
        all_times = [p[0] for player in players for p in player["trace"]]
        if not all_times:
            fail("لم ينتج المحاكي أي إطارات حركة لهذه المباراة.", "EMPTY_SIMULATION")
        start_ms, end_ms = min(all_times), max(all_times)
        out = {
            "ok": True,
            "experimental": True,
            "patch": "11.00",
            "replayVersion": rep["version"],
            "durationMs": int(rep.get("length_ms") or (end_ms - start_ms)),
            "traceStartMs": start_ms,
            "traceEndMs": end_ms,
            "map": {"name": level_name or f"Map {rep.get('level_id')}", "lines": level["lines"], "respawns": level["respawns"], "items": level["items"]},
            "cameraBounds": setup["cam"],
            "players": players,
            "warnings": [
                "محاكاة بحثية تقريبية وليست محرك Brawlhalla الأصلي.",
                "القفز والحركة الأفقية وبعض حالات المراوغة فقط؛ القدرات والضربات والتصادم بين اللاعبين غير مكتملة.",
                "مواضع الشخصيات تقديرية وقد تنحرف عن المباراة الأصلية. لا تستخدمها كتسجيل مطابق أو تصدير نهائي."
            ]
        }
        print(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
        return 0
    except SystemExit:
        raise
    except Exception as exc:  # surface a compact, actionable diagnostic
        fail(f"تعذرت المحاكاة المحلية: {type(exc).__name__}: {exc}", "SIMULATION_ERROR")

if __name__ == "__main__":
    raise SystemExit(main())
