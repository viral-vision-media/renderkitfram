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
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

from .. import SAMPLE_RATE as SR
from ..manifest import NarrationConfig, NarrationSegment, ProductionManifest, format_srt_timestamp
from . import voicefx

log = logging.getLogger("renderkitfram.audio.narration")

KOKORO_DIR = Path(os.environ.get("KOKORO_MODEL_DIR", Path.home() / ".cache" / "renderkitfram" / "kokoro"))
# model-files-v1.1 re-exports the same v1.0 model WITH a duration output, so the engine returns real phoneme
# timings (captions follow the voice instead of a proportional estimate).
KOKORO_MODEL_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.0.onnx"
KOKORO_MODEL_TAG = "model-files-v1.1"  # bump to force an upgrade of cached models
KOKORO_VOICES_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"
KOKORO_CONFIG_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/config.json"
KOKORO_LANG = {"en": "a", "en-us": "a", "en-gb": "b", "es": "e", "fr": "f", "hi": "h", "it": "i", "ja": "j", "pt": "p", "zh": "z"}


def err_exc(exc: BaseException) -> str:
    return f"{type(exc).__name__}: {exc}"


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


# Voice names shipped with Kokoro v1.0 (American a/, British b/ × female f/ male m/). Used for discovery
# when the voices file cannot be read locally; the model remains the single source of truth.
KOKORO_VOICES: tuple[str, ...] = (
    # American (a) / British (b) × female (f) / male (m)
    "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
    "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
    "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
    # other languages shipped with the v1.0 voices file (es, fr, hi, it, ja, pt, zh)
    "ef_dora", "em_alex", "em_santa", "ff_siwis", "hf_alpha", "hf_beta", "hm_omega", "hm_psi", "if_sara", "im_nicola",
    "jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro", "jm_kumo", "pf_dora", "pm_alex", "pm_santa",
    "zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi", "zm_yunjian", "zm_yunxi", "zm_yunxia", "zm_yunyang",
)
VOICE_LANG: dict[str, str] = {  # voice prefix → kokoro language code (KOKORO_LANG for pipeline codes)
    "af": "en-us", "am": "en-us", "bf": "en-gb", "bm": "en-gb", "ef": "es", "em": "es", "ff": "fr", "hf": "hi", "hm": "hi", "if": "it", "im": "it",
    "jf": "ja", "jm": "ja", "pf": "pt", "pm": "pt", "zf": "zh", "zm": "zh",
}
ESPEAK_VARIANTS: tuple[str, ...] = ("en-us", "en-gb", "de", "es", "fr", "it", "hi", "ja", "pt", "zh", "ru", "ar", "ko", "nl", "pl", "sv", "tr")


def voice_catalogue() -> dict:
    """Voices the worker can actually use right now (read from the provisioned Kokoro voices file when present)."""
    avail = provider_availability()
    model, voices, _cfg = _kokoro_model_files()
    names: list[str] = list(KOKORO_VOICES)
    source = "kokoro-v1.0 (built-in list)"
    try:
        if voices.exists():
            with np.load(str(voices)) as vf:
                files = sorted(vf.files) if hasattr(vf, "files") else []
            if files:
                names, source = files, str(voices.name)
    except Exception as exc:  # unreadable voices file → built-in list
        log.debug("voices file not readable: %s", exc)
    return {
        "kokoro": {"available": bool(avail["kokoro"]["available"]), "voices": list(KOKORO_VOICES), "source": "kokoro v1.0 voices", "languages": sorted(set(VOICE_LANG.values())),
                   "byLanguage": {lang: [v for v in KOKORO_VOICES if VOICE_LANG.get(v[:2]) == lang] for lang in sorted(set(VOICE_LANG.values()))}},
        "espeak-ng": {"available": bool(avail["espeak-ng"]["available"]), "voices": list(ESPEAK_VARIANTS)},
        "piper": {"available": bool(avail["piper"]["available"]), "voices": []},
        "styles": voicefx.style_catalogue(),
        "params": {k: list(v) for k, v in voicefx.PARAM_BOUNDS.items()},
    }


