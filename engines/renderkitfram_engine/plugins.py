"""Plugin registry for the production plane — every capability is probed on the actual host, so
`list_plugins`/`health` always report what this worker can really do (never what it "should").

Ten categories: browser_renderer, visual_generation, asset_processing, tts, music_generation,
sound_effects, subtitles, video_encoding, storage (reported by the control plane), quality_assurance."""
from __future__ import annotations

import shutil
import subprocess
from typing import Any

from . import ENGINE_VERSION
from .audio import MOODS, adapter_status, all_kinds, provider_availability
from .audio.drums import list_drums
from .audio.instruments import list_instruments
from .browser_renderer import detect_chromium_executable
from .creative import ASSETS, VENDOR_LIBS, scene_docs

CATEGORIES: tuple[str, ...] = ("browser_renderer", "visual_generation", "asset_processing", "tts", "music_generation", "sound_effects", "subtitles", "video_encoding", "storage", "quality_assurance")


def _cmd_version(binary: str | None) -> str | None:
    if not binary:
        return None
    for flag in ("-version", "--version"):
        try:
            proc = subprocess.run([binary, flag], capture_output=True, text=True, timeout=10)
            out = (proc.stdout or proc.stderr or "").strip().splitlines()
            if out:
                return out[0][:120]
        except Exception:
            pass
    return "installed"


def _has_module(name: str) -> bool:
    try:
        __import__(name)
        return True
    except Exception:
        return False


def discover_runtime_plugins() -> dict[str, Any]:
    chromium = detect_chromium_executable()
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    espeak = shutil.which("espeak-ng") or shutil.which("espeak")
    imagemagick = shutil.which("convert") or shutil.which("magick")
    py = {"playwright": _has_module("playwright"), "numpy": _has_module("numpy"), "scipy": _has_module("scipy"), "soundfile": _has_module("soundfile"), "pillow": _has_module("PIL"), "pydantic": _has_module("pydantic")}
    adapters = adapter_status()
    narr = provider_availability()

    def st(ok: bool) -> str:
        return "available" if ok else "unavailable"

    plugins = [
        {"id": "browser.chromium-playwright", "category": "browser_renderer", "status": st(bool(chromium and py["playwright"])), "version": "chromium: " + str(chromium), "reason": None if chromium and py["playwright"] else "Chromium or the playwright package is missing"},
        {"id": "visual.generative-html", "category": "visual_generation", "status": "available", "version": ENGINE_VERSION, "visualSystems": 9, "sceneKinds": len(scene_docs()), "vendorLibraries": sorted(VENDOR_LIBS), "fonts": len(list((ASSETS / "fonts").glob("*.woff2")))},
        {"id": "assets.pillow-imagemagick", "category": "asset_processing", "status": st(bool(py["pillow"] or imagemagick)), "version": "pillow" if py["pillow"] else _cmd_version(imagemagick)},
        {"id": "tts.kokoro", "category": "tts", "status": st(bool(narr["kokoro"]["ready"])), "engine": narr["kokoro"].get("engine"), "reason": None if narr["kokoro"]["ready"] else f"Kokoro model files not provisioned in {narr['kokoro']['modelDir']}"},
        {"id": "tts.espeak-ng", "category": "tts", "status": st(bool(espeak)), "version": _cmd_version(espeak)},
        {"id": "tts.piper", "category": "tts", "status": st(bool(narr["piper"]["available"])), "version": _cmd_version(narr["piper"].get("binary"))},
        {"id": "music.supercollider", "category": "music_generation", "status": st(bool(adapters["supercollider"]["available"])), "version": _cmd_version(adapters["supercollider"].get("sclang"))},
        {"id": "music.csound", "category": "music_generation", "status": st(bool(adapters["csound"]["available"])), "version": _cmd_version(adapters["csound"].get("binary"))},
        {"id": "music.faust", "category": "music_generation", "status": st(bool(adapters["faust"]["available"])), "version": _cmd_version(adapters["faust"].get("binary"))},
        {"id": "music.procedural-dsp", "category": "music_generation", "status": st(bool(py["numpy"] and py["scipy"] and py["soundfile"])), "version": ENGINE_VERSION, "moods": list(MOODS), "instruments": len(list_instruments()), "drumVoices": len(list_drums()), "maxTracksPerScore": 32},
        {"id": "sfx.procedural-foley", "category": "sound_effects", "status": st(bool(py["numpy"] and py["scipy"] and py["soundfile"])), "version": ENGINE_VERSION, "kinds": all_kinds(), "designStage": ["pitchSemitones", "brightnessDb", "drive", "reverse", "reverb", "intensity", "keepDuration", "lowCutHz", "tailSeconds"]},
        {"id": "subtitles.srt-generator", "category": "subtitles", "status": "available", "version": ENGINE_VERSION, "formats": ["srt", "vtt"]},
        {"id": "encoding.ffmpeg-native", "category": "video_encoding", "status": st(bool(ffmpeg)), "version": _cmd_version(ffmpeg)},
        {"id": "storage.gateway-managed", "category": "storage", "status": "available", "version": ENGINE_VERSION, "reason": "Artifacts are streamed through the gateway; the production plane holds no storage credentials"},
        {"id": "qa.ffprobe-strict", "category": "quality_assurance", "status": st(bool(ffprobe)), "version": _cmd_version(ffprobe)},
    ]
    available = sum(1 for p in plugins if p["status"] == "available")
    by_cat: dict[str, int] = {}
    for p in plugins:
        by_cat[p["category"]] = by_cat.get(p["category"], 0) + (p["status"] == "available")
    return {"engineVersion": ENGINE_VERSION, "total": len(plugins), "available": available, "unavailable": len(plugins) - available, "categories": by_cat, "plugins": plugins}


def detect_capabilities() -> list[str]:
    """Capability tokens advertised to the scheduler; jobs request the tokens they need."""
    caps: list[str] = []
    chromium = detect_chromium_executable()
    if chromium and _has_module("playwright") and shutil.which("ffmpeg"):
        caps.append("chromium")
        caps.append("ffmpeg")
    if _has_module("numpy") and _has_module("scipy") and _has_module("soundfile"):
        caps.append("audio")
    narr = provider_availability()
    if narr["espeak-ng"]["available"] or narr["kokoro"]["ready"]:
        caps.append("narration")
    if narr["kokoro"]["ready"]:
        caps.append("kokoro")
    adapters = adapter_status()
    for name in ("supercollider", "csound", "faust"):
        if adapters[name]["available"]:
            caps.append(name)
    if shutil.which("ffprobe"):
        caps.append("qc")
    return caps
