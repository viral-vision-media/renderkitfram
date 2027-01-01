"""On-the-fly sound design: a cue authored from a *recipe* (not a preset).

A recipe stacks simple layers — oscillators with sweeps, filtered noise, FM, clicks, plucked strings — each with
its own envelope, filter and position. The agent writes the recipe in the manifest (`sfx: [{kind: "custom",
recipe: {...}}]`) and the engine synthesizes it; the regular design stage (pitch / brightness / drive / reverb…)
still applies afterwards. Deterministic per seed, stereo float32 @ 48 kHz, exactly `duration_s` seconds.

Layer fields (all optional except `type`):
  type      tone | noise | fm | click | pluck | impulse
  wave      sine | saw | square | triangle          (tone, fm)
  freq      Hz, or a note name like "A4" / midi number (tone, fm, click, pluck)
  endFreq   Hz — exponential sweep freq → endFreq across the layer's own length
  attack, hold, decay   envelope in seconds (decay = exponential time constant; 0 → full length)
  start     seconds into the cue                       gainDb   layer level (default 0)
  pan       -1 … 1                      detune  cents (a second detuned voice for thickness)
  lowCutHz, highCutHz  filters          q  resonance 0.3–8 for a band-passed noise sweep
  noiseColor white | pink | brown       fmRatio, fmIndex (fm)     vibratoHz, vibratoCents
  rate      clicks per second (click, impulse)       drive  0–4 soft clip
"""
from __future__ import annotations

import math

import numpy as np

from .. import SAMPLE_RATE as SR
from . import dsp

TAU = 2 * math.pi
NOTE_PC = {"c": 0, "d": 2, "e": 4, "f": 5, "g": 7, "a": 9, "b": 11}
MAX_LAYERS, MAX_REPEATS = 16, 64


def _freq(v, default: float) -> float:
    if v is None:
        return default
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        f = float(v)
        return f if f > 200 else dsp.midi_hz(f)  # a number ≤ 200 that is not a usable pitch is read as MIDI
    s = str(v).strip().lower()
    try:
        return float(s)
    except ValueError:
        pass
    if len(s) >= 2 and s[0] in NOTE_PC:
        i = 1
        if s[i] in ("#", "b"):
            i += 1
        accidental = 1 if "#" in s[:i] else -1 if "b" in s[:i] else 0
        try:
            octave = int(s[i:])
        except ValueError:
            return default
        return dsp.midi_hz(12 * (octave + 1) + NOTE_PC[s[0]] + accidental)
    return default


def _num(d: dict, k: str, default: float, lo: float, hi: float) -> float:
    try:
        v = d.get(k)
        if v is None:
            return default
        return float(np.clip(float(v), lo, hi))
    except (TypeError, ValueError):
        return default


def _wave(wave: str, phase: np.ndarray, duty: float) -> np.ndarray:
    ph = phase % 1.0
    if wave == "saw":
        return 2 * ph - 1
    if wave == "square":
        return np.where(ph < duty, 1.0, -1.0)
    if wave == "triangle":
        return 4 * np.abs(ph - 0.5) - 1
    return np.sin(TAU * ph)


def _osc(freq: float, end: float | None, n: int, wave: str, detune: float, vibrato_hz: float, vibrato_cents: float) -> np.ndarray:
    t = np.arange(n) / SR
    f = np.full(n, float(freq))
    if end and end > 0 and freq > 0:
        f = freq * (end / freq) ** (t / max(t[-1] if n > 1 else 1.0, 1e-6))
    if vibrato_hz > 0:
        f = f * 2 ** ((vibrato_cents / 100) * np.sin(TAU * vibrato_hz * t) / 12)
    out = np.zeros(n)
    for cents in (0.0, detune):
        ff = f * 2 ** (cents / 1200)
        out += _wave(wave, np.cumsum(ff) / SR, 0.5)
    return out / (2 if detune else 1)


