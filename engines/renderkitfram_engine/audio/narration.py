"""Narration (voiceover) production — provider adapters with availability detection and a clean
fallback chain, sentence-level caption timing, and exact integer placement on the 60 FPS timeline.

Providers
---------
* `kokoro`      — Kokoro-82M neural TTS (ONNX runtime or torch). The platform's narration foundation.
                  Model files are provisioned once by the sandbox bootstrap (GitHub-hosted releases).
* `espeak-ng`    — offline formant synthesizer shipped on nearly every Linux box; always-on fallback.
* `piper`       — optional local neural TTS when the `piper` binary and a voice model exist.

Nothing is fabricated: if no provider can speak, the narration bus is silence, the report says so,
and the job's QC flags narration as *missing* so the agent is informed.
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

from .. import SAMPLE_RATE as SR
from ..manifest import NarrationConfig, NarrationSegment, ProductionManifest, format_srt_timestamp

log = logging.getLogger("renderkitfram.audio.narration")

KOKORO_DIR = Path(os.environ.get("KOKORO_MODEL_DIR", Path.home() / ".cache" / "renderkitfram" / "kokoro"))
KOKORO_MODEL_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx"
KOKORO_VOICES_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"
KOKORO_CONFIG_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/config.json"
KOKORO_LANG = {"en": "a", "en-us": "a", "en-gb": "b", "es": "e", "fr": "f", "hi": "h", "it": "i", "ja": "j", "pt": "p", "zh": "z"}


def _has_module(name: str) -> bool:
    try:
        __import__(name)
        return True
    except Exception:
        return False


def provider_availability() -> dict[str, dict]:
    model, voices, cfg = _kokoro_model_files()
    onnx_ready = _has_module("kokoro_onnx") and model.exists() and voices.exists()
    torch_ready = _has_module("kokoro") and _has_module("torch")
    espeak = shutil.which("espeak-ng") or shutil.which("espeak")
    piper = shutil.which("piper")
    return {
        "kokoro": {"available": bool(onnx_ready or torch_ready), "engine": "onnx" if onnx_ready else "torch" if torch_ready else None,
                   "ready": bool(onnx_ready or torch_ready), "modelDir": str(model.parent)},
        "espeak-ng": {"available": bool(espeak), "binary": espeak},
        "piper": {"available": bool(piper), "binary": piper},
    }


def choose_provider(requested: str, avail: dict[str, dict] | None = None) -> tuple[str, str]:
    avail = avail or provider_availability()
    if requested in ("kokoro", "auto"):
        if avail["kokoro"]["ready"]:
            return "kokoro", "neural TTS (Kokoro-82M)"
        if requested == "kokoro":
            if avail["espeak-ng"]["available"]:
                return "espeak-ng", "Kokoro not provisioned; fell back to offline espeak-ng"
            return "none", "Kokoro not provisioned and no fallback synthesizer is installed"
    if requested == "piper" and avail["piper"]["available"]:
        return "piper", "Piper neural TTS"
    if requested in ("espeak", "auto") and avail["espeak-ng"]["available"]:
        return "espeak-ng", "offline formant synthesizer"
    return "none", "no narration provider available"


# ----------------------------------------------------------------- synthesizers

def _run(cmd: list[str], timeout: int = 180) -> None:
    subprocess.run(cmd, check=True, timeout=timeout, capture_output=True)


def _to_48k_stereo(src: Path, dst: Path) -> None:
    _run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-ar", str(SR), "-ac", "2", "-c:a", "pcm_f32le", str(dst)])


_PIPE_CACHE: dict[str, object] = {}


def _kokoro_model_files() -> tuple[Path, Path, Path]:
    d = Path(os.environ.get("KOKORO_MODEL_DIR", KOKORO_DIR))
    return d / "kokoro-v1.0.onnx", d / "voices-v1.0.bin", d / "config.json"


# Minimum sizes that distinguish real model files from truncated/HTML error responses.
_KOKORO_MIN_BYTES = {"kokoro-v1.0.onnx": 80_000_000, "voices-v1.0.bin": 20_000_000, "config.json": 100}


def ensure_kokoro_model(model_dir: Path | str | None = None, timeout: int = 600) -> Path | None:
    """Idempotently download the Kokoro-82M ONNX model, voices and config into ``model_dir``.

    Returns the directory when every file is present (and at least as large as expected), else ``None``.
    Downloads stream to a ``.part`` file and are renamed on success, so an interrupted run never leaves
    a half model that later looks complete.
    """
    d = Path(model_dir) if model_dir else Path(os.environ.get("KOKORO_MODEL_DIR", KOKORO_DIR))
    wanted = (("kokoro-v1.0.onnx", KOKORO_MODEL_URL), ("voices-v1.0.bin", KOKORO_VOICES_URL), ("config.json", KOKORO_CONFIG_URL))
    try:
        import urllib.request

        d.mkdir(parents=True, exist_ok=True)
        for name, url in wanted:
            target = d / name
            if target.exists() and target.stat().st_size >= _KOKORO_MIN_BYTES[name]:
                continue
            part = target.with_suffix(target.suffix + ".part")
            log.info("downloading %s", url)
            with urllib.request.urlopen(url, timeout=timeout) as resp, open(part, "wb") as fh:  # noqa: S310 (fixed https release URL)
                shutil.copyfileobj(resp, fh)
            if part.stat().st_size < _KOKORO_MIN_BYTES[name]:
                part.unlink(missing_ok=True)
                log.warning("kokoro download of %s too small (%d bytes); ignored", name, part.stat().st_size)
                return None
            part.replace(target)
        return d
    except Exception as exc:  # network failure must never break a render: narration falls back to espeak
        log.warning("kokoro model download failed: %s", exc)
        return None


def _kokoro_engine() -> object:
    """kokoro-onnx `Kokoro(model, voices)` pipeline, created once per process."""
    if "onnx" in _PIPE_CACHE:
        return _PIPE_CACHE["onnx"]
    from kokoro_onnx import Kokoro  # type: ignore

    model, voices, cfg = _kokoro_model_files()
    engine = Kokoro(str(model), str(voices))
    _PIPE_CACHE["onnx"] = engine
    return engine


def _lang_code(language: str) -> str:
    lang = (language or "en").lower()
    if lang.startswith("en") and "gb" in lang:
        return "en-gb"
    return {"es": "es", "fr": "fr", "hi": "hi", "it": "it", "ja": "ja", "pt": "pt", "zh": "zh"}.get(lang, "en-us")


def _synthesize_kokoro(text: str, voice: str, speed: float, language: str, out_wav: Path) -> list[tuple[float, float, str]] | None:
    """Neural narration with Kokoro-82M. Returns word/segment timings when the engine reports them."""
    model, voices, _ = _kokoro_model_files()
    if _has_module("kokoro_onnx") and model.exists() and voices.exists():
        engine = _kokoro_engine()
        try:
            audio, sr, timings = engine.create_timed(text, voice=voice or "af_heart", speed=float(np.clip(speed, 0.6, 1.5)), lang=_lang_code(language))
        except TypeError:  # older kokoro-onnx without create_timed
            audio, sr = engine.create(text, voice=voice or "af_heart", speed=float(np.clip(speed, 0.6, 1.5)), lang=_lang_code(language))
            timings = []
        audio = np.asarray(audio, dtype=np.float32)
        if audio.size == 0:
            raise RuntimeError("Kokoro returned no audio")
        raw = out_wav.with_suffix(".24k.wav")
        sf.write(str(raw), np.clip(audio, -1, 1), int(sr), subtype="PCM_16")
        _to_48k_stereo(raw, out_wav)
        raw.unlink(missing_ok=True)
        spans: list[tuple[float, float, str]] = []
        for t in timings or []:
            text_piece = getattr(t, "text", None) or getattr(t, "token", None) or getattr(t, "label", None)
            start = getattr(t, "start", None) or getattr(t, "start_seconds", None) or getattr(t, "start_s", None)
            end = getattr(t, "end", None) or getattr(t, "end_seconds", None) or getattr(t, "end_s", None)
            if text_piece is not None and start is not None and end is not None:
                spans.append((float(start), float(end), str(text_piece)))
        return spans
    from kokoro import KPipeline  # type: ignore

    lang = KOKORO_LANG.get((language or "en").lower(), "a")
    key = f"torch-{lang}"
    pipeline = _PIPE_CACHE.get(key) or KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M", model_id="v1.0")
    _PIPE_CACHE[key] = pipeline
    chunks = [np.asarray(a, dtype=np.float32) for _, _, a in pipeline(text, voice=voice or "af_heart", speed=float(np.clip(speed, 0.6, 1.5)))]
    if not chunks:
        raise RuntimeError("Kokoro returned no audio")
    raw = out_wav.with_suffix(".24k.wav")
    sf.write(str(raw), np.concatenate(chunks), 24000, subtype="PCM_16")
    _to_48k_stereo(raw, out_wav)
    raw.unlink(missing_ok=True)
    return None


def _synthesize_espeak(text: str, voice: str, speed: float, language: str, out_wav: Path) -> None:
    binary = shutil.which("espeak-ng") or shutil.which("espeak")
    if not binary:
        raise RuntimeError("espeak-ng not installed")
    lang = (language or "en").lower()
    variant = "en-us" if lang.startswith("en") and "gb" not in lang else lang
    voice_arg = voice if voice and voice not in ("af_heart", "af_bella", "am_adam", "bf_emma", "am_michael") else variant
    wpm = int(round(175 * float(np.clip(speed, 0.6, 1.5))))
    raw = out_wav.with_suffix(".raw.wav")
    _run([binary, "-v", voice_arg, "-s", str(wpm), "-p", "55", "-w", str(raw), text])
    _to_48k_stereo(raw, out_wav)
    raw.unlink(missing_ok=True)


def _synthesize_piper(text: str, voice: str, speed: float, language: str, out_wav: Path) -> None:
    binary = shutil.which("piper")
    if not binary:
        raise RuntimeError("piper not installed")
    model = os.environ.get("PIPER_MODEL")
    if not model or not Path(model).exists():
        raise RuntimeError("PIPER_MODEL (path to a .onnx voice) is not configured")
    raw = out_wav.with_suffix(".raw.wav")
    subprocess.run([binary, "-m", model, "-s", str(float(np.clip(speed, 0.6, 1.5))), "-f", str(raw)],
                   input=text.encode("utf-8"), check=True, timeout=180, capture_output=True)
    _to_48k_stereo(raw, out_wav)
    raw.unlink(missing_ok=True)


_SYNTH = {"kokoro": _synthesize_kokoro, "espeak": _synthesize_espeak, "espeak-ng": _synthesize_espeak, "piper": _synthesize_piper}


def _split_sentences(text: str) -> list[str]:
    import re

    parts = [s.strip() for s in re.split(r"(?<=[.!?])\s+", " ".join((text or "").split())) if s]
    return parts or [text or ""]


def _atempo_factor(src: Path, factor: float, dst: Path) -> None:
    _run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-filter:a", f"atempo={factor:.4f}", "-ar", str(SR), "-ac", "2", str(dst)])


# ----------------------------------------------------------------- main entry

def synthesize_narration(manifest: ProductionManifest, out_wav: Path, out_srt: Path, tmp_dir: Path | None = None) -> dict:
    """Produce the narration bus (exact totalAudioSamples) plus SRT/VTT caption files.

    Returns a report: provider, per-segment spoken durations, timing adjustments and files."""
    nar = manifest.audio.narration
    n_samples = manifest.totalFrames * manifest.samples_per_frame
    spf = manifest.samples_per_frame
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    seg_dir = (tmp_dir or out_wav.parent) / "nar_segments"
    seg_dir.mkdir(parents=True, exist_ok=True)
    report: dict = {"enabled": nar.enabled, "provider": "none", "segments": [], "captionFiles": []}

    if not nar.enabled or not nar.segments:
        sf.write(str(out_wav), np.zeros((n_samples, 2), dtype=np.float32), SR)
        report["reason"] = "narration disabled" if not nar.enabled else "no narration segments"
        return report

    provider, reason = choose_provider(nar.provider)
    report["provider"] = provider
    report["providerNote"] = reason
    bus = np.zeros((n_samples, 2), dtype=np.float64)
    captions: list[tuple[float, float, str]] = []
    spoken_total = 0.0

    for i, seg in enumerate(nar.segments):
        entry: dict = {"id": seg.id, "sceneId": seg.sceneId, "text": seg.text, "startFrame": seg.startFrame, "endFrame": seg.endFrame}
        window = max(0, (seg.endFrame - seg.startFrame)) * spf
        if window <= 0 or not seg.text.strip():
            entry["status"] = "skipped"
            report["segments"].append(entry)
            continue
        seg_wav = seg_dir / f"{i:02d}_{seg.id}.wav"
        status = "failed"
        engine_spans: list[tuple[float, float, str]] | None = None
        if provider != "none":
            order = [provider] + [p for p in ("espeak", "kokoro", "piper") if p != provider]
            for prov in order:
                if prov == "kokoro" and not provider_availability()["kokoro"]["ready"]:
                    continue
                if prov == "espeak" and not provider_availability()["espeak-ng"]["available"]:
                    continue
                if prov == "piper" and not provider_availability()["piper"]["available"]:
                    continue
                try:
                    engine_spans = _SYNTH[prov](seg.text, seg.voice, seg.speed, nar.language, seg_wav)
                    status = "ok"
                    if prov != provider:
                        report.setdefault("fallbacks", []).append({"id": seg.id, "from": provider, "to": prov})
                        report["provider"] = prov
                    break
                except Exception as err:  # try the next provider; never fabricate speech
                    entry.setdefault("errors", []).append(f"{prov}: {str(err)[:160]}")
                    report.setdefault("providerErrors", {})[prov] = str(err)[:200]
        if status != "ok":
            entry["status"] = "missing"
            report.setdefault("missingSegments", []).append(seg.id)
            spoken_total += 0.0
            continue
        data, sr = sf.read(str(seg_wav), always_2d=True)
        dur = len(data) / SR
        atempo = 1.0
        if len(data) > window and len(data) > 0:
            factor = min(1.35, len(data) / window)
            atempo = round(factor, 4)
            tempo_out = seg_wav.with_suffix(".tempo.wav")
            _atempo_factor(seg_wav, factor, tempo_out)
            data, sr = sf.read(str(tempo_out), always_2d=True)
            tempo_out.unlink(missing_ok=True)
        take = min(len(data), window)
        clip = np.asarray(data[:take], dtype=np.float64)
        if clip.shape[1] == 1:
            clip = np.repeat(clip, 2, axis=1)
        peak = float(np.max(np.abs(clip))) if clip.size else 0.0
        if peak > 1e-5:
            clip = clip / peak * 0.72
        fade = min(take // 2, int(0.015 * SR))
        if fade > 0:
            clip[:fade] *= np.linspace(0, 1, fade)[:, None]
            clip[-fade:] *= np.linspace(1, 0, fade)[:, None]
        start_s = seg.startFrame * spf
        bus[start_s : start_s + take] += clip
        spoken = take / SR
        spoken_total += spoken
        entry.update({"status": "ok", "spokenSeconds": round(spoken, 3), "atempo": atempo, "truncated": len(data) > window})
        # caption timing: real engine timings when available (scaled by the tempo fit), else proportional
        cursor = seg.startFrame / manifest.fps
        if engine_spans:
            for a, b, s in engine_spans:
                captions.append((cursor + a / atempo, cursor + min(b / atempo, spoken), s))
        else:
            sents = _split_sentences(seg.text)
            total_chars = sum(len(s) for s in sents) or 1
            for s in sents:
                length = spoken * (len(s) + 1) / total_chars
                captions.append((cursor, cursor + length, s))
                cursor += length
        report["segments"].append(entry)

    sf.write(str(out_wav), bus.astype(np.float32), SR)
    report["spokenSeconds"] = round(spoken_total, 3)
    report["timelineSeconds"] = round(n_samples / SR, 3)
    if captions and nar.generateSubtitles:
        out_srt.parent.mkdir(parents=True, exist_ok=True)
        out_srt.write_text("\n".join(f"{i + 1}\n{format_srt_timestamp(a)} --> {format_srt_timestamp(b)}\n{s}\n" for i, (a, b, s) in enumerate(captions)), encoding="utf-8")
        vtt = out_srt.with_suffix(".vtt")
        vtt.write_text("WEBVTT\n\n" + "\n".join(f"{i + 1}\n{format_srt_timestamp(a).replace(',', '.')} --> {format_srt_timestamp(b).replace(',', '.')}\n{s}\n" for i, (a, b, s) in enumerate(captions)), encoding="utf-8")
        report["captionFiles"] = [str(out_srt), str(vtt)]
        report["captionCount"] = len(captions)
    return report
