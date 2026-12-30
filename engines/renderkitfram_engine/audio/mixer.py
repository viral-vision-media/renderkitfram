"""Audio mixer & mastering — mixes the BGM, SFX and narration stems on the exact integer timeline,
ducks music under voice, applies linear loudness normalization to the configured LUFS target with a
true-peak limiter, and measures the result with FFmpeg's EBU R128 meter.

All stems are 48 kHz stereo float; the master is exactly `totalAudioSamples` long so audio and video
share the same frame grid (800 samples per frame at 60 FPS)."""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf

from .. import SAMPLE_RATE as SR
from ..manifest import ProductionManifest


def _db(db: float) -> float:
    return float(10 ** (db / 20))


def _fit(arr: np.ndarray, n: int) -> np.ndarray:
    if arr.ndim == 1:
        arr = arr[:, None]
    if arr.shape[1] == 1:
        arr = np.repeat(arr, 2, axis=1)
    arr = arr[:, :2]
    if arr.shape[0] < n:
        arr = np.pad(arr, ((0, n - arr.shape[0]), (0, 0)))
    return arr[:n]


def _smooth(x: np.ndarray, win: int) -> np.ndarray:
    if win <= 1:
        return x
    k = np.ones(win) / win
    return np.convolve(x, k, mode="same")


def measure_loudness(path: Path) -> dict:
    """EBU R128 integrated loudness, LRA, true peak via ffmpeg. Returns dB values or None."""
    try:
        proc = subprocess.run(
            ["ffmpeg", "-nostats", "-hide_banner", "-i", str(path), "-filter_complex", "ebur128=peak=true", "-f", "null", "-"],
            capture_output=True, text=True, timeout=600,
        )
        text = proc.stderr
        summary = text[text.rfind("Summary:") :] if "Summary:" in text else text
        def grab(pattern: str) -> float | None:
            m = re.search(pattern, summary)
            return float(m.group(1)) if m else None
        return {
            "integratedLufs": grab(r"I:\s+(-?\d+(?:\.\d+)?)\s+LUFS"),
            "loudnessRangeLu": grab(r"LRA:\s+(-?\d+(?:\.\d+)?)\s+LU"),
            "truePeakDb": grab(r"Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS"),
        }
    except Exception as err:  # metering failure must not silently pass
        return {"error": str(err)[:200]}


def measure_silence(path: Path, noise_db: float = -50, min_seconds: float = 2.0) -> dict:
    try:
        proc = subprocess.run(
            ["ffmpeg", "-nostats", "-hide_banner", "-i", str(path), "-af", f"silencedetect=noise={noise_db}dB:d={min_seconds}", "-f", "null", "-"],
            capture_output=True, text=True, timeout=600,
        )
        starts = re.findall(r"silence_start:\s*(-?\d+(?:\.\d+)?)", proc.stderr)
        ends = re.findall(r"silence_end:\s*(-?\d+(?:\.\d+)?)", proc.stderr)
        return {"silenceStarts": [float(x) for x in starts][:50], "silenceEnds": [float(x) for x in ends][:50], "silenceCount": len(starts)}
    except Exception as err:
        return {"error": str(err)[:200]}