def _envelope(n: int, attack: float, hold: float, decay: float) -> np.ndarray:
    """Attack ramp, then (hold > 0) flat until `hold` and an exponential fall with time constant `decay`, or an
    immediate exponential fall (decay > 0, hold 0), or a sustained tone with a 30 ms release (both 0)."""
    t = np.arange(n) / SR
    env = np.ones(n)
    a = max(1, int(attack * SR))
    if a < n:
        env[:a] = np.linspace(0, 1, a) ** 1.5
    else:
        return np.linspace(0, 1, n) ** 1.5
    if decay > 0:
        env *= np.exp(-np.maximum(t - hold, 0.0) / decay)
    else:
        r = min(n, max(1, int(0.03 * SR)))
        env[-r:] *= np.linspace(1, 0, r)
    return env


def _filter(x: np.ndarray, lo: float, hi: float, q: float) -> np.ndarray:
    lo = min(max(lo, 0.0), 20000.0)
    hi = min(max(hi, 0.0), 20000.0)
    if lo > 0 and hi > lo:
        return dsp.bandpass(x, lo, hi, order=1) if q <= 0 else dsp.bandpass(x, lo, hi, order=min(6, 1 + int(q)))
    if lo > 0:
        return dsp.highpass(x, lo, order=2)
    if hi > 0:
        return dsp.lowpass(x, hi, order=2)
    return x


def _layer(spec: dict, n: int, rng: np.random.Generator) -> tuple[np.ndarray, float]:
    typ = str(spec.get("type", "tone")).lower()
    wave = str(spec.get("wave", "sine")).lower()
    dur = _num(spec, "dur", 0.0, 0.0, 60.0)
    layer_n = n if dur <= 0 else min(n, max(8, int(dur * SR)))
    g = 10 ** (_num(spec, "gainDb", 0.0, -60.0, 24.0) / 20)
    detune = _num(spec, "detune", 0.0, -100.0, 100.0)
    freq = _freq(spec.get("freq"), 440.0)
    end = _freq(spec.get("endFreq"), 0.0) if spec.get("endFreq") is not None else None
    attack, hold, decay = _num(spec, "attack", 0.004, 0.0, 10.0), _num(spec, "hold", 0.0, 0.0, 60.0), _num(spec, "decay", 0.0, 0.0, 60.0)
    if typ in ("tone", "fm"):
        attack = max(attack, 0.004)
    y = np.zeros(layer_n)
    if typ == "noise":
        y = dsp.noise(layer_n, rng, str(spec.get("noiseColor", "white")))
    elif typ == "click":
        rate = _num(spec, "rate", 12.0, 0.1, 200.0)
        period = max(1, int(SR / rate))
        idx = np.arange(0, layer_n, period)
        y[idx[idx < layer_n]] = 1.0
        if True not in ("sine",) or freq > 0:
            click = _osc(freq if freq else 2000, None, min(layer_n, int(0.012 * SR)), wave if wave != "sine" else "sine", 0, 0, 0) * np.exp(-np.arange(min(layer_n, int(0.012 * SR))) / (0.003 * SR))
            for i in idx[idx < layer_n]:
                y[i:i + len(click)] += click[: layer_n - i]
        hold, decay = 0.0, 0.0
    elif typ == "impulse":  # a band-passed tick train: with lowCut/highCut it becomes a ratchet / geiger / ticking
        period = max(1, int(SR / _num(spec, "rate", 1.0, 0.05, 50.0)))
        y[::period] = 1.0
        y = dsp.lowpass(y, 16000.0, order=1)
    elif typ == "pluck":
        f = freq if freq > 0 else 220.0
        y = dsp.karplus_strong(f, layer_n / SR, _num(spec, "brightness", 0.5, 0.0, 1.0), 0.996 if decay <= 0 else float(np.clip(10 ** (-1.0 / max(decay * f, 1e-3)), 0.9, 0.9999)), rng=rng)
    elif typ == "fm":
        ratio = _num(spec, "fmRatio", 2.0, 0.1, 32.0)
        index = _num(spec, "fmIndex", 2.0, 0.0, 24.0)
        mod = np.sin(TAU * np.cumsum(np.full(layer_n, freq * ratio) * 2 ** (detune / 1200)) / SR)
        y = np.sin(TAU * np.cumsum(np.full(layer_n, freq)) / SR + index * mod)
    else:
        y = _osc(freq, end, layer_n, wave, detune, _num(spec, "vibratoHz", 0.0, 0.0, 30.0), _num(spec, "vibratoCents", 0.0, 0.0, 200.0))
    y = _filter(y, _num(spec, "lowCutHz", 0.0, 0.0, 20000.0), _num(spec, "highCutHz", 0.0, 0.0, 20000.0), _num(spec, "q", 0.0, 0.0, 8.0))
    y = y * _envelope(layer_n, attack, hold, decay)
    drive = _num(spec, "drive", 0.0, 0.0, 4.0)
    if drive > 0:
        y = dsp.drive(y, 1 + drive)
    trem = _num(spec, "tremoloHz", 0.0, 0.0, 40.0)
    if trem > 0:
        y = y * (1 - 0.35 * (1 + np.sin(TAU * trem * np.arange(layer_n) / SR)) / 2)
    out = np.zeros(n)
    start = min(n, max(0, int(_num(spec, "start", 0.0, 0.0, 120.0) * SR)))
    repeats = int(_num(spec, "repeats", 1.0, 1.0, MAX_REPEATS))
    gap = int(_num(spec, "repeatEvery", 0.15, 0.005, 30.0) * SR)
    for r in range(repeats):
        pos = start + r * (gap if repeats > 1 else 0)
        if pos >= n:
            break
        seg = y[: n - pos]
        out[pos:] += seg
    pan = _num(spec, "pan", 0.0, -1.0, 1.0)
    return out * g, pan