# Minimum sizes that distinguish real model files from truncated/HTML error responses.
_KOKORO_MIN_BYTES = {"kokoro-v1.0.onnx": 80_000_000, "voices-v1.0.bin": 20_000_000, "config.json": 100}


def ensure_kokoro_model(model_dir: Path | str | None = None, timeout: int = 600) -> Path | None:
    """Idempotently download the Kokoro-82M ONNX model, voices and config into ``model_dir``.

    Returns the directory when every file is present (and at least as large as expected), else ``None``.
    Downloads stream to a ``.part`` file and are renamed on success, so an interrupted run never leaves
    a half model that later looks complete.
    """
    d = Path(model_dir) if model_dir else Path(os.environ.get("KOKORO_MODEL_DIR", KOKORO_DIR))
    # The engine needs the model and the voices only. config.json used to be fetched too, but its release asset
    # no longer exists (404): treating it as required made provisioning fail forever and — because the tag file
    # was never written — deleted and re-downloaded the 325 MB model on every call.
    wanted = (("kokoro-v1.0.onnx", KOKORO_MODEL_URL), ("voices-v1.0.bin", KOKORO_VOICES_URL))
    try:
        import urllib.request

        d.mkdir(parents=True, exist_ok=True)
        tag_file = d / ".model-tag"
        tag_text = tag_file.read_text(encoding="utf-8").strip() if tag_file.exists() else None
        if tag_text is not None and tag_text != KOKORO_MODEL_TAG:
            # a cache written by an older engine (model without the duration output) is upgraded once
            (d / "kokoro-v1.0.onnx").unlink(missing_ok=True)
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
                log.warning("kokoro download of %s too small; ignored", name)
                return None
            part.replace(target)
        tag_file.write_text(KOKORO_MODEL_TAG + "\n", encoding="utf-8")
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


def _lang_code(language: str, voice: str | None = None) -> str:
    """kokoro-onnx language code: the voice's own language wins (a British voice must be phonemised as en-gb)."""
    if voice and len(voice) > 3 and voice[:2] in VOICE_LANG:
        return VOICE_LANG[voice[:2]]
    lang = (language or "en").lower()
    if lang.startswith("en") and "gb" in lang:
        return "en-gb"
    return {"es": "es", "fr": "fr", "hi": "hi", "it": "it", "ja": "ja", "pt": "pt", "zh": "zh"}.get(lang, "en-us")


def _synthesize_kokoro(text: str, voice: str, speed: float, language: str, out_wav: Path) -> list[tuple[float, float, str]] | None:
    """Neural narration with Kokoro-82M. Returns word/segment timings when the engine reports them."""
    model, voices, _ = _kokoro_model_files()
    voice = _kokoro_voice(voice)  # unknown ids make the engine raise "voice not found"; map onto a real one
    if _has_module("kokoro_onnx") and model.exists() and voices.exists():
        engine = _kokoro_engine()
        try:
                # natural pauses between sentences/clauses; continuous windows keep prosody across joins on long lines (≈1.4× work)
            pauses = {"sentence_pause": 0.26, "clause_pause": 0.12, "continuous": len(text) > 100}
            audio, sr, timings = engine.create_timed(text, voice=voice or "af_heart", speed=float(np.clip(speed, 0.6, 1.5)), lang=_lang_code(language, voice), **pauses)
        except TypeError:  # older kokoro-onnx without create_timed
            audio, sr = engine.create(text, voice=voice or "af_heart", speed=float(np.clip(speed, 0.6, 1.5)), lang=_lang_code(language, voice))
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
            text_piece = getattr(t, "text", None) or getattr(t, "token", None) or getattr(t, "label", None) or getattr(t, "phoneme", None)
            start = _first_attr(t, "start", "start_seconds", "start_s")  # a start of 0.0 is a real value
            end = _first_attr(t, "end", "end_seconds", "end_s")
            if text_piece is not None and start is not None and end is not None and isinstance(start, (int, float)):
                spans.append((float(start), float(end), str(text_piece)))
        return spans
    from kokoro import KPipeline  # type: ignore

    lang = KOKORO_LANG.get((language or "en").lower(), "a")
    key = f"torch-{lang}"
    pipeline = _PIPE_CACHE.get(key) or KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M", model_id="v1.0")
    _PIPE_CACHE[key] = pipeline
    # Kokoro only knows its own voice ids (af_heart, am_adam, …); an unknown id raises "voice not found",
    # which would leave the whole film without narration. Gender/style is kept, the closest known voice is used.
    voice = _kokoro_voice(voice)
    chunks = [np.asarray(a, dtype=np.float32) for _, _, a in pipeline(text, voice=voice, speed=float(np.clip(speed, 0.6, 1.5)))]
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
    # espeak-ng wants its own voice names (en-us, mb-en1…); a Kokoro-style id (am_bear) is not one and made
    # every segment fail. Only espeak-shaped names pass through, everything else speaks the language variant.
    voice_arg = voice if voice and _ESPEAK_VOICE_RE.match(voice) else variant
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


