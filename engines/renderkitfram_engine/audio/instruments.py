"""Instrument library — every timbre is synthesised from first principles (no samples, no presets):
additive / subtractive / FM / formant / physical-modelling recipes for keys, strings, winds, brass, plucks,
bass, synths, mallets and textures. Notes are deterministic per (instrument, midi, velocity, duration) and cached
so a long arrangement stays cheap.

Contract: `play(instrument, midi, dur_s, velocity, seed) -> np.ndarray (n, 2) float32 stereo`, where the note is
held `dur_s` seconds and already contains its natural release tail.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from . import dsp
from .dsp import FLOAT, SR

Note = np.ndarray


# ---------------------------------------------------------------- voicing helpers
def _hold_tail(dur_s: float, tail_s: float) -> int:
    return int(round((dur_s + tail_s) * SR))


def _spread(mono: np.ndarray, pan: float) -> Note:
    return dsp.stereo(mono, pan)


def _multivoice_saw(freq: float, n: int, voices: int, cents: float, rng: np.random.Generator, lp: float = 0.0, wobble: tuple[float, float] | None = None) -> tuple[Note, list[np.ndarray]]:
    """Detuned saw stack; returns (stereo mix, voice list). `wobble` = (rate_hz, cents) slow pitch drift."""
    outs = []
    L = np.zeros(n)
    R = np.zeros(n)
    for i in range(voices):
        det = (i - (voices - 1) / 2) * cents + float(rng.uniform(-2, 2))
        f = dsp.midi_hz(0, det) / dsp.midi_hz(0) * freq  # detune factor
        if wobble:
            f = dsp.vibrato_curve(f, n, wobble[0], wobble[1], delay_s=0.0)
        v = dsp.osc_saw(f, n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        outs.append(v)
        pan = (i - (voices - 1) / 2) / max(1, voices - 1) if voices > 1 else 0.0
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v
        R += np.sin(th) * v
    mix = np.stack([L, R], axis=1) / (voices**0.5)
    if lp:
        mix[:, 0] = dsp.lowpass(mix[:, 0].astype(FLOAT), lp, 2)
        mix[:, 1] = dsp.lowpass(mix[:, 1].astype(FLOAT), lp, 2)
    return mix.astype(FLOAT), outs


def _env_curve(n_held: int, a: float, d: float, s: float, r: float) -> np.ndarray:
    return dsp.ADSR(a, d, s, r).curve(n_held / SR, tail_s=r)


# ---------------------------------------------------------------- keys
def grand_piano(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Additive piano: inharmonic partials, per-partial decay (highs die first), hammer noise, double-string beating
    on the low partials. Tail length scales with register (bass notes ring for seconds)."""
    midi = 69 + 12 * np.log2(freq / 440)
    tail = 0.3 + 2.2 * (1.0 - min(1.0, max(0.0, (freq - 27) / 2100)))
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    B = 0.00045
    tau0 = 4.5 * (1.0 - 0.55 * min(1.0, max(0.0, (midi - 21) / 87)))
    nmax = int(min(30, 11000 / freq))
    out = np.zeros(n)
    for k in range(1, nmax + 1):
        fk = freq * k * math.sqrt(1 + B * k * k)
        amp = (1.0 if k == 1 else 1.0 / (k**1.35) * (0.35 + 0.65 * vel))
        tau = max(0.08, tau0 / (k**0.75))
        env = np.exp(-t / tau)
        out += amp * 0.6 * env * np.sin(2 * np.pi * fk * t)
        if k <= 6:  # second string: audible beating in the low partials only
            out += amp * 0.4 * env * np.sin(2 * np.pi * fk * 1.0004 * t + 0.3)
    body = dsp.bandpass(dsp.noise(n, rng), 120.0, 2500.0) * np.exp(-t / 0.012) * 0.25 * vel
    out = out * (0.6 + 0.4 * np.exp(-t / 1.8)) + body
    held = int(n_held)
    release = np.ones(n)
    release[held:] = np.exp(-(t[held:] - t[held]) / 0.12)
    pan = -0.45 + 0.9 * min(1.0, max(0.0, (midi - 21) / 87))
    return dsp.stereo(dsp.fade_edges((out * release).astype(FLOAT), 0.5, 5.0), pan)