def synthesize_recipe(recipe: dict | None, duration_s: float, seed: int = 1, pan: float = 0.0) -> np.ndarray:
    """Render a recipe to (n, 2) float32 of exactly `duration_s` seconds (peak −3 dBFS before the design stage)."""
    n = int(round(max(0.02, float(duration_s)) * SR))
    layers = (recipe or {}).get("layers") or []
    if not isinstance(layers, list) or not layers:
        layers = [{"type": "tone", "freq": 440, "hold": 0.05, "decay": 0.15}]
    rng = np.random.default_rng(seed & 0x7FFFFFFF)
    mono = np.zeros(n)
    stereo = np.zeros((n, 2))
    for spec in layers[:MAX_LAYERS]:
        if not isinstance(spec, dict):
            continue
        y, lpan = _layer(spec, n, rng)
        if abs(lpan) > 0.01:
            stereo += dsp.stereo(y.astype(np.float32), lpan)
        else:
            mono += y
    total = stereo + dsp.stereo(mono.astype(np.float32), 0.0)
    total = np.nan_to_num(total, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)
    pk = float(np.abs(total).max()) if total.size else 0.0
    if (recipe or {}).get("normalize", True) and pk > 0:
        total = dsp.normalize_peak(total, -3.0)
    elif pk > 0.98:  # never clip, even un-normalized
        total = (total * (0.98 / pk)).astype(np.float32)
    if abs(pan) > 0.001:
        total = dsp.stereo(total.mean(axis=1), pan).astype(np.float32)
    f = min(n // 2, int(0.001 * SR))
    if f > 0:
        ramp = np.linspace(0, 1, f, dtype=np.float32)
        total[:f] *= ramp[:, None]
        total[-f:] *= ramp[::-1, None]
    return total


RECIPE_DOC = ("layers[≤16]: {type: tone|noise|fm|click|pluck|impulse, wave, freq (Hz | A4 | midi), endFreq, attack, hold, decay(s), start, gainDb, pan, "
              "detune, lowCutHz, highCutHz, q, noiseColor, fmRatio, fmIndex, vibratoHz, rate (clicks/s), repeats, repeatEvery, drive, tremoloHz}; normalize")
