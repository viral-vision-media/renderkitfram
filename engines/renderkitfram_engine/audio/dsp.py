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
