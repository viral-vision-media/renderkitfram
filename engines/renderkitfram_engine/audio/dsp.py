"""DSP toolkit for the renderkitfram audio studio — vectorised (numpy + scipy) building blocks used by
the instrument library, the SFX designers and the mix bus: band-limited oscillators (polyBLEP), coloured
noise, filters (butterworth sections, static or swept), ADSR envelopes, Karplus-Strong strings through
`lfilter`, FFT reverbs with procedurally generated impulse responses, echoes, chorus, EQ, saturation,
compression/limiting and stereo utilities. Everything is deterministic for a given seed and float32 at 48 kHz.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy import signal

SR = 48000
FLOAT = np.float32


# ---------------------------------------------------------------- time / pitch helpers
def tsec(n: int, sr: int = SR) -> np.ndarray:
    return np.arange(n, dtype=np.float64) / sr


def midi_hz(midi: float, detune_cents: float = 0.0) -> float:
    return 440.0 * 2 ** ((midi - 69 + detune_cents / 100.0) / 12.0)


def db_to_lin(db: float) -> float:
    return 10 ** (db / 20)


# ---------------------------------------------------------------- oscillators
def _blep(phase: np.ndarray, dt: np.ndarray) -> np.ndarray:
    """polyBLEP correction for a saw step at phase 0 (dt = frequency / sr, array or scalar)."""
    out = np.zeros_like(phase)
    dt = np.broadcast_to(dt, phase.shape)
    m = phase < dt
    p = phase[m] / dt[m]
    out[m] = p + p - p * p - 1.0
    m2 = phase > 1.0 - dt
    p = (phase[m2] - 1.0) / dt[m2]
    out[m2] = p * p + p + p + 1.0
    return out


def osc_saw(freq, n: int, phase0: float = 0.0, sr: int = SR) -> np.ndarray:
    """Band-limited sawtooth; `freq` may be a scalar or a per-sample array (for vibrato / sweeps)."""
    f = np.broadcast_to(np.asarray(freq, dtype=np.float64), (n,)) if np.ndim(freq) else float(freq)
    if np.ndim(f):
        dt = f / sr
        ph = np.mod(phase0 + np.cumsum(dt), 1.0)
        return (ph * 2.0 - 1.0 - _blep(ph, dt)).astype(FLOAT)
    dt = f / sr
    ph = np.mod(phase0 + np.arange(n) * dt, 1.0)
    return (ph * 2.0 - 1.0 - _blep(ph, dt)).astype(FLOAT)


def osc_square(freq, n: int, phase0: float = 0.0, sr: int = SR) -> np.ndarray:
    f = np.broadcast_to(np.asarray(freq, dtype=np.float64), (n,)) if np.ndim(freq) else float(freq)
    if np.ndim(f):
        dt = f / sr
        ph = np.mod(phase0 + np.cumsum(dt), 1.0)
    else:
        dt = f / sr
        ph = np.mod(phase0 + np.arange(n) * dt, 1.0)
    y = np.where(ph < 0.5, 1.0, -1.0).astype(np.float64)
    y += _blep(ph, dt)
    y -= _blep(np.mod(ph + 0.5, 1.0), dt)
    return y.astype(FLOAT)


def osc_pulse(freq, n: int, width: float = 0.25, phase0: float = 0.0, sr: int = SR) -> np.ndarray:
    """Pulse wave with duty cycle `width` (0.05..0.95); `freq` may be a scalar or a per-sample array."""
    w = min(max(width, 0.02), 0.98)
    if np.ndim(freq):
        f = np.asarray(freq, dtype=np.float64)
        dt = f / sr
        ph = np.mod(phase0 + np.cumsum(dt), 1.0)
        y = np.where(ph < w, 1.0, -1.0).astype(np.float64)
        y += _blep(ph, dt)
        y -= _blep(np.mod(ph + w, 1.0), dt)
        return y.astype(FLOAT)
    dt = float(freq) / sr
    ph = np.mod(phase0 + np.arange(n) * dt, 1.0)
    y = np.where(ph < w, 1.0, -1.0).astype(np.float64)
    y += _blep(ph, dt)
    y -= _blep(np.mod(ph + w, 1.0), dt)
    return y.astype(FLOAT)


def osc_sine(freq, n: int, phase0: float = 0.0, sr: int = SR) -> np.ndarray:
    f = np.broadcast_to(np.asarray(freq, dtype=np.float64), (n,)) if np.ndim(freq) else float(freq)
    if np.ndim(f):
        return np.sin(2 * np.pi * (phase0 + np.cumsum(f) / sr)).astype(FLOAT)
    return np.sin(2 * np.pi * (phase0 + np.arange(n) * f / sr)).astype(FLOAT)


def osc_triangle(freq, n: int, phase0: float = 0.0, sr: int = SR) -> np.ndarray:
    f = np.broadcast_to(np.asarray(freq, dtype=np.float64), (n,)) if np.ndim(freq) else float(freq)
    ph = np.mod(phase0 + np.cumsum(f) / sr, 1.0) if np.ndim(f) else np.mod(phase0 + np.arange(n) * f / sr, 1.0)
    return (4.0 * np.abs(ph - 0.5) - 1.0).astype(FLOAT)


def additive(partials: list[tuple[float, float, float]], n: int, sr: int = SR) -> np.ndarray:
    """Sum of `freq_mult, amplitude, decay_seconds` partials (each decays exponentially from its amplitude)."""
    t = tsec(n, sr)
    out = np.zeros(n, dtype=np.float64)
    for mult, amp, decay in partials:
        if decay <= 0:
            env = np.ones(n)
        else:
            env = np.exp(-t / decay)
        out += amp * env * np.sin(2 * np.pi * mult * t)
    return out.astype(FLOAT)


# ---------------------------------------------------------------- noise
def noise(n: int, rng: np.random.Generator, color: str = "white") -> np.ndarray:
    w = rng.standard_normal(n)
    if color == "white":
        return w.astype(FLOAT)
    if color == "pink":
        # Voss-McCartney-ish via FFT shaping: 1/sqrt(f)
        spec = np.fft.rfft(w)
        f = np.fft.rfftfreq(n, 1 / SR)
        f[0] = f[1] if n > 1 else 1.0
        spec /= np.sqrt(f)
        y = np.fft.irfft(spec, n)
        return (y / (np.std(y) + 1e-9)).astype(FLOAT)
    if color == "brown":
        b = signal.lfilter([1.0], [1.0, -0.995], w)
        return (b / (np.std(b) + 1e-9)).astype(FLOAT)
    if color == "blue":
        return np.diff(w, prepend=0.0).astype(FLOAT) / 1.4
    raise ValueError(color)


# ---------------------------------------------------------------- envelopes
@dataclass
class ADSR:
    a: float
    d: float
    s: float
    r: float

    def curve(self, dur_s: float, sr: int = SR, tail_s: float | None = None) -> np.ndarray:
        """Envelope for a note held `dur_s` seconds plus a release tail (`tail_s` defaults to r)."""
        n = int(round(dur_s * sr))
        nt = int(round((self.r if tail_s is None else tail_s) * sr))
        a = np.linspace(0, 1, max(1, int(self.a * sr)), endpoint=False)
        d = 1.0 + (self.s - 1.0) * (1 - np.exp(-np.linspace(0, 6, max(1, int(self.d * sr))) / 3.0))
        hold = np.full(max(0, n - len(a) - len(d)), self.s)
        rel = self.s * np.exp(-np.linspace(0, 8, max(1, nt)))
        env = np.concatenate([a, d, hold, rel])[: n + nt]
        if len(env) < n + nt:
            env = np.concatenate([env, np.zeros(n + nt - len(env))])
        return env.astype(FLOAT)


def expdecay(n: int, tau: float, sr: int = SR) -> np.ndarray:
    return np.exp(-np.arange(n) / (tau * sr)).astype(FLOAT)


def fade_edges(x: np.ndarray, ms_in: float = 4.0, ms_out: float = 8.0, sr: int = SR) -> np.ndarray:
    """Micro-fades that remove clicks without changing the perceived envelope (works for mono or stereo)."""
    n = len(x)
    fi = min(n // 2, int(ms_in * sr / 1000))
    fo = min(n // 2, int(ms_out * sr / 1000))
    if fi:
        x[:fi] *= np.linspace(0, 1, fi, dtype=np.float32)[..., None] if x.ndim == 2 else np.linspace(0, 1, fi, dtype=np.float32)
    if fo:
        x[-fo:] *= np.linspace(1, 0, fo, dtype=np.float32)[..., None] if x.ndim == 2 else np.linspace(1, 0, fo, dtype=np.float32)
    return x


# ---------------------------------------------------------------- filters
def lowpass(x: np.ndarray, cutoff: float, order: int = 2, sr: int = SR) -> np.ndarray:
    sos = signal.butter(order, min(max(cutoff, 10.0), sr * 0.45), "lowpass", fs=sr, output="sos")
    return signal.sosfilt(sos, x).astype(FLOAT)


def highpass(x: np.ndarray, cutoff: float, order: int = 2, sr: int = SR) -> np.ndarray:
    sos = signal.butter(order, min(max(cutoff, 10.0), sr * 0.45), "highpass", fs=sr, output="sos")
    return signal.sosfilt(sos, x).astype(FLOAT)


def bandpass(x: np.ndarray, lo: float, hi: float, order: int = 2, sr: int = SR) -> np.ndarray:
    sos = signal.butter(order, [min(lo, hi), max(lo, hi)], "bandpass", fs=sr, output="sos")
    return signal.sosfilt(sos, x).astype(FLOAT)


def swept_lowpass(x: np.ndarray, cutoffs: np.ndarray, segments: int = 24, order: int = 2, sr: int = SR) -> np.ndarray:
    """Low-pass whose cutoff follows `cutoffs` (per sample) — approximated with `segments` butterworth sections
    sharing filter state (good for plucks, brass sweeps, filter LFOs)."""
    n = len(x)
    if n == 0:
        return x
    cuts = np.interp(np.linspace(0, n - 1, segments + 1), np.arange(n), cutoffs)
    out = np.empty(n, dtype=np.float64)
    zi = None
    edges = np.linspace(0, n, segments + 1).astype(int)
    for i in range(segments):
        s, e = edges[i], edges[i + 1]
        if e <= s:
            continue
        c = float(np.clip((cuts[i] + cuts[i + 1]) / 2, 20.0, sr * 0.45))
        sos = signal.butter(order, c, "lowpass", fs=sr, output="sos")
        if zi is None:
            zi = signal.sosfilt_zi(sos) * x[s]
        y, zi = signal.sosfilt(sos, x[s:e], zi=zi)
        out[s:e] = y
    return out.astype(FLOAT)


def peaking(x: np.ndarray, freq: float, gain_db: float, q: float = 1.0, sr: int = SR) -> np.ndarray:
    """RBJ peaking EQ (gain 0 dB → unchanged)."""
    if abs(gain_db) < 0.01:
        return x.astype(FLOAT)
    A = 10 ** (gain_db / 40)
    w = 2 * np.pi * freq / sr
    alpha = np.sin(w) / (2 * q)
    b = [1 + alpha * A, -2 * np.cos(w), 1 - alpha * A]
    a0 = 1 + alpha / A
    a = [a0, -2 * np.cos(w), 1 - alpha / A]
    return signal.lfilter(np.array(b) / a0, np.array(a) / a0, x).astype(FLOAT)


def shelf(x: np.ndarray, freq: float, gain_db: float, high: bool = True, sr: int = SR) -> np.ndarray:
    """RBJ shelving EQ (high shelf by default)."""
    if abs(gain_db) < 0.01:
        return x.astype(FLOAT)
    A = 10 ** (gain_db / 40)
    w = 2 * np.pi * freq / sr
    c = np.cos(w)
    s = np.sin(w)
    if high:
        sq = 2 * np.sqrt(A) * s
        b = [A * ((A + 1) + (A - 1) * c + sq), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - sq)]
        a = [(A + 1) - (A - 1) * c + sq, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - sq]
    else:
        sq = 2 * np.sqrt(A) * s
        b = [A * ((A + 1) - (A - 1) * c + sq), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - sq)]
        a = [(A + 1) + (A - 1) * c + sq, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - sq]
    return signal.lfilter(np.array(b) / a[0], np.array(a) / a[0], x).astype(FLOAT)


def formants(x: np.ndarray, peaks: list[tuple[float, float, float]], sr: int = SR) -> np.ndarray:
    """Boost formant regions (freq, gain_db, q)."""
    y = x.astype(FLOAT)
    for f, g, q in peaks:
        y = peaking(y, f, g, q, sr)
    return y


def drive(x: np.ndarray, amount: float = 1.5, mix: float = 1.0) -> np.ndarray:
    """Soft saturation (tanh) with headroom; amount 1 → almost linear."""
    y = np.tanh(x * amount) / np.tanh(amount)
    return (mix * y + (1 - mix) * x).astype(FLOAT)


# ---------------------------------------------------------------- strings / Karplus-Strong
def karplus_strong(freq: float, dur_s: float, brightness: float = 0.5, decay: float = 0.996, rng: np.random.Generator | None = None, sr: int = SR) -> np.ndarray:
    """Plucked string (Karplus-Strong through `lfilter`): brightness 0..1 = pick low-pass, decay per period."""
    n = int(dur_s * sr)
    period = max(2, int(round(sr / freq)))
    rng = rng or np.random.default_rng(1)
    burst = rng.uniform(-1, 1, period + 1).astype(np.float64)
    # pick-position comb + pick low-pass
    burst = signal.lfilter([brightness, 1 - brightness], [1.0], burst)
    b = np.zeros(period + 1)
    b[0] = 1.0
    a = np.zeros(period + 1)
    a[0] = 1.0
    # loop filter: average of the last two delayed samples (a gentle low-pass in the feedback path)
    a[period - 1] = -decay * 0.5
    a[period] = -decay * 0.5
    y = signal.lfilter(b, a, np.concatenate([burst, np.zeros(n, dtype=np.float64)]))
    return np.asarray(y[:n], dtype=np.float64).astype(FLOAT)


# ---------------------------------------------------------------- effects
def make_ir(seconds: float, decay_shape: float = 2.0, predelay_ms: float = 18.0, brightness_hz: float = 6000.0, rng: np.random.Generator | None = None, stereo: bool = True, sr: int = SR) -> np.ndarray:
    """Procedural impulse response: band-split noise with frequency-dependent decay (highs die first)."""
    n = int(seconds * sr)
    rng = rng or np.random.default_rng(7)
    t = np.arange(n) / sr
    out = []
    for ch in range(2 if stereo else 1):
        nz = rng.standard_normal(n)
        low = lowpass(nz, 500.0, 2, sr) * np.exp(-t / (seconds * 0.8))
        mid = bandpass(nz, 500.0, 3000.0, 2, sr) * np.exp(-t / (seconds * 0.5))
        high = highpass(nz, 3000.0, 2, sr) * np.exp(-t / (seconds * 0.22))
        ir = low + 0.9 * mid + 0.7 * high
        ir = highpass(ir, 180.0, 1, sr)
        ir = lowpass(ir, brightness_hz, 1, sr)
        ir *= np.minimum(1.0, t / 0.004)  # 4 ms build-up
        pre = int(predelay_ms * sr / 1000)
        ir = np.concatenate([np.zeros(pre), ir])[: n + pre]
        out.append(ir / (np.sqrt(np.sum(ir**2)) + 1e-9))
    return np.stack(out, axis=1) if stereo else out[0]


def convolve(x: np.ndarray, ir: np.ndarray, block_s: float = 20.0, sr: int = SR, trim: bool = True) -> np.ndarray:
    """Block-wise FFT convolution (bounded memory for arbitrarily long stems); x and ir mono.
    `trim=False` keeps the reverb tail (returns len(x)+len(ir)-1 samples)."""
    n = len(x)
    if n == 0 or len(ir) == 0:
        return np.zeros_like(x)
    block = int(block_s * sr)
    out = np.zeros(n + len(ir) - 1, dtype=np.float32)
    for s in range(0, n, block):
        e = min(n, s + block)
        y = signal.fftconvolve(x[s:e].astype(np.float64), ir.astype(np.float64))[: block + len(ir) - 1]
        out[s : s + len(y)] += y.astype(np.float32)
    return out[:n] if trim else out


def echo(x: np.ndarray, delay_s: float, feedback: float = 0.3, damping: float = 0.25, sr: int = SR) -> np.ndarray:
    """Feedback delay as a comb impulse response (FFT convolution) — each repeat slightly darker (`damping`)."""
    d = max(1, int(delay_s * sr))
    n = len(x)
    g = float(np.clip(feedback, 0.0, 0.95))
    reps = max(1, int(np.ceil(np.log(1e-4) / np.log(g))) if g > 1e-4 else 1)
    reps = min(reps, 64)
    ir = np.zeros(d * reps + 1)
    amp = 1.0
    for k in range(reps):
        ir[k * d] += amp * (1 - damping)
        if k:
            ir[k * d - 1] += amp * damping * 0.5
            ir[k * d + 1 if k * d + 1 < len(ir) else -1] += amp * damping * 0.5
        amp *= g
    y = signal.fftconvolve(x.astype(np.float64), ir)[: n + len(ir) - 1]
    return y.astype(FLOAT)


def chorus(x: np.ndarray, rate_hz: float = 0.6, depth_ms: float = 4.0, base_ms: float = 18.0, sr: int = SR) -> np.ndarray:
    """Modulated-delay chorus; `x` mono or stereo (channels get slightly different LFO phases)."""
    n = len(x)
    out = np.empty_like(x)
    for ch in range(x.shape[1] if x.ndim == 2 else 1):
        col = x[:, ch] if x.ndim == 2 else x
        t = np.arange(n) / sr
        d = (base_ms + depth_ms * np.sin(2 * np.pi * rate_hz * t + ch * 0.7)) / 1000.0
        idx = np.arange(n) - d * sr
        i0 = np.floor(idx).astype(int)
        frac = (idx - i0).astype(np.float32)
        i0c = np.clip(i0, 0, n - 1)
        i1c = np.clip(i0 + 1, 0, n - 1)
        y = 0.6 * col + 0.4 * (col[i0c] * (1 - frac) + col[i1c] * frac)
        out[:, ch] = y if x.ndim == 2 else 0
        if x.ndim == 1:
            return y.astype(FLOAT)
    return out.astype(FLOAT)


def tremolo(x: np.ndarray, rate_hz: float, depth: float = 0.3, phase: float = 0.0, sr: int = SR) -> np.ndarray:
    t = np.arange(len(x)) / sr
    return (x * (1 - depth + depth * np.cos(2 * np.pi * rate_hz * t + phase))).astype(FLOAT)


def vibrato_curve(freq: np.ndarray | float, n: int, rate_hz: float, depth_cents: float, delay_s: float = 0.25, sr: int = SR) -> np.ndarray:
    """Per-sample frequency with a vibrato that fades in after `delay_s`."""
    t = np.arange(n) / sr
    depth = np.clip((t - delay_s) / 0.4, 0, 1) * depth_cents
    f = np.broadcast_to(np.asarray(freq, dtype=np.float64), (n,)).copy()
    return f * 2 ** ((depth * np.sin(2 * np.pi * rate_hz * t)) / 1200.0)


def envelope_follower(x: np.ndarray, attack_ms: float = 5.0, release_ms: float = 120.0, sr: int = SR) -> np.ndarray:
    """Smoothed peak envelope (attack/release one-poles) for a compressor detector. Stereo input is linked: the
    detector follows the louder channel and the returned envelope keeps the input's shape so the same gain
    applies to L/R (an unlinked compressor shifts the image on every transient)."""
    a = math.exp(-1.0 / (attack_ms * sr / 1000))
    r = math.exp(-1.0 / (release_ms * sr / 1000))
    env = np.abs(x)
    stereo = env.ndim == 2 and env.shape[1] > 1
    if stereo:
        env = env.max(axis=1)
    # asymmetric one-pole via lfilter in two passes (attack on rising, release on falling) along time
    att = signal.lfilter([1 - a], [1, -a], env, axis=-1)
    rel = signal.lfilter([1 - r], [1, -r], env, axis=-1)
    out = np.maximum(att, rel).astype(FLOAT)
    return out[:, None] if stereo else out


def compressor(x: np.ndarray, threshold_db: float = -18.0, ratio: float = 3.0, attack_ms: float = 8.0, release_ms: float = 120.0, knee_db: float = 6.0, makeup_db: float = 0.0, sr: int = SR) -> np.ndarray:
    """Feed-forward compressor with soft knee and attack/release smoothing (stereo-safe: per channel or linked)."""
    env = envelope_follower(x, attack_ms, release_ms, sr)
    lvl = 20 * np.log10(env + 1e-9)
    over = lvl - threshold_db
    knee = np.abs(over) < knee_db
    gr = np.zeros_like(lvl)
    gr[~knee] = np.where(over[~knee] > 0, over[~knee] * (1 - 1 / ratio), 0.0)
    gr[knee] = ((over[knee] + knee_db) ** 2) / (4 * knee_db) * (1 - 1 / ratio)
    gain = db_to_lin(makeup_db) * 10 ** (-gr / 20)
    return (x * gain).astype(FLOAT)


def limiter(x: np.ndarray, ceiling_db: float = -1.0, lookahead_ms: float = 3.0, release_ms: float = 60.0, sr: int = SR) -> np.ndarray:
    """Look-ahead peak limiter (linked for stereo): each sample's gain already accounts for peaks arriving within
    the lookahead window, so the ceiling is never exceeded; gain recovers smoothly and is capped instantaneously."""
    from scipy.ndimage import maximum_filter1d

    look = max(1, int(lookahead_ms * sr / 1000))
    ceil = db_to_lin(ceiling_db)
    absx = np.abs(x)
    peak = maximum_filter1d(absx, size=look, axis=0, mode="nearest")
    wanted = np.minimum(1.0, ceil / (peak + 1e-9))
    if wanted.ndim == 2:
        wanted = wanted.min(axis=1, keepdims=True)  # linked channels
    r = math.exp(-1.0 / (release_ms * sr / 1000))
    gain, _ = signal.lfilter([1 - r], [1, -r], wanted, axis=0, zi=np.atleast_2d(wanted[0] * r))  # starts at the wanted gain (instant attack)
    instant = np.minimum(1.0, ceil / (absx + 1e-9))
    return (x * np.minimum(np.minimum(gain, wanted), instant)).astype(FLOAT)


def stereo(mono: np.ndarray, pan: float = 0.0, width: float = 1.0) -> np.ndarray:
    """Equal-power pan (-1..1); `width` scales side energy (0 = mono)."""
    pan = float(np.clip(pan, -1, 1))
    th = (pan + 1) * np.pi / 4
    l = np.cos(th) * mono
    r = np.sin(th) * mono
    mid = (l + r) * 0.5
    side = (l - r) * 0.5 * width
    return np.stack([mid + side, mid - side], axis=1).astype(FLOAT)


def widen(st: np.ndarray, amount: float = 1.2) -> np.ndarray:
    mid = (st[:, 0] + st[:, 1]) * 0.5
    side = (st[:, 0] - st[:, 1]) * 0.5 * amount
    return np.stack([mid + side, mid - side], axis=1).astype(FLOAT)


def haas(st: np.ndarray, ms: float = 12.0, sr: int = SR) -> np.ndarray:
    """Stereoising delay between channels (keep under ~25 ms to avoid smearing)."""
    d = int(ms * sr / 1000)
    out = st.copy()
    out[d:, 1] = st[:-d, 1] if d else st[:, 1]
    return out


def normalize_peak(x: np.ndarray, peak_db: float = -6.0) -> np.ndarray:
    p = float(np.max(np.abs(x))) if len(x) else 0.0
    if p < 1e-9:
        return x
    return (x * (db_to_lin(peak_db) / p)).astype(FLOAT)


def rms_db(x: np.ndarray) -> float:
    return float(20 * np.log10(np.sqrt(np.mean(np.square(x, dtype=np.float64))) + 1e-12))


# ---------------------------------------------------------------- pitch / time utilities
def resample_ratio(x: np.ndarray, ratio: float) -> np.ndarray:
    """Resample by `ratio` (new_rate / old_rate) — pitch + speed change; used for SFX design variants."""
    n_out = int(len(x) / ratio)
    if n_out <= 0:
        return x[:0]
    return signal.resample(x, n_out).astype(FLOAT)


def fit_length(x: np.ndarray, n: int) -> np.ndarray:
    if len(x) == n:
        return x
    if len(x) > n:
        return x[:n]
    return np.concatenate([x, np.zeros(n - len(x), dtype=x.dtype)])


# ================================================================ v3.5 studio DSP
# Resonant filters, studio reverb, true ping-pong delay, multiband compression, transient shaping,
# granular pitch shift, tape colour — every function vectorised (numpy / scipy) and deterministic.

def rbj_lowpass(x: np.ndarray, cutoff: float, q: float = 0.7071, sr: int = SR) -> np.ndarray:
    """RBJ biquad low-pass with resonance `q` (0.5 = Butterworth-flat, 1–8 = resonant, the sound of acid
    plucks and analog synth basses). `signal.butter` cannot do this: it has no Q."""
    c = float(np.clip(cutoff, 10.0, sr * 0.45))
    w = 2 * np.pi * c / sr
    alpha = np.sin(w) / (2 * max(0.1, q))
    cw = np.cos(w)
    b = np.array([(1 - cw) / 2, 1 - cw, (1 - cw) / 2])
    a = np.array([1 + alpha, -2 * cw, 1 - alpha])
    return signal.lfilter(b / a[0], a / a[0], x, axis=0).astype(FLOAT)


def rbj_highpass(x: np.ndarray, cutoff: float, q: float = 0.7071, sr: int = SR) -> np.ndarray:
    c = float(np.clip(cutoff, 10.0, sr * 0.45))
    w = 2 * np.pi * c / sr
    alpha = np.sin(w) / (2 * max(0.1, q))
    cw = np.cos(w)
    b = np.array([(1 + cw) / 2, -(1 + cw), (1 + cw) / 2])
    a = np.array([1 + alpha, -2 * cw, 1 - alpha])
    return signal.lfilter(b / a[0], a / a[0], x, axis=0).astype(FLOAT)


def rbj_bandpass(x: np.ndarray, centre: float, q: float = 1.0, sr: int = SR) -> np.ndarray:
    """Constant-skirt-peak band-pass (gain 0 dB at the centre)."""
    c = float(np.clip(centre, 10.0, sr * 0.45))
    w = 2 * np.pi * c / sr
    alpha = np.sin(w) / (2 * max(0.1, q))
    b = np.array([alpha, 0.0, -alpha])
    a = np.array([1 + alpha, -2 * np.cos(w), 1 - alpha])
    return signal.lfilter(b / a[0], a / a[0], x, axis=0).astype(FLOAT)


def resonant_sweep(x: np.ndarray, cutoffs: np.ndarray, q=2.0, segments: int = 48, sr: int = SR) -> np.ndarray:
    """Low-pass whose cutoff AND resonance follow per-sample curves (cutoffs, q) — a filter sweep with a
    moving peak, built from RBJ biquad sections that share their state. The classic synth-pluck / acid sweep."""
    n = len(x)
    if n == 0:
        return x
    xs = np.linspace(0, n - 1, segments + 1)
    cuts = np.interp(xs, np.arange(n), np.broadcast_to(np.asarray(cutoffs, dtype=np.float64), (n,)))
    qs = np.interp(xs, np.arange(n), np.broadcast_to(np.asarray(q, dtype=np.float64), (n,)))
    out = np.empty_like(x, dtype=np.float64)
    zi = None
    edges = np.linspace(0, n, segments + 1).astype(int)
    for i in range(segments):
        s, e = edges[i], edges[i + 1]
        if e <= s:
            continue
        c = float(np.clip((cuts[i] + cuts[i + 1]) / 2, 20.0, sr * 0.45))
        qq = float(np.clip((qs[i] + qs[i + 1]) / 2, 0.2, 12.0))
        w = 2 * np.pi * c / sr
        alpha = np.sin(w) / (2 * qq)
        cw = np.cos(w)
        b = np.array([(1 - cw) / 2, 1 - cw, (1 - cw) / 2])
        a = np.array([1 + alpha, -2 * cw, 1 - alpha])
        b, a = b / a[0], a / a[0]
        if zi is None:
            zi = signal.lfilter_zi(b, a)
            zi = (np.stack([zi] * x.shape[1], axis=-1) * x[s]) if x.ndim == 2 else zi * x[s]
        y, zi = signal.lfilter(b, a, x[s:e], axis=0, zi=zi)
        out[s:e] = y
    return out.astype(FLOAT)


def stereo_decorr(st: np.ndarray, amount: float = 0.3) -> np.ndarray:
    """Slightly delay the side signal so a near-mono source keeps some width when the listener is off-axis,
    without smearing transients (Haas-style, sub-millisecond)."""
    if amount <= 0 or len(st) < 64:
        return st
    d = max(1, int(amount * 0.012 * SR))
    side = (st[:, 0] - st[:, 1]) * 0.5
    side_d = np.concatenate([np.zeros(d, dtype=side.dtype), side[:-d]])
    mid = (st[:, 0] + st[:, 1]) * 0.5
    return np.stack([mid + side_d, mid - side_d], axis=1).astype(FLOAT)


def make_ir_v2(seconds: float, kind: str = "hall", predelay_ms: float | None = None, damping: float = 0.5, rng: np.random.Generator | None = None, stereo: bool = True, sr: int = SR) -> np.ndarray:
    """Studio reverb impulse: discrete early reflections + a diffuse tail that *builds up* (a real room does
    not start with a burst of noise) and gets darker as it decays. Kinds: plate (dense, bright, instant),
    room (short, intimate), chamber (warm, even), hall (deep, wide), cathedral (very long)."""
    rng = rng or np.random.default_rng(11)
    n = max(64, int(seconds * sr))
    presets = {
        "plate": dict(build=0.008, pre=0.0, er=0.25, low=1.0, mid=0.9, high=0.7, dark=0.35),
        "room": dict(build=0.004, pre=2.0, er=1.0, low=0.8, mid=0.6, high=0.35, dark=0.3),
        "chamber": dict(build=0.015, pre=8.0, er=0.6, low=1.0, mid=0.85, high=0.6, dark=0.45),
        "hall": dict(build=0.035, pre=18.0, er=0.45, low=1.0, mid=0.8, high=0.55, dark=0.5),
        "cathedral": dict(build=0.08, pre=32.0, er=0.5, low=1.1, mid=0.8, high=0.6, dark=0.55),
    }
    p = presets.get(kind, presets["hall"])
    pre = int((predelay_ms if predelay_ms is not None else p["pre"]) * sr / 1000)
    body_n = max(8, n - pre)
    tb = np.arange(body_n) / sr
    build = 1.0 - np.exp(-tb / max(0.001, p["build"]))
    age = (tb / max(tb[-1], 1e-6)) * p["dark"]
    times = [0.0031, 0.0057, 0.0089, 0.0123, 0.0171, 0.0239, 0.0317, 0.0411, 0.0523, 0.0659, 0.0821, 0.1017]
    tails = []
    for ch in range(2 if stereo else 1):
        nz = rng.standard_normal(body_n)
        # three bands with their own decay; highs die first (air), lows ring (the "darkening" of a real tail)
        low = lowpass(nz, 400.0, 2, sr) * np.exp(-tb / (seconds * 0.75 * p["low"]))
        mid = bandpass(nz, 400.0, 2500.0, 2, sr) * np.exp(-tb / (seconds * 0.5 * p["mid"]))
        high = highpass(nz, 2500.0, 2, sr) * np.exp(-tb / (seconds * 0.22 * p["high"] * (1.0 - 0.5 * damping)))
        ir = (low * 0.9 + mid + high * 0.55) * build
        dark = lowpass(ir.astype(FLOAT), 1800.0, 2, sr)
        ir = (1 - age) * ir + age * dark
        ir = highpass(ir.astype(FLOAT), 140.0, 1, sr)
        # early reflections: sparse, decreasing, alternating channels (stereo placement of the source)
        er = np.zeros(body_n)
        amp = 1.0
        for k, tt in enumerate(times):
            i = int(tt * sr)
            if i >= body_n:
                break
            on = (k % 2 == ch) or not stereo
            er[i] += amp * (1.0 if on else 0.35)
            amp *= 0.78
        er = lowpass(er.astype(FLOAT), 6500.0, 1, sr) * np.exp(-tb / 0.08)
        ir = ir + er * p["er"] * 0.6
        ir = np.concatenate([np.zeros(pre), ir])[:n]
        tails.append(ir / (np.sqrt(np.sum(ir**2)) + 1e-9))
    return np.stack(tails, axis=1) if stereo else tails[0]


def pingpong(x: np.ndarray, delay_s: float, feedback: float = 0.38, damping: float = 0.35, taps: int = 10, sr: int = SR) -> np.ndarray:
    """True ping-pong echo: the first repeat lands left, the next right, and so on; every repeat is a bit
    darker (`damping` = low-pass amount per repeat) and quieter. Accepts mono or stereo; returns stereo
    echoes only (add the dry signal yourself)."""
    mono = x.mean(axis=1) if x.ndim == 2 else x
    n = len(mono)
    d = max(1, int(delay_s * sr))
    out = np.zeros((n + d * taps, 2), dtype=np.float64)
    src = mono.astype(np.float64)
    g = float(np.clip(feedback, 0.0, 0.92))
    lp = float(np.clip(damping, 0.0, 0.9))
    for k in range(1, taps + 1):
        src = lowpass(src.astype(FLOAT), 6500.0 - 5000.0 * lp, 1, sr).astype(np.float64) * g
        if np.max(np.abs(src)) < 1e-5:
            break
        off = k * d
        out[off : off + n, (k - 1) % 2] += src
    return out.astype(FLOAT)


def _lr4(x: np.ndarray, cutoff: float, high: bool, sr: int = SR) -> np.ndarray:
    """Linkwitz-Riley 4th-order (two cascaded Butterworth 2nd-order sections): the three bands of a
    Linkwitz-Riley crossover sum back to the input exactly (flat magnitude, allpass phase)."""
    sos = signal.butter(2, cutoff / (sr / 2), "highpass" if high else "lowpass", output="sos")
    return signal.sosfilt(sos, signal.sosfilt(sos, x, axis=0), axis=0)


def multiband_compress(x: np.ndarray, low_hz: float = 180.0, high_hz: float = 2400.0, *, threshold_db: float = -20.0, ratio: float = 2.5, upward: float = 0.35, attack_ms: float = 8.0, release_ms: float = 120.0, sr: int = SR) -> np.ndarray:
    """Three-band 'OTT-style' compression: each band is compressed downward and (optionally) pushed upward
    from below, so quiet details come up and peaks come down — the loud, dense, present sound of modern
    electronic masters. The crossover is Linkwitz-Riley, so the bands recombine seamlessly."""
    if len(x) < 256:
        return x.astype(FLOAT)
    low = _lr4(x, low_hz, False, sr)
    high = _lr4(x, high_hz, True, sr)
    mid = x - low - high
    thr = db_to_lin(threshold_db)
    bands = []
    for b in (low, mid, high):
        env = envelope_follower(b.astype(FLOAT), attack_ms, release_ms, sr)
        lvl = 20 * np.log10(env + 1e-9)
        down = np.where(lvl > threshold_db, (lvl - threshold_db) * (1 - 1 / ratio), 0.0)
        up = np.where(env < thr, upward * (1 - env / thr), 0.0)  # gain factor below the threshold (1 + up)
        gain = (1 + up) * 10 ** (-down / 20)
        bands.append(b * gain)
    return (bands[0] + bands[1] + bands[2]).astype(FLOAT)


def bass_mono(st: np.ndarray, crossover_hz: float = 120.0, sr: int = SR) -> np.ndarray:
    """Mono below the crossover (deep bass carries no directional information and a wide sub ruins
    mono compatibility on phones), untouched above."""
    if st.ndim != 2 or len(st) < 256:
        return st
    low = _lr4(st, crossover_hz, False, sr)
    low_mono = low.mean(axis=1, keepdims=True)
    return np.concatenate([low_mono, low_mono], axis=1) + (st - low).astype(FLOAT)


def stereo_width(st: np.ndarray, width: float = 1.2, width_low: float = 1.0, crossover_hz: float = 160.0, sr: int = SR) -> np.ndarray:
    """Frequency-dependent stereo image: `width_low` below the crossover (keep ~1 for mono-compatible bass),
    `width` above it."""
    if st.ndim != 2:
        return stereo(st, 0.0)
    if len(st) < 256:
        return widen(st, width)
    low = _lr4(st, crossover_hz, False, sr)
    return (widen(st - low, width) + widen(low, width_low)).astype(FLOAT)


def tape_sat(x: np.ndarray, drive: float = 1.0, mix: float = 0.3, hf_boost_db: float = 0.0, sr: int = SR) -> np.ndarray:
    """Tape-style colour: gentle asymmetric saturation (even + odd harmonics, i.e. warmth) and a sub-sonic
    clean-up. Adds weight and 'glue' without obvious distortion."""
    d = float(np.clip(drive, 0.0, 4.0))
    if d <= 0:
        return x.astype(FLOAT)
    y = np.tanh(x * d * 1.4) / np.tanh(1.4)
    y = y + 0.10 * y**2  # asymmetric term -> even harmonics
    y = highpass(y.astype(FLOAT), 24.0, 2, sr)
    if hf_boost_db:
        y = shelf(y, 9000.0, hf_boost_db, True, sr)
    return (mix * y + (1 - mix) * x).astype(FLOAT)


def exciter(x: np.ndarray, amount: float = 0.3, freq: float = 3500.0, sr: int = SR) -> np.ndarray:
    """Harmonic exciter: the band above `freq` is saturated and blended back — adds 'air' and presence
    to dull sources without changing their level."""
    if amount <= 0:
        return x.astype(FLOAT)
    high = rbj_highpass(x.astype(FLOAT), freq, 0.7071, sr)
    return (x + amount * drive(high, 3.0, 1.0) * 0.5).astype(FLOAT)


def transient(x: np.ndarray, attack: float = 1.4, sustain: float = 1.0, fast_ms: float = 4.0, slow_ms: float = 90.0, sr: int = SR) -> np.ndarray:
    """Transient designer: gain rises with the difference between a fast and a slow envelope, so attacks
    can be sharpened (`attack` > 1) and bodies lengthened (`sustain`) without touching the overall level."""
    if attack == 1.0 and sustain == 1.0:
        return x.astype(FLOAT)
    mono = x if x.ndim == 1 else x.mean(axis=1)
    env_f = envelope_follower(mono.astype(FLOAT), fast_ms, fast_ms, sr)
    env_s = envelope_follower(mono.astype(FLOAT), slow_ms, slow_ms, sr)
    rel = np.clip((env_f - env_s) / (env_s + 1e-6), 0.0, 1.5)
    g = (sustain + (attack - sustain) * rel).astype(FLOAT)
    return (x * (g[:, None] if x.ndim == 2 else g)).astype(FLOAT)


def pitch_shift(x: np.ndarray, semitones: float, max_delay_s: float = 0.08, sr: int = SR) -> np.ndarray:
    """Pitch shift, duration unchanged (a "harmoniser"): two read pointers run through the input at the
    pitch ratio and are crossfaded on a raised-cosine window, so neither the phase jumps of plain granular
    shifting nor a change of length remain. Mono or stereo in, same shape out."""
    st = float(semitones)
    if abs(st) < 0.01 or len(x) < 64:
        return x.astype(FLOAT)
    r = 2 ** (st / 12)
    n = len(x)
    D = max(16, int(max_delay_s * sr))
    src = np.concatenate([np.zeros((D,) + x.shape[1:], dtype=np.float64), x.astype(np.float64), np.zeros((2,) + x.shape[1:], dtype=np.float64)]) if x.ndim == 2 else np.concatenate([np.zeros(D), x.astype(np.float64), np.zeros(2)])
    t = np.arange(n)
    out = np.zeros_like(x, dtype=np.float64)

    def read(delta: np.ndarray) -> np.ndarray:
        idx = np.clip(t - delta, 0, len(src) - 3) + D
        i0 = idx.astype(int)
        frac = idx - i0
        if src.ndim == 2:
            return src[i0] * (1 - frac)[:, None] + src[i0 + 1] * frac[:, None]
        return src[i0] * (1 - frac) + src[i0 + 1] * frac

    dA = ((1 - r) * t) % D
    dB = (dA + D / 2) % D
    wA = np.sin(np.pi * dA / D) ** 2
    wB = 1 - wA
    out = read(dA) * (wA[:, None] if x.ndim == 2 else wA) + read(dB) * (wB[:, None] if x.ndim == 2 else wB)
    return out.astype(FLOAT)


def time_stretch(x: np.ndarray, ratio: float, grain_s: float = 0.04, overlap: int = 4, sr: int = SR) -> np.ndarray:
    """Time-stretch (duration changes, pitch stays). ratio > 1 slows down / lengthens."""
    r = float(ratio)
    if abs(r - 1) < 1e-3 or len(x) < 64:
        return x.astype(FLOAT)
    n_out = int(len(x) * r)
    g = max(8, int(grain_s * sr))
    hop_out = max(1, g // max(1, overlap))
    hop_in = hop_out / r
    win = np.hanning(g)
    out = np.zeros(n_out + g)
    norm = np.zeros(n_out + g)
    src = x.astype(np.float64)
    k = 0
    while True:
        s_out = int(k * hop_out)
        i0 = int(k * hop_in)
        if s_out >= n_out or i0 + g >= len(src):
            break
        out[s_out : s_out + g] += src[i0 : i0 + g] * win
        norm[s_out : s_out + g] += win**2
        k += 1
    return (out[:n_out] / np.sqrt(norm[:n_out] + 1e-9)).astype(FLOAT)


def wow_flutter(x: np.ndarray, rate_hz: float = 0.6, depth: float = 0.0015, flutter_hz: float = 9.0, flutter_depth: float = 0.0004, sr: int = SR) -> np.ndarray:
    """Tape wow (slow pitch drift) and flutter (fast) by a time-varying read position."""
    n = len(x)
    t = np.arange(n) / sr
    d = depth * np.sin(2 * np.pi * rate_hz * t) + flutter_depth * np.sin(2 * np.pi * flutter_hz * t + 1.3)
    idx = np.arange(n) - d * sr
    i0 = np.floor(idx).astype(int)
    frac = idx - i0
    i0c = np.clip(i0, 0, n - 2)
    return (x[i0c] * (1 - frac) + x[i0c + 1] * frac).astype(FLOAT)
