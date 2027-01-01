"""Instrument library, volume 2 — 32 more synthesised timbres built on the v3.5 DSP (resonant filter sweeps,
studio reverb, pitch glide). Same contract as `instruments.py`: `fn(freq, n_held, vel, rng) -> (n, 2) float32`
stereo, held `n_held` samples plus the natural release tail. Registered into the shared registry by
`register()` (called at the bottom of `instruments.py`), so every downstream consumer — arrangement, catalogue,
MCP `list_instruments`, tests — sees them automatically."""
from __future__ import annotations

import math

import numpy as np

from . import dsp
from .dsp import FLOAT, SR


def _tail(n_held: int, tail_s: float) -> int:
    return int(round(n_held + tail_s * SR))


def _rel(n: int, held: int, tau: float) -> np.ndarray:
    r = np.ones(n)
    if held < n:
        r[held:] = np.exp(-np.arange(n - held) / (tau * SR))
    return r


def _adsr(n: int, held: int, a: float, d: float, s: float, r: float) -> np.ndarray:
    env = dsp.ADSR(a, d, s, r).curve(held / SR, tail_s=r)[:n]
    return np.concatenate([env, np.zeros(max(0, n - len(env)))]) if len(env) < n else env


def _st(mono: np.ndarray, pan: float = 0.0, width: float = 1.0) -> np.ndarray:
    return dsp.widen(dsp.stereo(dsp.fade_edges(mono.astype(FLOAT), 0.5, 8.0), pan), width)


