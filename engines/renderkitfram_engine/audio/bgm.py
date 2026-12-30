"""Procedural BGM composer — an original, deterministic score synthesized bar-by-bar (bounded
memory, works for arbitrarily long timelines) at 48 kHz stereo.

Musical structure
-----------------
* A chord progression in the requested key (minor/major) chosen by mood.
* Layered voices whose presence depends on the mood: pad, sub bass, arpeggio/pluck, lead motif,
  drums (kick / hat / clap), textural noise.
* Per-scene intensity automation driven by scene `energy` so the music follows the edit.
* Optional intro (pad swell only) and outro (mellow landing) sections.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

from .. import SAMPLE_RATE as SR
from ..manifest import ProductionManifest

MOODS: tuple[str, ...] = (
    "cinematic_ambient", "electronic_pulse", "corporate_clean", "warm_inspirational", "dark_tension",
    "playful_tech", "lofi_study", "epic_trailer",
)

NOTE_HZ = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}


def resolve_mood(mood: str) -> str:
    return mood if mood in MOODS else "cinematic_ambient"


def root_hz(key: str) -> float:
    key = (key or "Emin").strip()
    minor = key.lower().endswith("min") or key.lower().endswith("m")
    name = key[:-3] if key.lower().endswith("min") else key[:-1] if key.lower().endswith("maj") else key[:-1] if key.lower().endswith("m") else key
    name = name[0].upper() + name[1:]
    semis = NOTE_HZ.get(name, 4)
    return 440.0 * 2 ** ((semis - 9) / 12) / 2  # one octave below A4-region for a deep root (~C3)


# (semitone offsets from root) progressions — chords as tuples of scale degrees in semitones
PROGRESSIONS: dict[str, list[tuple[int, ...]]] = {
    "minor": [(0, 3, 7, 10), (-4, 0, 3, 7), (-2, 2, 5, 10), (-5, -2, 2, 5), (0, 3, 7, 12), (3, 7, 10, 14), (-4, 0, 3, 8), (-2, 2, 5, 7)],
    "major": [(0, 4, 7, 11), (-3, 2, 4, 9), (-5, 0, 4, 7), (-7, -3, 0, 4), (0, 4, 7, 12), (-3, 2, 4, 7), (-5, 0, 4, 9), (-7, -3, 0, 4)],
    "modal": [(0, 3, 7, 10), (3, 7, 10, 14), (-2, 2, 5, 10), (0, 3, 7, 12)],
}
MOOD_STYLE: dict[str, dict] = {
    "cinematic_ambient": {"mode": "modal", "pad": 1.0, "bass": 0.7, "arp": 0.35, "lead": 0.3, "drums": 0.0, "hat": 0.0, "texture": 0.6, "lowpass": 4200, "div": 4},
    "electronic_pulse": {"mode": "minor", "pad": 0.55, "bass": 0.9, "arp": 0.8, "lead": 0.45, "drums": 0.8, "hat": 0.5, "texture": 0.25, "lowpass": 9000, "div": 8},
    "corporate_clean": {"mode": "major", "pad": 0.7, "bass": 0.75, "arp": 0.6, "lead": 0.5, "drums": 0.45, "hat": 0.35, "texture": 0.15, "lowpass": 8000, "div": 8},
    "warm_inspirational": {"mode": "major", "pad": 0.9, "bass": 0.6, "arp": 0.45, "lead": 0.6, "drums": 0.3, "hat": 0.2, "texture": 0.2, "lowpass": 7000, "div": 4},
    "dark_tension": {"mode": "minor", "pad": 1.0, "bass": 0.9, "arp": 0.3, "lead": 0.2, "drums": 0.25, "hat": 0.15, "texture": 0.7, "lowpass": 3200, "div": 4},
    "playful_tech": {"mode": "major", "pad": 0.5, "bass": 0.7, "arp": 0.9, "lead": 0.65, "drums": 0.5, "hat": 0.55, "texture": 0.1, "lowpass": 11000, "div": 16},
    "lofi_study": {"mode": "major", "pad": 0.85, "bass": 0.6, "arp": 0.4, "lead": 0.35, "drums": 0.4, "hat": 0.3, "texture": 0.35, "lowpass": 3600, "div": 8},
    "epic_trailer": {"mode": "minor", "pad": 1.0, "bass": 1.0, "arp": 0.5, "lead": 0.55, "drums": 0.9, "hat": 0.3, "texture": 0.6, "lowpass": 6500, "div": 8},
}


def _lowpass(x: np.ndarray, cutoff: float) -> np.ndarray:
    sos = butter(2, min(cutoff, SR * 0.45) / (SR * 0.5), btype="low", output="sos")
    return sosfilt(sos, x, axis=0)


def _highpass(x: np.ndarray, cutoff: float) -> np.ndarray:
    sos = butter(2, max(20.0, cutoff) / (SR * 0.5), btype="high", output="sos")
    return sosfilt(sos, x, axis=0)


def _scene_gain_curve(manifest: ProductionManifest, n_samples: int, bars: int, bar_sec: float) -> np.ndarray:
    spf = manifest.samples_per_frame
    curve = np.ones(bars, dtype=np.float32)
    extra = manifest.audio.bgm.intensityCurve
    for b in range(bars):
        mid_frame = int((b + 0.5) * bar_sec * manifest.fps)
        sc = manifest.scene_at(min(mid_frame, manifest.totalFrames - 1))
        e = float(sc.energy)
        if extra and sc.index < len(extra):
            e = float(np.clip(e * float(extra[sc.index]), 0.0, 1.5))
        curve[b] = 0.72 + 0.45 * e
    return curve


def compose_bgm(manifest: ProductionManifest, out_path: Path, *, seed: int | None = None) -> dict:
    """Render the BGM stem to `out_path` (float32 WAV, 48 kHz stereo, exactly totalAudioSamples)."""
    bgm = manifest.audio.bgm
    n_samples = manifest.totalFrames * manifest.samples_per_frame
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if not bgm.enabled:
        sf.write(out_path, np.zeros((n_samples, 2), dtype=np.float32), SR)
        return {"enabled": False, "samples": n_samples}

    mood = resolve_mood(bgm.mood)
    st = MOOD_STYLE[mood]
    root = root_hz(bgm.key)
    minor = bgm.key.lower().endswith("min") or bgm.key.lower().endswith("m")
    prog = PROGRESSIONS[st["mode"]] if st["mode"] != "major" or not minor else PROGRESSIONS["major"]
    if st["mode"] == "major" and minor:
        prog = PROGRESSIONS["minor"]
    bpm = int(bgm.bpm)
    beat_sec = 60.0 / bpm
    bar_sec = beat_sec * 4
    n_bars = max(1, math.ceil(n_samples / SR / bar_sec))
    rng = np.random.default_rng(seed if seed is not None else (bpm * 131 + int(root * 10) + len(bgm.key)) % 2**31)
    gain_curve = _scene_gain_curve(manifest, n_samples, n_bars, bar_sec)
    intro_s = int(bgm.introSeconds * SR)
    outro_s = int(bgm.outroSeconds * SR)
    ovl = int(0.06 * SR)
    div = st["div"]
    step_sec = bar_sec / div  # note grid
    motif_seed = int(rng.integers(0, 2**31))

    with sf.SoundFile(str(out_path), "w", samplerate=SR, channels=2, subtype="FLOAT") as w:
        pending = np.zeros((ovl * 2, 2), dtype=np.float64)
        written = 0
        for b in range(n_bars):
            s = int(round(b * bar_sec * SR))
            L = min(n_samples - s, int(round(bar_sec * SR)))
            if L <= 0:
                break
            chord = prog[b % len(prog)]
            g = float(gain_curve[b])
            # intro/outro shaping: intro pad-only swell, outro mellow
            bar_start_sec = b * bar_sec
            in_intro = intro_s > 0 and s + L < intro_s + int(bar_sec * SR) and s < intro_s
            in_outro = outro_s > 0 and s + L > n_samples - outro_s
            layer_gain = lambda name, base: base * (0.0 if (in_intro and name != "pad" and name != "texture") else (0.35 if (in_outro and name in ("drums", "hat", "arp")) else 1.0))  # noqa: E731
            block = np.zeros((L + 2 * ovl, 2), dtype=np.float64)
            lt_all = np.arange(L + 2 * ovl) / SR
            # --- pad (overlapping trapezoid windows for seamless chord changes)
            win = np.ones(L + 2 * ovl)
            ramp = np.linspace(0, 1, ovl)
            win[:ovl] = ramp
            win[-ovl:] = ramp[::-1]
            pad_l = np.zeros_like(lt_all)
            pad_r = np.zeros_like(lt_all)
            for j, semi in enumerate(chord):
                f = root * 2 ** (semi / 12) * (2 if j == 3 else 1)
                det = 1 + (0.0022 if j % 2 == 0 else -0.0022)
                vib = 1 + 0.0015 * np.sin(2 * np.pi * 0.18 * lt_all + j)
                pad_l += np.sin(2 * np.pi * f * vib * lt_all) * 0.22
                pad_r += np.sin(2 * np.pi * f * det * vib * lt_all + 0.4 * j) * 0.22
            pad = np.stack([pad_l, pad_r], axis=1) * win[:, None]
            pad = _lowpass(pad, 5200 if mood != "dark_tension" else 2400)
            block += pad * st["pad"] * layer_gain("pad", 1.0)
            # --- sub bass
            if st["bass"] > 0:
                bass = np.zeros_like(lt_all)
                bass_hits = [0.0, 2 * beat_sec] if mood in ("cinematic_ambient", "warm_inspirational", "lofi_study") else [i * beat_sec for i in range(4)] if st["drums"] >= 0.7 else [0.0, 1.5 * beat_sec, 2 * beat_sec]
                for hit in bass_hits:
                    start = int(hit * SR) + ovl
                    length = min(int(beat_sec * 0.95 * SR), L + 2 * ovl - start)
                    if length <= 0:
                        continue
                    tb = np.arange(length) / SR
                    fb = root * 2 ** (chord[0] / 12) * 0.5
                    note = np.sin(2 * np.pi * fb * tb) * np.exp(-tb * (2.2 if st["drums"] < 0.5 else 6.0)) * (1 - np.exp(-tb * 400)) * 0.5
                    bass[start : start + length] += note
                block += _pan(bass, 0.0) * st["bass"] * layer_gain("bass", 1.0)
            # --- arpeggio / pluck
            if st["arp"] > 0:
                arp = np.zeros((L + 2 * ovl, 2))
                notes_per_bar = div if div >= 8 else 4
                for k in range(notes_per_bar):
                    start = int(k * step_sec * SR) + ovl
                    if (b * notes_per_bar + k) % 7 == 6 and mood in ("cinematic_ambient", "lofi_study", "warm_inspirational"):
                        continue  # sparse rests
                    length = min(int(step_sec * 0.9 * SR), L + 2 * ovl - start)
                    if length <= 0:
                        continue
                    ta = np.arange(length) / SR
                    semi = chord[(k + b) % len(chord)] + (12 if k % 2 else 0)
                    f = root * 2 ** (semi / 12) * 2
                    pluck = (np.sin(2 * np.pi * f * ta) + 0.25 * np.sin(4 * np.pi * f * ta)) * np.exp(-ta * (9.0 if mood in ("electronic_pulse", "playful_tech") else 4.5))
                    panp = 0.35 + 0.3 * math.sin((b * notes_per_bar + k) * 0.9)
                    arp[start : start + length] += _pan(pluck * 0.2, panp)
                block += arp * st["arp"] * layer_gain("arp", 1.0)
            # --- lead motif (deterministic)
            if st["lead"] > 0:
                lead = np.zeros((L + 2 * ovl, 2))
                r = np.random.default_rng(motif_seed + b)
                scale = [0, 2 if not minor else 3, 4 if not minor else 5, 7, 9 if not minor else 8, 11 if not minor else 10, 12]
                for k in range(4):
                    if r.uniform() < 0.45:
                        continue
                    start = int(k * beat_sec * SR) + ovl
                    length = min(int(beat_sec * 1.8 * SR), L + 2 * ovl - start)
                    if length <= 0:
                        continue
                    tl = np.arange(length) / SR
                    f = root * 2 ** ((scale[int(r.integers(0, len(scale)))] + 12) / 12)
                    note = (np.sin(2 * np.pi * f * tl) + 0.3 * np.sin(2 * np.pi * 2 * f * tl)) * _env(tl, 0.02, 0.6) * 0.22
                    lead[start : start + length] += _pan(note, -0.2 + 0.4 * r.uniform())
                block += _lowpass(lead, 6000) * st["lead"] * layer_gain("lead", 1.0)
            # --- drums
            if st["drums"] > 0:
                drums = np.zeros((L + 2 * ovl, 2))
                kicks = range(4) if st["drums"] >= 0.7 else [0, 2]
                for i in kicks:
                    start = int(i * beat_sec * SR) + ovl
                    length = min(int(0.22 * SR), L + 2 * ovl - start)
                    if length <= 0:
                        continue
                    tk = np.arange(length) / SR
                    fs = 46 + 110 * np.exp(-tk * 26)
                    kick = np.sin(2 * np.pi * np.cumsum(fs) / SR) * np.exp(-tk * 15)
                    drums[start : start + length, 0] += kick
                    drums[start : start + length, 1] += kick
                for i in (1, 3):
                    start = int(i * beat_sec * SR) + ovl
                    length = min(int(0.16 * SR), L + 2 * ovl - start)
                    if length <= 0:
                        continue
                    tc = np.arange(length) / SR
                    clap = _bandpass(_noise(length, r), 900, 5200) * np.exp(-tc * 24) * 0.35
                    drums[start : start + length, 0] += clap
                    drums[start : start + length, 1] += np.roll(clap, 97) * 0.8
                block += drums * st["drums"] * layer_gain("drums", 1.0) * g
            if st["hat"] > 0:
                hat = np.zeros((L + 2 * ovl, 2))
                for k in range(8):
                    if k % 2 == 0 and st["hat"] < 0.45:
                        continue
                    start = int(k * beat_sec * 0.5 * SR) + ovl
                    length = min(int(0.05 * SR), L + 2 * ovl - start)
                    if length <= 0:
                        continue
                    th = np.arange(length) / SR
                    h = _highpass(_noise(length, r), 7000) * np.exp(-th * 90) * 0.16
                    hat[start : start + length, 0] += h * (1.0 if k % 2 else 0.7)
                    hat[start : start + length, 1] += h * (0.7 if k % 2 else 1.0)
                block += hat * st["hat"] * layer_gain("hat", 1.0) * g
            # --- texture (slow filtered noise bed / "air")
            if st["texture"] > 0:
                tex = _lowpass(_noise(L + 2 * ovl, r, (L + 2 * ovl, 2)), 1400) * 0.08
                swirl = 0.6 + 0.4 * np.sin(2 * np.pi * 0.05 * lt_all + b * 0.3)
                block += tex * swirl[:, None] * st["texture"] * layer_gain("texture", 1.0)
            # --- bar gain (pad/bass/arp/lead follow the scene energy; global level)
            block *= g * (0.95 if in_outro else 1.0)
            if in_intro:
                k = (s + L) / max(intro_s, 1)
                block *= 0.35 + 0.65 * min(1.0, k)
            # overlap-add: the block covers [s-ovl, s+L+ovl]; its head merges with the previous
            # block's unwritten tail, we emit [s-ovl, s+L-ovl] and keep the last 2*ovl as pending.
            merged = block
            n = min(len(pending), len(merged))
            merged[:n] += pending[:n]
            out = merged[ovl:L] if b == 0 else merged[:L]  # bar 0 has no negative-time region
            w.write(np.clip(out, -4, 4).astype(np.float32))
            written += len(out)
            pending = merged[L:].copy()
        while written < n_samples and len(pending):
            take = min(len(pending), n_samples - written)
            w.write(np.clip(pending[:take], -4, 4).astype(np.float32))
            pending = pending[take:]
            written += take
    info = sf.info(str(out_path))
    if info.frames != n_samples:
        data, _ = sf.read(str(out_path), always_2d=True)
        if len(data) < n_samples:
            data = np.pad(data, ((0, n_samples - len(data)), (0, 0)))
        sf.write(out_path, data[:n_samples].astype(np.float32), SR)
    _finish_level_and_fades(out_path, n_samples, bgm.volumeDb, bgm.fadeInSeconds, bgm.fadeOutSeconds, st["lowpass"])
    return {"enabled": True, "mood": mood, "bpm": bpm, "key": bgm.key, "samples": n_samples, "bars": n_bars, "source": "procedural"}


def _pan(mono: np.ndarray, pan: float) -> np.ndarray:
    pan = float(np.clip(pan, -1, 1))
    return np.stack([mono * math.sqrt(0.5 * (1 - pan)), mono * math.sqrt(0.5 * (1 + pan))], axis=1)


def _bandpass(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    return _highpass(_lowpass(x, hi), lo)


def _noise(n: int, rng: np.random.Generator, shape: tuple[int, ...] | None = None) -> np.ndarray:
    return rng.normal(0, 1, shape or (n,))


def _env(t: np.ndarray, attack: float, decay: float) -> np.ndarray:
    return (1 - np.exp(-t / max(attack, 1e-4))) * np.exp(-t / max(decay, 1e-4))


def _finish_level_and_fades(path: Path, n_samples: int, volume_db: float, fade_in: float, fade_out: float, lowpass_hz: float) -> None:
    """Peak-normalize, apply the mood lowpass (streamed, filter state carried across blocks), fades and
    the configured volume — in 10 s blocks so long-form stays memory-bounded."""
    peak = 0.0
    for blk in sf.blocks(str(path), blocksize=SR * 10, dtype="float64"):
        peak = max(peak, float(np.max(np.abs(blk))))
    gain = (0.5 / peak if peak > 1e-6 else 0.0) * (10 ** (volume_db / 20))
    fi = min(n_samples // 2, int(fade_in * SR))
    fo = min(n_samples // 2, int(fade_out * SR))
    zi = None
    sos = None
    if lowpass_hz < 10000:
        from scipy.signal import sosfilt_zi
        sos = butter(2, lowpass_hz / (SR * 0.5), btype="low", output="sos")
        zi = np.repeat(sosfilt_zi(sos)[:, :, None], 2, axis=2)  # (sections, 2 states, 2 channels)
    tmp = path.with_suffix(".lvl.wav")
    pos = 0
    with sf.SoundFile(str(tmp), "w", samplerate=SR, channels=2, subtype="FLOAT") as out:
        for blk in sf.blocks(str(path), blocksize=SR * 10, dtype="float64", always_2d=True):
            if sos is not None:
                from scipy.signal import sosfilt
                blk, zi = sosfilt(sos, blk, axis=0, zi=zi)
            idx = np.arange(pos, pos + len(blk))
            envp = np.ones(len(blk))
            if fi > 0:
                envp *= np.sin(np.clip(idx / fi, 0, 1) * np.pi / 2) ** 2
            if fo > 0:
                envp *= np.cos(np.clip((idx - (n_samples - fo)) / fo, 0, 1) * np.pi / 2) ** 2
            out.write((blk * envp[:, None] * gain).astype(np.float32))
            pos += len(blk)
    tmp.replace(path)
