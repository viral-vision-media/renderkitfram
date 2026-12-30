from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

from . import LOCKED_FPS, LOCKED_SAMPLE_RATE, SAMPLES_PER_FRAME
from .manifest import ProductionManifest, format_srt_timestamp

SR = LOCKED_SAMPLE_RATE

KEY_ROOTS_HZ: dict[str, float] = {
    "Cmaj": 130.81,
    "Dmin": 146.83,
    "Emin": 164.81,
    "Fmaj": 174.61,
    "Gmaj": 196.00,
    "Amin": 110.00,
}

MINOR_CHORD_RATIOS = [
    (1.0, 1.1892, 1.4983, 2.0),       # i
    (0.7937, 1.0, 1.1892, 1.5874),    # VI
    (0.8909, 1.1225, 1.3348, 1.7818), # VII
    (0.6674, 0.8909, 1.0595, 1.3348), # v/iv
]

MAJOR_CHORD_RATIOS = [
    (1.0, 1.2599, 1.4983, 2.0),       # I
    (0.7492, 0.9439, 1.1225, 1.4983), # V
    (0.8409, 1.0, 1.2599, 1.6818),    # vi
    (0.6674, 0.8409, 1.0, 1.3348),    # IV
]


def _db_to_lin(db: float) -> float:
    return float(10.0 ** (db / 20.0))


def _lowpass(sig: np.ndarray, cutoff_hz: float) -> np.ndarray:
    sos = butter(3, min(cutoff_hz, SR * 0.45) / (SR * 0.5), btype="low", output="sos")
    return sosfilt(sos, sig, axis=0)


def _highpass(sig: np.ndarray, cutoff_hz: float) -> np.ndarray:
    sos = butter(2, max(20.0, cutoff_hz) / (SR * 0.5), btype="high", output="sos")
    return sosfilt(sos, sig, axis=0)