_ESPEAK_VOICE_RE = re.compile(r"^(mb-[a-z0-9]+|[a-z]{2,3}(-[a-z0-9]+)*(\+[a-z]{2})?m?)$")
_KOKORO_VOICES = {"af_heart", "af_alloy", "af_aoede", "af_bella", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
                  "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
                  "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis"}


def _kokoro_voice(voice: str | None) -> str:
    """Map any requested voice onto a Kokoro voice id: exact ids pass, British (b*) ids become the American voice of
    the same gender, any other code becomes af_heart. Deterministic (no set iteration)."""
    if not voice:
        return "af_heart"
    if voice in _KOKORO_VOICES:
        return voice
    head = voice.split("_", 1)[0].lower()
    if head == "am":  # an American male id Kokoro does not know (am_bear, am_frost…)
        return "am_adam"
    if head in ("bf", "bm"):
        return "af_heart" if head == "bf" else "am_adam"
    return "af_heart"


_SYNTH = {"kokoro": _synthesize_kokoro, "espeak": _synthesize_espeak, "espeak-ng": _synthesize_espeak, "piper": _synthesize_piper}


def _first_attr(obj: object, *names: str) -> object:
    """First attribute that is present and not None (never treat 0.0 as missing)."""
    for n in names:
        v = getattr(obj, n, None)
        if v is not None:
            return v
    return None


def _split_sentences(text: str) -> list[str]:
    import re

    parts = [s.strip() for s in re.split(r"(?<=[.!?])\s+", " ".join((text or "").split())) if s]
    return parts or [text or ""]


def _caption_lines(text: str, max_chars: int = 42) -> list[str]:
    """Subtitle-length lines at word boundaries (never mid-word)."""
    lines: list[str] = []
    cur: list[str] = []
    for w in text.split():
        if cur and len(" ".join(cur + [w])) > max_chars:
            lines.append(" ".join(cur))
            cur = [w]
        else:
            cur.append(w)
    if cur:
        lines.append(" ".join(cur))
    # never leave a one-word orphan line when it fits on the previous line
    if len(lines) >= 2 and " " not in lines[-1] and len(lines[-2] + " " + lines[-1]) <= max_chars + 8:
        lines[-2:] = [lines[-2] + " " + lines[-1]]
    return lines


