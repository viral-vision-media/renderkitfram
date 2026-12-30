"""Procedural SFX library — every cue is synthesized from oscillators and filtered noise at 48 kHz
(stereo float32), deterministic for a given seed. No sampled audio, no licensing concerns.

Each generator returns a (n, 2) float64 array (n = duration * SR) and may receive `kind`-specific
`pan` (-1..1) to place the sound in the stereo field."""
from __future__ import annotations

from typing import Callable

import numpy as np
from scipy.signal import butter, sosfilt

from .. import SAMPLE_RATE as SR

SFX_KINDS: tuple[str, ...] = (
    "impact", "cinematic_hit", "sub_drop", "whoosh", "swipe", "riser", "transition_sweep",
    "reveal_chime", "success_chime", "sparkle", "ui_click", "pop", "typewriter_key",
    "ambient_pad", "heartbeat", "glitch", "riser_reverse", "boom_soft",
)

_ALIASES = {"chime": "reveal_chime", "click": "ui_click", "hit": "impact", "drop": "sub_drop", "sweep": "whoosh"}


def resolve_kind(kind: str) -> str:
    k = (kind or "whoosh").strip().lower()
    k = _ALIASES.get(k, k)
    return k if k in SFX_KINDS else "whoosh"


def _lowpass(x: np.ndarray, cutoff: float, order: int = 3) -> np.ndarray:
    sos = butter(order, min(cutoff, SR * 0.45) / (SR * 0.5), btype="low", output="sos")
    return sosfilt(sos, x, axis=0)


def _highpass(x: np.ndarray, cutoff: float, order: int = 2) -> np.ndarray:
    sos = butter(order, max(20.0, cutoff) / (SR * 0.5), btype="high", output="sos")
    return sosfilt(sos, x, axis=0)


