"""Percussion kit — every drum, cymbal and hand-percussion voice is synthesised (no samples):
membrane physics (pitch-dropping sines with noise), metallic inharmonic partials, filtered noise bursts.
One-shots are velocity-sensitive (brighter + louder + slightly longer with harder hits) and deterministic
per (name, velocity, seed).

v3.5 levelling: every voice is balanced by **loudness** (RMS) to a musical target — a kick and a hi-hat no
longer share a peak level (a noise burst at the peak of a sine burst is ~10 dB too loud) — so the kit
reads like a real kit: kick strongest, snare next, cymbals and shakers as a bed.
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


def _drum(name: str, family: str, description: str, level_db: float = -20.0) -> None:
    def deco(fn):
        DRUMS[name] = DrumDef(name, family, description)
        fn.level_db = level_db  # type: ignore[attr-defined]
        _SYNTH[name] = fn
        return fn
    return deco


def _n(dur: float) -> int:
    return int(dur * SR)


def _t(n: int) -> np.ndarray:
    return np.arange(n) / SR


def _sine_sweep(f0: float, f1: float, tau: float, n: int) -> np.ndarray:
    """Sine whose pitch glides from f0 to f1 with time constant `tau` (a membrane settling)."""
    t = np.arange(n) / SR
    f = f1 + (f0 - f1) * np.exp(-t / tau)
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


def _noise(n: int, rng: np.random.Generator) -> np.ndarray:
    return rng.standard_normal(n)


def _bp(x: np.ndarray, lo: float, hi: float, order: int = 2) -> np.ndarray:
    return dsp.bandpass(x.astype(FLOAT), lo, hi, order).astype(np.float64)


def _hp(x: np.ndarray, f: float, order: int = 2) -> np.ndarray:
    return dsp.highpass(x.astype(FLOAT), f, order).astype(np.float64)


def _lp(x: np.ndarray, f: float, order: int = 2) -> np.ndarray:
    return dsp.lowpass(x.astype(FLOAT), f, order).astype(np.float64)


def _finish(y: np.ndarray, vel: float, ms_in: float = 0.2, ms_out: float = 8.0) -> np.ndarray:
    y = dsp.tape_sat(y.astype(FLOAT), 1.0 + 0.8 * vel, 0.35)
    return dsp.fade_edges(y, ms_in, ms_out)


# ---------------------------------------------------------------- membranes
def _kick(f_start: float, f_end: float, pitch_tau: float, decay: float, click: float, knock: float, drive: float, vel: float, rng: np.random.Generator, length: float, sub: float = 0.0) -> np.ndarray:
    """Membrane kick: settling sine body (+ optional sub layer), a beater 'knock' (1.5–4 kHz) and a click
    (3–9 kHz); harder hits click more and the body distorts a little more."""
    n = _n(length)
    t = _t(n)
    f = f_end + (f_start - f_end) * np.exp(-t / pitch_tau)
    ph = 2 * np.pi * np.cumsum(f) / SR
    body = np.sin(ph) * np.exp(-t / decay)
    body += 0.22 * np.sin(2 * ph) * np.exp(-t / (decay * 0.6))  # 2nd harmonic: audible on small speakers
    if sub:
        body += sub * np.sin(2 * np.pi * (f_end * 0.72) * t) * np.exp(-t / (decay * 1.6))
    knock = _bp(_noise(n, rng), 1500.0, 4200.0) * np.exp(-t / 0.007) * knock * (0.5 + 0.7 * vel)
    click = _hp(_noise(n, rng), 3200.0) * np.exp(-t / 0.0025) * click * (0.4 + 0.9 * vel)
    y = dsp.tape_sat(body * (0.75 + 0.45 * vel), drive, 0.6) + knock + click
    return _finish(y, vel, 0.1, 10.0)


@_drum("kick", "kick", "Punchy kick: 165→46 Hz membrane with beater knock, click and a sub layer", -13.0)
def kick(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _kick(165, 46, 0.042, 0.26, 0.3, 0.32, 1.6, vel, rng, 0.6, sub=0.22)


@_drum("kick_punch", "kick", "909-style kick: brighter beater, tighter body, more click", -13.0)
def kick_punch(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _kick(210, 52, 0.03, 0.2, 0.5, 0.55, 2.2, vel, rng, 0.5, sub=0.25)


@_drum("kick_trap", "kick", "Trap kick: short, very punchy, strong low end", -13.0)
def kick_trap(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _kick(190, 43, 0.022, 0.3, 0.35, 0.4, 2.0, vel, rng, 0.6, sub=0.5)


@_drum("kick_soft", "kick", "Soft round kick for lofi / acoustic kit", -15.0)
def kick_soft(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.45)
    t = _t(n)
    body = _sine_sweep(130, 55, 0.05, n) * np.exp(-t / 0.2)
    felt = _bp(_noise(n, rng), 300.0, 1800.0) * np.exp(-t / 0.01) * 0.18
    return _finish(_lp(body + felt, 2200.0) * (0.7 + 0.3 * vel), vel, 0.5, 8.0)


@_drum("kick_808", "kick", "Long 808 sub kick with saturation (tune it with the bass line)", -13.0)
def kick_808(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.6)
    t = _t(n)
    body = _sine_sweep(140, 41, 0.06, n) * np.exp(-t / 0.6)
    click = _hp(_noise(n, rng), 2500.0) * np.exp(-t / 0.003) * (0.15 + 0.5 * vel)
    return _finish(dsp.tape_sat(body * (0.6 + 0.5 * vel), 2.2, 0.7) + click, vel, 0.5, 40.0)


@_drum("sub_boom", "kick", "Cinematic sub boom: a long 38 Hz swell with a soft impact", -14.0)
def sub_boom(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(2.4)
    t = _t(n)
    env = (1 - np.exp(-t / 0.02)) * np.exp(-t / 0.9)
    body = _sine_sweep(70, 38, 0.12, n) * env
    hit = _lp(_noise(n, rng), 400.0) * np.exp(-t / 0.05) * 0.4
    return _finish(dsp.tape_sat(body * (0.7 + 0.4 * vel), 1.6, 0.6) + hit, vel, 0.5, 80.0)


@_drum("impact_drum", "kick", "Hybrid trailer impact: taiko skin + metal ring + sub drop", -14.0)
def impact_drum(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(2.0)
    t = _t(n)
    sub = _sine_sweep(110, 42, 0.08, n) * np.exp(-t / 0.55)
    skin = _bp(_noise(n, rng), 150.0, 2200.0) * np.exp(-t / 0.06) * 0.7
    ring = np.sin(2 * np.pi * 310 * t) * np.exp(-t / 0.35) * 0.25 + np.sin(2 * np.pi * 523 * t) * np.exp(-t / 0.22) * 0.15
    return _finish(dsp.tape_sat(sub + skin + ring, 1.8, 0.6), vel, 0.3, 60.0)


@_drum("timpani", "orchestral", "Concert timpani: bowl partials with a soft mallet and skin", -16.0)
def timpani(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(2.4)
    t = _t(n)
    f = 82.0
    body = sum(a * np.sin(2 * np.pi * f * m * t) * np.exp(-t / d) for m, a, d in ((1.0, 1.0, 1.4), (1.5, 0.4, 0.7), (1.99, 0.25, 0.4), (2.44, 0.14, 0.25), (2.89, 0.08, 0.18)))
    body *= 1 - np.exp(-t / (0.006 + 0.01 * (1 - vel)))  # mallet softness
    skin = _bp(_noise(n, rng), 200.0, 2500.0) * np.exp(-t / 0.02) * 0.3
    return _finish(dsp.tape_sat(body + skin, 1.4, 0.5), vel, 0.5, 60.0)


@_drum("taiko", "orchestral", "Deep taiko drum thump with skin slap", -16.0)
def taiko(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.2)
    t = _t(n)
    body = _sine_sweep(95, 62, 0.06, n) * np.exp(-t / 0.34)
    skin = _bp(_noise(n, rng), 150.0, 1800.0) * np.exp(-t / 0.035) * 0.6
    slap = _bp(_noise(n, rng), 2000.0, 7000.0) * np.exp(-t / 0.008) * (0.2 + 0.3 * vel)
    return _finish(dsp.tape_sat(body + skin + slap, 1.8, 0.6), vel, 0.3, 30.0) * (0.6 + 0.4 * vel)


@_drum("gong", "orchestral", "Tam-tam gong: swelling inharmonic bloom with a long dark tail", -18.0)
def gong(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(4.5)
    t = _t(n)
    ratios = (1.0, 1.47, 1.98, 2.41, 2.79, 3.21, 3.83, 4.57, 5.3)
    out = np.zeros(n)
    for i, m in enumerate(ratios):
        bloom = 1 - np.exp(-t / (0.05 + 0.12 * i))
        out += (1 / (i + 1) ** 0.8) * np.sin(2 * np.pi * 98 * m * t + rng.uniform(0, 6)) * np.exp(-t / (2.4 - 0.18 * i)) * bloom
    strike = _bp(_noise(n, rng), 300.0, 4000.0) * np.exp(-t / 0.03) * 0.4
    return _finish(dsp.tape_sat(out + strike, 1.3, 0.4), vel, 0.5, 200.0) * (0.6 + 0.4 * vel)


def _tom(f0: float, f1: float, decay: float, vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(decay * 2.4)
    t = _t(n)
    body = _sine_sweep(f0, f1, 0.045, n) * np.exp(-t / decay)
    body += 0.3 * np.sin(2 * np.pi * f1 * 1.58 * t) * np.exp(-t / (decay * 0.5))
    stick = _bp(_noise(n, rng), 800.0, 6000.0) * np.exp(-t / 0.005) * 0.4
    skin = _bp(_noise(n, rng), 200.0, 1200.0) * np.exp(-t / 0.03) * 0.25
    return _finish(dsp.tape_sat(body + skin, 1.3, 0.4) + stick * (0.5 + 0.5 * vel), vel, 0.2, 12.0) * (0.65 + 0.35 * vel)


@_drum("tom_hi", "toms", "High tom", -19.0)
def tom_hi(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _tom(220, 165, 0.32, vel, rng)


@_drum("tom_mid", "toms", "Mid tom", -18.0)
def tom_mid(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _tom(150, 112, 0.4, vel, rng)


@_drum("tom_low", "toms", "Floor tom", -17.0)
def tom_low(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _tom(105, 76, 0.5, vel, rng)


@_drum("tom_808", "toms", "808 tom: synthetic, tight pitch drop", -18.0)
def tom_808(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.5)
    t = _t(n)
    return _finish(_sine_sweep(240, 120, 0.03, n) * np.exp(-t / 0.22) * (0.7 + 0.3 * vel) + _hp(_noise(n, rng), 2000.0) * np.exp(-t / 0.003) * 0.2, vel, 0.2, 10.0)


@_drum("tom_808_lo", "toms", "808 low tom: deep synthetic drop", -18.0)
def tom_808_lo(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.7)
    t = _t(n)
    return _finish(dsp.tape_sat(_sine_sweep(150, 55, 0.04, n) * np.exp(-t / 0.32) * (0.7 + 0.3 * vel), 1.5, 0.5), vel, 0.3, 15.0)


# ---------------------------------------------------------------- hand percussion
def _hand(f0: float, f1: float, decay: float, vel: float, rng: np.random.Generator, slap: float = 1.0) -> np.ndarray:
    n = _n(decay * 3)
    t = _t(n)
    body = _sine_sweep(f0, f1, 0.03, n) * np.exp(-t / decay)
    body += 0.35 * np.sin(2 * np.pi * f1 * 1.5 * t) * np.exp(-t / (decay * 0.55))
    sl = _bp(_noise(n, rng), 900.0, 7000.0) * np.exp(-t / 0.006) * (0.2 + 0.5 * vel) * slap
    tone = _bp(_noise(n, rng), 300.0, 1500.0) * np.exp(-t / 0.012) * 0.3
    return _finish(body + tone + sl, vel, 0.3, 10.0) * (0.6 + 0.4 * vel)


@_drum("conga_hi", "hand", "High conga with open tone", -20.0)
def conga_hi(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(235, 190, 0.22, vel, rng)


@_drum("conga_mid", "hand", "Mid conga", -20.0)
def conga_mid(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(175, 145, 0.26, vel, rng)


@_drum("conga_low", "hand", "Low conga / tumba", -20.0)
def conga_low(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(125, 105, 0.3, vel, rng)


@_drum("conga_slap", "hand", "Conga slap: sharp hand slap over a short tone", -22.0)
def conga_slap(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(235, 210, 0.08, vel, rng, slap=2.2)


@_drum("bongo_hi", "hand", "High bongo slap", -21.0)
def bongo_hi(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(420, 360, 0.12, vel, rng, slap=1.6)


@_drum("bongo_low", "hand", "Low bongo", -21.0)
def bongo_low(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(240, 210, 0.16, vel, rng)


@_drum("djembe", "hand", "Djembe: slap + bass tone", -20.0)
def djembe(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.45)
    t = _t(n)
    body = _sine_sweep(140, 95, 0.04, n) * np.exp(-t / 0.18)
    slap = _bp(_noise(n, rng), 1800.0, 9000.0) * np.exp(-t / 0.03) * (0.3 + 0.4 * vel)
    tone = _bp(_noise(n, rng), 400.0, 1400.0) * np.exp(-t / 0.02) * 0.35
    return _finish(dsp.tape_sat(body + tone, 1.3, 0.4) + slap, vel, 0.2, 12.0)


@_drum("tabla", "hand", "Tabla 'na': ringing tuned membrane with the syahi harmonic", -21.0)
def tabla(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.6)
    t = _t(n)
    f = 110.0 + 60.0 * vel
    body = np.sin(2 * np.pi * f * t) * np.exp(-t / 0.25)
    body += 0.5 * np.sin(2 * np.pi * f * 2.38 * t) * np.exp(-t / 0.15) + 0.25 * np.sin(2 * np.pi * f * 3.61 * t) * np.exp(-t / 0.08)
    return _finish(body + _hp(_noise(n, rng), 3000.0) * np.exp(-t / 0.01) * (0.2 + 0.3 * vel), vel, 0.2, 15.0)


@_drum("timbale_hi", "hand", "High timbale: bright metal-shell crack", -21.0)
def timbale_hi(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(520, 440, 0.14, vel, rng, slap=1.8)


@_drum("timbale_lo", "hand", "Low timbale", -21.0)
def timbale_lo(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hand(330, 290, 0.2, vel, rng, slap=1.4)


@_drum("surdo", "hand", "Surdo: deep samba bass drum", -18.0)
def surdo(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.7)
    t = _t(n)
    body = _sine_sweep(120, 78, 0.05, n) * np.exp(-t / 0.42)
    skin = _bp(_noise(n, rng), 120.0, 1500.0) * np.exp(-t / 0.03) * 0.4
    return _finish(dsp.tape_sat(body + skin, 1.4, 0.4), vel, 0.3, 20.0)


@_drum("caixa", "hand", "Caixa: samba snare with wires", -20.0)
def caixa(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.25)
    t = _t(n)
    tone = np.sin(2 * np.pi * 240 * t) * np.exp(-t / 0.06) * 0.6
    wires = _bp(_noise(n, rng), 1800.0, 10000.0) * np.exp(-t / 0.09) * (0.5 + 0.5 * vel)
    return _finish(dsp.tape_sat(tone + wires, 1.4, 0.4), vel, 0.2, 10.0)


@_drum("repique", "hand", "Repique: bright samba lead drum", -20.0)
def repique(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.35)
    t = _t(n)
    body = _sine_sweep(260, 190, 0.03, n) * np.exp(-t / 0.16)
    slap = _bp(_noise(n, rng), 1500.0, 8000.0) * np.exp(-t / 0.012) * (0.3 + 0.5 * vel)
    return _finish(dsp.tape_sat(body + slap, 1.5, 0.5), vel, 0.2, 10.0)


@_drum("tamborim", "hand", "Tamborim: small sharp samba drum", -23.0)
def tamborim(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.15)
    t = _t(n)
    body = np.sin(2 * np.pi * 620 * t) * np.exp(-t / 0.05) + 0.5 * np.sin(2 * np.pi * 930 * t) * np.exp(-t / 0.03)
    crack = _bp(_noise(n, rng), 2500.0, 10000.0) * np.exp(-t / 0.006) * (0.3 + 0.5 * vel)
    return _finish(body + crack, vel, 0.1, 5.0)


@_drum("cuica", "hand", "Cuica: laughing friction drum (pitch rises then falls)", -22.0)
def cuica(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.4)
    t = _t(n)
    f = 380 + 260 * np.sin(np.pi * np.clip(t / 0.25, 0, 1)) ** 1.5
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * (1 - np.exp(-t / 0.01)) * np.exp(-t / 0.2)
    grit = _bp(_noise(n, rng), 600.0, 3000.0) * np.exp(-t / 0.05) * 0.25
    return _finish(dsp.tape_sat(body + grit, 1.6, 0.5), vel, 0.5, 12.0)


@_drum("stomp", "hand", "Foot stomp thud", -16.0)
def stomp(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.25)
    t = _t(n)
    y = _lp(_noise(n, rng), 900.0) * np.exp(-t / 0.06) * 0.8 + _sine_sweep(90, 60, 0.03, n) * np.exp(-t / 0.09)
    heel = _bp(_noise(n, rng), 1500.0, 5000.0) * np.exp(-t / 0.004) * 0.3
    return _finish(dsp.tape_sat(y, 1.5, 0.5) + heel, vel, 0.3, 10.0) * (0.6 + 0.4 * vel)


# ---------------------------------------------------------------- snares / claps
@_drum("snare", "snare", "Snare: two-tone body with pitch drop, wire noise, crack and a short room", -17.0)
def snare(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.4)
    t = _t(n)
    bend = 1.12 - 0.12 * (1 - np.exp(-t / 0.02))
    tone = (np.sin(2 * np.pi * 185 * np.cumsum(bend) / SR) * 0.6 + np.sin(2 * np.pi * 330 * np.cumsum(bend) / SR) * 0.4) * np.exp(-t / 0.085)
    grain = 0.75 + 0.25 * np.sign(np.sin(2 * np.pi * 90 * t + rng.uniform(0, 6)))  # wire 'grain'
    wires = _bp(_noise(n, rng), 1200.0, 9500.0) * np.exp(-t / 0.16) * (0.5 + 0.6 * vel) * grain
    crack = _hp(_noise(n, rng), 3500.0) * np.exp(-t / 0.025) * (0.2 + 0.5 * vel)
    room = _bp(_noise(n, rng), 2000.0, 6000.0) * np.exp(-t / 0.05) * 0.25 * (1 - np.exp(-t / 0.004))
    return _finish(dsp.tape_sat(tone + wires, 1.4, 0.45) + crack + room, vel, 0.1, 12.0) * (0.65 + 0.35 * vel)


@_drum("snare_trap", "snare", "Trap snare: tight, bright, short", -17.0)
def snare_trap(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.3)
    t = _t(n)
    tone = np.sin(2 * np.pi * 240 * t) * np.exp(-t / 0.05) * 0.5
    wires = _bp(_noise(n, rng), 2500.0, 12000.0) * np.exp(-t / 0.1) * (0.6 + 0.6 * vel)
    crack = _hp(_noise(n, rng), 5000.0) * np.exp(-t / 0.015) * (0.3 + 0.6 * vel)
    return _finish(dsp.tape_sat(tone + wires + crack, 1.8, 0.6), vel, 0.1, 10.0) * (0.7 + 0.3 * vel)


@_drum("snare_soft", "snare", "Brush / ghost snare", -20.0)
def snare_soft(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.3)
    t = _t(n)
    wires = _bp(_noise(n, rng), 900.0, 6000.0) * np.exp(-t / 0.1)
    swish = _bp(_noise(n, rng), 3000.0, 9000.0) * (1 - np.exp(-t / 0.03)) * np.exp(-t / 0.12) * 0.4
    return _finish(wires + swish, vel, 0.8, 12.0) * (0.5 + 0.5 * vel)


@_drum("rimshot", "snare", "Rim + head click", -23.0)
def rimshot(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.07)
    t = _t(n)
    y = _bp(_noise(n, rng), 1500.0, 7000.0) * np.exp(-t / 0.012)
    y += np.sin(2 * np.pi * 1700 * t) * np.exp(-t / 0.01) * 0.5 + np.sin(2 * np.pi * 430 * t) * np.exp(-t / 0.02) * 0.4
    return _finish(y, vel, 0.1, 5.0) * (0.6 + 0.4 * vel)


@_drum("rim_808", "snare", "808 rimshot: wooden synthetic 'tick' with a short tone", -23.0)
def rim_808(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.09)
    t = _t(n)
    y = np.sin(2 * np.pi * 500 * t) * np.exp(-t / 0.03) * 0.8 + _bp(_noise(n, rng), 2000.0, 8000.0) * np.exp(-t / 0.005) * 0.5
    return _finish(dsp.tape_sat(y, 2.0, 0.7), vel, 0.05, 4.0) * (0.7 + 0.3 * vel)


@_drum("clap", "snare", "Hand clap: four bursts with jitter plus a room tail", -18.0)
def clap(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.32)
    t = _t(n)
    env = np.zeros(n)
    for k, off in enumerate((0.0, 0.0095, 0.018, 0.027)):
        i = int((off + rng.uniform(0, 0.002)) * SR)
        env[i:] += np.exp(-(t[: n - i]) / 0.006) * (0.55 + 0.15 * (k % 2))
    tail = np.exp(-np.maximum(t - 0.03, 0) / 0.09) * (t > 0.03) * (0.9 + 0.4 * vel)
    nz = _noise(n, rng)
    y = _bp(nz, 700.0, 5200.0) * (env + tail) + dsp.peaking(_bp(nz, 900.0, 4000.0).astype(FLOAT), 1500.0, 4.0, 1.5).astype(np.float64) * env * 0.5
    return _finish(dsp.tape_sat(y, 1.3, 0.4), vel, 0.3, 12.0) * (0.6 + 0.4 * vel)


@_drum("clap_909", "snare", "909 clap: brighter, tighter electronic burst", -18.0)
def clap_909(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.26)
    t = _t(n)
    env = np.zeros(n)
    for k, off in enumerate((0.0, 0.011, 0.022, 0.033)):
        i = int(off * SR)
        env[i:] += np.exp(-(t[: n - i]) / 0.0045) * (0.6 + 0.1 * k)
    tail = np.exp(-np.maximum(t - 0.036, 0) / 0.07) * (t > 0.036)
    y = _bp(_noise(n, rng), 1100.0, 6500.0) * (env + tail * 0.8)
    return _finish(dsp.tape_sat(y, 1.6, 0.5), vel, 0.2, 10.0) * (0.7 + 0.3 * vel)


@_drum("snap", "hand", "Finger snap", -23.0)
def snap(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.06)
    t = _t(n)
    y = _bp(_noise(n, rng), 1800.0, 5500.0) * np.exp(-t / 0.01) + np.sin(2 * np.pi * 2100 * t) * np.exp(-t / 0.008) * 0.5
    return _finish(y, vel, 0.1, 4.0) * (0.6 + 0.4 * vel)


# ---------------------------------------------------------------- metals
_HAT_FREQS = (263.0 * 2, 263.0 * 3, 263.0 * 4.16, 263.0 * 5.43, 263.0 * 6.79, 263.0 * 8.21)


def _sq_stack(freqs, n: int) -> np.ndarray:
    return sum(dsp.osc_square(f, n).astype(np.float64) for f in freqs) / len(freqs)


def _hat(decay: float, vel: float, rng: np.random.Generator, *, noise_decay: float | None = None, bright: float = 1.0, length: float | None = None) -> np.ndarray:
    """808/909-style hi-hat: six square oscillators at inharmonic ratios through a 7–11 kHz band-pass,
    plus a high-passed noise layer. Velocity opens the band (brighter) and lengthens the decay slightly."""
    n = _n(length or min(1.0, decay * 3.2 + 0.02))
    t = _t(n)
    d = decay * (0.8 + 0.35 * vel)
    metal = _bp(_sq_stack(_HAT_FREQS, n), 6800.0 * bright, 12500.0 / bright, 2) * np.exp(-t / d)
    hiss = _hp(_noise(n, rng), 7500.0 * bright, 2) * np.exp(-t / (noise_decay or d * 0.55)) * 0.7
    y = metal * 0.8 + hiss
    return _finish(y, vel, 0.3, min(20.0, decay * 60))


@_drum("hat_closed", "metal", "Closed hi-hat (metallic square stack + noise; velocity opens the band)", -28.0)
def hat_closed(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hat(0.05, vel, rng, bright=0.85 + 0.3 * vel)


@_drum("hat_tight", "metal", "Very tight closed hat (trap / house off-beats)", -29.0)
def hat_tight(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hat(0.025, vel, rng, bright=0.9 + 0.3 * vel)


@_drum("hat_electric", "metal", "CR-78 / 808 style electric hat: softer, rounder", -28.0)
def hat_electric(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hat(0.06, vel, rng, bright=0.75, noise_decay=0.03)


@_drum("hat_pedal", "metal", "Pedal hi-hat", -28.0)
def hat_pedal(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hat(0.1, vel, rng, bright=0.8 + 0.2 * vel)


@_drum("hat_open", "metal", "Open hi-hat", -27.0)
def hat_open(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _hat(0.3, vel, rng, bright=0.85 + 0.2 * vel, noise_decay=0.12)


def _metal(freqs: list[float], decay: float, bright: float, rng: np.random.Generator, noise: float = 0.3, *, shimmer: float = 0.0) -> np.ndarray:
    n = _n(decay * 2.6)
    t = _t(n)
    out = np.zeros(n)
    for i, f in enumerate(freqs):
        amp = np.exp(-t / (decay * (0.6 + 0.4 * (1 - i / len(freqs)))))
        if shimmer:
            amp = amp * (1 - shimmer + shimmer * np.abs(np.sin(2 * np.pi * (2.3 + 0.9 * i) * t + i)))
        out += np.sin(2 * np.pi * f * t + rng.uniform(0, 6)) * amp / (i + 1) ** 0.5
    out = _hp(out, bright)
    out += _hp(_noise(n, rng), bright) * np.exp(-t / (decay * 0.5)) * noise
    return out


@_drum("ride", "metal", "Ride cymbal with ping", -27.0)
def ride(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(2.0)
    t = _t(n)
    ping = np.sin(2 * np.pi * 1050 * t) * np.exp(-t / 0.5) * 0.35 + np.sin(2 * np.pi * 1570 * t) * np.exp(-t / 0.25) * 0.15
    y = _metal([156.0 * k for k in (1.6, 2.3, 3.1, 4.5, 5.9, 7.4, 9.2)], 0.75, 4000.0, rng, 0.5, shimmer=0.3)
    return _finish(dsp.fit_length(y, n) + ping, vel, 0.2, 80.0) * (0.6 + 0.4 * vel)


@_drum("crash", "metal", "Crash cymbal: twelve inharmonic partials, shimmer and a noise burst", -26.0)
def crash(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(2.8)
    t = _t(n)
    y = _metal([110.0 * k for k in (1.7, 2.4, 3.3, 4.6, 6.1, 7.9, 10.3, 12.9, 15.8, 18.4, 21.7)], 1.2, 3000.0, rng, 1.0, shimmer=0.35)
    burst = _hp(_noise(n, rng), 4000.0) * np.exp(-t / 0.12) * 0.6
    return _finish(dsp.fit_length(y, n) + burst, vel, 0.2, 120.0) * (0.55 + 0.45 * vel)


@_drum("crash_swell", "metal", "Reverse-style cymbal swell (crescendo then stop)", -26.0)
def crash_swell(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.4)
    t = _t(n)
    env = (t / 1.4) ** 2.2
    y = _hp(_noise(n, rng), 3500.0) * env + dsp.fit_length(_metal([110.0 * k for k in (1.7, 2.4, 3.3, 4.6, 6.1, 7.9)], 0.4, 3000.0, rng, 0.6), n) * env
    return _finish(dsp.fit_length(y, n), vel, 5.0, 4.0) * (0.5 + 0.5 * vel)


@_drum("splash", "metal", "Small splash cymbal", -27.0)
def splash(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.6)
    y = _metal([220.0 * k for k in (1.7, 2.6, 3.9, 5.3, 7.1, 8.6)], 0.2, 5000.0, rng, 0.8)
    return _finish(dsp.fit_length(y, n), vel, 0.1, 25.0) * (0.55 + 0.45 * vel)


@_drum("china", "metal", "China cymbal (trashy)", -26.0)
def china(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.4)
    t = _t(n)
    y = _bp(_noise(n, rng), 1500.0, 9000.0) * np.exp(-t / 0.35) + dsp.fit_length(_metal([95.0 * k for k in (1.3, 2.1, 3.7, 5.2, 6.9, 9.4)], 0.45, 1500.0, rng, 0.9), n) * 0.6
    return _finish(y, vel, 0.1, 60.0) * (0.6 + 0.4 * vel)


@_drum("cowbell", "metal", "Cowbell", -22.0)
def cowbell(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.45)
    t = _t(n)
    y = _bp(_sq_stack((540.0, 800.0), n), 500.0, 6000.0) * np.exp(-t / 0.14)
    return _finish(dsp.fit_length(y, n), vel, 0.2, 20.0) * (0.6 + 0.4 * vel)


@_drum("cowbell_low", "metal", "Low rock cowbell", -22.0)
def cowbell_low(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.5)
    t = _t(n)
    y = _bp(_sq_stack((420.0, 610.0), n), 400.0, 5000.0) * np.exp(-t / 0.17)
    return _finish(dsp.fit_length(y, n), vel, 0.2, 22.0) * (0.6 + 0.4 * vel)


@_drum("agogo_hi", "metal", "High agogo bell", -23.0)
def agogo_hi(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.35)
    t = _t(n)
    y = (np.sin(2 * np.pi * 1046 * t) * 0.6 + np.sin(2 * np.pi * 1046 * 2.83 * t) * 0.3 + np.sin(2 * np.pi * 1046 * 4.1 * t) * 0.15) * np.exp(-t / 0.12)
    return _finish(y + _hp(_noise(n, rng), 3000.0) * np.exp(-t / 0.004) * 0.3, vel, 0.1, 10.0) * (0.6 + 0.4 * vel)


@_drum("agogo_lo", "metal", "Low agogo bell", -23.0)
def agogo_lo(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.4)
    t = _t(n)
    y = (np.sin(2 * np.pi * 784 * t) * 0.6 + np.sin(2 * np.pi * 784 * 2.76 * t) * 0.3 + np.sin(2 * np.pi * 784 * 4.0 * t) * 0.15) * np.exp(-t / 0.15)
    return _finish(y + _hp(_noise(n, rng), 2500.0) * np.exp(-t / 0.004) * 0.3, vel, 0.1, 12.0) * (0.6 + 0.4 * vel)


@_drum("clave", "wood", "Clave: sharp hollow wooden tick", -22.0)
def clave(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.12)
    t = _t(n)
    y = (np.sin(2 * np.pi * 2500 * t) * 0.5 + np.sin(2 * np.pi * 1700 * t) * 0.4) * np.exp(-t / 0.025)
    y += _bp(_noise(n, rng), 1500.0, 7000.0) * np.exp(-t / 0.003) * 0.5
    return _finish(dsp.tape_sat(y, 1.8, 0.6), vel, 0.05, 6.0) * (0.65 + 0.35 * vel)


@_drum("woodblock", "wood", "Wood block", -23.0)
def woodblock(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.1)
    t = _t(n)
    y = _bp(_noise(n, rng), 600.0, 3500.0) * np.exp(-t / 0.018) + np.sin(2 * np.pi * 980 * t) * np.exp(-t / 0.02) * 0.6
    return _finish(y, vel, 0.1, 4.0) * (0.6 + 0.4 * vel)


@_drum("guiro", "wood", "Güiro scrape", -28.0)
def guiro(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.2)
    t = _t(n)
    grain = 0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 70 * t))
    y = _bp(_noise(n, rng), 1200.0, 6000.0) * grain * np.exp(-t / 0.12)
    return _finish(y, vel, 0.5, 12.0) * (0.5 + 0.5 * vel)


@_drum("triangle", "metal", "Triangle: long ringing partials with a slight beat", -29.0)
def triangle(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(2.0)
    y = _metal([1480.0 * k for k in (1.0, 1.004, 1.51, 2.26, 3.1, 4.2, 5.4)], 1.1, 3000.0, rng, 0.15)
    return _finish(dsp.fit_length(y, n), vel, 0.1, 120.0) * (0.6 + 0.4 * vel)


# ---------------------------------------------------------------- shakers
def _shaker(decay: float, vel: float, rng: np.random.Generator, lo: float, hi: float, attack: float = 0.008) -> np.ndarray:
    n = _n(decay * 3.2 + 0.02)
    t = _t(n)
    env = np.minimum(t / attack, 1.0) * np.exp(-np.maximum(t - attack, 0) / (decay * (0.85 + 0.3 * vel)))
    bright = 1 + 0.25 * vel
    return _finish(_bp(_noise(n, rng), lo / bright, hi * bright) * env, vel, 0.3, 10.0) * (0.6 + 0.4 * vel)


@_drum("shaker", "shaker", "Shaker (asymmetric noise envelope)", -28.0)
def shaker(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _shaker(0.03, vel, rng, 3800.0, 11000.0)


@_drum("shaker_soft", "shaker", "Soft shaker", -30.0)
def shaker_soft(vel: float, rng: np.random.Generator) -> np.ndarray:
    return _shaker(0.035, vel, rng, 3000.0, 8000.0, attack=0.012)


@_drum("tambourine", "shaker", "Tambourine with jingles", -27.0)
def tambourine(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.3)
    t = _t(n)
    jingle = _metal([523.0 * k for k in (1.0, 1.34, 1.71, 2.07, 2.4, 2.9)], 0.1, 4500.0, rng, 1.0, shimmer=0.4)
    y = dsp.fit_length(jingle, n) * 0.6 + _hp(_noise(n, rng), 5500.0) * np.exp(-t / 0.05) * 0.5
    return _finish(y, vel, 0.4, 20.0) * (0.6 + 0.4 * vel)


@_drum("cabasa", "shaker", "Cabasa rattle", -29.0)
def cabasa(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.14)
    t = _t(n)
    grain = 0.6 + 0.4 * np.sin(2 * np.pi * 95 * t)
    y = _bp(_noise(n, rng), 2500.0, 8000.0) * grain * np.exp(-t / 0.06)
    return _finish(y, vel, 0.5, 12.0) * (0.5 + 0.5 * vel)


@_drum("rainstick", "shaker", "Rainstick: a long cascade of tiny grains", -30.0)
def rainstick(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.2)
    t = _t(n)
    grains = (rng.random(n) < 0.012).astype(float)
    grains = dsp.lowpass(grains.astype(FLOAT), 9000.0).astype(np.float64)
    env = np.sin(np.pi * np.clip(t / 1.2, 0, 1)) ** 0.7
    return _finish(_bp(grains, 2500.0, 11000.0) * env, vel, 5.0, 60.0) * (0.6 + 0.4 * vel)


@_drum("bell_tree", "shaker", "Bell tree / mark tree: rising shimmer of tiny bells", -32.0)
def bell_tree(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(1.6)
    t = _t(n)
    out = np.zeros(n)
    for k in range(36):
        start = int(k * 0.035 * SR)
        f = 2400 * 2 ** (k / 36 * 1.4)
        tt = t[: n - start]
        out[start:] += np.sin(2 * np.pi * f * tt + rng.uniform(0, 6)) * np.exp(-tt / 0.25) * (0.4 + 0.6 * k / 36)
    return _finish(out, vel, 2.0, 200.0) * (0.6 + 0.4 * vel)


# ---------------------------------------------------------------- electronic accents
@_drum("zap", "metal", "Laser zap: fast downward pitch sweep with a ring", -22.0)
def zap(vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _n(0.3)
    t = _t(n)
    y = _sine_sweep(3200, 120, 0.04, n) * np.exp(-t / 0.14)
    y += 0.4 * _sine_sweep(4800, 180, 0.03, n) * np.exp(-t / 0.1)
    return _finish(dsp.tape_sat(y, 1.8, 0.6), vel, 0.1, 20.0) * (0.7 + 0.3 * vel)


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
    """Synthesise a drum hit (mono float32); `tune_semitones` pitch-shifts the one-shot (resample).
    Voices are balanced by loudness: every hit is scaled to its voice's RMS target (see `_drum(..., level_db)`),
    then velocity is applied (softer hits are quieter AND the instrument's own velocity colour applies)."""
    if name not in DRUMS:
        raise KeyError(f"Unknown drum '{name}'. Known: {', '.join(sorted(DRUMS))}")
    vq = round(min(max(velocity, 0.05), 1.0) * 20) / 20  # 20 velocity levels: musical, and cache-friendly
    tq = round(tune_semitones, 1)
    key = (name, vq, tq)
    if cache and key in _CACHE:
        return _CACHE[key]
    rng = np.random.default_rng(stable_seed(key) ^ seed)
    fn = _SYNTH[name]
    y = fn(vq, rng).astype(np.float64)
    rms = float(np.sqrt(np.mean(y**2))) + 1e-9
    y = y * (dsp.db_to_lin(float(getattr(fn, "level_db", -20.0))) / rms)
    y = y * np.float32(0.3 + 0.7 * vq**1.4)
    pk = float(np.max(np.abs(y)))
    if pk > 0.95:  # ceiling: a long cymbal at its loudness target may still peak high — keep the headroom
        y = y * (0.95 / pk)
    if abs(tq) > 0.05:
        y = dsp.resample_ratio(y.astype(FLOAT), 2 ** (tq / 12))
    y = y.astype(FLOAT)
    if cache and len(_CACHE) < 8192:
        _CACHE[key] = y
    return y