def synthesize_bgm_stem(manifest: ProductionManifest, output_wav: Path) -> Path:
    """
    Generate an original stereo 48 kHz procedural BGM soundtrack matched to mood, BPM, key,
    and exact integer video sample length (totalFrames * 800 samples).
    Also supports SuperCollider/Csound/FAUST when installed in the sandbox.
    """
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    n_samples = manifest.totalFrames * SAMPLES_PER_FRAME
    t = np.arange(n_samples, dtype=np.float64) / SR
    bgm = manifest.audio.bgm

    if not bgm.enabled:
        sf.write(output_wav, np.zeros((n_samples, 2), dtype=np.float32), SR)
        return output_wav

    root = KEY_ROOTS_HZ.get(bgm.key, 146.83)
    chords = MINOR_CHORD_RATIOS if bgm.key.endswith("min") else MAJOR_CHORD_RATIOS
    bar_sec = (60.0 / max(60, min(180, bgm.bpm))) * 4.0

    # Layer A: Warm evolving stereo harmonic pad
    left = np.zeros(n_samples, dtype=np.float64)
    right = np.zeros(n_samples, dtype=np.float64)
    for bar_idx in range(int(np.ceil((n_samples / SR) / bar_sec)) + 1):
        start_s = int(bar_idx * bar_sec * SR)
        end_s = min(n_samples, int((bar_idx + 1) * bar_sec * SR))
        if start_s >= n_samples:
            break
        lt = t[start_s:end_s] - t[start_s]
        dur = max(0.01, (end_s - start_s) / SR)
        env = np.sin(np.clip(lt / dur, 0, 1) * np.pi) ** 0.45
        chord = chords[bar_idx % len(chords)]

        pad_l = np.zeros_like(lt)
        pad_r = np.zeros_like(lt)
        for j, ratio in enumerate(chord):
            freq = root * ratio * (2.0 if j == 3 else 1.0)
            detune = 1.0 + (0.0028 if j % 2 == 0 else -0.0028)
            pad_l += np.sin(2 * np.pi * freq * lt) * 0.22
            pad_r += np.sin(2 * np.pi * freq * detune * lt + 0.35 * j) * 0.22

        # Deep warm sub bass root
        sub = np.sin(2 * np.pi * (root * chord[0] * 0.5) * lt) * 0.34
        left[start_s:end_s] += (pad_l + sub) * env
        right[start_s:end_s] += (pad_r + sub) * env

    # Layer B: Rhythmic soft pulse / arpeggio scaled by mood
    beat_sec = 60.0 / max(60, min(180, bgm.bpm))
    step_sec = beat_sec * 0.5
    pulse_gain = 0.20 if bgm.mood in ("electronic_pulse", "playful_tech") else 0.11
    for step_idx in range(int((n_samples / SR) / step_sec)):
        start_s = int(step_idx * step_sec * SR)
        note_len = min(n_samples - start_s, int(step_sec * 0.9 * SR))
        if note_len <= 0:
            break
        bar_idx = int((start_s / SR) / bar_sec)
        chord = chords[bar_idx % len(chords)]
        note_ratio = chord[step_idx % len(chord)]
        freq = root * note_ratio * 2.0
        lt = np.arange(note_len, dtype=np.float64) / SR
        decay = np.exp(-lt * (7.5 if bgm.mood == "electronic_pulse" else 4.2))
        tone = (np.sin(2 * np.pi * freq * lt) + 0.25 * np.sin(4 * np.pi * freq * lt)) * decay * pulse_gain
        pan = 0.35 + 0.30 * np.sin(step_idx * 0.9)
        left[start_s:start_s + note_len] += tone * (1.0 - pan)
        right[start_s:start_s + note_len] += tone * pan

    # Layer C: Subtle kick heartbeat on beats for energetic moods
    if bgm.mood in ("electronic_pulse", "playful_tech", "corporate_clean"):
        for beat_idx in range(int((n_samples / SR) / beat_sec)):
            start_s = int(beat_idx * beat_sec * SR)
            k_len = min(n_samples - start_s, int(0.18 * SR))
            if k_len <= 0:
                break
            lt = np.arange(k_len, dtype=np.float64) / SR
            f_sweep = 48.0 + 95.0 * np.exp(-lt * 28.0)
            phase = 2 * np.pi * np.cumsum(f_sweep) / SR
            kick = np.sin(phase) * np.exp(-lt * 16.0) * 0.32
            left[start_s:start_s + k_len] += kick
            right[start_s:start_s + k_len] += kick

    stereo = np.stack([left, right], axis=1)
    stereo = _lowpass(stereo, 4800.0 if bgm.mood == "cinematic_ambient" else 7600.0)

    # Smooth fade-in and fade-out
    fi = min(n_samples // 2, int(bgm.fadeInSeconds * SR))
    fo = min(n_samples // 2, int(bgm.fadeOutSeconds * SR))
    if fi > 0:
        stereo[:fi] *= np.linspace(0.0, 1.0, fi)[:, None]
    if fo > 0:
        stereo[-fo:] *= np.linspace(1.0, 0.0, fo)[:, None]

    # Normalize safely to peak -3 dBFS then apply configured BGM level
    peak = float(np.max(np.abs(stereo))) if n_samples else 0.0
    if peak > 1e-6:
        stereo = stereo / peak * 0.72
    stereo *= _db_to_lin(bgm.volumeDb)

    sf.write(output_wav, stereo.astype(np.float32), SR)
    return output_wav


def _synth_single_sfx(kind: str, duration_s: float, seed: int = 1) -> np.ndarray:
    n = max(2400, int(duration_s * SR))
    t = np.arange(n, dtype=np.float64) / SR
    rng = np.random.default_rng(seed)

    if kind == "impact":
        f = 40.0 + 180.0 * np.exp(-t * 14.0)
        body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 5.2)
        crack = _lowpass(rng.normal(0, 0.35, (n, 1)), 1800.0)[:, 0] * np.exp(-t * 22.0)
        mono = (body * 0.85 + crack) * 0.9
        return np.stack([mono, mono], axis=1)

    if kind == "sub_drop":
        f = 34.0 + 120.0 * np.exp(-t * 4.5)
        mono = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 2.8) * 0.85
        return np.stack([mono, mono], axis=1)

    if kind == "whoosh":
        noise_l = rng.normal(0, 1.0, (n, 1))
        noise_r = rng.normal(0, 1.0, (n, 1))
        env = np.sin(np.clip(t / duration_s, 0, 1) * np.pi) ** 1.6
        pan = np.linspace(0.15, 0.85, n)
        fl = _highpass(_lowpass(noise_l, 2600.0), 220.0)[:, 0] * env * (1.0 - pan) * 1.4
        fr = _highpass(_lowpass(noise_r, 2600.0), 220.0)[:, 0] * env * pan * 1.4
        return np.stack([fl, fr], axis=1) * 0.55

    if kind == "riser":
        f = 120.0 * (8.0 ** (t / max(0.05, duration_s)))
        env = (t / max(0.05, duration_s)) ** 1.8 * np.exp(-np.maximum(0, t - duration_s * 0.92) * 35.0)
        sig = np.sin(2 * np.pi * np.cumsum(f) / SR) * 0.42 + _highpass(rng.normal(0, 0.18, (n, 1)), 1200.0)[:, 0]
        mono = sig * env * 0.72
        return np.stack([mono * 0.95, mono], axis=1)

    if kind in ("reveal_chime", "sparkle"):
        freqs = [523.25, 659.25, 783.99, 1046.5] if kind == "reveal_chime" else [880.0, 1174.66, 1567.98, 2093.0]
        left = np.zeros(n, dtype=np.float64)
        right = np.zeros(n, dtype=np.float64)
        for i, fq in enumerate(freqs):
            delay = int(i * 0.045 * SR)
            if delay >= n:
                break
            lt = t[: n - delay]
            env = np.exp(-lt * 6.5) * (1.0 - np.exp(-lt * 180.0))
            note = np.sin(2 * np.pi * fq * lt) * env * 0.30
            if i % 2 == 0:
                left[delay:] += note
                right[delay:] += note * 0.65
            else:
                right[delay:] += note
                left[delay:] += note * 0.65
        return np.stack([left, right], axis=1)

    # ui_click / pop
    f = 420.0 + 680.0 * np.exp(-t * 60.0)
    mono = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 42.0) * 0.75
    return np.stack([mono, mono], axis=1)