def _calibrated_captions(text: str, spans: list[tuple[float, float, str]], atempo: float, cursor: float, spoken: float) -> list[tuple[float, float, str]]:
    """Caption timing from the real phoneme timeline: a character position maps to its proportional phoneme, so
    clause/sentence pauses (which a linear estimate cannot see) move the caption boundaries with the voice."""
    starts = np.array([a for a, b, _ in spans], dtype=np.float64) / atempo
    ends = np.array([b for _, b, _ in spans], dtype=np.float64) / atempo
    n_ph = len(starts)
    n = max(len(text), 1)

    def at(char_i: int, arr: np.ndarray) -> float:
        k = int(np.clip(round(char_i / n * (n_ph - 1)), 0, n_ph - 1))
        return float(arr[k])

    out: list[tuple[float, float, str]] = []
    pos = 0
    for line in _caption_lines(text):
        i0 = text.find(line, pos)
        if i0 < 0:
            break
        pos = i0 + len(line)
        a = cursor + min(at(i0, starts), spoken)
        # the line's end: the end of the phoneme ~3 characters past the last letter (the rest of the last word)
        b = cursor + min(max(at(i0 + len(line) - 1, ends), at(i0 + len(line) + 3, ends)), spoken)
        out.append((a, max(a, b), line))
    # a caption never overlaps the next one and never outlives the segment window
    for i in range(len(out) - 1):
        out[i] = (out[i][0], min(out[i][1], out[i + 1][0] - 0.02), out[i][2])
    return [(a, b, t) for a, b, t in out if b > a]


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
    direction = voicefx.resolve_voice_params(nar)
    report["voiceDirection"] = direction
    bus = np.zeros((n_samples, 2), dtype=np.float32)  # float32 bus: ~230 MB for a 10-minute film instead of ~460 MB
    captions: list[tuple[float, float, str]] = []
    report["captionTiming"] = "none"
    spoken_total = 0.0

    for i, seg in enumerate(nar.segments):
        entry: dict = {"id": seg.id, "sceneId": seg.sceneId, "text": seg.text, "startFrame": seg.startFrame, "endFrame": seg.endFrame}
        window = max(0, (seg.endFrame - seg.startFrame)) * spf
        if window <= 0 or not seg.text.strip():
            entry["status"] = "skipped"
            report["segments"].append(entry)
            continue
        seg_wav = seg_dir / f"{i:02d}_{seg.id}.wav"
        speed = float(seg.speed) if (seg.speed or 1.0) != 1.0 else float(nar.speed or 1.0)
        pitch = float(seg.pitchSemitones or 0.0) + float(nar.pitchSemitones or 0.0)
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
                    engine_spans = _SYNTH[prov](seg.text, seg.voice or nar.voice, speed, nar.language, seg_wav)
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
        if abs(pitch) > 0.01:
            pitched = seg_wav.with_suffix(".pitch.wav")
            try:
                voicefx.pitch_shift_file(seg_wav, pitch, pitched)
                pitched.replace(seg_wav)
            except Exception as exc:  # keep the un-shifted voice; never lose the line
                entry.setdefault("warnings", []).append(f"pitch shift failed: {str(err_exc(exc))[:120]}")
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
        try:
            clip = voicefx.polish_voice(clip, direction)
        except Exception as exc:  # the direction chain must never remove a spoken line
            entry.setdefault("warnings", []).append(f"voice polish skipped: {str(err_exc(exc))[:120]}")
        clip = clip * 10 ** (float(seg.gainDb or 0.0) / 20.0)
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
            captions.extend(_calibrated_captions(seg.text, engine_spans, atempo, cursor, spoken))
            report["captionTiming"] = "engine"  # real phoneme timings from the model's duration output
        else:
            # no engine timings: proportional estimate, always inside the segment window
            if report["captionTiming"] == "none":
                report["captionTiming"] = "proportional"
            pos = 0
            for line in _caption_lines(seg.text):
                i0 = seg.text.find(line, pos)
                if i0 < 0:
                    break
                a = cursor + spoken * i0 / max(len(seg.text), 1)
                b = cursor + spoken * min(1.0, (i0 + len(line)) / max(len(seg.text), 1))
                captions.append((a, max(a, b), line))
                pos = i0 + len(line)
        report["segments"].append(entry)

    try:
        bus = voicefx.add_room(bus, float(direction.get("roomReverb", 0.0)))
    except Exception as exc:
        report.setdefault("warnings", []).append(f"room send skipped: {str(err_exc(exc))[:120]}")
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