def _bandpass(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    return _highpass(_lowpass(x, hi), lo)


def _env(t: np.ndarray, attack: float, decay: float) -> np.ndarray:
    a = 1.0 - np.exp(-t / max(attack, 1e-4))
    return a * np.exp(-t / max(decay, 1e-4))


def _sweep_phase(freq_curve: np.ndarray) -> np.ndarray:
    return 2 * np.pi * np.cumsum(freq_curve) / SR


def _pan2(mono: np.ndarray, pan) -> np.ndarray:
    pan = np.clip(np.asarray(pan, dtype=np.float64), -1, 1)  # scalar or per-sample pan curve
    return np.stack([mono * np.sqrt(0.5 * (1 - pan)), mono * np.sqrt(0.5 * (1 + pan))], axis=1)


def _noise(n: int, rng: np.random.Generator, shape: tuple[int, ...] | None = None) -> np.ndarray:
    return rng.normal(0, 1, shape or (n,))


# ----------------------------------------------------------------- generators

def impact(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    f = 36 + 190 * np.exp(-t * 13)
    body = np.sin(_sweep_phase(f)) * np.exp(-t * 4.6)
    crack = _lowpass(_noise(n, rng), 1800) * np.exp(-t * 24) * 0.5
    tail = _lowpass(_noise(n, rng), 500) * np.exp(-t * 2.2) * 0.18
    mono = body * 0.95 + crack + tail
    return _pan2(mono * 0.9, 0.0)


def cinematic_hit(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    f = 28 + 120 * np.exp(-t * 3.2)
    sub = np.sin(_sweep_phase(f)) * np.exp(-t * 1.9)
    metal = sum(np.sin(2 * np.pi * fr * t + p) * np.exp(-t * (5 + i)) * 0.12 for i, (fr, p) in enumerate([(412, 0), (733, 1.1), (988, 2.2), (1512, 0.6)]))
    air = _bandpass(_noise(n, rng), 300, 6000) * _env(t, 0.004, 0.55) * 0.32
    return _pan2((sub * 0.95 + metal + air) * 0.9, 0.0)


def sub_drop(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    f = 30 + 130 * np.exp(-t * 4.0)
    mono = np.sin(_sweep_phase(f)) * np.exp(-t * 2.4) * (1 - np.exp(-t * 300))
    return _pan2(mono * 0.9, 0.0)


def whoosh(n: int, t: np.ndarray, rng, pan: float = 0.0, **_) -> np.ndarray:
    dur = n / SR
    x = t / max(dur, 1e-4)
    env = np.sin(np.clip(x, 0, 1) * np.pi) ** 1.7
    sweep = _bandpass(_noise(n, rng), 250, 3000) * env
    # rising resonance
    f = 400 + 1800 * x
    tone = np.sin(2 * np.pi * np.cumsum(f) / SR) * env * 0.12
    mono = sweep * 1.3 + tone
    return _pan2(mono * 0.55, pan)


def swipe(n: int, t: np.ndarray, rng, pan: float = 0.0, **_) -> np.ndarray:
    dur = n / SR
    x = t / dur
    env = np.exp(-((x - 0.45) ** 2) / 0.02)
    f = 2600 - 2000 * x
    mono = _bandpass(_noise(n, rng), 900, 7000) * env + np.sin(2 * np.pi * np.cumsum(f) / SR) * env * 0.2
    return _pan2(mono * 0.6, pan)


def riser(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    dur = n / SR
    x = t / dur
    f = 90 * (12.0 ** x)
    env = x ** 1.9 * np.exp(-np.maximum(0, t - dur * 0.95) * 40)
    tone = np.sin(_sweep_phase(f)) * 0.4
    noise = _highpass(_noise(n, rng), 1500) * 0.18 * x
    return _pan2((tone + noise) * env * 0.75, 0.0)


def riser_reverse(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    """Riser that falls instead of rising (for descending transitions)."""
    out = riser(n, t[::-1], rng)
    return out[::-1]


def transition_sweep(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    dur = n / SR
    x = t / dur
    f = 220 + 660 * np.sin(np.pi * x) ** 2
    env = np.sin(np.pi * np.clip(x, 0, 1)) ** 1.2
    mono = np.sin(2 * np.pi * np.cumsum(f) / SR) * 0.5 + _bandpass(_noise(n, rng), 600, 5000) * 0.3
    return _pan2(mono * env * 0.55, np.sin(np.pi * x) * 0.5)


def _chime(n: int, t: np.ndarray, freqs: list[float], step: float, decay: float, gain: float) -> np.ndarray:
    left = np.zeros(n)
    right = np.zeros(n)
    for i, fq in enumerate(freqs):
        delay = int(i * step * SR)
        if delay >= n:
            break
        lt = t[: n - delay]
        note = (np.sin(2 * np.pi * fq * lt) + 0.3 * np.sin(4 * np.pi * fq * lt) * np.exp(-lt * 9)) * np.exp(-lt * decay) * (1 - np.exp(-lt * 220))
        gl, gr = (0.9, 0.6) if i % 2 == 0 else (0.6, 0.9)
        left[delay:] += note * gl
        right[delay:] += note * gr
    return np.stack([left, right], axis=1) * gain


def reveal_chime(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    return _chime(n, t, [523.25, 659.25, 783.99, 1046.5], 0.045, 6.0, 0.32)


def success_chime(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    return _chime(n, t, [392.0, 523.25, 659.25, 783.99, 1046.5], 0.07, 4.5, 0.3)


def sparkle(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    base = _chime(n, t, [880.0, 1174.66, 1567.98, 2093.0, 2637.0], 0.03, 8.0, 0.25)
    sparkle_hits = np.zeros((n, 2))
    for k in range(10):
        pos = int(rng.uniform(0.05, 0.8) * n)
        fq = rng.uniform(2000, 5200)
        length = min(n - pos, int(0.08 * SR))
        if length <= 0:
            continue
        tt = np.arange(length) / SR
        ping = np.sin(2 * np.pi * fq * tt) * np.exp(-tt * 60) * 0.12
        sparkle_hits[pos : pos + length, k % 2] += ping
    return base + sparkle_hits


def ui_click(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    f = 1500 + 2500 * np.exp(-t * 200)
    click = np.sin(_sweep_phase(f)) * np.exp(-t * 90) * 0.6
    tick = _highpass(_noise(n, rng), 4000) * np.exp(-t * 160) * 0.35
    return _pan2((click + tick) * 0.8, 0.15)


def pop(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    f = 420 + 680 * np.exp(-t * 60)
    mono = np.sin(_sweep_phase(f)) * np.exp(-t * 42) * 0.8
    return _pan2(mono, -0.1)


def typewriter_key(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    thock = _bandpass(_noise(n, rng), 900, 4200) * np.exp(-t * 140) * 0.9
    body = np.sin(2 * np.pi * 180 * t) * np.exp(-t * 60) * 0.35
    return _pan2((thock + body) * 0.8, 0.0)


def ambient_pad(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    dur = n / SR
    x = t / dur
    env = np.sin(np.pi * np.clip(x, 0, 1)) ** 0.8
    tones = sum(np.sin(2 * np.pi * fq * t + ph) * 0.18 for fq, ph in [(110, 0), (164.8, 1.2), (220.5, 2.3), (331, 0.7)])
    air = _lowpass(_noise(n, rng), 900) * 0.5
    return np.stack([(tones * 0.8 + air) * env * 0.5, (tones * 0.8 + np.roll(air, 311)) * env * 0.5], axis=1)


def heartbeat(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    out = np.zeros(n)
    for start in (0.0, 0.28):
        s = int(start * SR)
        length = min(n - s, int(0.18 * SR))
        if length <= 0:
            continue
        tt = np.arange(length) / SR
        f = 55 + 35 * np.exp(-tt * 18)
        out[s : s + length] += np.sin(_sweep_phase(f)) * np.exp(-tt * 16)
    return _pan2(out * 0.9, 0.0)


def glitch(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    out = np.zeros((n, 2))
    block = int(0.012 * SR)
    for s in range(0, n, block):
        length = min(block, n - s)
        if rng.uniform() < 0.55:
            fq = rng.uniform(300, 2400)
            tt = np.arange(length) / SR
            out[s : s + length, 0] += np.sign(np.sin(2 * np.pi * fq * tt)) * rng.uniform(0.1, 0.4)
            out[s : s + length, 1] += np.sign(np.sin(2 * np.pi * fq * 1.5 * tt)) * rng.uniform(0.1, 0.4)
    env = np.exp(-t * (3.5 / max(n / SR, 0.05)))
    return out * env[:, None]


def boom_soft(n: int, t: np.ndarray, rng, **_) -> np.ndarray:
    f = 48 + 40 * np.exp(-t * 6)
    mono = np.sin(_sweep_phase(f)) * np.exp(-t * 3.5) * (1 - np.exp(-t * 200))
    return _pan2(mono * 0.8, 0.0)


GENERATORS: dict[str, Callable[..., np.ndarray]] = {
    "impact": impact, "cinematic_hit": cinematic_hit, "sub_drop": sub_drop, "whoosh": whoosh, "swipe": swipe,
    "riser": riser, "transition_sweep": transition_sweep, "reveal_chime": reveal_chime, "success_chime": success_chime,
    "sparkle": sparkle, "ui_click": ui_click, "pop": pop, "typewriter_key": typewriter_key, "ambient_pad": ambient_pad,
    "heartbeat": heartbeat, "glitch": glitch, "riser_reverse": riser_reverse, "boom_soft": boom_soft,
}

DEFAULT_DURATIONS: dict[str, float] = {
    "impact": 0.8, "cinematic_hit": 1.6, "sub_drop": 0.9, "whoosh": 0.5, "swipe": 0.35, "riser": 1.0,
    "transition_sweep": 0.6, "reveal_chime": 0.9, "success_chime": 1.1, "sparkle": 0.9, "ui_click": 0.12, "pop": 0.18,
    "typewriter_key": 0.09, "ambient_pad": 3.0, "heartbeat": 0.7, "glitch": 0.5, "riser_reverse": 1.0, "boom_soft": 1.0,
}


def synthesize_sfx(kind: str, duration_s: float, seed: int = 1, pan: float = 0.0) -> np.ndarray:
    """Synthesize one SFX clip as a float64 (n, 2) array. Always returns exactly n = round(duration*SR) samples."""
    k = resolve_kind(kind)
    duration_s = max(0.02, float(duration_s))
    n = int(round(duration_s * SR))
    t = np.arange(n, dtype=np.float64) / SR
    rng = np.random.default_rng(seed)
    clip = GENERATORS[k](n, t, rng, pan=pan)
    clip = np.nan_to_num(clip, nan=0.0, posinf=0.0, neginf=0.0)
    peak = float(np.max(np.abs(clip))) if clip.size else 0.0
    if peak > 0.98:
        clip = clip / peak * 0.98
    # 3 ms declick fade
    f = min(n // 2, int(0.003 * SR))
    if f > 0:
        ramp = np.linspace(0, 1, f)
        clip[:f] *= ramp[:, None]
        clip[-f:] *= ramp[::-1][:, None]
    return clip