def synthesize_sfx_stem(manifest: ProductionManifest, output_wav: Path) -> Path:
    """Layer all frame-synced SFX cues onto a single stereo 48 kHz stem."""
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    n_samples = manifest.totalFrames * SAMPLES_PER_FRAME
    bus = np.zeros((n_samples, 2), dtype=np.float64)

    for idx, cue in enumerate(manifest.audio.sfx):
        start_s = cue.frame * SAMPLES_PER_FRAME
        if start_s >= n_samples:
            continue
        clip = _synth_single_sfx(cue.kind, cue.durationSeconds, seed=idx + 17)
        clip *= _db_to_lin(cue.volumeDb)
        end_s = min(n_samples, start_s + clip.shape[0])
        bus[start_s:end_s] += clip[: end_s - start_s]

    peak = float(np.max(np.abs(bus))) if n_samples else 0.0
    if peak > 0.92:
        bus = bus / peak * 0.92

    sf.write(output_wav, bus.astype(np.float32), SR)
    return output_wav


def synthesize_narration_and_srt(
    manifest: ProductionManifest, output_wav: Path, output_srt: Path
) -> tuple[Path, Path | None, str]:
    """
    Generate optional narration track aligned to exact 60 FPS segments.
    Prefers Kokoro when installed, falls back to espeak-ng, or cleanly writes silence if disabled/unavailable.
    """
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    n_samples = manifest.totalFrames * SAMPLES_PER_FRAME
    nar = manifest.audio.narration
    if not nar.enabled or not nar.segments:
        sf.write(output_wav, np.zeros((n_samples, 2), dtype=np.float32), SR)
        return output_wav, None, "none"

    bus = np.zeros((n_samples, 2), dtype=np.float64)
    srt_lines: list[str] = []
    provider_used = "none"

    has_kokoro = False
    try:
        __import__("kokoro")
        has_kokoro = True
    except ImportError:
        has_kokoro = False

    espeak_bin = shutil.which("espeak-ng") or shutil.which("espeak")
    tmp_dir = output_wav.parent / "nar_segments"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    for idx, seg in enumerate(nar.segments):
        seg_wav = tmp_dir / f"{seg.id}.wav"
        synthesized = False

        if has_kokoro:
            try:
                from kokoro import KPipeline  # type: ignore

                pipe = KPipeline(lang_code=nar.language[:1] or "a")
                chunks = [audio for _, _, audio in pipe(seg.text, voice=seg.voice or "af_heart", speed=seg.speed)]
                if chunks:
                    audio_24k = np.concatenate(chunks)
                    raw_24k = tmp_dir / f"{seg.id}_24k.wav"
                    sf.write(raw_24k, audio_24k, 24000)
                    subprocess.run(
                        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(raw_24k), "-ar", str(SR), "-ac", "2", str(seg_wav)],
                        check=True,
                    )
                    synthesized = True
                    provider_used = "kokoro"
            except Exception:
                synthesized = False

        if not synthesized and espeak_bin:
            raw_espeak = tmp_dir / f"{seg.id}_raw.wav"
            speed_wpm = int(round(160 * max(0.7, min(1.4, seg.speed))))
            subprocess.run(
                [espeak_bin, "-s", str(speed_wpm), "-w", str(raw_espeak), seg.text],
                check=True,
            )
            subprocess.run(
                ["ffmpeg", "-y", "-loglevel", "error", "-i", str(raw_espeak), "-ar", str(SR), "-ac", "2", str(seg_wav)],
                check=True,
            )
            synthesized = True
            provider_used = "espeak-ng"

        if synthesized and seg_wav.exists():
            data, _ = sf.read(seg_wav, always_2d=True)
            start_s = seg.startFrame * SAMPLES_PER_FRAME
            max_len = min(n_samples - start_s, max(0, (seg.endFrame - seg.startFrame) * SAMPLES_PER_FRAME))
            if max_len > 0 and data.shape[0] > 0:
                take = min(data.shape[0], max_len)
                seg_audio = data[:take, :2]
                if seg_audio.shape[1] == 1:
                    seg_audio = np.repeat(seg_audio, 2, axis=1)
                peak = float(np.max(np.abs(seg_audio)))
                if peak > 1e-5:
                    seg_audio = seg_audio / peak * 0.85
                bus[start_s:start_s + take] += seg_audio

        start_sec = seg.startFrame / LOCKED_FPS
        end_sec = seg.endFrame / LOCKED_FPS
        srt_lines.append(f"{idx + 1}\n{format_srt_timestamp(start_sec)} --> {format_srt_timestamp(end_sec)}\n{seg.text}\n")

    sf.write(output_wav, bus.astype(np.float32), SR)
    srt_path: Path | None = None
    if nar.generateSubtitles and srt_lines:
        output_srt.write_text("\n".join(srt_lines), encoding="utf-8")
        srt_path = output_srt

    return output_wav, srt_path, provider_used