def electric_piano(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """FM tine piano: 2-op FM with a fast-decaying modulator, a bark partial, soft auto-pan."""
    tail = 1.2
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    mod = np.sin(2 * np.pi * freq * 3.0 * t) * (1.8 * vel) * np.exp(-t / 0.35)  # bell-like attack
    car = np.sin(2 * np.pi * freq * t + mod)
    bark = np.sin(2 * np.pi * freq * 0.5 * t) * 0.18 * np.exp(-t / 0.6) * vel
    body = car * (0.55 + 0.45 * np.exp(-t / 1.4)) + bark
    ap = 0.5 + 0.5 * np.sin(2 * np.pi * 4.2 * t)
    release = np.ones(n)
    held = int(n_held)
    release[held:] = np.exp(-(t[held:] - t[held]) / 0.22)
    return np.stack([body * ap, body * (1 - ap) + body * 0.2], axis=1).astype(FLOAT) * release[:, None] * 0.8


def organ(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Drawbar organ: additive partials (16', 8', 5⅓', 4', 2⅔', 2'), key click, sustain to the end."""
    tail = 0.05
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    bars = [(0.5, 0.8), (1.0, 0.6), (1.2, 0.3), (2.0, 0.35), (2.4, 0.2), (3.0, 0.2)]
    out = sum(a * np.sin(2 * np.pi * freq * m * t + rng.uniform(0, 1)) for m, a in bars)
    click = dsp.highpass(dsp.noise(n, rng), 1500.0) * np.exp(-t / 0.006) * 0.15
    release = np.ones(n)
    held = int(n_held)
    release[held:] = np.exp(-(t[held:] - t[held]) / 0.03)
    return dsp.stereo(dsp.fade_edges(((out + click) * release).astype(FLOAT), 3.0, 3.0), 0.0) * 0.5


def harpsichord(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.25
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    out = np.zeros(n)
    for k in range(1, int(min(40, 9000 / freq)) + 1):
        out += (1.0 / k**1.1) * np.exp(-t / (1.4 / k**0.5)) * np.sin(2 * np.pi * freq * k * t)
    pluck_noise = dsp.bandpass(dsp.noise(n, rng), 1500.0, 9000.0) * np.exp(-t / 0.008) * 0.4
    release = np.ones(n)
    held = int(n_held)
    release[held:] = np.exp(-(t[held:] - t[held]) / 0.06)
    return dsp.stereo(dsp.fade_edges(((out + pluck_noise) * release).astype(FLOAT), 0.3, 4.0), 0.1) * (0.55 + 0.25 * vel)


def celesta(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Bell-like mallet: sine + 4th + 16th partials with bright, fast decay."""
    tail = 1.6
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * t) * np.exp(-t / 1.3)
    out += 0.35 * np.sin(2 * np.pi * freq * 4 * t) * np.exp(-t / 0.5)
    out += 0.15 * np.sin(2 * np.pi * freq * 16 * t) * np.exp(-t / 0.15)
    mallet = dsp.bandpass(dsp.noise(n, rng), 2000.0, 8000.0) * np.exp(-t / 0.004) * 0.3
    release = np.ones(n)
    held = int(n_held)
    release[held:] = np.exp(-(t[held:] - t[held]) / 0.1)
    return dsp.stereo(dsp.fade_edges(((out + mallet) * release).astype(FLOAT), 0.2, 4.0), 0.15) * 0.6


def music_box(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 1.0
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * t) * np.exp(-t / 0.8)
    out += 0.3 * np.sin(2 * np.pi * freq * 3.9 * t) * np.exp(-t / 0.3)
    out += 0.12 * np.sin(2 * np.pi * freq * 9.2 * t) * np.exp(-t / 0.12)
    tick = dsp.highpass(dsp.noise(n, rng), 4000.0) * np.exp(-t / 0.003) * 0.2
    return dsp.stereo(dsp.fade_edges((out + tick).astype(FLOAT), 0.1, 5.0), -0.2) * 0.55


def synth_keys(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.4
    n = _hold_tail(n_held / SR, tail)
    env = _env_curve(n_held, 0.006, 0.5, 0.7, 0.3)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    st, _ = _multivoice_saw(freq, n, 3, 5.0, rng, lp=3500.0)
    return dsp.stereo(dsp.fade_edges((st[:, 0] * 0.6 + st[:, 1] * 0.4) * env, 2.0, 10.0) * 0.6, 0.0)


def warm_sine_keys(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Soft sine keys: sine + 2nd harmonic with a gentle attack, almost organ-like but round."""
    tail = 0.5
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * t) + 0.3 * np.sin(2 * np.pi * freq * 2 * t) * np.exp(-t / 1.2)
    env = _env_curve(n_held, 0.03, 0.6, 0.75, 0.45)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo((out * env).astype(FLOAT), 0.0) * 0.7


# ---------------------------------------------------------------- strings (bowed)
def _bowed(freq: float, n_held: int, vel: float, rng: np.random.Generator, *, voices: int = 3, cents: float = 6.0, vib_rate: float = 5.2, vib_cents: float = 18.0, attack: float = 0.22, bow_noise: float = 0.05, lp: float = 6000.0, formant: list[tuple[float, float, float]] | None = None) -> Note:
    tail = 0.35
    n = _hold_tail(n_held / SR, tail)
    vib = dsp.vibrato_curve(freq, n, vib_rate, vib_cents, delay_s=0.2)
    st, _ = _multivoice_saw(1.0, n, voices, cents, rng)  # placeholder replaced below
    L = np.zeros(n)
    R = np.zeros(n)
    for i in range(voices):
        det = (i - (voices - 1) / 2) * cents
        f = vib * 2 ** (det / 1200.0)
        v = dsp.osc_saw(f, n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        pan = (i - (voices - 1) / 2) / max(1, voices - 1) if voices > 1 else 0.0
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v
        R += np.sin(th) * v
    mono = (L + R) / voices
    bow = dsp.bandpass(dsp.noise(n, rng), 1500.0, 7000.0) * bow_noise * (0.5 + 0.5 * np.abs(mono))
    mono = dsp.lowpass((mono + bow).astype(FLOAT), lp, 2)
    if formant:
        mono = dsp.formants(mono, formant)
    env = _env_curve(n_held, attack, 0.25, 0.92, 0.3)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges((mono * env).astype(FLOAT), 1.0, 15.0), 0.0) * 0.5 * (0.7 + 0.3 * vel), L


def string_ensemble(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    out, _ = _bowed(freq, n_held, vel, rng, voices=5, cents=9.0, attack=0.32, bow_noise=0.06, lp=5200.0)
    return dsp.widen(out, 1.35) * 0.9


def solo_violin(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    out = _bowed(freq, n_held, vel, rng, voices=1, cents=0.0, vib_rate=6.0, vib_cents=22.0, attack=0.07, bow_noise=0.08, lp=9000.0, formant=[(1200.0, 5.0, 6.0), (2600.0, 4.0, 7.0)])[0]
    return out * 1.2


def cello(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    out = _bowed(freq, n_held, vel, rng, voices=2, cents=3.0, vib_rate=4.8, vib_cents=12.0, attack=0.09, bow_noise=0.07, lp=1800.0, formant=[(450.0, 4.0, 6.0), (1200.0, 2.5, 7.0)])[0]
    return out * 1.25


def choir_aah(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Formant-synthesised 'ah' section: detuned saws/noise through vocal formants with slow vibrato."""
    n = _hold_tail(n_held / SR, 0.45)
    vib = dsp.vibrato_curve(freq, n, 4.6, 10.0, delay_s=0.35)
    L = np.zeros(n)
    R = np.zeros(n)
    for i in range(6):
        f = vib * 2 ** (((i - 2.5) * 9.0 + rng.uniform(-3, 3)) / 1200.0)
        v = dsp.osc_saw(f, n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        pan = (i - 2.5) / 2.5
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v
        R += np.sin(th) * v
    src = (L + R) / 6 + dsp.lowpass(dsp.noise(n, rng), 3000.0) * 0.05
    vah = dsp.formants(dsp.lowpass(src.astype(FLOAT), 5500.0), [(700.0, 8.0, 9.0), (1150.0, 6.0, 9.0), (2600.0, 3.0, 10.0), (3800.0, 1.0, 10.0)])
    env = _env_curve(n_held, 0.3, 0.3, 0.95, 0.45)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.widen(dsp.stereo((vah * env).astype(FLOAT), 0.0), 1.4) * 0.55


# ---------------------------------------------------------------- plucks
def harp(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    n = int(2.2 * SR)
    t = dsp.tsec(n)
    out = np.zeros(n)
    for k in range(1, int(min(36, 12000 / max(freq, 30))) + 1):
        tau = 1.5 / k**0.7
        out += (0.8 / k**1.1) * np.exp(-t / tau) * np.sin(2 * np.pi * freq * k * t)
    mallet = dsp.bandpass(dsp.noise(n, rng), 800.0, 6000.0) * np.exp(-t / 0.006) * 0.25
    out = dsp.fade_edges((out + mallet).astype(FLOAT), 0.3, 20.0)
    pan = 0.5 - 0.4 * min(1.0, max(0.0, (freq - 100) / 1500))
    return dsp.stereo(out, pan) * (0.45 + 0.3 * vel)


def pizzicato(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    n = int(0.9 * SR)
    y = dsp.karplus_strong(freq, 0.9, 0.55, 0.99, rng)
    thump = np.sin(2 * np.pi * freq * 0.5 * dsp.tsec(n)) * np.exp(-dsp.tsec(n) / 0.08) * 0.3
    return dsp.stereo(dsp.normalize_peak(dsp.fade_edges((y + thump).astype(FLOAT), 0.2, 30.0), -10.0), 0.0) * (0.7 + 0.3 * vel)


def guitar_acoustic(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    n = int(min(4.0, n_held / SR + 2.5) * SR)
    y1 = dsp.karplus_strong(freq, n / SR, 0.5 + 0.3 * vel, 0.9965, rng)
    y2 = dsp.karplus_strong(freq * 1.0007, n / SR, 0.5 + 0.3 * vel, 0.9965, rng)
    body = dsp.peaking(dsp.peaking((y1 + y2) * 0.5, 110.0, 5.0, 2.0), 3200.0, 3.0, 1.5)
    release = np.ones(n)
    held = min(n, int(n_held))
    release[held:] = np.exp(-np.arange(n - held) / (0.08 * SR))
    return dsp.widen(dsp.stereo(dsp.normalize_peak(dsp.fade_edges((body * release).astype(FLOAT), 0.2, 20.0), -10.0), 0.0), 1.15) * 0.6


def guitar_electric(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    n = _hold_tail(n_held / SR, 0.25)
    t = dsp.tsec(n)
    raw = dsp.osc_square(freq, n).astype(np.float64) * 0.6 + dsp.osc_saw(freq * 1.002, n).astype(np.float64) * 0.6
    cab = dsp.bandpass(dsp.drive(raw, 2.5), 150.0, 4500.0)
    cab = dsp.peaking(cab, 900.0, 4.0, 1.2)
    env = _env_curve(n_held, 0.004, 0.9, 0.7, 0.12)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges((cab * env).astype(FLOAT), 1.0, 10.0), 0.05) * (0.45 + 0.25 * vel)


def pluck(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Synth pluck: saw through a fast-decaying filter."""
    n = int(min(1.6, n_held / SR + 1.0) * SR)
    saw = dsp.osc_saw(freq, n)
    cut = np.geomspace(200 + 9000 * vel, 250, n)
    y = dsp.swept_lowpass(saw, cut, segments=20)
    env = np.exp(-np.arange(n) / (0.28 * SR)) * (0.8 + 0.2 * np.exp(-np.arange(n) / (0.5 * SR)))
    return dsp.stereo(dsp.fade_edges((y * env).astype(FLOAT), 0.3, 15.0), 0.0) * 0.75


def steel_drum(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    n = int(1.1 * SR)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * t) * np.exp(-t / 0.7)
    out += 0.45 * np.sin(2 * np.pi * freq * 2.02 * t) * np.exp(-t / 0.45)
    out += 0.2 * np.sin(2 * np.pi * freq * 4.1 * t) * np.exp(-t / 0.2)
    strike = dsp.bandpass(dsp.noise(n, rng), 1200.0, 6000.0) * np.exp(-t / 0.006) * 0.4
    return dsp.stereo(dsp.fade_edges((out + strike).astype(FLOAT), 0.2, 20.0), 0.0) * (0.5 + 0.25 * vel)


# ---------------------------------------------------------------- mallets
def _mallet(freq: float, vel: float, rng: np.random.Generator, partials: list[tuple[float, float, float]], decay: float, strike_hz: tuple[float, float] = (1500.0, 8000.0), strike: float = 0.25) -> np.ndarray:
    n = int(decay * SR)
    t = dsp.tsec(n)
    out = np.zeros(n)
    for mult, amp, d in partials:
        out += amp * np.exp(-t / d) * np.sin(2 * np.pi * freq * mult * t)
    s = dsp.bandpass(dsp.noise(n, rng), strike_hz[0], strike_hz[1]) * np.exp(-t / 0.004) * strike
    return dsp.fade_edges((out + s).astype(FLOAT), 0.1, 15.0)


def xylophone(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    y = _mallet(freq, vel, rng, [(1.0, 1.0, 0.35), (3.0, 0.5, 0.18), (6.1, 0.2, 0.08)], 0.6, (2500.0, 10000.0), 0.3)
    return dsp.stereo(y, 0.1) * (0.55 + 0.25 * vel)


def marimba(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    y = _mallet(freq, vel, rng, [(1.0, 1.0, 0.7), (3.93, 0.35, 0.25), (9.2, 0.12, 0.1)], 1.1, (800.0, 5000.0), 0.18)
    return dsp.stereo(y, -0.1) * (0.6 + 0.25 * vel)


def vibraphone(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    y = _mallet(freq, vel, rng, [(1.0, 1.0, 2.2), (4.0, 0.25, 0.9)], 2.6, (1200.0, 6000.0), 0.12)
    y = dsp.tremolo(dsp.fade_edges(y, 1.0, 20.0), 5.0, 0.35)
    return dsp.stereo(y, 0.0) * (0.55 + 0.25 * vel)


def bell(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    n = int(3.5 * SR)
    t = dsp.tsec(n)
    out = np.zeros(n)
    for mult, amp, d in [(1.0, 1.0, 2.5), (2.0, 0.5, 1.6), (2.76, 0.4, 1.2), (5.4, 0.25, 0.5), (8.93, 0.12, 0.2)]:
        out += amp * np.exp(-t / d) * np.sin(2 * np.pi * freq * mult * t)
    return dsp.stereo(dsp.fade_edges(out.astype(FLOAT), 0.5, 30.0), 0.0) * 0.5 * (0.6 + 0.4 * vel)


def glass_harp(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    n = int(1.6 * SR)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * t) * np.exp(-t / 1.0) + 0.3 * np.sin(2 * np.pi * freq * 3.01 * t) * np.exp(-t / 0.35)
    return dsp.stereo(dsp.fade_edges(out.astype(FLOAT), 0.3, 25.0), 0.1) * 0.5


# ---------------------------------------------------------------- winds / brass
def flute(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.12
    n = _hold_tail(n_held / SR, tail)
    vib = dsp.vibrato_curve(freq, n, 5.1, 11.0, delay_s=0.28)
    tone = dsp.osc_sine(vib, n).astype(np.float64)
    breath = dsp.bandpass(dsp.noise(n, rng), 1800.0, 7500.0) * (0.14 + 0.1 * (1 - vel))
    chiff = np.sin(2 * np.pi * freq * 2 * dsp.tsec(n)) * np.exp(-dsp.tsec(n) / 0.05) * 0.18
    env = _env_curve(n_held, 0.045, 0.2, 0.85, 0.09)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    out = (tone * 0.75 + breath + chiff) * env
    return dsp.stereo(dsp.fade_edges(out.astype(FLOAT), 1.0, 5.0), 0.08) * 0.65


def pan_flute(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.15
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    bend = freq * (1 + 0.02 * np.exp(-t / 0.06))
    tone = dsp.osc_sine(bend, n).astype(np.float64)
    breath = dsp.bandpass(dsp.noise(n, rng), freq * 2, 9000.0) * 0.3
    env = _env_curve(n_held, 0.02, 0.25, 0.8, 0.1)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges(((tone + breath) * env).astype(FLOAT), 1.0, 5.0), 0.12) * 0.6


def clarinet(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Odd-harmonic (square-ish) tone with a hollow formant and a soft attack."""
    tail = 0.1
    n = _hold_tail(n_held / SR, tail)
    sq = dsp.osc_square(freq, n).astype(np.float64)
    tone = dsp.lowpass(sq, 2600.0) + 0.25 * dsp.bandpass(sq, 1400.0, 1900.0)
    env = _env_curve(n_held, 0.05, 0.2, 0.85, 0.08)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges((tone * env).astype(FLOAT), 1.0, 5.0), -0.1) * 0.55


def _brass(freq: float, n_held: int, vel: float, rng: np.random.Generator, *, bright: float, voices: int, cents: float, formant: list[tuple[float, float, float]], attack: float) -> Note:
    tail = 0.18
    n = _hold_tail(n_held / SR, tail)
    vib = dsp.vibrato_curve(freq, n, 5.4, 8.0, delay_s=0.5)
    st, _ = _multivoice_saw(1.0, n, 1, 0.0, rng)  # shape only
    raw = np.zeros(n)
    for i in range(voices):
        f = vib * 2 ** (((i - (voices - 1) / 2) * cents) / 1200.0)
        raw += dsp.osc_saw(f, n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
    raw /= voices
    t = dsp.tsec(n)
    cutoff = 500 + (bright * 5500 * (0.5 + 0.5 * vel)) * (1 - np.exp(-t / max(0.03, attack))) * (0.55 + 0.45 * np.exp(-t / 0.8))
    tone = dsp.drive(dsp.swept_lowpass(raw, np.clip(cutoff, 200, 12000), segments=18), 1.8, 0.5)
    tone = dsp.formants(tone, formant)
    breath = dsp.bandpass(dsp.noise(n, rng), 2000.0, 7000.0) * np.exp(-t / 0.05) * 0.12
    env = _env_curve(n_held, attack, 0.25, 0.88, 0.12)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.widen(dsp.stereo(dsp.fade_edges(((tone + breath) * env).astype(FLOAT), 1.0, 8.0), 0.0), 1.15) * 0.55


def brass_section(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    return _brass(freq, n_held, vel, rng, bright=0.75, voices=3, cents=6.0, formant=[(900.0, 4.0, 5.0), (2400.0, 3.5, 5.0)], attack=0.055)


def french_horn(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    return _brass(freq, n_held, vel, rng, bright=0.4, voices=2, cents=4.0, formant=[(600.0, 5.0, 5.0), (1500.0, 2.5, 5.0)], attack=0.08) * 1.1


def trumpet(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    return _brass(freq, n_held, vel, rng, bright=1.1, voices=2, cents=3.0, formant=[(1200.0, 5.0, 6.0), (2700.0, 4.0, 6.0)], attack=0.04) * 0.85


# ---------------------------------------------------------------- bass
def bass_acoustic(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Upright bass: thump with a pitch drop, sine + triangle, woody decay."""
    tail = 0.25
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    f = freq * (1 + 0.08 * np.exp(-t / 0.03))
    tone = dsp.osc_sine(f, n).astype(np.float64) * 0.8 + 0.35 * dsp.osc_triangle(f, n).astype(np.float64)
    thump = dsp.lowpass(dsp.noise(n, rng), 300.0) * np.exp(-t / 0.012) * 0.5
    env = _env_curve(n_held, 0.004, 0.7, 0.6, 0.12)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges(((tone + thump) * env).astype(FLOAT), 0.5, 6.0), 0.0) * 0.9


def bass_electric(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.1
    n = _hold_tail(n_held / SR, tail)
    raw = dsp.osc_saw(freq, n).astype(np.float64) * 0.7 + dsp.osc_sine(freq, n).astype(np.float64) * 0.7
    cut = 300 + 4200 * vel * np.exp(-dsp.tsec(n) / 0.12)
    tone = dsp.drive(dsp.swept_lowpass(raw, np.clip(cut, 150, 6000), segments=16), 1.6, 0.4)
    env = _env_curve(n_held, 0.003, 0.6, 0.7, 0.08)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges((tone * env).astype(FLOAT), 0.5, 4.0), 0.0) * 0.85


def synth_bass(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.12
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    saw = dsp.osc_saw(freq * 2, n).astype(np.float64)
    sub = np.sin(2 * np.pi * freq * t)
    cut = 200 + 2600 * vel * np.exp(-t / 0.18) + 300
    tone = 0.6 * dsp.swept_lowpass(saw, np.clip(cut, 150, 5000), segments=14) + 0.9 * sub
    env = _env_curve(n_held, 0.004, 0.45, 0.65, 0.1)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges((tone * env).astype(FLOAT), 0.5, 4.0), 0.0) * 0.85


# ---------------------------------------------------------------- synths / pads
def analog_pad(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.9
    n = _hold_tail(n_held / SR, tail)
    st, _ = _multivoice_saw(freq, n, 7, 11.0, rng, wobble=(0.17, 3.5))
    lfo = 1800 + 900 * np.sin(2 * np.pi * 0.11 * dsp.tsec(n) + rng.uniform(0, 6))
    out = np.stack([dsp.swept_lowpass(st[:, 0], lfo, segments=16), dsp.swept_lowpass(st[:, 1], lfo, segments=16)], axis=1)
    env = _env_curve(n_held, 0.9, 0.6, 0.85, 1.2)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.fade_edges(out * env[:, None], 2.0, 20.0) * 0.4


def soft_pad(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.8
    n = _hold_tail(n_held / SR, tail)
    L = np.zeros(n)
    R = np.zeros(n)
    for i, cents in enumerate((-7.0, 0.0, 7.0)):
        v = dsp.osc_triangle(freq * 2 ** (cents / 1200), n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        pan = (i - 1) / 2 * 0.8
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v
        R += np.sin(th) * v
    out = dsp.chorus(np.stack([L, R], axis=1).astype(FLOAT) / 3, rate_hz=0.35, depth_ms=3.0)
    env = _env_curve(n_held, 0.7, 0.5, 0.9, 1.0)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.fade_edges(out * env[:, None], 2.0, 20.0) * 0.5


def strings_synth(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """80s PWM strings: pulse with a slow width LFO, bright ensemble."""
    tail = 0.5
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    width = 0.3 + 0.2 * np.sin(2 * np.pi * 0.3 * t + rng.uniform(0, 6))
    wcurve = np.clip(0.5 + 0.2 * np.sin(2 * np.pi * 0.3 * t), 0.1, 0.9)
    a = dsp.osc_pulse(freq, n, width=0.3)
    b = dsp.osc_pulse(freq * 1.004, n, width=0.7)
    out = dsp.widen(dsp.stereo((0.5 * a + 0.5 * b).astype(FLOAT), 0.0), 1.3)
    out = np.stack([dsp.peaking(out[:, 0], 2000.0, 3.0), dsp.peaking(out[:, 1], 2000.0, 3.0)], axis=1)
    env = _env_curve(n_held, 0.25, 0.4, 0.85, 0.4)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.fade_edges((0.6 * out + 0.4 * dsp.stereo(a, 0.0)).astype(FLOAT) * env[:, None], 2.0, 15.0) * 0.4


def arp_synth(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.25
    n = _hold_tail(n_held / SR, tail)
    raw = (dsp.osc_pulse(freq, n, 0.25).astype(np.float64) + 0.5 * dsp.osc_pulse(freq * 1.006, n, 0.75).astype(np.float64)) * 0.6
    cut = np.geomspace(600 + 9000 * vel, 500, n)
    tone = dsp.swept_lowpass(raw, cut, segments=16)
    env = _env_curve(n_held, 0.002, 0.35, 0.5, 0.12)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges((tone * env).astype(FLOAT), 0.3, 5.0), 0.0) * 0.7


def saw_lead(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.15
    n = _hold_tail(n_held / SR, tail)
    vib = dsp.vibrato_curve(freq, n, 5.8, 9.0, delay_s=0.2)
    L = np.zeros(n)
    R = np.zeros(n)
    for i, cents in enumerate((-6.0, 0.0, 6.0)):
        v = dsp.osc_saw(vib * 2 ** (cents / 1200), n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        pan = (i - 1) / 1.2
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v
        R += np.sin(th) * v
    tone = dsp.drive(np.stack([L, R], axis=1) / 3, 1.4, 0.6).astype(FLOAT)
    tone = np.stack([dsp.lowpass(tone[:, 0], 7000.0), dsp.lowpass(tone[:, 1], 7000.0)], axis=1)
    env = _env_curve(n_held, 0.01, 0.3, 0.8, 0.1)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.fade_edges(tone * env[:, None] * 0.6, 1.0, 8.0)


def square_lead(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    tail = 0.1
    n = _hold_tail(n_held / SR, tail)
    vib = dsp.vibrato_curve(freq, n, 6.0, 7.0, delay_s=0.15)
    raw = dsp.osc_pulse(vib, n, 0.5).astype(np.float64) * 0.5
    tone = dsp.peaking(dsp.lowpass(raw, 6500.0), 3000.0, 2.0)
    env = _env_curve(n_held, 0.004, 0.25, 0.75, 0.08)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges((tone * env).astype(FLOAT), 0.5, 5.0), 0.0) * 0.7


def drone(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Sustained root + fifth + octave sines with slow beating and filtered air."""
    tail = 1.5
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * t) + 0.6 * np.sin(2 * np.pi * freq * 1.5 * t + 0.1) + 0.4 * np.sin(2 * np.pi * freq * 2 * t + 0.7)
    out += 0.3 * np.sin(2 * np.pi * freq * 1.003 * t)  # ~0.3 Hz beating
    air = dsp.lowpass(dsp.noise(n, rng, "pink"), 700.0) * 0.06
    env = _env_curve(n_held, 1.2, 0.5, 0.95, 1.5)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges(((out * 0.35 + air) * env).astype(FLOAT), 5.0, 50.0), 0.0) * (0.8 + 0.2 * vel)


def shimmer(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """High cluster of detuned sines with slow tremolo (air, sparkle)."""
    tail = 1.2
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    out = np.zeros(n)
    for i, m in enumerate((2.0, 3.0, 4.0, 6.0)):
        out += 0.25 * np.sin(2 * np.pi * freq * m * (1 + 0.001 * i) * t) * (0.6 + 0.4 * np.sin(2 * np.pi * (0.9 + 0.3 * i) * t + i))
    env = _env_curve(n_held, 0.8, 0.5, 0.9, 1.2)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.widen(dsp.stereo((out * env).astype(FLOAT), 0.0), 1.5) * 0.35


def air_texture(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> Note:
    """Filtered noise bed (wind / room) tuned to the key: slow bandpass sweeps around the root."""
    tail = 0.8
    n = _hold_tail(n_held / SR, tail)
    t = dsp.tsec(n)
    centre = freq * (2 + 1.5 * np.sin(2 * np.pi * 0.07 * t + 1.0))
    src = dsp.noise(n, rng, "pink")
    low = dsp.bandpass(src, 150.0, 900.0) * 0.4
    moving = dsp.bandpass(src, 1200.0, 3200.0) * (0.3 + 0.3 * np.sin(2 * np.pi * 0.05 * t))
    env = _env_curve(n_held, 1.0, 0.5, 0.9, 1.2)[:n]
    if len(env) < n:
        env = np.concatenate([env, np.zeros(n - len(env))])
    return dsp.stereo(dsp.fade_edges(((low + moving) * env).astype(FLOAT), 10.0, 60.0), 0.0) * 0.5




# ---------------------------------------------------------------- registry
@dataclass(frozen=True)
class InstrumentDef:
    name: str
    family: str
    description: str
    lo: int  # lowest midi note
    hi: int  # highest midi note
    reverb: float  # natural reverb send (0..1)
    pan: float = 0.0
    delay: float = 0.0
    tags: list[str] = field(default_factory=list)


Registry = dict[str, InstrumentDef]

INSTRUMENTS: Registry = {}


def _reg(name: str, family: str, description: str, lo: int, hi: int, reverb: float, pan: float = 0.0, delay: float = 0.0, tags: list[str] | None = None) -> None:
    INSTRUMENTS[name] = InstrumentDef(name, family, description, lo, hi, reverb, pan, delay, tags or [])


_reg("grand_piano", "keys", "Concert grand: inharmonic partials, per-partial decay, hammer noise, double-string shimmer", 21, 108, 0.28, 0.0, 0.0, ["acoustic", "melodic", "chords", "solo"])
_reg("electric_piano", "keys", "Tine FM piano with soft auto-pan (Rhodes-style)", 24, 100, 0.25, 0.0, 0.0, ["electric", "melodic", "chords", "lofi"])
_reg("warm_sine_keys", "keys", "Round sine keys with a gentle attack (DX-ish)", 36, 96, 0.25, 0.0, 0.0, ["soft", "melodic", "chords"])
_reg("synth_keys", "keys", "Detuned saw keys through a low-pass (analog poly-synth)", 36, 96, 0.22, 0.0, 0.0, ["synth", "melodic", "chords"])
_reg("organ", "keys", "Drawbar organ with key click", 36, 96, 0.3, 0.0, 0.0, ["electric", "sustained", "gospel", "cinematic"])
_reg("harpsichord", "keys", "Bright plucked harpsichord", 36, 96, 0.3, 0.1, 0.0, ["acoustic", "baroque", "plucked"])
_reg("celesta", "keys", "Bell-like mallet celesta", 48, 96, 0.4, 0.15, 0.0, ["magical", "light", "fantasy"])
_reg("music_box", "keys", "Delicate music box", 72, 108, 0.4, -0.2, 0.0, ["delicate", "childlike"])
_reg("string_ensemble", "strings", "Section strings: detuned bowed saws with vibrato, bow noise, wide stereo", 36, 96, 0.4, 0.0, 0.0, ["acoustic", "sustained", "cinematic", "warm"])
_reg("solo_violin", "strings", "Solo violin with formants and vibrato", 55, 100, 0.35, 0.0, 0.0, ["acoustic", "melodic", "expressive"])
_reg("cello", "strings", "Dark solo cello line", 36, 76, 0.35, -0.1, 0.0, ["acoustic", "dark", "cinematic"])
_reg("choir_aah", "voices", "Formant-synthesised choir 'ah' with vibrato", 48, 84, 0.55, 0.0, 0.0, ["vocal", "epic", "cinematic", "ambient"])
_reg("harp", "pluck", "Concert harp: additive pluck with fast high-partial decay", 24, 103, 0.4, 0.1, 0.0, ["acoustic", "arp", "dreamy"])
_reg("pizzicato", "pluck", "Pizzicato strings (Karplus-Strong)", 36, 84, 0.25, 0.0, 0.0, ["acoustic", "rhythmic"])
_reg("guitar_acoustic", "pluck", "Steel-string guitar with body resonance", 40, 88, 0.25, 0.0, 0.0, ["acoustic", "folk", "strum"])
_reg("guitar_electric", "pluck", "Electric guitar through a cabinet", 40, 91, 0.2, 0.05, 0.0, ["electric", "rock"])
_reg("pluck", "synth", "Synth pluck with a fast filter decay", 36, 96, 0.3, 0.0, 0.15, ["synth", "arp", "electronic"])
_reg("xylophone", "mallet", "Hard mallet xylophone", 53, 108, 0.3, 0.1, 0.0, ["bright", "playful"])
_reg("marimba", "mallet", "Warm wooden marimba", 48, 96, 0.3, -0.1, 0.0, ["warm", "playful"])
_reg("vibraphone", "mallet", "Vibraphone with tremolo", 48, 96, 0.4, 0.0, 0.0, ["jazz", "dreamy"])
_reg("bell", "mallet", "Inharmonic church bell", 48, 96, 0.5, 0.0, 0.0, ["sacred", "cinematic"])
_reg("glass_harp", "mallet", "Glass harp: pure ringing partials", 60, 108, 0.45, 0.1, 0.0, ["crystalline"])
_reg("steel_drum", "mallet", "Steel pan partials with stick strike", 48, 96, 0.25, 0.0, 0.0, ["tropical", "playful"])
_reg("flute", "wind", "Breathy flute with vibrato and chiff", 60, 96, 0.35, 0.08, 0.0, ["acoustic", "melodic", "air"])
_reg("pan_flute", "wind", "Andean pan flute with breath chiff", 60, 96, 0.4, 0.12, 0.0, ["world", "melodic"])
_reg("clarinet", "wind", "Hollow odd-harmonic clarinet", 50, 91, 0.3, -0.1, 0.0, ["acoustic", "woodwind"])
_reg("brass_section", "brass", "Detuned brass with filter sweep and formants", 40, 84, 0.3, 0.0, 0.0, ["epic", "cinematic", "heroic"])
_reg("french_horn", "brass", "Round heroic horn", 34, 77, 0.35, -0.1, 0.0, ["cinematic", "heroic"])
_reg("trumpet", "brass", "Bright trumpet", 54, 94, 0.3, 0.1, 0.0, ["bright", "jazz", "fanfare"])
_reg("bass_acoustic", "bass", "Upright bass with thump", 28, 64, 0.08, 0.0, 0.0, ["acoustic", "jazz", "lofi"])
_reg("bass_electric", "bass", "Electric bass with pick-up drive", 28, 67, 0.05, 0.0, 0.0, ["electric", "groove"])
_reg("synth_bass", "bass", "Sub sine plus filtered saw", 24, 64, 0.02, 0.0, 0.0, ["synth", "electronic", "deep"])
_reg("analog_pad", "pad", "Seven-voice super-saw pad with slow filter drift", 24, 84, 0.35, 0.0, 0.0, ["synth", "sustained", "wide"])
_reg("soft_pad", "pad", "Triangle pad with chorus", 24, 84, 0.4, 0.0, 0.0, ["soft", "sustained"])
_reg("strings_synth", "pad", "80s PWM ensemble strings", 36, 84, 0.3, 0.0, 0.0, ["retro", "sustained"])
_reg("arp_synth", "synth", "Pulse arpeggiator voice with filter pluck", 36, 96, 0.3, 0.0, 0.2, ["electronic", "arp"])
_reg("saw_lead", "lead", "Unison saw lead with vibrato", 48, 96, 0.25, 0.0, 0.2, ["synth", "melodic", "uplifting"])
_reg("square_lead", "lead", "Clean pulse lead", 48, 96, 0.25, 0.0, 0.2, ["chip", "melodic", "playful"])
_reg("drone", "texture", "Root/fifth drone with slow beating and air", 24, 60, 0.3, 0.0, 0.0, ["ambient", "dark"])
_reg("shimmer", "texture", "High sine cluster with tremolo", 60, 96, 0.5, 0.0, 0.0, ["ambient", "sparkle"])
_reg("air_texture", "texture", "Key-tuned noise bed (wind / room)", 24, 60, 0.4, 0.0, 0.0, ["ambient", "texture"])

_SYNTH: dict[str, callable] = {}  # type: ignore[type-arg]
for _n in INSTRUMENTS:
    _SYNTH[_n] = globals()[_n]  # each registry name matches its synthesis function


def list_instruments() -> list[dict]:
    return [{"name": d.name, "family": d.family, "description": d.description, "range": [d.lo, d.hi], "reverbSend": d.reverb, "pan": d.pan, "delaySend": d.delay, "tags": d.tags} for d in INSTRUMENTS.values()]


_CACHE: dict[tuple, Note] = {}
_CACHE_LIMIT = 1600


def stable_seed(key: object) -> int:
    """Deterministic 32-bit seed for a cache key. Python's hash() of tuples/strings/floats is salted per process
    (PYTHONHASHSEED), so seeding a Generator with it made two renders of the same manifest sound different."""
    import hashlib

    return int.from_bytes(hashlib.blake2b(repr(key).encode("utf-8"), digest_size=4).digest(), "little")



def play(name: str, midi: float, dur_s: float, velocity: float = 0.8, seed: int = 1, *, cache: bool = True) -> Note:
    """Synthesise (and cache) a note. Returns stereo float32 with the natural release tail included."""
    if name not in INSTRUMENTS:
        raise KeyError(f"Unknown instrument '{name}'. Known: {', '.join(sorted(INSTRUMENTS))}")
    d = INSTRUMENTS[name]
    midi = float(min(max(midi, d.lo - 2), d.hi + 2))
    vq = round(min(max(velocity, 0.05), 1.0) * 8) / 8  # 8 velocity levels: keeps the note cache effective
    dq = round(min(max(dur_s, 0.02), 12.0), 2)
    key = (name, midi, vq, dq)
    if cache and key in _CACHE:
        return _CACHE[key]
    n_held = int(round(dq * SR))
    rng = np.random.default_rng(stable_seed(key) ^ seed)
    out = _SYNTH[name](dsp.midi_hz(midi), n_held, vq, rng)
    out = np.asarray(out, dtype=FLOAT)
    if out.ndim == 1:
        out = dsp.stereo(out, d.pan)
    out = _soft_release(out)
    pk = float(np.max(np.abs(out))) if out.size else 0.0
    if pk > 0.99:  # per-note ceiling (tracks are levelled by instrument_gain when mixed)
        out = (out * (0.99 / pk)).astype(FLOAT)
    if cache:
        if len(_CACHE) >= _CACHE_LIMIT:
            for k in list(_CACHE)[: _CACHE_LIMIT // 4]:  # FIFO eviction
                _CACHE.pop(k, None)
        _CACHE[key] = out
    return out


_GAIN_CACHE: dict[str, float] = {}


def _soft_release(x: np.ndarray, sr: int = SR) -> np.ndarray:
    """Ring out a note that still has energy at the end of its buffer: mallets, plucks and bells are cut by
    their (short) release tail while still ringing, with only a micro fade against the click. A 45 ms cosine
    release replaces that when the last 12 ms are louder than -50 dB of the note's own peak."""
    n = x.shape[0]
    w = max(2, int(0.012 * sr))
    fo = min(n // 2, int(0.045 * sr))
    if fo < 8:
        return x
    tail = x[-w:]
    level = float(np.max(np.abs(tail)))
    ref = float(np.max(np.abs(x))) if x.size else 0.0
    if level <= 1e-4 or ref <= 0.0 or level < 0.003 * ref:
        return x
    ramp = (0.5 + 0.5 * np.cos(np.linspace(0.0, math.pi, fo, dtype=np.float32))).astype(FLOAT)
    x[-fo:] *= ramp[..., None] if x.ndim == 2 else ramp
    return x



def instrument_gain(name: str) -> float:
    """Level-matching gain so every instrument sits at the same RMS for the same musical input.
    Determined once per instrument from a reference note (A4, 0.5 s, velocity 0.8)."""
    if name not in _GAIN_CACHE:
        ref = play(name, 69, 0.5, 0.8, 1, cache=False)
        rms = float(np.sqrt(np.mean(np.square(ref, dtype=np.float64)))) + 1e-9
        _GAIN_CACHE[name] = float(np.clip(dsp.db_to_lin(-18.0) / rms, 0.2, 12.0))
    return _GAIN_CACHE[name]


# volume 2 (v3.5): 32 more timbres, registered into this module's registry at import time
import sys as _sys  # noqa: E402

from . import instruments_extra as _instruments_extra  # noqa: E402

_instruments_extra.register(_sys.modules[__name__])
