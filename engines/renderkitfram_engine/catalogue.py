"""The creative catalogue of this engine build — every generative option an AI agent can use through the MCP
link: instruments, drum voices, moods, grooves, SFX kinds + design stage, voice styles, scene kinds, visual
libraries, transitions. `python -m renderkitfram_engine.catalogue` prints it as JSON for the gateway sync."""
from __future__ import annotations

import json
from typing import Any

from . import ENGINE_VERSION
from .playbook import PLAYBOOK
from .audio.sfxrecipe import RECIPE_DOC
from .audio import DESIGN_DEFAULT, DESIGN_DOC, DESIGN_RANGES, MOODS, all_kinds, sfx_catalogue, voice_style_catalogue
from .audio.arrangement import BASS_STYLES, DRUM_STYLES, MOODS as MOOD_DEFS
from .audio.drums import list_drums
from .audio.instruments import list_instruments
from .audio.narration import KOKORO_VOICES, VOICE_LANG
from .audio.voicefx import STYLE_PARAMS


def scene_catalogue() -> list[dict[str, Any]]:
    from .creative import scene_docs, VENDOR_LIBS

    return [{"kind": k, **v} for k, v in scene_docs().items()] + [{"kind": "@libs", "description": "Vendor libraries available to scenes and customJs via ctx.lib(name)", "libs": {k: v["label"] for k, v in VENDOR_LIBS.items()}}]


def build_catalogue() -> dict[str, Any]:
    return {
        "engineVersion": ENGINE_VERSION,
        "playbook": PLAYBOOK,
        "moods": {m: {k: v for k, v in d.items() if k not in ("instruments",)} | {"instruments": {r: list(v) for r, v in (d.get("instruments") or {}).items()}} for m, d in MOOD_DEFS.items()},
        "drumStyles": {k: (list(v) if isinstance(v, (list, tuple)) else v) for k, v in DRUM_STYLES.items()} if isinstance(DRUM_STYLES, dict) else list(DRUM_STYLES),
        "bassStyles": {k: (list(v) if isinstance(v, (list, tuple)) else v) for k, v in BASS_STYLES.items()} if isinstance(BASS_STYLES, dict) else list(BASS_STYLES),
        "instruments": list_instruments(),
        "drums": list_drums(),
        "sfx": {"kinds": sfx_catalogue(), "customRecipe": RECIPE_DOC, "design": {k: {"default": DESIGN_DEFAULT[k], "doc": DESIGN_DOC[k], "type": t, "min": lo, "max": hi} for k, (lo, hi, t) in DESIGN_RANGES.items()}},
        "voiceStyles": voice_style_catalogue(),
        "voices": {"kokoro": list(KOKORO_VOICES), "byLanguage": {lang: [v for v in KOKORO_VOICES if VOICE_LANG.get(v[:2]) == lang] for lang in sorted(set(VOICE_LANG.values()))}, "languages": sorted(set(VOICE_LANG.values()))},
        "scenes": scene_catalogue(),
        "visualSystems": ["aurora", "paper", "blueprint", "cinema", "neon", "minimal", "organic", "mono", "gradient_mesh"],
        "transitions": TRANSITIONS,
        "manifestSchema": _manifest_schema(),
    }


def _manifest_schema() -> dict:
    """JSON Schema of the ProductionManifest (what manifestPatch must conform to)."""
    from .manifest import ProductionManifest

    try:
        schema = ProductionManifest.model_json_schema()
        schema.pop("title", None)
        return schema
    except Exception as exc:  # never block the catalogue
        return {"error": f"{type(exc).__name__}: {exc}"}
TRANSITIONS: list[dict[str, Any]] = [
    {"type": "fade", "params": "color"}, {"type": "dip_to_color", "params": "color"}, {"type": "wipe", "params": "direction(left|right|up|down),color"}, {"type": "slide", "params": "direction"},
    {"type": "zoom", "params": "scale,direction(in|out)"}, {"type": "flip", "params": "axis(x|y),intensity"}, {"type": "whip", "params": "direction"}, {"type": "blur", "params": "amount"},
    {"type": "flash", "params": "color,intensity"}, {"type": "glitch", "params": "intensity"}, {"type": "split", "params": "color"}, {"type": "streaks", "params": "direction"}, {"type": "luma_fade", "params": "intensity"},
    {"type": "clock_wipe", "params": ""}, {"type": "wipe_left", "params": ""}, {"type": "wipe_right", "params": ""}, {"type": "wipe_up", "params": ""}, {"type": "slide_push", "params": ""},
    {"type": "iris", "params": ""}, {"type": "zoom_through", "params": ""}, {"type": "morph_glow", "params": ""}, {"type": "cut", "params": ""},
]
TRANSITION_DOC = {"type": "one of transitions", "durationFrames": "transition length (default 18)", "direction": "left|right|up|down|in|out", "color": "curtain colour", "intensity": "0..2", "scale": "zoom amount", "amount": "blur amount", "softness": "", "axis": "x|y"}


if __name__ == "__main__":
    print(json.dumps(build_catalogue(), indent=2, ensure_ascii=False, sort_keys=True))