# ---------------------------------------------------------------- basses
def reese_bass(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Detuned saw pair with a slow LFO on the filter — the drum-and-bass / dubstep 'reese' growl."""
    n = _tail(n_held, 0.25)
    t = dsp.tsec(n)
    a = dsp.osc_saw(freq * 2 ** (-9 / 1200), n).astype(np.float64)
    b = dsp.osc_saw(freq * 2 ** (9 / 1200), n, phase0=0.37).astype(np.float64)
    c = dsp.osc_saw(freq * 2 ** (4 / 1200), n, phase0=0.71).astype(np.float64)
    raw = (0.5 * a + 0.5 * b + 0.25 * c) * (0.6 + 0.4 * vel)
    cut = 420 + 900 * (0.5 + 0.5 * np.sin(2 * np.pi * 0.8 * t + 0.4)) * (0.5 + 0.5 * vel)
    tone = dsp.resonant_sweep(raw, np.clip(cut, 150, 4000), 2.2)
    tone = dsp.tape_sat(tone, 1.6 + vel, 0.5)
    env = _adsr(n, n_held, 0.006, 0.3, 0.8, 0.12)
    return _st(tone * env, 0.0, 1.25) * 0.8


def sub_808(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """808 bass: sine with a pitch drop at the attack, driven hard so it has harmonics on small speakers."""
    n = _tail(n_held, 0.35)
    t = dsp.tsec(n)
    f = freq * (1 + 0.35 * np.exp(-t / 0.035))
    body = dsp.osc_sine(f, n).astype(np.float64) * (0.7 + 0.4 * vel)
    body = dsp.tape_sat(body, 2.4, 0.7)
    click = dsp.highpass(dsp.noise(n, rng), 1800.0) * np.exp(-t / 0.006) * 0.2
    env = _adsr(n, n_held, 0.003, 0.4, 0.75, 0.1)
    return _st((body + click) * env, 0.0, 0.0) * 0.9


def fm_bass(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """2-operator FM bass (DX-style): bright attack that settles into a round sustain."""
    n = _tail(n_held, 0.15)
    t = dsp.tsec(n)
    index = 2.6 * vel * np.exp(-t / 0.18) + 0.5
    car = np.sin(2 * np.pi * freq * t + index * np.sin(2 * np.pi * freq * 2.0 * t))
    sub = np.sin(2 * np.pi * freq * t) * 0.5
    env = _adsr(n, n_held, 0.004, 0.3, 0.8, 0.08)
    return _st(dsp.tape_sat(car + sub, 1.3, 0.4) * env, 0.0, 0.0) * 0.85


def wobble_bass(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Dubstep wobble: a saw stack through a resonant filter opened and closed by an LFO."""
    n = _tail(n_held, 0.3)
    t = dsp.tsec(n)
    raw = sum(dsp.osc_saw(freq * 2 ** (c / 1200), n, phase0=rng.uniform(0, 1)).astype(np.float64) for c in (-7, 0, 7)) / 3
    rate = 4.0 + 4.0 * vel
    lfo = 0.5 + 0.5 * np.sin(2 * np.pi * rate * t - np.pi / 2)
    cut = 180 + 2600 * lfo**1.6
    tone = dsp.resonant_sweep(raw, cut, 5.0 + 4 * lfo)
    env = _adsr(n, n_held, 0.01, 0.2, 0.85, 0.12)
    return _st(dsp.tape_sat(tone, 1.5, 0.4) * env, 0.0, 1.1) * 0.8


# ---------------------------------------------------------------- leads
def acid_lead(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """303-style acid lead: saw through a resonant sweep that slides with velocity and a slow accent curve."""
    n = _tail(n_held, 0.18)
    t = dsp.tsec(n)
    saw = dsp.osc_saw(freq, n).astype(np.float64)
    cut = 300 + 5200 * vel * np.exp(-t / 0.22) + 900 * (0.5 + 0.5 * np.sin(2 * np.pi * 0.35 * t + 1.1))
    q = 6 + 6 * np.exp(-t / 0.5)
    tone = dsp.resonant_sweep(saw, np.clip(cut, 120, 9000), q, segments=64)
    env = _adsr(n, n_held, 0.003, 0.2, 0.7, 0.08)
    return _st(dsp.tape_sat(tone, 1.7, 0.5) * env, 0.05, 1.0) * 0.7


def hoover_lead(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Hoover: dense detuned saw stack with a pitch swoop at the attack and a comb-filter 'breath'."""
    n = _tail(n_held, 0.2)
    t = dsp.tsec(n)
    glide = 1 + 0.08 * np.exp(-t / 0.12)
    L = np.zeros(n); R = np.zeros(n)
    for i, cents in enumerate((-14, -7, 0, 7, 14)):
        v = dsp.osc_saw(freq * glide * 2 ** (cents / 1200), n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        pan = (i - 2) / 2
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v; R += np.sin(th) * v
    st = np.stack([L, R], axis=1) / 5
    d = min(n - 1, int(0.0045 * SR))
    comb = np.concatenate([np.zeros((d, 2)), st[: n - d]]) * 0.35
    st = dsp.lowpass((st + comb).astype(FLOAT), 7500.0, 1)
    env = _adsr(n, n_held, 0.02, 0.3, 0.8, 0.15)
    return dsp.fade_edges(st * env[:, None], 1.0, 10.0) * 0.5 * (0.7 + 0.3 * vel)


def supersaw_lead(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Seven-voice supersaw lead with chorus width — the main-stage EDM lead."""
    n = _tail(n_held, 0.25)
    L = np.zeros(n); R = np.zeros(n)
    for i, cents in enumerate((-17, -11, -5, 0, 5, 11, 17)):
        v = dsp.osc_saw(freq * 2 ** (cents / 1200), n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        pan = (i - 3) / 3 * 0.8
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v; R += np.sin(th) * v
    st = np.stack([L, R], axis=1) / 7
    st = dsp.chorus(st.astype(FLOAT), rate_hz=0.5, depth_ms=3.0)
    st = np.stack([dsp.peaking(st[:, 0], 3000.0, 2.0), dsp.peaking(st[:, 1], 3000.0, 2.0)], axis=1)
    env = _adsr(n, n_held, 0.012, 0.25, 0.8, 0.12)
    return dsp.fade_edges(st * env[:, None], 1.0, 10.0) * 0.55 * (0.75 + 0.25 * vel)


def theremin(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Theremin: pure sine with continuous vibrato, a breathy halo and a portamento-like glide in."""
    n = _tail(n_held, 0.5)
    t = dsp.tsec(n)
    glide = freq * (1 + 0.06 * np.exp(-t / 0.09))
    vib = dsp.vibrato_curve(glide, n, 5.5, 14.0, delay_s=0.15)
    tone = dsp.osc_sine(vib, n).astype(np.float64)
    halo = dsp.osc_sine(vib * 2.0, n).astype(np.float64) * 0.08 * vel
    air = dsp.bandpass(dsp.noise(n, rng), 2000.0, 6000.0) * 0.03
    env = _adsr(n, n_held, 0.08, 0.2, 0.9, 0.35)
    return _st((tone + halo + air) * env, 0.1, 1.1) * 0.7


def chiptune_lead(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Pulse-wave chip lead with a fast arpeggio shimmer between root, fifth and octave."""
    n = _tail(n_held, 0.1)
    t = dsp.tsec(n)
    step = np.floor(t * 24) % 3
    mult = np.choose(step.astype(int), [1.0, 1.5, 2.0])
    ph = np.cumsum(freq * mult) / SR
    y = np.where((ph % 1.0) < 0.25, 1.0, -1.0)
    env = _adsr(n, n_held, 0.004, 0.15, 0.6, 0.06)
    return _st(y * env, 0.0, 0.0) * 0.5 * (0.7 + 0.3 * vel)


# ---------------------------------------------------------------- keys / mallets
def glockenspiel(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    n = int(1.8 * SR)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * t) * np.exp(-t / 1.2)
    out += 0.25 * np.sin(2 * np.pi * freq * 2.76 * t) * np.exp(-t / 0.4)
    out += 0.12 * np.sin(2 * np.pi * freq * 5.4 * t) * np.exp(-t / 0.15)
    mallet = dsp.bandpass(dsp.noise(n, rng), 3500.0, 12000.0) * np.exp(-t / 0.002) * 0.35 * (0.5 + 0.5 * vel)
    return dsp.stereo(dsp.fade_edges((out + mallet).astype(FLOAT), 0.1, 30.0), 0.12) * 0.6 * (0.7 + 0.3 * vel)


def kalimba(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Thumb piano: a bright click on a short, slightly detuned tine with a fast-decaying overtone."""
    n = int(1.2 * SR)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * t) * np.exp(-t / 0.6)
    out += 0.4 * np.sin(2 * np.pi * freq * 3.05 * t) * np.exp(-t / 0.18)
    out += 0.2 * np.sin(2 * np.pi * freq * 6.2 * t) * np.exp(-t / 0.06)
    click = dsp.bandpass(dsp.noise(n, rng), 2500.0, 9000.0) * np.exp(-t / 0.003) * 0.5 * (0.5 + 0.5 * vel)
    return dsp.stereo(dsp.fade_edges((out + click).astype(FLOAT), 0.1, 20.0), -0.1) * 0.55


def toy_piano(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Toy piano: small, bright, slightly out-of-tune partials with a metallic rattle."""
    n = _tail(n_held, 1.0)
    t = dsp.tsec(n)
    out = np.sin(2 * np.pi * freq * 1.002 * t) * np.exp(-t / 0.9)
    out += 0.5 * np.sin(2 * np.pi * freq * 2.01 * t) * np.exp(-t / 0.5)
    out += 0.3 * np.sin(2 * np.pi * freq * 3.98 * t) * np.exp(-t / 0.3)
    out += 0.15 * np.sin(2 * np.pi * freq * 6.9 * t) * np.exp(-t / 0.12)
    rattle = dsp.bandpass(dsp.noise(n, rng), 3000.0, 8000.0) * (0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 180 * t))) * np.exp(-t / 0.03) * 0.15
    rel = _rel(n, n_held, 0.08)
    return dsp.stereo(dsp.fade_edges(((out + rattle) * rel).astype(FLOAT), 0.3, 15.0), 0.0) * 0.6


def fm_bells(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """DX bells: 4-op style cascaded FM with a long, glassy decay and a soft attack transient."""
    n = int(3.0 * SR)
    t = dsp.tsec(n)
    m1 = np.sin(2 * np.pi * freq * 3.5 * t) * 2.0 * np.exp(-t / 0.6)
    m2 = np.sin(2 * np.pi * freq * 1.0 * t + m1) * 1.5 * np.exp(-t / 1.2)
    car = np.sin(2 * np.pi * freq * t + m2)
    out = car * np.exp(-t / 1.6)
    strike = dsp.bandpass(dsp.noise(n, rng), 4000.0, 12000.0) * np.exp(-t / 0.004) * 0.2
    return dsp.stereo(dsp.fade_edges((out + strike).astype(FLOAT), 0.3, 60.0), 0.0) * 0.5 * (0.6 + 0.4 * vel)


def dulcimer(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Hammered dulcimer: two slightly detuned strings struck with a hard mallet."""
    n = int(2.0 * SR)
    t = dsp.tsec(n)
    y1 = dsp.karplus_strong(freq, 2.0, 0.85, 0.995, rng)
    y2 = dsp.karplus_strong(freq * 1.003, 2.0, 0.85, 0.995, rng)
    y = (y1 + y2) * 0.5
    mallet = dsp.bandpass(dsp.noise(n, rng), 1500.0, 7000.0) * np.exp(-t / 0.003) * 0.4 * (0.5 + 0.5 * vel)
    return dsp.stereo(dsp.fade_edges((y + mallet).astype(FLOAT), 0.1, 40.0), 0.0) * 0.55 * (0.7 + 0.3 * vel)


def santur(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Santur: bright struck strings with a long shimmer, played with two mallets."""
    n = int(2.4 * SR)
    y = dsp.karplus_strong(freq, 2.4, 0.92, 0.9965, rng) * 0.6 + dsp.karplus_strong(freq * 1.5, 2.4, 0.9, 0.996, rng) * 0.25
    y = dsp.peaking(y, 3500.0, 4.0, 2.0)
    return dsp.stereo(dsp.fade_edges(y, 0.1, 60.0), 0.1) * 0.5 * (0.7 + 0.3 * vel)


def upright_piano(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Upright piano: woody, slightly detuned, with a softer hammer than the concert grand."""
    n = _tail(n_held, 1.8)
    t = dsp.tsec(n)
    out = np.zeros(n)
    for k in range(1, int(min(18, 8000 / freq)) + 1):
        fk = freq * k * math.sqrt(1 + 0.0009 * k * k)
        amp = 1.0 if k == 1 else (1 / k**1.6) * (0.3 + 0.7 * vel)
        out += amp * np.exp(-t / (2.2 / k**0.8)) * np.sin(2 * np.pi * fk * t)
        if k <= 3:
            out += 0.35 * amp * np.exp(-t / (2.2 / k**0.8)) * np.sin(2 * np.pi * fk * 1.0015 * t + 0.5)
    wood = dsp.bandpass(dsp.noise(n, rng), 300.0, 1800.0) * np.exp(-t / 0.01) * 0.2 * vel
    rel = _rel(n, n_held, 0.12)
    midi = 69 + 12 * np.log2(freq / 440)
    pan = -0.35 + 0.7 * min(1.0, max(0.0, (midi - 24) / 84))
    return dsp.stereo(dsp.fade_edges(((out + wood) * rel).astype(FLOAT), 0.5, 10.0), pan) * 0.6


def wurlitzer(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Wurlitzer electric piano: barky tine with a treble 'ping' and a touch of distortion."""
    n = _tail(n_held, 0.9)
    t = dsp.tsec(n)
    mod = np.sin(2 * np.pi * freq * 2.0 * t) * 1.2 * vel * np.exp(-t / 0.25)
    car = np.sin(2 * np.pi * freq * t + mod)
    bark = dsp.tape_sat(car.astype(FLOAT), 1.0 + 2.0 * vel, 0.5)
    ping = np.sin(2 * np.pi * freq * 4.0 * t) * 0.08 * np.exp(-t / 0.2) * vel
    rel = _rel(n, n_held, 0.2)
    return dsp.stereo(dsp.fade_edges((bark * (0.7 + 0.3 * np.exp(-t / 1.2)) + ping).astype(FLOAT) * rel, 1.0, 12.0), 0.08) * 0.75


# ---------------------------------------------------------------- plucks / strings
def koto(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Koto: bright nylon-ish string with a pluck 'twang' and a quick decay."""
    n = int(1.6 * SR)
    t = dsp.tsec(n)
    y = dsp.karplus_strong(freq, 1.6, 0.9, 0.993, rng)
    y = dsp.peaking(y, 2200.0, 5.0, 2.0)
    twang = np.sin(2 * np.pi * freq * 1.01 * t) * np.exp(-t / 0.08) * 0.3
    return dsp.stereo(dsp.fade_edges((y + twang).astype(FLOAT), 0.1, 40.0), 0.15) * 0.55 * (0.7 + 0.3 * vel)


def sitar(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Sitar: a buzzing jawari (saturation on the sustain) over sympathetic strings that ring along."""
    n = int(2.2 * SR)
    t = dsp.tsec(n)
    y = dsp.karplus_strong(freq, 2.2, 0.95, 0.996, rng)
    buzz = dsp.tape_sat(y, 3.5, 0.8)
    buzz = dsp.highpass(buzz, 200.0)
    sym = sum(dsp.karplus_strong(freq * m, 2.2, 0.5, 0.997, rng) * a for m, a in ((1.5, 0.18), (2.0, 0.12), (3.0, 0.06))) * 0.5
    return dsp.stereo(dsp.fade_edges((buzz + sym).astype(FLOAT), 0.2, 60.0), 0.0) * 0.5 * (0.7 + 0.3 * vel)


def banjo(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Banjo: bright, snappy, with a pronounced attack and a short body resonance."""
    n = int(1.2 * SR)
    t = dsp.tsec(n)
    y = dsp.karplus_strong(freq, 1.2, 0.95, 0.992, rng)
    y = dsp.peaking(dsp.peaking(y, 2500.0, 6.0, 1.5), 400.0, 4.0, 2.0)
    snap = dsp.bandpass(dsp.noise(n, rng), 2000.0, 9000.0) * np.exp(-t / 0.004) * 0.4 * (0.5 + 0.5 * vel)
    return dsp.stereo(dsp.fade_edges((y + snap).astype(FLOAT), 0.1, 30.0), -0.1) * 0.55 * (0.7 + 0.3 * vel)


def nylon_guitar(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Classical guitar: soft nylon pluck, warm body, gentle attack."""
    n = int(min(3.0, n_held / SR + 2.0) * SR)
    y = dsp.karplus_strong(freq, n / SR, 0.45 + 0.25 * vel, 0.997, rng)
    y = dsp.peaking(dsp.peaking(y, 110.0, 4.0, 2.0), 2400.0, 1.5, 1.5)
    rel = _rel(n, min(n, n_held), 0.1)
    return dsp.stereo(dsp.fade_edges((y * rel).astype(FLOAT), 0.5, 30.0), 0.0) * 0.6 * (0.75 + 0.25 * vel)


def mandolin(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Mandolin: paired strings with a tremolo-like shimmer and a choppy attack."""
    n = int(1.3 * SR)
    a = dsp.karplus_strong(freq * 1.002, 1.3, 0.9, 0.993, rng)
    b = dsp.karplus_strong(freq * 0.998, 1.3, 0.9, 0.993, rng)
    y = (a + b) * 0.5
    y = dsp.peaking(y, 3200.0, 5.0, 1.5)
    return dsp.stereo(dsp.fade_edges(y, 0.1, 30.0), 0.1) * 0.55 * (0.7 + 0.3 * vel)


# ---------------------------------------------------------------- winds / brass
def _reed(freq: float, n_held: int, vel: float, rng: np.random.Generator, *, cutoff: float, formant, breath: float, attack: float, odd: bool) -> np.ndarray:
    n = _tail(n_held, 0.15)
    vib = dsp.vibrato_curve(freq, n, 5.0, 9.0, delay_s=0.3)
    src = dsp.osc_square(vib, n) if odd else dsp.osc_saw(vib, n)
    tone = dsp.lowpass(src.astype(FLOAT), cutoff, 2).astype(np.float64)
    tone = dsp.formants(tone.astype(FLOAT), formant).astype(np.float64)
    br = dsp.bandpass(dsp.noise(n, rng), 1500.0, 7000.0) * breath * (0.6 + 0.4 * (1 - vel))
    env = _adsr(n, n_held, attack, 0.15, 0.88, 0.1)
    return _st(dsp.tape_sat(tone, 1.2, 0.3) + br, 0.05, 1.05) * 0.6 * env[:, None]


def saxophone(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    return _reed(freq, n_held, vel, rng, cutoff=4500.0, formant=[(1100.0, 5.0, 6.0), (2700.0, 4.0, 7.0), (4500.0, 2.0, 8.0)], breath=0.1, attack=0.035, odd=False)


def trombone(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _tail(n_held, 0.2)
    t = dsp.tsec(n)
    vib = dsp.vibrato_curve(freq, n, 4.6, 6.0, delay_s=0.45)
    raw = sum(dsp.osc_saw(vib * 2 ** (c / 1200), n, phase0=rng.uniform(0, 1)).astype(np.float64) for c in (-4, 4)) / 2
    cut = 400 + 2400 * (0.5 + 0.5 * vel) * (1 - np.exp(-t / 0.07))
    tone = dsp.swept_lowpass(raw, np.clip(cut, 200, 5000), segments=20)
    tone = dsp.formants(tone, [(600.0, 5.0, 5.0), (1200.0, 2.0, 6.0)]).astype(np.float64)
    env = _adsr(n, n_held, 0.06, 0.2, 0.9, 0.14)
    return _st(dsp.tape_sat(tone, 1.5, 0.5) * env, -0.05, 1.1) * 0.55


def tuba(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    n = _tail(n_held, 0.15)
    raw = dsp.osc_saw(freq, n).astype(np.float64)
    tone = dsp.lowpass(raw.astype(FLOAT), 700 + 600 * vel, 2).astype(np.float64)
    tone = dsp.formants(tone.astype(FLOAT), [(220.0, 5.0, 5.0), (450.0, 3.0, 6.0)]).astype(np.float64)
    env = _adsr(n, n_held, 0.045, 0.2, 0.9, 0.1)
    return _st(dsp.tape_sat(tone, 1.4, 0.5) * env, 0.0, 0.0) * 0.85


def ocarina(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Ocarina: hollow, breathy vessel flute."""
    n = _tail(n_held, 0.12)
    vib = dsp.vibrato_curve(freq, n, 5.2, 8.0, delay_s=0.2)
    tone = dsp.osc_sine(vib, n).astype(np.float64) + 0.12 * np.sin(2 * np.pi * np.cumsum(vib) / SR * 2)
    breath = dsp.bandpass(dsp.noise(n, rng), 1200.0, 6000.0) * (0.16 + 0.1 * (1 - vel))
    env = _adsr(n, n_held, 0.05, 0.1, 0.9, 0.09)
    return _st((tone + breath) * env, 0.1, 1.05) * 0.6


def recorder(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Recorder: pure, chiffy baroque flute with a breathy attack."""
    n = _tail(n_held, 0.1)
    t = dsp.tsec(n)
    tone = dsp.osc_sine(freq, n).astype(np.float64) + 0.08 * dsp.osc_sine(freq * 3.0, n).astype(np.float64)
    chiff = dsp.bandpass(dsp.noise(n, rng), 2500.0, 8000.0) * np.exp(-t / 0.03) * 0.25
    breath = dsp.bandpass(dsp.noise(n, rng), 1500.0, 6000.0) * 0.07
    env = _adsr(n, n_held, 0.03, 0.12, 0.9, 0.08)
    return _st((tone + chiff + breath) * env, 0.12, 1.0) * 0.6


def harmonica(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Harmonica: a comb of detuned reeds through a vocal 'cup' with a breathy edge."""
    n = _tail(n_held, 0.12)
    raw = sum(dsp.osc_pulse(freq * 2 ** (c / 1200), n, 0.4, phase0=rng.uniform(0, 1)).astype(np.float64) for c in (-6, 0, 6)) / 3
    cup = dsp.bandpass(raw.astype(FLOAT), 300.0, 4500.0).astype(np.float64)
    cup = dsp.formants(cup.astype(FLOAT), [(1200.0, 4.0, 8.0), (2400.0, 2.0, 8.0)]).astype(np.float64)
    breath = dsp.bandpass(dsp.noise(n, rng), 2000.0, 7000.0) * 0.06
    env = _adsr(n, n_held, 0.025, 0.1, 0.9, 0.1)
    return _st(dsp.tape_sat(cup, 1.5, 0.4) * env + breath * env, 0.0, 1.1) * 0.6


def accordion(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Accordion: musette-style double reeds with a wide detune (the 'wet' sound) and a bellows swell."""
    n = _tail(n_held, 0.12)
    L = np.zeros(n); R = np.zeros(n)
    for i, cents in enumerate((-16, 0, 16)):
        v = dsp.osc_saw(freq * 2 ** (cents / 1200), n, phase0=rng.uniform(0, 1)).astype(np.float64)
        pan = (i - 1) * 0.7
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v; R += np.sin(th) * v
    st = np.stack([L, R], axis=1) / 3
    st = np.stack([dsp.lowpass(st[:, 0].astype(FLOAT), 5200.0), dsp.lowpass(st[:, 1].astype(FLOAT), 5200.0)], axis=1)
    env = _adsr(n, n_held, 0.04, 0.1, 0.9, 0.1)
    return dsp.fade_edges(st * env[:, None], 1.0, 10.0) * 0.5


def shakuhachi(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Shakuhachi: breathy bamboo flute with a pitch dip at the attack and airy overtones."""
    n = _tail(n_held, 0.2)
    t = dsp.tsec(n)
    f = freq * (1 + 0.05 * np.exp(-t / 0.08)) * (1 + 0.004 * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - 0.3) / 0.3, 0, 1))
    tone = dsp.osc_sine(f, n).astype(np.float64)
    air = dsp.bandpass(dsp.noise(n, rng), 1500.0, 9000.0) * (0.18 + 0.12 * np.exp(-t / 0.2))
    env = _adsr(n, n_held, 0.06, 0.15, 0.9, 0.15)
    return _st((tone + air) * env, 0.08, 1.1) * 0.6


# ---------------------------------------------------------------- pads / voices
def _voice_vowel(freq: float, n_held: int, vel: float, rng: np.random.Generator, formants: list[tuple[float, float, float]], vib_rate: float, vib_cents: float, voices: int = 6) -> np.ndarray:
    n = _tail(n_held, 0.5)
    vib = dsp.vibrato_curve(freq, n, vib_rate, vib_cents, delay_s=0.35)
    L = np.zeros(n); R = np.zeros(n)
    for i in range(voices):
        f = vib * 2 ** (((i - (voices - 1) / 2) * 8.0 + rng.uniform(-3, 3)) / 1200)
        v = dsp.osc_saw(f, n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        pan = (i - (voices - 1) / 2) / max(1, (voices - 1) / 2)
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v; R += np.sin(th) * v
    src = (L + R) / voices + dsp.lowpass(dsp.noise(n, rng), 3000.0) * 0.04
    vfd = dsp.formants(dsp.lowpass(src.astype(FLOAT), 5500.0), formants)
    env = _adsr(n, n_held, 0.25, 0.3, 0.95, 0.4)
    st = dsp.widen(dsp.stereo(vfd * env, 0.0), 1.4)
    return st * 0.5


def choir_ooh(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    return _voice_vowel(freq, n_held, vel, rng, [(350.0, 8.0, 9.0), (800.0, 6.0, 10.0), (2300.0, 2.0, 12.0)], 4.4, 8.0)


def glass_pad(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Glass pad: sine partials (1, 2, 3, 5) with slow shimmer and a crystalline chorus."""
    n = _tail(n_held, 1.0)
    t = dsp.tsec(n)
    out = np.zeros(n)
    for i, (m, a) in enumerate(((1.0, 1.0), (2.0, 0.45), (3.0, 0.3), (5.0, 0.15))):
        out += a * np.sin(2 * np.pi * freq * m * (1 + 0.0012 * i) * t) * (0.7 + 0.3 * np.sin(2 * np.pi * (0.21 + 0.13 * i) * t + i))
    env = _adsr(n, n_held, 0.5, 0.4, 0.9, 0.9)
    st = dsp.chorus(dsp.stereo((out * env).astype(FLOAT), 0.0), rate_hz=0.3, depth_ms=4.0)
    return dsp.fade_edges(dsp.widen(st, 1.5), 3.0, 40.0) * 0.4


def crystal_pad(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Crystal pad: bell partials washed in a long studio reverb (hall)."""
    n = _tail(n_held, 1.2)
    t = dsp.tsec(n)
    out = sum(a * np.sin(2 * np.pi * freq * m * t + i) * (0.6 + 0.4 * np.sin(2 * np.pi * (0.17 + 0.07 * i) * t)) for i, (m, a) in enumerate(((1.0, 1.0), (2.76, 0.4), (5.4, 0.2), (8.93, 0.1))))
    env = _adsr(n, n_held, 0.7, 0.4, 0.9, 1.0)
    mono = (out * env).astype(FLOAT)
    ir = dsp.make_ir_v2(1.8, "hall", rng=rng)
    st = np.stack([dsp.convolve(mono, ir[:, 0], trim=True), dsp.convolve(mono, ir[:, 1], trim=True)], axis=1) * 0.5
    return dsp.fade_edges((dsp.stereo(mono, 0.0) + st) * 0.6, 3.0, 60.0) * 0.5


def hollow_pad(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Hollow pad: comb-filtered pulse (a 'hollow' cathedral-organ colour) with slow filter drift."""
    n = _tail(n_held, 0.8)
    t = dsp.tsec(n)
    p = dsp.osc_pulse(freq, n, 0.5).astype(np.float64)
    d = int(SR / (freq * 2))
    comb = p.copy()
    comb[d:] += 0.7 * p[:-d]
    lfo = 1500 + 1100 * np.sin(2 * np.pi * 0.09 * t + rng.uniform(0, 6))
    tone = dsp.swept_lowpass(comb.astype(FLOAT), lfo, segments=20)
    env = _adsr(n, n_held, 0.6, 0.5, 0.9, 0.9)
    return dsp.fade_edges(dsp.widen(dsp.stereo((tone * env).astype(FLOAT), 0.0), 1.3), 3.0, 40.0) * 0.45


def lush_pad(freq: float, n_held: int, vel: float, rng: np.random.Generator) -> np.ndarray:
    """Lush pad: nine detuned triangles and sines through a slow chorus — wide and smooth."""
    n = _tail(n_held, 1.0)
    L = np.zeros(n); R = np.zeros(n)
    for i in range(9):
        cents = (i - 4) * 4.5
        v = (dsp.osc_triangle if i % 2 else dsp.osc_sine)(freq * 2 ** (cents / 1200), n, phase0=float(rng.uniform(0, 1))).astype(np.float64)
        pan = (i - 4) / 4 * 0.9
        th = (pan + 1) * np.pi / 4
        L += np.cos(th) * v; R += np.sin(th) * v
    st = dsp.chorus((np.stack([L, R], axis=1) / 9).astype(FLOAT), rate_hz=0.22, depth_ms=5.0)
    env = _adsr(n, n_held, 0.9, 0.5, 0.95, 1.1)
    return dsp.fade_edges(dsp.widen(st * env[:, None], 1.25), 4.0, 50.0) * 0.45


# ---------------------------------------------------------------- registry
_NEW: list[tuple] = [
    # name, family, description, lo, hi, reverb, pan, delay, tags
    ("reese_bass", "bass", "Detuned saw 'reese' with a wobbling resonant filter (drum & bass / dubstep)", 24, 64, 0.04, 0.0, 0.0, ["synth", "electronic", "dark"]),
    ("sub_808", "bass", "808 bass: driven sine with a pitch drop, sub-heavy", 24, 55, 0.02, 0.0, 0.0, ["synth", "deep", "trap"]),
    ("fm_bass", "bass", "2-operator FM bass with a bright attack (DX style)", 24, 67, 0.03, 0.0, 0.0, ["electric", "groove", "80s"]),
    ("wobble_bass", "bass", "Dubstep wobble: resonant filter opened by an LFO", 24, 60, 0.05, 0.0, 0.0, ["synth", "electronic", "dubstep"]),
    ("acid_lead", "lead", "303-style acid lead through a resonant sweep", 36, 96, 0.2, 0.05, 0.25, ["synth", "electronic", "acid"]),
    ("hoover_lead", "lead", "Dense hoover stack with a pitch swoop", 36, 84, 0.25, 0.0, 0.1, ["synth", "rave", "electronic"]),
    ("supersaw_lead", "lead", "Seven-voice supersaw main-stage lead", 48, 96, 0.3, 0.0, 0.2, ["synth", "edm", "uplifting"]),
    ("theremin", "lead", "Pure sine theremin with glide and vibrato", 48, 96, 0.5, 0.1, 0.1, ["vintage", "sci-fi", "expressive"]),
    ("chiptune_lead", "lead", "Pulse-wave chip lead with an arpeggio shimmer", 60, 108, 0.1, 0.0, 0.0, ["chip", "playful", "retro"]),
    ("glockenspiel", "mallet", "Bright glockenspiel", 72, 108, 0.35, 0.12, 0.0, ["bright", "magical", "orchestral"]),
    ("kalimba", "mallet", "Thumb piano with a tine click", 60, 96, 0.3, -0.1, 0.0, ["organic", "gentle", "world"]),
    ("toy_piano", "keys", "Toy piano: small, bright, slightly out of tune", 60, 96, 0.3, 0.0, 0.0, ["playful", "quirky"]),
    ("fm_bells", "mallet", "Cascaded FM bells with a glassy decay", 60, 108, 0.45, 0.0, 0.15, ["crystalline", "dreamy"]),
    ("dulcimer", "pluck", "Hammered dulcimer", 55, 96, 0.3, 0.0, 0.0, ["acoustic", "folk", "world"]),
    ("santur", "pluck", "Santur: struck strings with shimmer", 60, 100, 0.35, 0.1, 0.0, ["acoustic", "world", "persian"]),
    ("upright_piano", "keys", "Woody upright piano", 28, 100, 0.2, 0.0, 0.0, ["acoustic", "lofi", "jazz"]),
    ("wurlitzer", "keys", "Wurlitzer electric piano with a barky tine", 28, 96, 0.2, 0.05, 0.0, ["electric", "soul", "vintage"]),
    ("koto", "pluck", "Koto: bright plucked string with a twang", 48, 96, 0.3, 0.15, 0.0, ["world", "japan", "plucked"]),
    ("sitar", "pluck", "Sitar with buzzing jawari and sympathetic strings", 48, 84, 0.35, 0.0, 0.0, ["world", "india", "hypnotic"]),
    ("banjo", "pluck", "Bright snappy banjo", 48, 91, 0.25, -0.1, 0.0, ["acoustic", "folk", "bluegrass"]),
    ("nylon_guitar", "pluck", "Soft classical nylon guitar", 40, 88, 0.25, 0.0, 0.0, ["acoustic", "gentle", "spanish"]),
    ("mandolin", "pluck", "Paired-string mandolin", 55, 100, 0.3, 0.1, 0.0, ["acoustic", "folk"]),
    ("saxophone", "wind", "Breathy alto saxophone", 49, 84, 0.3, 0.08, 0.0, ["jazz", "soul", "expressive"]),
    ("trombone", "brass", "Warm slide trombone", 40, 72, 0.3, -0.05, 0.0, ["jazz", "brass", "cinematic"]),
    ("tuba", "brass", "Deep round tuba", 28, 60, 0.2, 0.0, 0.0, ["brass", "orchestral", "oompah"]),
    ("ocarina", "wind", "Hollow breathy vessel flute", 60, 91, 0.4, 0.1, 0.0, ["world", "gentle"]),
    ("recorder", "wind", "Pure chiffy recorder", 60, 96, 0.35, 0.12, 0.0, ["baroque", "school", "gentle"]),
    ("harmonica", "wind", "Detuned-reed harmonica", 48, 84, 0.3, 0.0, 0.0, ["folk", "blues", "country"]),
    ("accordion", "wind", "Musette accordion with wet detune", 48, 84, 0.3, 0.0, 0.0, ["folk", "french", "tango"]),
    ("shakuhachi", "wind", "Breathy bamboo flute", 50, 84, 0.45, 0.08, 0.0, ["world", "japan", "zen"]),
    ("choir_ooh", "voices", "Formant choir 'ooh'", 48, 84, 0.55, 0.0, 0.0, ["vocal", "cinematic", "warm"]),
    ("glass_pad", "pad", "Crystalline sine partials with chorus shimmer", 36, 84, 0.5, 0.0, 0.0, ["ambient", "sparkle", "synth"]),
    ("crystal_pad", "pad", "Bell partials washed in a hall reverb", 36, 84, 0.6, 0.0, 0.0, ["ambient", "dreamy"]),
    ("hollow_pad", "pad", "Comb-filtered pulse pad with filter drift", 24, 72, 0.5, 0.0, 0.0, ["organ", "cathedral", "synth"]),
    ("lush_pad", "pad", "Nine-voice chorus-washed pad", 24, 84, 0.45, 0.0, 0.0, ["warm", "wide", "cinematic"]),
]


def register(I) -> None:  # noqa: ANN001 — the instruments module (avoids a circular import at load time)
    """Add every timbre defined here to the shared instrument registry."""
    for name, family, desc, lo, hi, reverb, pan, delay, tags in _NEW:
        I.INSTRUMENTS[name] = I.InstrumentDef(name, family, desc, lo, hi, reverb, pan, delay, tags)
        I._SYNTH[name] = globals()[name]