def mix_stems(manifest: ProductionManifest, bgm_wav: Path, sfx_wav: Path, nar_wav: Path, out_wav: Path) -> dict:
    n = manifest.totalFrames * manifest.samples_per_frame
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    nar_enabled = manifest.audio.narration.enabled
    use_ffmpeg = n > int(SR * 900)  # > 15 min: stream through FFmpeg instead of holding stems in RAM

    if use_ffmpeg:
        duck = abs(manifest.audio.bgm.duckUnderVoiceDb) or 9
        ratio = max(2, min(20, 10 ** (duck / 20)))
        graph = (
            "[1:a]asplit=2[nar1][nar2];[0:a][nar2]sidechaincompress=threshold=0.03:ratio=%d:attack=40:release=450:makeup=1[bgd];"
            "[bgd][nar1][2:a]amix=inputs=3:normalize=0:duration=longest,alimiter=limit=0.95[out]" % ratio
        )
        cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(bgm_wav), "-i", str(nar_wav), "-i", str(sfx_wav), "-filter_complex", graph, "-map", "[out]", "-ar", str(SR), "-ac", "2", "-c:a", "pcm_f32le", "-t", f"{n / SR:.6f}", str(out_wav)]
        subprocess.run(cmd, check=True, capture_output=True, timeout=1800)
        return {"mode": "ffmpeg-sidechain", "duckRatio": ratio}

    bgm = _fit(sf.read(str(bgm_wav), dtype="float32")[0], n).astype(np.float64)
    sfx = _fit(sf.read(str(sfx_wav), dtype="float32")[0], n).astype(np.float64)
    nar = _fit(sf.read(str(nar_wav), dtype="float32")[0], n).astype(np.float64)

    # --- sidechain-style ducking of BGM under voice with smooth 50 ms attack / 350 ms release
    if nar_enabled and float(np.max(np.abs(nar))) > 1e-4:
        from scipy.signal import lfilter

        env = _smooth(np.abs(nar).max(axis=1), int(0.08 * SR))
        voice_present = env > 0.012
        duck_gain = _db(manifest.audio.bgm.duckUnderVoiceDb)
        tgt = np.where(voice_present, duck_gain, 1.0).astype(np.float64)
        # two one-pole followers (fast attack, slow release); per sample use whichever is moving toward the target
        def follow(a: float) -> np.ndarray:
            return lfilter([a], [1.0, -(1.0 - a)], tgt, zi=None)
        fast = follow(1 - np.exp(-1 / (0.05 * SR)))
        slow = follow(1 - np.exp(-1 / (0.35 * SR)))
        out_gain = np.where(np.abs(tgt - fast) < np.abs(tgt - slow), fast, slow)
        bgm = bgm * out_gain[:, None]

    mixed = bgm + sfx * _db(manifest.audio.master.sfxPriorityDb) + nar
    peak_before = float(np.max(np.abs(mixed))) if n else 0.0
    # soft-knee limiter: tanh above 0.89 so nothing clips harshly
    thr = 0.89
    if peak_before > thr:
        over = np.abs(mixed) > thr
        mixed[over] = np.sign(mixed[over]) * (thr + (1 - thr) * np.tanh((np.abs(mixed[over]) - thr) / (1 - thr)) * 1.2)
    peak_after = float(np.max(np.abs(mixed))) if n else 0.0
    rms = float(np.sqrt(np.mean(mixed ** 2))) if n else 0.0
    sf.write(str(out_wav), mixed.astype(np.float32), SR)
    return {
        "mode": "numpy-sidechain", "sampleRate": SR, "channels": 2, "samples": n, "durationSeconds": n / SR,
        "peakBeforeDb": round(20 * np.log10(max(peak_before, 1e-9)), 2), "peakDb": round(20 * np.log10(max(peak_after, 1e-9)), 2),
        "rmsDb": round(20 * np.log10(max(rms, 1e-9)), 2), "clippingDetected": peak_after >= 0.999,
        "sfxCuesCount": len(manifest.audio.sfx), "ducked": bool(nar_enabled and float(np.max(np.abs(nar))) > 1e-4),
    }


def normalize_loudness(manifest: ProductionManifest, mixed_wav: Path, out_wav: Path) -> dict:
    """Linear gain to the configured integrated-LUFS target, true-peak limited, then re-measured."""
    target = manifest.audio.master.targetLufs
    tp = manifest.audio.master.truePeakDb
    measurement = measure_loudness(mixed_wav)
    result: dict = {"targetLufs": target, "truePeakTargetDb": tp, "before": measurement}
    if not manifest.audio.master.normalize or measurement.get("integratedLufs") is None:
        if out_wav != mixed_wav:
            out_wav.write_bytes(mixed_wav.read_bytes())
        result.update({"appliedGainDb": 0.0, "after": measurement, "normalized": False})
        return result
    gain = max(-24.0, min(24.0, target - measurement["integratedLufs"]))
    limit = _db(tp)
    tmp = out_wav.with_suffix(".norm.wav")
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(mixed_wav), "-af", f"volume={gain:.2f}dB,alimiter=limit={limit:.4f}:attack=5:release=50:level=disabled", "-ar", str(SR), "-ac", "2", "-c:a", "pcm_f32le", str(tmp)]
    subprocess.run(cmd, check=True, capture_output=True, timeout=1800)
    tmp.replace(out_wav)
    after = measure_loudness(out_wav)
    result.update({"appliedGainDb": round(gain, 2), "after": after, "normalized": True,
                   "withinTarget": after.get("integratedLufs") is not None and abs(after["integratedLufs"] - target) <= 1.0,
                   "truePeakOk": after.get("truePeakDb") is not None and after["truePeakDb"] <= tp + 0.3})
    return result