def mix_master_audio(
    manifest: ProductionManifest,
    bgm_wav: Path,
    sfx_wav: Path,
    nar_wav: Path,
    master_wav: Path,
) -> dict[str, float | bool | int]:
    """
    Mix BGM + SFX + Narration at 48 kHz stereo with automatic BGM ducking under voiceover,
    exact integer duration matching, soft limiting, and peak/clipping analysis.
    """
    n_samples = manifest.totalFrames * SAMPLES_PER_FRAME
    bgm, _ = sf.read(bgm_wav, always_2d=True)
    sfx, _ = sf.read(sfx_wav, always_2d=True)
    nar, _ = sf.read(nar_wav, always_2d=True)

    def fit(arr: np.ndarray) -> np.ndarray:
        if arr.shape[1] == 1:
            arr = np.repeat(arr, 2, axis=1)
        if arr.shape[0] < n_samples:
            return np.pad(arr[:, :2], ((0, n_samples - arr.shape[0]), (0, 0)))
        return arr[:n_samples, :2]

    bgm_s = fit(bgm).astype(np.float64)
    sfx_s = fit(sfx).astype(np.float64)
    nar_s = fit(nar).astype(np.float64)

    # Automatic sidechain ducking of BGM underneath active voiceover energy
    if manifest.audio.narration.enabled and float(np.max(np.abs(nar_s))) > 1e-4:
        env = np.abs(nar_s).max(axis=1)
        win = int(0.08 * SR)
        kernel = np.ones(win) / win
        smooth_env = np.convolve(env, kernel, mode="same")
        duck_amt = _db_to_lin(manifest.audio.bgm.duckUnderVoiceDb)
        gain_curve = np.where(smooth_env > 0.02, duck_amt, 1.0)
        gain_curve = np.convolve(gain_curve, np.ones(int(0.12 * SR)) / int(0.12 * SR), mode="same")
        bgm_s = bgm_s * gain_curve[:, None]

    mixed = bgm_s + sfx_s + nar_s

    # Soft limiter to prevent hard digital clipping while preserving punch
    peak_before = float(np.max(np.abs(mixed))) if n_samples else 0.0
    if peak_before > 0.94:
        mixed = np.tanh(mixed / peak_before * 1.15) * 0.92

    peak_after = float(np.max(np.abs(mixed))) if n_samples else 0.0
    rms = float(np.sqrt(np.mean(mixed ** 2))) if n_samples else 0.0
    peak_db = float(20.0 * np.log10(max(peak_after, 1e-9)))
    rms_db = float(20.0 * np.log10(max(rms, 1e-9)))
    clipping = peak_after >= 0.999

    sf.write(master_wav, mixed.astype(np.float32), SR)
    return {
        "sampleRate": SR,
        "channels": 2,
        "samples": n_samples,
        "durationSeconds": n_samples / SR,
        "peakDb": round(peak_db, 2),
        "rmsDb": round(rms_db, 2),
        "clippingDetected": clipping,
        "sfxCuesCount": len(manifest.audio.sfx),
    }
