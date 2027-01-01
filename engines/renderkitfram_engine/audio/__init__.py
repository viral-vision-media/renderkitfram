"""renderkitfram audio studio: BGM composer, SFX library, narration providers, mixer/mastering and
the SuperCollider / Csound / FAUST adapters. Public helpers mirror the pipeline's needs."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import soundfile as sf

from .. import SAMPLE_RATE as SR
from ..manifest import ProductionManifest
from .adapters import adapter_status, dispatch_bgm
from .bgm import MOODS, compose_bgm, resolve_mood
from .mixer import analyze_score, measure_loudness, measure_silence, mix_stems, normalize_loudness
from .narration import choose_provider, ensure_kokoro_model, provider_availability, synthesize_narration
from .sfx import DEFAULT_DURATIONS, SFX_KINDS, resolve_kind, synthesize_sfx
from .sfxrecipe import synthesize_recipe
from .sfxdesign import DESIGN_DEFAULT, DESIGN_DOC, DESIGN_RANGES, EXTRA_KINDS, NEW_KINDS, all_kinds, catalogue as sfx_catalogue, groups as sfx_groups, resolve_any, synthesize_designed
from .voicefx import STYLE_PARAMS as VOICE_STYLES, PARAM_BOUNDS as VOICE_PARAM_BOUNDS, style_catalogue as voice_style_catalogue

__all__ = [
    "MOODS", "SFX_KINDS", "NEW_KINDS", "EXTRA_KINDS", "sfx_groups", "DEFAULT_DURATIONS", "DESIGN_DOC", "all_kinds", "sfx_catalogue", "VOICE_STYLES", "voice_style_catalogue", "synthesize_bgm_stem", "synthesize_sfx_stem", "synthesize_narration_and_srt", "ensure_kokoro_model",
    "mix_master_audio", "measure_loudness", "measure_silence", "analyze_score", "adapter_status", "provider_availability",
]


def _download_audio(url: str, out_wav: Path, seconds: float) -> None:
    import subprocess

    tmp = out_wav.with_suffix(".src")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", url, "-t", f"{seconds + 0.5:.3f}", "-c", "copy", str(tmp)], check=True, capture_output=True, timeout=600)
    # loop if shorter than the timeline, then trim exactly
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-stream_loop", "-1", "-i", str(tmp), "-t", f"{seconds:.6f}", "-ar", str(SR), "-ac", "2", "-c:a", "pcm_f32le", str(out_wav)], check=True, capture_output=True, timeout=600)
    tmp.unlink(missing_ok=True)


def synthesize_bgm_stem(manifest: ProductionManifest, out_wav: Path, work_dir: Path | None = None) -> dict:
    """Original BGM: external engine when requested & installed, licensed external audio when given,
    otherwise the procedural composer. Exactly totalAudioSamples long."""
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    bgm = manifest.audio.bgm
    n = manifest.totalFrames * manifest.samples_per_frame
    if not bgm.enabled:
        sf.write(str(out_wav), np.zeros((n, 2), dtype=np.float32), SR)
        return {"enabled": False, "source": "none"}
    info: dict = {}
    if bgm.source == "external_url":
        if not bgm.externalUrl:
            raise ValueError("bgm.source=external_url requires bgm.externalUrl")
        _download_audio(bgm.externalUrl, out_wav, manifest.seconds)
        info = {"enabled": True, "source": "external_url", "url": bgm.externalUrl}
    else:
        from pathlib import Path as _P

        work = work_dir or out_wav.parent / "bgm_work"
        dispatch = dispatch_bgm(manifest, out_wav, _P(work))
        if dispatch["source"] == "procedural" or not dispatch["available"]:
            info = compose_bgm(manifest, out_wav)
            if not dispatch["available"]:
                info["fallbackReason"] = dispatch["reason"]
        else:
            info = dispatch
    # loudness sanity for external material, then exact length (defensive)
    data, sr = sf.read(str(out_wav), always_2d=True, dtype="float32")
    if len(data) != n:
        data = np.pad(data, ((0, max(0, n - len(data))), (0, 0)))[:n]
        sf.write(str(out_wav), data.astype(np.float32), SR)
    return info


def synthesize_sfx_stem(manifest: ProductionManifest, out_wav: Path) -> dict:
    """Layer every frame-synced SFX cue onto a stereo 48 kHz stem."""
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    n = manifest.totalFrames * manifest.samples_per_frame
    spf = manifest.samples_per_frame
    bus = np.zeros((n, 2), dtype=np.float32)  # float32 bus keeps long films small in RAM
    rendered: list[dict] = []
    unknown: list[str] = []
    for idx, cue in enumerate(manifest.audio.sfx):
        start = int(cue.frame) * spf
        if start >= n:
            continue
        kind = resolve_any(cue.kind)
        if kind is None and cue.kind == "custom" and cue.recipe:
            kind = "custom"
        if kind is None:
            unknown.append(str(cue.kind))
            kind = "whoosh"
        if kind == "custom" and cue.recipe:
            clip = synthesize_recipe(cue.recipe, float(cue.durationSeconds), seed=int(np.clip(cue.frame, 0, 2**31 - 1)) + idx * 17, pan=cue.pan)
            clip = apply_design(np.asarray(clip, dtype=np.float32), cue.design, int(np.clip(cue.frame, 0, 2**31 - 1)) + idx * 17) if cue.design else clip
            clip = np.asarray(clip, dtype=np.float32)
            if len(clip) != int(round(float(cue.durationSeconds) * SR)):
                clip = fit_length(clip, int(round(float(cue.durationSeconds) * SR)))
        else:
            clip = synthesize_designed(kind, float(cue.durationSeconds), seed=int(np.clip(cue.frame, 0, 2**31 - 1)) + idx * 17, pan=cue.pan, design=cue.design)
        clip = clip * 10 ** (cue.volumeDb / 20)
        end = min(n, start + len(clip))
        bus[start:end] += clip[: end - start]
        item = {"id": cue.id, "kind": kind, "frame": cue.frame, "reason": cue.reason}
        if cue.design:
            item["design"] = {k: v for k, v in cue.design.items()}
        rendered.append(item)
    peak = float(np.max(np.abs(bus))) if n else 0.0
    if peak > 0.92:
        bus = bus / peak * 0.92
    sf.write(str(out_wav), bus.astype(np.float32), SR)
    out = {"cues": len(rendered), "kinds": sorted({r["kind"] for r in rendered}), "items": rendered[:60], "librarySize": len(all_kinds())}
    if unknown:
        out["unknownKinds"] = sorted(set(unknown))
    return out


def synthesize_narration_and_srt(manifest: ProductionManifest, out_wav: Path, out_srt: Path, tmp_dir: Path | None = None):
    report = synthesize_narration(manifest, out_wav, out_srt, tmp_dir)
    srt_path = Path(out_srt) if report.get("captionFiles") else None
    return out_wav, srt_path, report


def mix_master_audio(manifest: ProductionManifest, bgm_wav: Path, sfx_wav: Path, nar_wav: Path, out_wav: Path) -> dict:
    stats = mix_stems(manifest, bgm_wav, sfx_wav, nar_wav, out_wav)
    norm = normalize_loudness(manifest, out_wav, out_wav.with_suffix(".norm.wav"))
    norm_path = out_wav.with_suffix(".norm.wav")
    if norm.get("normalized") and norm_path.exists():
        norm_path.replace(out_wav)
    elif norm_path.exists():
        norm_path.unlink()
    stats.update({"normalization": norm, "loudness": norm.get("after", {}), "silence": measure_silence(out_wav, noise_db=-60, min_seconds=max(3.0, manifest.seconds * 0.25))})
    return stats
