"""Render docs/playbook.md from the engine's creative playbook (the single source of truth).
usage: python scripts/playbook_doc.py   (run from the repo root; PYTHONPATH=engines)"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engines"))
from renderkitfram_engine.playbook import PLAYBOOK  # noqa: E402


def render() -> str:
    out = ["# The renderkitfram creative playbook", "", f"Generated from `engines/renderkitfram_engine/playbook.py` (engine {PLAYBOOK['version']}) — the same guide the `get_playbook` MCP tool returns.", "", "The direction knowledge an agent (or a person) needs to make a video people finish, expressed against what the engine can do. It teaches *judgement*: which format fits which intent, how to open, how to pace, how to sound, and what to avoid.", "", "## How to use it", ""]
    out += [f"{i + 1}. {step}" for i, step in enumerate(PLAYBOOK["howToUse"])]
    out += ["", "## Craft principles", "", "| Principle | Rule | Why |", "|---|---|---|"]
    out += [f"| **{p['name']}** | {p['rule']} | {p['why']} |" for p in PLAYBOOK["principles"]]
    out += ["", "## Formats", "", "Pick the format from the intent of the brief. Shares are fractions of the total duration.", ""]
    for f in PLAYBOOK["formats"]:
        out += [f"### {f['name']} (`{f['id']}`)", "", f"*Best for:* {f['bestFor']} · *Length:* {f['durationSeconds'][0]}–{f['durationSeconds'][1]} s", "", "| Beat | Share | Scene kinds | Goal |", "|---|---|---|---|"]
        out += [f"| {b['beat']} | {int(round(b['share'] * 100))} % | {', '.join('`' + k + '`' for k in b['kinds'])} | {b['goal']} |" for b in f["structure"]]
        s = f["sound"]
        out += ["", f"*Sound:* moods {', '.join('`' + m + '`' for m in s['moods'])} — {s['rule']}", ""]
    out += ["## Hook formulas", "", "| Formula | Example | Scene kinds |", "|---|---|---|"]
    out += [f"| {h['formula']} | “{h['example']}” | {', '.join('`' + k + '`' for k in h['kinds'])} |" for h in PLAYBOOK["hooks"]]
    out += ["", "## Platforms", "", "| Platform | Aspect | Length | Hook by | Captions | Pacing | Notes |", "|---|---|---|---|---|---|---|"]
    for name, p in PLAYBOOK["platforms"].items():
        out += [f"| {name} | {p['aspectRatio']} | {p['lengthSeconds'][0]}–{p['lengthSeconds'][1]} s | {p['hookSeconds']} s | {p['captions']} | {p['pacing']} | {p['notes']} |"]
    out += ["", "## Pacing", ""]
    for key in ("snappy", "standard", "cinematic"):
        p = PLAYBOOK["pacing"][key]
        out += [f"- **{key}** — scenes of {p['sceneSeconds'][0]}–{p['sceneSeconds'][1]} s, {p['bpm'][0]}–{p['bpm'][1]} BPM. Use: {p['use']}."]
    out += [""] + [f"- {r}" for r in PLAYBOOK["pacing"]["rules"]]
    out += ["", "## Sound design", ""] + [f"- {r}" for r in PLAYBOOK["sound"]["rules"]]
    out += ["", "| Job | SFX kinds |", "|---|---|"]
    out += [f"| {job} | {', '.join('`' + k + '`' for k in kinds)} |" for job, kinds in PLAYBOOK["sound"]["byJob"].items()]
    out += ["", "| Emotion | Moods |", "|---|---|"]
    out += [f"| {emo} | {', '.join('`' + m + '`' for m in moods)} |" for emo, moods in PLAYBOOK["sound"]["moodByEmotion"].items()]
    out += ["", "## Scene kinds by job", ""]
    for job, kinds in PLAYBOOK["kindGuide"].items():
        out += [f"- **{job}** — {', '.join('`' + k + '`' for k in kinds) if isinstance(kinds, list) else kinds}"]
    out += ["", "## Mistakes to avoid", ""] + [f"- {m}" for m in PLAYBOOK["mistakes"]]
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    target = Path(__file__).resolve().parents[1] / "docs" / "playbook.md"
    target.write_text(render(), encoding="utf-8")
    print(f"wrote {target}")
