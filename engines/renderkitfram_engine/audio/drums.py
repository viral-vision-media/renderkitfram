"""Percussion kit — every drum, cymbal and hand-percussion voice is synthesised (no samples):
membrane physics (pitch-dropping sines with noise), metallic inharmonic partials, filtered noise bursts.
One-shots are velocity-sensitive (brighter + louder with harder hits) and deterministic per (name, velocity, seed).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from . import dsp
from .dsp import FLOAT, SR

@dataclass(frozen=True)
class DrumDef:
    name: str
    family: str
    description: str
    default_pitch: float = 1.0  # 1.0 = as synthesised; drum tracks may tune ±2 semitones


DRUMS: dict[str, DrumDef] = {}
_SYNTH: dict[str, callable] = {}  # type: ignore[type-arg]


def _drum(name: str, family: str, description: str) -> None:
    def deco(fn):
        DRUMS[name] = DrumDef(name, family, description)
        _SYNTH[name] = fn
        return fn
    return deco


def _n(dur: float) -> int:
    return int(dur * SR)


def _sine_sweep(f0: float, f1: float, tau: float, n: int) -> np.ndarray:
    t = np.arange(n) / SR
    f = f1 + (f0 - f1) * np.exp(-t / tau)
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


def _t(n: int) -> np.ndarray:
    return np.arange(n) / SR


# ---------------------------------------------------------------- membranes
@_drum("kick", "kick", "Punchy kick: 160→45 Hz membrane sweep with click")
def kick(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.55)
    t = _t(n)
    body = _sine_sweep(165, 44, 0.045, n) * np.exp(-t / 0.24)
    click = dsp.highpass(rng.standard_normal(n), 2500.0) * np.exp(-t / 0.004) * (0.25 + 0.5 * vel)
    y = dsp.drive(body * (0.8 + 0.6 * vel), 1.6, 0.5) + click * 0.35
    return dsp.fade_edges(y.astype(FLOAT), 0.2, 6.0)


@_drum("kick_soft", "kick", "Soft round kick for lofi / acoustic kit")
def kick_soft(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.45)
    t = _t(n)
    body = _sine_sweep(130, 55, 0.05, n) * np.exp(-t / 0.2)
    return dsp.fade_edges(dsp.lowpass(body.astype(FLOAT), 1800.0), 0.5, 8.0) * (0.7 + 0.3 * vel)


@_drum("kick_808", "kick", "Long 808 sub kick with saturation")
def kick_808(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.4)
    t = _t(n)
    body = _sine_sweep(120, 41, 0.08, n) * np.exp(-t / 0.55)
    return dsp.fade_edges(dsp.drive(body, 1.8, 0.6).astype(FLOAT) * (0.7 + 0.5 * vel), 0.5, 20.0)


@_drum("timpani", "orchestral", "Concert timpani: low membrane with partials and soft mallet")
def timpani(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(2.2)
    t = _t(n)
    f = 82.0
    body = np.sin(2 * np.pi * f * t) * np.exp(-t / 1.3) + 0.4 * np.sin(2 * np.pi * f * 1.5 * t) * np.exp(-t / 0.6) + 0.25 * np.sin(2 * np.pi * f * 1.99 * t) * np.exp(-t / 0.35)
    skin = dsp.bandpass(rng.standard_normal(n), 200.0, 2500.0) * np.exp(-t / 0.02) * 0.3
    return dsp.fade_edges(dsp.drive(body + skin, 1.4, 0.5).astype(FLOAT), 0.5, 40.0)


@_drum("taiko", "orchestral", "Deep taiko drum thump with skin")
def taiko(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.0)
    t = _t(n)
    body = _sine_sweep(95, 62, 0.06, n) * np.exp(-t / 0.32)
    skin = dsp.bandpass(rng.standard_normal(n), 150.0, 1800.0) * np.exp(-t / 0.035) * 0.6
    return dsp.fade_edges(dsp.drive(body + skin, 1.8, 0.6).astype(FLOAT), 0.3, 15.0) * (0.6 + 0.5 * vel)


@_drum("tom_hi", "toms", "High tom")
def tom_hi(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _tom(220, 165, 0.32, vel, rng)


@_drum("tom_mid", "toms", "Mid tom")
def tom_mid(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _tom(150, 112, 0.4, vel, rng)


@_drum("tom_low", "toms", "Floor tom")
def tom_low(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _tom(105, 76, 0.5, vel, rng)


def _tom(f0: float, f1: float, decay: float, vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(decay * 2.2)
    t = _t(n)
    body = _sine_sweep(f0, f1, 0.04, n) * np.exp(-t / decay)
    stick = dsp.bandpass(rng.standard_normal(n), 800.0, 6000.0) * np.exp(-t / 0.005) * 0.4
    return dsp.fade_edges((body + stick * (0.5 + 0.5 * vel)).astype(FLOAT), 0.2, 8.0) * (0.65 + 0.4 * vel)


@_drum("conga_hi", "hand", "High conga with open tone")
def conga_hi(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(235, 190, 0.22, vel, rng)


@_drum("conga_mid", "hand", "Mid conga")
def conga_mid(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(175, 145, 0.26, vel, rng)


@_drum("conga_low", "hand", "Low conga / tumba")
def conga_low(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(125, 105, 0.3, vel, rng)


@_drum("bongo_hi", "hand", "High bongo slap")
def bongo_hi(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(420, 360, 0.12, vel, rng)


@_drum("bongo_low", "hand", "Low bongo")
def bongo_low(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(240, 210, 0.16, vel, rng)


def _hand(f0: float, f1: float, decay: float, vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(decay * 3)
    t = _t(n)
    body = _sine_sweep(f0, f1, 0.03, n) * np.exp(-t / decay)
    slap = dsp.bandpass(rng.standard_normal(n), 900.0, 7000.0) * np.exp(-t / 0.006) * (0.2 + 0.5 * vel)
    return dsp.fade_edges((body + slap).astype(FLOAT), 0.3, 8.0) * (0.6 + 0.4 * vel)


@_drum("djembe", "hand", "Djembe: slap + bass tone")
def djembe(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.4)
    t = _t(n)
    body = _sine_sweep(140, 95, 0.04, n) * np.exp(-t / 0.18)
    slap = dsp.bandpass(rng.standard_normal(n), 1800.0, 9000.0) * np.exp(-t / 0.03) * (0.3 + 0.4 * vel)
    return dsp.fade_edges((body + slap).astype(FLOAT), 0.2, 8.0)


@_drum("tabla", "hand", "Tabla: ringing high membrane")
def tabla(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.5)
    t = _t(n)
    f = 110.0 + 60.0 * vel
    body = np.sin(2 * np.pi * f * t) * np.exp(-t / 0.25) + 0.5 * np.sin(2 * np.pi * f * 2.38 * t) * np.exp(-t / 0.15)
    return dsp.fade_edges((body + dsp.highpass(rng.standard_normal(n), 3000.0) * np.exp(-t / 0.01) * 0.2).astype(FLOAT), 0.2, 10.0)


# ---------------------------------------------------------------- snares / claps
@_drum("snare", "snare", "Snare: tonal body + wire noise")
def snare(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.4)
    t = _t(n)
    tone = (np.sin(2 * np.pi * 185 * t) * 0.6 + np.sin(2 * np.pi * 330 * t) * 0.4) * np.exp(-t / 0.09)
    wires = dsp.bandpass(rng.standard_normal(n), 1200.0, 9500.0) * np.exp(-t / 0.16) * (0.5 + 0.6 * vel)
    return dsp.fade_edges(dsp.drive(tone + wires, 1.3, 0.4).astype(FLOAT), 0.1, 8.0) * (0.6 + 0.5 * vel)


@_drum("snare_soft", "snare", "Brush / ghost snare")
def snare_soft(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.25)
    t = _t(n)
    wires = dsp.bandpass(rng.standard_normal(n), 900.0, 6000.0) * np.exp(-t / 0.1)
    return dsp.fade_edges(wires.astype(FLOAT), 0.5, 10.0) * (0.4 + 0.4 * vel)


@_drum("rimshot", "snare", "Rim click")
def rimshot(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.06)
    t = _t(n)
    y = dsp.bandpass(rng.standard_normal(n), 1500.0, 7000.0) * np.exp(-t / 0.012)
    y += np.sin(2 * np.pi * 1700 * t) * np.exp(-t / 0.01) * 0.5
    return dsp.fade_edges(y.astype(FLOAT), 0.1, 3.0) * (0.5 + 0.5 * vel)


@_drum("clap", "snare", "Hand clap: three bursts plus tail")
def clap(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.3)
    t = _t(n)
    env = np.zeros(n)
    for k, off in enumerate((0.0, 0.011, 0.022)):
        i = int(off * SR)
        env[i:] += np.exp(-(t[: n - i]) / 0.006) * (0.6 + 0.2 * k)
    tail = np.exp(-(t - 0.03).clip(0) / 0.08) * (t > 0.03)
    y = dsp.bandpass(rng.standard_normal(n), 700.0, 5200.0) * (env + tail * 0.9)
    return dsp.fade_edges(y.astype(FLOAT), 0.3, 8.0) * (0.5 + 0.5 * vel)


@_drum("snap", "hand", "Finger snap")
def snap(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.05)
    t = _t(n)
    y = dsp.bandpass(rng.standard_normal(n), 1800.0, 5500.0) * np.exp(-t / 0.01) + np.sin(2 * np.pi * 2100 * t) * np.exp(-t / 0.008) * 0.5
    return dsp.fade_edges(y.astype(FLOAT), 0.1, 3.0) * (0.5 + 0.5 * vel)


@_drum("stomp", "hand", "Foot stomp thud")
def stomp(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.2)
    t = _t(n)
    y = dsp.lowpass(rng.standard_normal(n), 900.0) * np.exp(-t / 0.06) * 0.8 + _sine_sweep(90, 60, 0.03, n) * np.exp(-t / 0.09)
    return dsp.fade_edges(dsp.drive(y, 1.5, 0.5).astype(FLOAT), 0.3, 8.0) * (0.5 + 0.5 * vel)


# ---------------------------------------------------------------- metals
def _metal(freqs: list[float], decay: float, bright: float, rng: np.random.Generator, noise: float = 0.3) -> np.ndarray:
    n = _n(decay * 2.5)
    t = _t(n)
    out = np.zeros(n)
    for i, f in enumerate(freqs):
        out += np.sin(2 * np.pi * f * t + rng.uniform(0, 6)) * np.exp(-t / (decay * (0.6 + 0.4 * (1 - i / len(freqs))))) / (i + 1) ** 0.5
    out = dsp.highpass(out.astype(FLOAT), bright)
    out += dsp.highpass(rng.standard_normal(n).astype(FLOAT), bright) * np.exp(-t / (decay * 0.5)) * noise
    return out


_SQ = lambda freqs, n: sum(dsp.osc_square(f, n).astype(np.float64) for f in freqs) / len(freqs)  # noqa: E731


@_drum("hat_closed", "metal", "Closed hi-hat (metallic partials + noise)")
def hat_closed(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.12)
    t = _t(n)
    y = dsp.fit_length(_metal([263.0 * k for k in (2, 3, 4.16, 5.43, 6.79, 8.21)], 0.045, 6500.0, rng, 0.6), n) * 0.6
    y += dsp.highpass(rng.standard_normal(n), 7000.0) * np.exp(-t / 0.03) * 0.5
    return dsp.fade_edges(y.astype(FLOAT), 0.1, 8.0) * (0.35 + 0.5 * vel)


@_drum("hat_pedal", "metal", "Pedal hi-hat")
def hat_pedal(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.22)
    t = _t(n)
    y = dsp.highpass(rng.standard_normal(n), 6500.0) * np.exp(-t / 0.07) + dsp.fit_length(_metal([263.0 * k for k in (2, 3, 4.16, 5.43, 6.79)], 0.07, 6000.0, rng, 0.3), n) * 0.5
    return dsp.fade_edges(y.astype(FLOAT), 0.1, 10.0) * (0.3 + 0.45 * vel)


@_drum("hat_open", "metal", "Open hi-hat")
def hat_open(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.5)
    t = _t(n)
    y = _metal([263.0 * k for k in (2, 3, 4.16, 5.43, 6.79, 8.21, 9.9)], 0.28, 6000.0, rng, 0.5)
    return dsp.fade_edges(dsp.fit_length(y, n).astype(FLOAT), 0.1, 20.0) * (0.3 + 0.5 * vel)


@_drum("ride", "metal", "Ride cymbal with ping")
def ride(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.6)
    t = _t(n)
    ping = np.sin(2 * np.pi * 1050 * t) * np.exp(-t / 0.5) * 0.35
    y = _metal([156.0 * k for k in (1.6, 2.3, 3.1, 4.5, 5.9, 7.4, 9.2)], 0.7, 4000.0, rng, 0.5)
    return dsp.fade_edges(dsp.fit_length(y, n)[:n].astype(FLOAT) + ping, 0.2, 60.0) * (0.3 + 0.45 * vel)


@_drum("crash", "metal", "Crash cymbal")
def crash(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(2.6)
    t = _t(n)
    y = _metal([110.0 * k for k in (1.7, 2.4, 3.3, 4.6, 6.1, 7.9, 10.3, 12.9)], 1.1, 3000.0, rng, 1.0)
    burst = dsp.highpass(rng.standard_normal(n), 4000.0) * np.exp(-t / 0.12) * 0.6
    return dsp.fade_edges(dsp.fit_length(y, n)[:n].astype(FLOAT) + burst.astype(FLOAT), 0.2, 80.0) * (0.3 + 0.5 * vel)


@_drum("crash_swell", "metal", "Reverse-style cymbal swell (crescendo then stop)")
def crash_swell(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.2)
    t = _t(n)
    env = (t / 1.2) ** 2.2
    y = dsp.highpass(rng.standard_normal(n), 3500.0) * env + dsp.fit_length(_metal([110.0 * k for k in (1.7, 2.4, 3.3, 4.6, 6.1, 7.9)], 0.4, 3000.0, rng, 0.6), n) * env
    return dsp.fade_edges(dsp.fit_length(y, n).astype(FLOAT), 5.0, 4.0) * (0.4 + 0.5 * vel)


@_drum("splash", "metal", "Small splash cymbal")
def splash(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.5)
    t = _t(n)
    y = _metal([220.0 * k for k in (1.7, 2.6, 3.9, 5.3, 7.1)], 0.18, 5000.0, rng, 0.8)
    return dsp.fade_edges(dsp.fit_length(y, n)[:n].astype(FLOAT), 0.1, 20.0) * (0.3 + 0.5 * vel)


@_drum("china", "metal", "China cymbal (trashy)")
def china(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.2)
    t = _t(n)
    y = dsp.bandpass(rng.standard_normal(n), 1500.0, 9000.0) * np.exp(-t / 0.35) + dsp.fit_length(_metal([95.0 * k for k in (1.3, 2.1, 3.7, 5.2, 6.9)], 0.4, 1500.0, rng, 0.9), n) * 0.6
    return dsp.fade_edges(y.astype(FLOAT), 0.1, 40.0) * (0.3 + 0.5 * vel)


@_drum("cowbell", "metal", "Cowbell")
def cowbell(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.4)
    t = _t(n)
    y = dsp.bandpass(_SQ([540.0, 800.0, 1.0], n), 500.0, 6000.0) * np.exp(-t / 0.14)
    return dsp.fade_edges(dsp.fit_length(y, n).astype(FLOAT), 0.2, 15.0) * (0.4 + 0.5 * vel)


@_drum("woodblock", "wood", "Wood block")
def woodblock(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.09)
    t = _t(n)
    y = dsp.bandpass(rng.standard_normal(n), 600.0, 3500.0) * np.exp(-t / 0.018) + np.sin(2 * np.pi * 980 * t) * np.exp(-t / 0.02) * 0.6
    return dsp.fade_edges(y.astype(FLOAT), 0.1, 3.0) * (0.5 + 0.5 * vel)


@_drum("guiro", "wood", "Güiro scrape")
def guiro(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.18)
    t = _t(n)
    grain = 0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 70 * t))
    y = dsp.bandpass(rng.standard_normal(n), 1200.0, 6000.0) * grain * np.exp(-t / 0.12)
    return dsp.fade_edges(y.astype(FLOAT), 0.5, 10.0) * (0.4 + 0.5 * vel)


# ---------------------------------------------------------------- shakers
@_drum("shaker", "shaker", "Shaker (asymmetric noise envelope)")
def shaker(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.1)
    t = _t(n)
    env = np.minimum(t / 0.012, 1.0) * np.exp(-(t - 0.012).clip(0) / 0.025)
    y = dsp.bandpass(rng.standard_normal(n), 3800.0, 11000.0) * env
    return dsp.fade_edges(y.astype(FLOAT), 0.5, 10.0) * (0.35 + 0.5 * vel)


@_drum("tambourine", "shaker", "Tambourine with jingles")
def tambourine(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.22)
    t = _t(n)
    jingle = _metal([523.0 * k for k in (1.0, 1.34, 1.71, 2.07, 2.4)], 0.09, 4500.0, rng, 1.0)
    y = dsp.fit_length(jingle, n) * 0.6 + dsp.highpass(rng.standard_normal(n), 5500.0) * np.exp(-t / 0.05) * 0.5
    return dsp.fade_edges(y.astype(FLOAT), 0.3, 15.0) * (0.35 + 0.5 * vel)


@_drum("cabasa", "shaker", "Cabasa rattle")
def cabasa(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.12)
    t = _t(n)
    grain = 0.6 + 0.4 * np.sin(2 * np.pi * 95 * t)
    y = dsp.bandpass(rng.standard_normal(n), 2500.0, 8000.0) * grain * np.exp(-t / 0.06)
    return dsp.fade_edges(y.astype(FLOAT), 0.5, 10.0) * (0.35 + 0.5 * vel)


@_drum("triangle", "metal", "Triangle")
def triangle(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.4)
    t = _t(n)
    y = _metal([1480.0 * k for k in (1.0, 1.51, 2.26, 3.1, 4.2)], 0.9, 3000.0, rng, 0.15)
    return dsp.fade_edges(dsp.fit_length(y, n)[:n].astype(FLOAT), 0.1, 60.0) * (0.35 + 0.45 * vel)


# ---------------------------------------------------------------- registry helpers
def list_drums() -> list[dict]:
    return [{"name": d.name, "family": d.family, "description": d.description} for d in DRUMS.values()]


_CACHE: dict[tuple, np.ndarray] = {}


def stable_seed(key: object) -> int:
    """Deterministic 32-bit seed for a cache key. Python's hash() of tuples/strings/floats is salted per process
    (PYTHONHASHSEED), so seeding a Generator with it made two renders of the same manifest sound different."""
    import hashlib

    return int.from_bytes(hashlib.blake2b(repr(key).encode("utf-8"), digest_size=4).digest(), "little")



def hit(name: str, velocity: float = 0.8, seed: int = 1, tune_semitones: float = 0.0, *, cache: bool = True) -> np.ndarray:
    """Synthesise a drum hit (mono float32); `tune_semitones` pitch-shifts the one-shot (resample)."""
    if name not in DRUMS:
        raise KeyError(f"Unknown drum '{name}'. Known: {', '.join(sorted(DRUMS))}")
    vq = round(min(max(velocity, 0.05), 1.0) * 20) / 20  # 20 velocity levels: musical, and cache-friendly
    tq = round(tune_semitones, 1)
    key = (name, vq, tq)
    if cache and key in _CACHE:
        return _CACHE[key]
    rng = np.random.default_rng(stable_seed(key) ^ seed)
    # consistent kit level at full velocity (−6 dBFS peak); velocity now shapes the level too (−7 dB at v=0.3)
    y = dsp.normalize_peak(_SYNTH[name](vq, rng), -6.0) * np.float32(0.3 + 0.7 * vq)
    if abs(tq) > 0.05:
        y = dsp.resample_ratio(y, 2 ** (tq / 12))
    if cache and len(_CACHE) < 4096:
        _CACHE[key] = y
    return y
