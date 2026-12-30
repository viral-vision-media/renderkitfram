from __future__ import annotations

import os
import shutil
import subprocess
from typing import Any

from .browser_renderer import detect_chromium_executable


def _cmd_version(binary: str | None) -> str | None:
    if not binary:
        return None
    for flag in ("-version", "--version"):
        try:
            proc = subprocess.run([binary, flag], capture_output=True, text=True, timeout=5)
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
    except ImportError:
        return False


def discover_runtime_plugins() -> dict[str, Any]:
    """Probe actual host/sandbox binaries and Python modules across all 10 plugin categories."""
    chromium = detect_chromium_executable()
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    sclang = shutil.which("sclang")
    csound = shutil.which("csound")
    faust = shutil.which("faust")
    espeak = shutil.which("espeak-ng") or shutil.which("espeak")
    imagemagick = shutil.which("convert") or shutil.which("magick")
    has_playwright = _has_module("playwright")
    has_kokoro = _has_module("kokoro")
    has_numpy = _has_module("numpy")
    has_scipy = _has_module("scipy")
    has_soundfile = _has_module("soundfile")
    has_pillow = _has_module("PIL")
    has_gh_token = bool(os.environ.get("GITHUB_TOKEN"))

    plugins = [
        {
            "id": "browser.chromium-playwright",
            "category": "browser_renderer",
            "status": "available" if (chromium and has_playwright) else "unavailable",
            "version": _cmd_version(chromium),
            "binary": chromium,
        },
        {
            "id": "visual.generative-html",
            "category": "visual_generation",
            "status": "available",
            "version": "1.0.0",
        },
        {
            "id": "assets.pillow-imagemagick",
            "category": "asset_processing",
            "status": "available" if (has_pillow or imagemagick) else "unavailable",
            "version": _cmd_version(imagemagick) or ("pillow" if has_pillow else None),
        },
        {
            "id": "tts.kokoro",
            "category": "tts",
            "status": "available" if has_kokoro else "unavailable",
            "reason": None if has_kokoro else "Kokoro package/weights not preinstalled in this sandbox (espeak-ng fallback used).",
        },
        {
            "id": "tts.espeak-ng",
            "category": "tts",
            "status": "available" if espeak else "unavailable",
            "version": _cmd_version(espeak),
        },
        {
            "id": "music.supercollider",
            "category": "music_generation",
            "status": "available" if sclang else "unavailable",
            "version": _cmd_version(sclang),
        },
        {
            "id": "music.csound",
            "category": "music_generation",
            "status": "available" if csound else "unavailable",
            "version": _cmd_version(csound),
        },
        {
            "id": "music.faust",
            "category": "music_generation",
            "status": "available" if faust else "unavailable",
            "version": _cmd_version(faust),
        },
        {
            "id": "music.procedural-dsp",
            "category": "music_generation",
            "status": "available" if (has_numpy and has_scipy and has_soundfile) else "unavailable",
            "version": "1.0.0",
        },
        {
            "id": "sfx.procedural-foley",
            "category": "sound_effects",
            "status": "available" if (has_numpy and has_scipy and has_soundfile) else "unavailable",
            "version": "1.0.0",
        },
        {
            "id": "subtitles.srt-generator",
            "category": "subtitles",
            "status": "available",
            "version": "1.0.0",
        },
        {
            "id": "encoding.ffmpeg-native",
            "category": "video_encoding",
            "status": "available" if ffmpeg else "unavailable",
            "version": _cmd_version(ffmpeg),
        },
        {
            "id": "storage.github-releases",
            "category": "storage",
            "status": "configured" if has_gh_token else "unavailable",
            "reason": None if has_gh_token else "GITHUB_TOKEN not set in environment",
        },
        {
            "id": "qa.ffprobe-strict",
            "category": "quality_assurance",
            "status": "available" if ffprobe else "unavailable",
            "version": _cmd_version(ffprobe),
        },
    ]

    return {
        "total": len(plugins),
        "available": sum(1 for p in plugins if p["status"] in ("available", "configured")),
        "plugins": plugins,
    }
