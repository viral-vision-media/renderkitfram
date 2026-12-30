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

    # numpy path, streaming: memory stays bounded for any film length (a 10-minute film would otherwise need
    # several GB of float64 stems, curves and buffers held at once). Behaviour is unchanged: smooth 50 ms attack /
    # 350 ms release ducking of the BGM under the voice, SFX priority gain, soft-knee limiter, 16-bit master.
    gain = _voice_gain_curve(manifest, nar_wav, n) if nar_enabled else None
    sfx_gain = _db(manifest.audio.master.sfxPriorityDb)
    thr = 0.89
    peak_before = peak_after = 0.0
    sum_sq = 0.0
    with sf.SoundFile(str(bgm_wav)) as fb, sf.SoundFile(str(sfx_wav)) as fs_, sf.SoundFile(str(nar_wav)) as fn, sf.SoundFile(str(out_wav), "w", samplerate=SR, channels=2, subtype="PCM_16", format="WAV") as fo:
        pos = 0
        block = 1 << 18  # ~5 s per block
        while pos < n:
            m = min(block, n - pos)
            bgm_b = _read_block(fb, m)
            sfx_b = _read_block(fs_, m)
            nar_b = _read_block(fn, m)
            if gain is not None:
                bgm_b *= gain[pos : pos + m, None]
            mixed = (bgm_b + sfx_b * sfx_gain + nar_b).astype(np.float64)
            pk = float(np.max(np.abs(mixed))) if m else 0.0
            peak_before = max(peak_before, pk)
            # soft-knee limiter: tanh above 0.89 so nothing clips harshly
            if pk > thr:
                over = np.abs(mixed) > thr
                mixed[over] = np.sign(mixed[over]) * (thr + (1 - thr) * np.tanh((np.abs(mixed[over]) - thr) / (1 - thr)) * 1.2)
            peak_after = max(peak_after, float(np.max(np.abs(mixed))) if m else 0.0)
            sum_sq += float(np.sum(mixed**2))
            fo.write(mixed.astype(np.float32))
            pos += m
    rms = float(np.sqrt(sum_sq / n)) if n else 0.0
    return {
        "mode": "numpy-sidechain", "sampleRate": SR, "channels": 2, "samples": n, "durationSeconds": n / SR,
        "peakBeforeDb": round(20 * np.log10(max(peak_before, 1e-9)), 2), "peakDb": round(20 * np.log10(max(peak_after, 1e-9)), 2),
        "rmsDb": round(20 * np.log10(max(rms, 1e-9)), 2), "clippingDetected": peak_after >= 0.999,
        "sfxCuesCount": len(manifest.audio.sfx), "ducked": gain is not None,
    }


def _read_block(f: sf.SoundFile, m: int) -> np.ndarray:
    """Read up to m frames as float32 stereo, zero-padded when the stem is shorter (equivalent to `_fit`)."""
    data = f.read(m, dtype="float32", always_2d=True)
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    else:
        data = data[:, :2]
    if data.shape[0] < m:
        data = np.pad(data, ((0, m - data.shape[0]), (0, 0)))
    return data


def _voice_gain_curve(manifest: ProductionManifest, nar_wav: Path, n: int) -> np.ndarray | None:
    """Per-sample float32 gain for the BGM (1.0 = no ducking) derived from the narration track with bounded memory:
    block reads, O(n) uniform smoothing of the 80 ms envelope, two one-pole followers (fast attack, slow release)."""
    from scipy.ndimage import uniform_filter1d
    from scipy.signal import lfilter

    mono = np.zeros(n, dtype=np.float32)
    with sf.SoundFile(str(nar_wav)) as f:
        pos = 0
        while pos < n:
            data = f.read(1 << 18, dtype="float32", always_2d=True)
            if data.shape[0] == 0:
                break
            m = min(data.shape[0], n - pos)
            mono[pos : pos + m] = np.abs(data[:m]).max(axis=1)
            pos += m
    if float(mono.max(initial=0.0)) <= 1e-4:
        return None
    env = uniform_filter1d(mono, size=max(1, int(0.08 * SR)), mode="constant", cval=0.0)
    tgt = np.where(env > 0.012, np.float32(_db(manifest.audio.bgm.duckUnderVoiceDb)), np.float32(1.0)).astype(np.float32)
    del env

    def follow(a: float) -> np.ndarray:
        return lfilter(np.array([a], dtype=np.float32), np.array([1.0, -(1.0 - a)], dtype=np.float32), tgt)

    fast = follow(1 - np.exp(-1 / (0.05 * SR)))
    slow = follow(1 - np.exp(-1 / (0.35 * SR)))
    # per sample use whichever follower is moving toward the target
    return np.where(np.abs(tgt - fast) < np.abs(tgt - slow), fast, slow).astype(np.float32)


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


# ---------------------------------------------------------------- audio features (for audio-reactive visuals)
def analyze_score(path: Path, fps: int, total_frames: int, *, beats: list[float] | None = None, bpm: float | None = None, block_seconds: float = 10.0) -> dict:
    """Per-frame features of the produced score for audio-reactive scenes: RMS envelope (normalised),
    low (< 250 Hz) / mid / high (> 2.5 kHz) band energies, beat times and bpm. Streams in blocks so a
    ten-minute score never has to be held in memory."""
    import soundfile as sf
    from scipy.signal import butter, sosfilt

    spf = max(1, int(round(SR / fps)))
    n = int(total_frames) * spf
    sos_low = butter(2, 250.0 / (SR / 2), btype="low", output="sos")
    sos_mid = butter(2, [250.0 / (SR / 2), 2500.0 / (SR / 2)], btype="band", output="sos")
    sos_high = butter(2, 2500.0 / (SR / 2), btype="high", output="sos")
    env = np.zeros(total_frames, dtype=np.float64)
    bands = {"low": np.zeros(total_frames, dtype=np.float64), "mid": np.zeros(total_frames, dtype=np.float64), "high": np.zeros(total_frames, dtype=np.float64)}
    block = int(block_seconds * SR) // spf * spf
    done = 0
    with sf.SoundFile(str(path)) as f:
        while done < n:
            data = f.read(min(block, n - done), dtype="float32", always_2d=True)
            if len(data) == 0:
                break
            mono = data.mean(axis=1)
            frames = len(mono) // spf
            if frames <= 0:
                break
            def rms(x: np.ndarray) -> np.ndarray:
                return np.sqrt(np.mean(x[: frames * spf].reshape(frames, spf) ** 2, axis=1))
            env[done // spf: done // spf + frames] = rms(mono)
            bands["low"][done // spf: done // spf + frames] = rms(sosfilt(sos_low, mono))
            bands["mid"][done // spf: done // spf + frames] = rms(sosfilt(sos_mid, mono))
            bands["high"][done // spf: done // spf + frames] = rms(sosfilt(sos_high, mono))
            done += frames * spf
    def norm(x: np.ndarray) -> list[float]:
        p = float(np.percentile(x[x > 1e-6], 98)) if np.any(x > 1e-6) else 0.0
        return [round(float(min(1.0, v / p)), 3) if p > 0 else 0.0 for v in x]
    return {"envelope": norm(env), "bands": {k: norm(v) for k, v in bands.items()}, "beats": [round(float(b), 4) for b in (beats or [])][:20000],
            "bpm": bpm, "fps": fps, "frames": int(total_frames), "source": "bgm"}
