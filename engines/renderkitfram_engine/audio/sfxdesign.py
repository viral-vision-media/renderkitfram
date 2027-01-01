"""SFX design library — 46 designed sound effects + the v3.2 families (UI, stingers, transitions, mechanical,
sci-fi, nature beds, creatures, foley, impacts, whooshes: see sfxextra.py / sfxextra2.py) — and a generic *design* stage
so every cue (even the classic ones) can be sculpted: pitch, brightness, drive, reverse, room reverb, stretch, intensity.
Previously documented as: 30+ additional synthesized sound effects and a generic *design* stage so every cue
(even the classic ones) can be sculpted: pitch, brightness, drive, reverse, room reverb, stretch, intensity.
All procedural (no samples), deterministic per seed + design, stereo float32 at 48 kHz.

Design parameters (all optional, applied to any kind):
    pitchSemitones  -24..24   resample the clip (changes duration inversely; pass `keepDuration` to compensate)
    brightnessDb    -18..18   high shelf
    drive           0..4      soft saturation
    reverse         bool      play backwards (with fades)
    reverb          0..1      short room send
    intensity       0.3..2    noise/impact energy multiplier (kind-dependent)
    keepDuration    bool      keep the requested duration after pitching
    lowCutHz        20..8000  high-pass
    tailSeconds     0..4      extra reverb tail length
"""
from __future__ import annotations

import math
from typing import Callable

import numpy as np

from . import dsp
from . import sfx as S
from .dsp import FLOAT, SR

NEW_KINDS: tuple[str, ...] = (
    "downlifter", "cymbal_swell", "punch", "slam", "thud", "door_close", "footstep", "camera_shutter", "laser", "powerup",
    "notification", "message_pop", "ui_tap", "toggle", "keyboard_burst", "beep_error", "phone_ring", "cash_register", "wind_gust", "water_drop",
    "splash", "bubble", "thunder", "fire_crackle", "zap", "power_down", "servo", "ratchet", "orchestral_stab", "tympani_hit",
    "braam", "glass_shatter", "metal_clang", "blade_swoosh", "clock_tick", "bell_toll", "magic_cast", "portal", "robot_beep", "data_stream",
    "tape_stop", "rewind_tape", "vinyl_scratch", "snare_roll_build", "riser_tight", "deep_rumble",
)

DESIGN_DEFAULT: dict = {"pitchSemitones": 0.0, "brightnessDb": 0.0, "drive": 0.0, "reverse": False, "reverb": 0.08, "intensity": 1.0, "keepDuration": False, "lowCutHz": 0.0, "tailSeconds": 0.0,
    "width": 1.0, "punch": 1.0, "space": "room", "distortion": "soft"}
SPACES = ("room", "plate", "chamber", "hall", "cathedral")
DISTORTIONS = ("soft", "hard", "tube", "bitcrush")
DESIGN_RANGES: dict = {"width": (0, 2, "float"), "punch": (0.5, 2.5, "float"), "pitchSemitones": (-24, 24, "float"), "brightnessDb": (-18, 18, "float"), "drive": (0, 4, "float"), "reverse": (None, None, "bool"), "reverb": (0, 1, "float"), "intensity": (0.3, 2, "float"), "keepDuration": (None, None, "bool"), "lowCutHz": (20, 8000, "float"), "tailSeconds": (0, 4, "float"), "space": (None, None, "str"), "distortion": (None, None, "str")}
DESIGN_DOC: dict = {
    "pitchSemitones": "Shift pitch and speed (-24..24 semitones).", "brightnessDb": "High-shelf gain (-18..18 dB).", "drive": "Soft saturation amount (0..4).",
    "reverse": "Play the clip backwards.", "reverb": "Short room reverb send (0..1).", "intensity": "Energy multiplier for noise/impact (0.3..2).",
    "keepDuration": "Keep the requested duration after pitching (a true pitch shift instead of a speed change).", "lowCutHz": "High-pass at this frequency.", "tailSeconds": "Extra reverb tail length (0..4 s).",
    "width": "Stereo width (0 = mono, 1 = as synthesised, 2 = very wide).", "punch": "Transient punch: > 1 sharpens the attack, < 1 softens it (0.5..2.5).",
    "space": "Reverb character: room (small, close), plate (dense, bright), chamber (smooth, wooden), hall (wide, deep) or cathedral (long, grand).", "distortion": "Drive character: soft (saturation), hard (clip), tube (warm tape) or bitcrush (retro digital).",
}
# Loudness target per family (RMS dBFS of the loudest 200 ms): every effect of a family is *heard* at the same level
# instead of merely peaking at the same level (a noise whoosh and a tonal chime at one peak are not equally loud).
_GROUP_LEVEL_DB = {"impact": -12.0, "sub_bass": -12.0, "stinger": -13.0, "transition": -16.0, "whoosh": -16.0, "scifi": -16.0, "mechanical": -16.0, "foley": -17.0, "creature": -17.0, "ui": -20.0, "designed": -16.0, "nature_bed": -26.0}


def _t(n: int) -> np.ndarray:
    return np.arange(n) / SR


def _nz(n: int, rng: np.random.Generator) -> np.ndarray:
    return rng.standard_normal(n)


def _sine_sweep(f0: float, f1: float, n: int, tau: float | None = None) -> np.ndarray:
    t = _t(n)
    if tau is None:
        f = f0 * (f1 / f0) ** (t / (n / SR))
    else:
        f = f1 + (f0 - f1) * np.exp(-t / tau)
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


def _noise_sweep(n: int, rng: np.random.Generator, lo: tuple[float, float], hi: tuple[float, float], shape: str = "up") -> np.ndarray:
    """Band-passed noise whose band moves from (lo) to (hi) over the clip (or down)."""
    t = _t(n) / (n / SR)
    x = t if shape == "up" else 1 - t
    centres = np.geomspace(lo[0], hi[0], n) if shape == "up" else np.geomspace(hi[0], lo[0], n)
    out = np.zeros(n)
    # 6 static bands cross-faded → cheap moving band
    nb = 6
    for i in range(nb):
        c0 = lo[0] * (hi[0] / lo[0]) ** (i / nb)
        c1 = lo[0] * (hi[0] / lo[0]) ** ((i + 1) / nb)
        band = dsp.bandpass(_nz(n, rng), c0, c1)
        w = np.clip(1 - np.abs(x * nb - (i + 0.5)) / 1.2, 0, 1) if shape == "up" else np.clip(1 - np.abs((1 - x) * nb - (i + 0.5)) / 1.2, 0, 1)
        out += band * w
    return out


def _blip(freq: float, dur: float, decay: float = 0.08, harm: float = 0.3) -> np.ndarray:
    n = int(dur * SR)
    t = _t(n)
    return (np.sin(2 * np.pi * freq * t) + harm * np.sin(2 * np.pi * freq * 2 * t)) * np.exp(-t / decay)


def _place(n: int, x: np.ndarray, at: int, gain: float = 1.0) -> np.ndarray:
    out = np.zeros(n)
    e = min(n, at + len(x))
    if at < n:
        out[at:e] += x[: e - at] * gain
    return out


# ---------------------------------------------------------------- individual effects
def downlifter(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _noise_sweep(n, rng, (120.0, 600.0), (3000.0, 9000.0), shape="down") * np.linspace(1, 0, n) ** 0.7
    y += 0.4 * _sine_sweep(440, 60, n) * np.linspace(1, 0, n)
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 1.0, 15.0), pan)


def cymbal_swell(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    env = (t / (n / SR)) ** 2.5
    y = dsp.highpass(_nz(n, rng), 3500.0) * env + dsp.bandpass(_nz(n, rng), 6000.0, 12000.0) * env * 0.6
    return dsp.stereo(dsp.fade_edges((y * 0.5).astype(FLOAT), 5.0, 5.0), pan)


def punch(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _sine_sweep(180, 70, n, 0.03) * np.exp(-t / 0.12) + dsp.bandpass(_nz(n, rng), 400.0, 2500.0) * np.exp(-t / 0.02) * 0.8
    return dsp.stereo(dsp.fade_edges(dsp.drive(y.astype(FLOAT), 1.8, 0.6), 0.2, 6.0), pan)


def slam(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _sine_sweep(120, 38, n, 0.05) * np.exp(-t / 0.35) * 1.2
    y += dsp.lowpass(_nz(n, rng), 1200.0) * np.exp(-t / 0.05) * 0.8 + dsp.highpass(_nz(n, rng), 3000.0) * np.exp(-t / 0.008) * 0.5
    return dsp.widen(dsp.stereo(dsp.fade_edges(dsp.drive(y.astype(FLOAT), 2.0, 0.7), 0.1, 10.0), pan), 1.2)


def thud(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _sine_sweep(95, 50, n, 0.04) * np.exp(-t / 0.18) + dsp.lowpass(_nz(n, rng), 500.0) * np.exp(-t / 0.03) * 0.5
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.3, 8.0), pan)


def door_close(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    creak = dsp.bandpass(_nz(n, rng), 600.0, 1800.0) * np.exp(-t / 0.12) * 0.25
    slam_ = thud(n, t, rng)[:, 0] * np.exp(-np.clip(t - 0.22, 0, None) / 0.12) * (t > 0.22)
    latch = dsp.highpass(_nz(n, rng), 2000.0) * np.exp(-np.clip(t - 0.28, 0, None) / 0.01) * (t > 0.28) * 0.5
    return dsp.stereo(dsp.fade_edges((creak + slam_ + latch).astype(FLOAT), 1.0, 10.0), pan)


def footstep(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = dsp.bandpass(_nz(n, rng), 150.0, 2500.0) * np.exp(-t / 0.045) * 0.8 + _sine_sweep(90, 55, n, 0.03) * np.exp(-t / 0.07) * 0.5
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.3, 8.0), pan)


def camera_shutter(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    a = dsp.highpass(_nz(n, rng), 1500.0) * np.exp(-t / 0.006) * 0.9
    b = _place(n, dsp.bandpass(_nz(int(0.05 * SR), rng), 800.0, 4000.0) * np.exp(-_t(int(0.05 * SR)) / 0.01) * 0.8, int(0.075 * SR))
    c = _place(n, np.sin(2 * np.pi * 3200 * _t(int(0.02 * SR))) * np.exp(-_t(int(0.02 * SR)) / 0.004) * 0.4, int(0.08 * SR))
    return dsp.stereo(dsp.fade_edges((a + b + c).astype(FLOAT), 0.1, 5.0), pan)


def laser(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _sine_sweep(2600, 220, n, 0.07) * np.exp(-t / 0.18) + 0.3 * dsp.osc_square(1800 * np.exp(-t / 0.05), n) * np.exp(-t / 0.1)
    return dsp.stereo(dsp.fade_edges(dsp.drive(y.astype(FLOAT), 1.5, 0.5), 0.5, 5.0), pan)


def powerup(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    steps = 6
    for i in range(steps):
        f = 330 * (1.189 ** (i * 2))
        y += _place(n, _blip(f, 0.12, 0.06, 0.4), int(i * n / steps * 0.9) * 1) * 0.5
    y += _sine_sweep(220, 1760, n) * 0.15
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.5, 8.0), pan)


def notification(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _place(n, _blip(880, 0.35, 0.14, 0.35), 0)
    y += _place(n, _blip(1318.5, 0.45, 0.18, 0.35), int(0.11 * SR))
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.5, 10.0), pan)


def message_pop(n: int, t: np.ndarray, rng: np.ndarray | np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    rng = rng if isinstance(rng, np.random.Generator) else np.random.default_rng(int(rng))
    f = 1200 * np.exp(-t / 0.03)
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.05) * 0.6
    y += dsp.highpass(_nz(n, rng), 4000.0) * np.exp(-t / 0.004) * 0.4
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.2, 4.0), pan)


def ui_tap(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = dsp.bandpass(_nz(n, rng), 1200.0, 3500.0) * np.exp(-t / 0.008) * 0.7 + np.sin(2 * np.pi * 1800 * t) * np.exp(-t / 0.012) * 0.3
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.1, 3.0), pan)


def toggle(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    a = dsp.bandpass(_nz(n, rng), 1500.0, 5000.0) * np.exp(-t / 0.006)
    b = _place(n, dsp.bandpass(_nz(int(0.03 * SR), rng), 900.0, 3000.0) * np.exp(-_t(int(0.03 * SR)) / 0.006) * 0.8, int(0.06 * SR))
    return dsp.stereo(dsp.fade_edges((a + b).astype(FLOAT), 0.1, 4.0), pan)


def keyboard_burst(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    k = 0
    while True:
        at = int(k * 0.07 * SR + rng.uniform(0, 0.015) * SR)
        if at >= n:
            break
        y += _place(n, S.typewriter_key(int(0.05 * SR), _t(int(0.05 * SR)), rng)[:, 0], at, rng.uniform(0.5, 0.9))
        k += 1
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.5, 10.0), pan)


def beep_error(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.sign(np.sin(2 * np.pi * 440 * t)) * ((t < 0.12) | ((t > 0.18) & (t < 0.42))) * 0.4
    y = dsp.lowpass(y, 2400.0)
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.5, 10.0), pan)


def phone_ring(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    for f in (1250.0, 1580.0, 2090.0):
        y += np.sin(2 * np.pi * f * t) * 0.3
    y *= (0.6 + 0.4 * np.sin(2 * np.pi * 20 * t)) * ((t < 0.9) | (t > 1.1))
    return dsp.stereo(dsp.fade_edges(dsp.lowpass(y, 5000.0).astype(FLOAT), 1.0, 20.0), pan)


def cash_register(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    ding = np.zeros(n)
    for f, a in ((2793.0, 0.4), (3520.0, 0.3), (4699.0, 0.2)):
        ding += a * np.sin(2 * np.pi * f * t) * np.exp(-t / 0.35)
    coins = _place(n, dsp.highpass(_nz(int(0.3 * SR), rng), 5000.0) * np.exp(-_t(int(0.3 * SR)) / 0.06) * 0.4, int(0.05 * SR))
    drawer = _place(n, dsp.bandpass(_nz(int(0.15 * SR), rng), 300.0, 1200.0) * np.exp(-_t(int(0.15 * SR)) / 0.04), int(0.12 * SR)) * 0.6
    return dsp.stereo(dsp.fade_edges((ding + coins + drawer).astype(FLOAT), 0.5, 10.0), pan)


def wind_gust(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    env = np.sin(np.pi * t / (n / SR)) ** 1.5
    nz = dsp.noise(n, rng, "pink")
    y = dsp.bandpass(nz, 300.0, 2500.0) * env * (0.7 + 0.3 * np.sin(2 * np.pi * 1.3 * t))
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 20.0, 40.0), pan), 1.4)


def water_drop(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    f = 900 + 500 * rng.random()
    y = np.sin(2 * np.pi * f * (1 + 0.8 * np.exp(-t / 0.02)) * t) * np.exp(-t / 0.06) * 0.8
    y += dsp.bandpass(_nz(n, rng), 1500.0, 5000.0) * np.exp(-t / 0.004) * 0.3
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.2, 5.0), pan)


def splash(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = dsp.bandpass(_nz(n, rng), 400.0, 6000.0) * (np.exp(-t / 0.25) * (1 - np.exp(-t / 0.004)))
    for _ in range(6):
        y += _place(n, water_drop(int(0.06 * SR), _t(int(0.06 * SR)), rng)[:, 0] * 0.25, int(rng.uniform(0.05, 0.5) * SR))
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.5, 15.0), pan), 1.3)


def bubble(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    f = 300 + 500 * (1 - np.exp(-t / 0.03))
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.05) * 0.6
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.3, 5.0), pan)


def thunder(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    crack = dsp.highpass(_nz(n, rng), 1200.0) * np.exp(-t / 0.05) * 0.8
    rumble = dsp.lowpass(dsp.noise(n, rng, "brown"), 220.0) * (np.exp(-np.clip(t - 0.15, 0, None) / 0.9) * (1 - np.exp(-np.clip(t - 0.15, 0, None) / 0.05)))
    y = crack + rumble * 2.2
    return dsp.widen(dsp.stereo(dsp.fade_edges(dsp.drive(y.astype(FLOAT), 1.5, 0.5), 0.5, 60.0), pan), 1.3)


def fire_crackle(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    bed = dsp.bandpass(dsp.noise(n, rng, "pink"), 200.0, 1800.0) * 0.35
    pops = np.zeros(n)
    for _ in range(max(8, int(n / SR * 60))):
        at = int(rng.uniform(0, 0.95) * n)
        pops += _place(n, dsp.highpass(_nz(int(0.006 * SR), rng), 3000.0) * rng.uniform(0.3, 1.0), at)
    return dsp.widen(dsp.stereo(dsp.fade_edges((bed + pops * 0.5).astype(FLOAT), 20.0, 60.0), pan), 1.3)


def zap(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    buzz = dsp.bandpass(_nz(n, rng), 2000.0, 8000.0) * (0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 120 * t))) * np.exp(-t / 0.12)
    tone = np.sin(2 * np.pi * 90 * t) * np.exp(-t / 0.15) * 0.5
    return dsp.stereo(dsp.fade_edges(dsp.drive((buzz + tone).astype(FLOAT), 2.0, 0.7), 0.2, 5.0), pan)


def power_down(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    f = 1400 * (0.05 ** (t / (n / SR)))
    y = np.sign(np.sin(2 * np.pi * np.cumsum(f) / SR)) * 0.4 * np.linspace(1, 0.2, n)
    return dsp.stereo(dsp.fade_edges(dsp.lowpass(y, 3000.0).astype(FLOAT), 2.0, 15.0), pan)


def servo(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    f = 160 + 90 * np.sin(np.pi * t / (n / SR))
    y = dsp.osc_saw(f, n).astype(np.float64) * 0.3 + dsp.bandpass(_nz(n, rng), 800.0, 3000.0) * 0.15
    return dsp.stereo(dsp.fade_edges(dsp.lowpass(y, 2500.0).astype(FLOAT), 3.0, 15.0), pan)


def ratchet(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    k = 0
    while k * 0.045 * SR < n:
        y += _place(n, dsp.bandpass(_nz(int(0.012 * SR), rng), 1500.0, 5000.0), int(k * 0.045 * SR))
        k += 1
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.5, 5.0), pan)


def orchestral_stab(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    for f in (110.0, 146.8, 164.8, 220.0, 293.7):
        for det in (-0.006, 0.006):
            y += np.sin(2 * np.pi * f * (1 + det) * t) * 0.12
    y *= np.exp(-t / 0.3) * (1 - np.exp(-t / 0.004))
    y += dsp.bandpass(_nz(n, rng), 400.0, 4000.0) * np.exp(-t / 0.03) * 0.3
    return dsp.widen(dsp.stereo(dsp.fade_edges(dsp.drive(y.astype(FLOAT), 1.6, 0.5), 0.5, 25.0), pan), 1.25)


def tympani_hit(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.sin(2 * np.pi * 82 * t) * np.exp(-t / 0.6) + 0.4 * np.sin(2 * np.pi * 82 * 1.5 * t) * np.exp(-t / 0.3)
    y += dsp.bandpass(_nz(n, rng), 150.0, 2000.0) * np.exp(-t / 0.015) * 0.5
    return dsp.stereo(dsp.fade_edges(dsp.drive(y.astype(FLOAT), 1.4, 0.5), 0.3, 30.0), pan)


def braam(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    for f in (55.0, 82.4, 110.0, 164.8):
        for det in (-0.008, 0.0, 0.009):
            y += dsp.osc_saw(f * (1 + det), n).astype(np.float64) * 0.14
    y = dsp.swept_lowpass(y, np.geomspace(200, 2600, n), segments=20)
    env = (1 - np.exp(-t / 0.08)) * np.exp(-t / (n / SR * 0.5))
    y = dsp.drive((y * env).astype(FLOAT), 2.2, 0.6)
    return dsp.widen(dsp.stereo(dsp.fade_edges(y, 5.0, 60.0), pan), 1.35)


def glass_shatter(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = dsp.highpass(_nz(n, rng), 2500.0) * np.exp(-t / 0.08) * 0.9
    for _ in range(14):
        f = rng.uniform(2200, 9000)
        y += _place(n, np.sin(2 * np.pi * f * _t(int(0.12 * SR))) * np.exp(-_t(int(0.12 * SR)) / 0.05) * 0.2, int(rng.uniform(0.02, 0.5) * SR))
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.1, 20.0), pan), 1.4)


def metal_clang(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    for f, a, d in ((523.0, 0.4, 0.4), (1270.0, 0.3, 0.3), (2130.0, 0.2, 0.2), (3170.0, 0.15, 0.12)):
        y += a * np.sin(2 * np.pi * f * t) * np.exp(-t / d)
    y += dsp.highpass(_nz(n, rng), 3000.0) * np.exp(-t / 0.005) * 0.6
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.1, 20.0), pan)


def blade_swoosh(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _noise_sweep(n, rng, (1500.0, 4000.0), (5000.0, 10000.0)) * np.sin(np.pi * t / (n / SR)) ** 0.6
    y += 0.2 * _sine_sweep(3200, 4800, n) * np.sin(np.pi * t / (n / SR))
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 2.0, 10.0), pan), 1.3)


def clock_tick(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = dsp.bandpass(_nz(n, rng), 2000.0, 6000.0) * np.exp(-t / 0.005) * 0.8
    y += _place(n, dsp.bandpass(_nz(int(0.03 * SR), rng), 1000.0, 3500.0) * np.exp(-_t(int(0.03 * SR)) / 0.006) * 0.6, int(0.5 * n))
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.1, 4.0), pan)


def bell_toll(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    for m, a, d in ((1.0, 1.0, 2.5), (2.0, 0.5, 1.8), (2.4, 0.4, 1.2), (3.0, 0.3, 0.8), (4.2, 0.2, 0.4)):
        y += a * np.sin(2 * np.pi * 220 * m * t) * np.exp(-t / d)
    y *= 0.5 * (1 - np.exp(-t / 0.003))
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 0.5, 50.0), pan), 1.2)


def magic_cast(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _noise_sweep(n, rng, (2000.0, 5000.0), (6000.0, 12000.0)) * np.sin(np.pi * t / (n / SR)) * 0.5
    for i, m in enumerate((1320.0, 1760.0, 2640.0, 3520.0)):
        y += _place(n, np.sin(2 * np.pi * m * _t(int(0.25 * SR))) * np.exp(-_t(int(0.25 * SR)) / 0.12) * 0.18, int(i * n / 5))
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 2.0, 20.0), pan), 1.4)


def portal(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _noise_sweep(n, rng, (120.0, 400.0), (2500.0, 6000.0)) * 0.6
    y += 0.5 * np.sin(2 * np.pi * np.cumsum(55 * (1 + 2 * (t / (n / SR)))) / SR) * np.sin(np.pi * t / (n / SR))
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 5.0, 30.0), pan), 1.5)


def robot_beep(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    for i in range(5):
        f = rng.choice([660.0, 880.0, 990.0, 1320.0])
        y += _place(n, dsp.osc_square(f, int(0.07 * SR)).astype(np.float64) * 0.2, int(i * 0.1 * SR))
    return dsp.stereo(dsp.fade_edges(dsp.lowpass(y, 5000.0).astype(FLOAT), 0.5, 5.0), pan)


def data_stream(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    bits = np.sign(rng.standard_normal(n)) * (rng.random(n) < 0.5)
    y = dsp.bandpass(bits, 1500.0, 7000.0) * (0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 40 * t))) * 0.5
    y *= np.linspace(1, 0.4, n)
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 2.0, 10.0), pan), 1.3)


def tape_stop(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    # a tone that slows to a halt, with a pitch dive
    f = 220 * (1 + 1.5 * np.exp(-t / 0.2)) * (1 - 0.95 * (t / (n / SR)) ** 1.5)
    y = dsp.osc_saw(np.maximum(f, 8), n).astype(np.float64) * 0.3 * np.linspace(1, 0.3, n)
    y += dsp.bandpass(_nz(n, rng), 300.0, 1500.0) * 0.08
    return dsp.stereo(dsp.fade_edges(dsp.lowpass(y, 3000.0).astype(FLOAT), 2.0, 20.0), pan)


def rewind_tape(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _sine_sweep(400, 2400, n) * 0.15 + dsp.bandpass(_nz(n, rng), 500.0, 4000.0) * 0.35
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 3.0, 15.0), pan)


def vinyl_scratch(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    for k in range(4):
        f = 900 * (1 + (0.6 if k % 2 else -0.6) * np.linspace(0, 1, int(0.1 * SR)))
        y += _place(n, dsp.osc_saw(f, int(0.1 * SR)).astype(np.float64) * 0.12 * np.hanning(int(0.1 * SR)), int(k * 0.11 * SR))
    y += dsp.bandpass(_nz(n, rng), 800.0, 5000.0) * 0.2
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 1.0, 10.0), pan), 1.3)


def snare_roll_build(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = np.zeros(n)
    k = 0.0
    while k * SR < n:
        at = int(k * SR)
        gap = 0.11 * (1 - 0.75 * (at / n)) + 0.02
        sn = dsp.bandpass(_nz(int(0.08 * SR), rng), 1200.0, 9000.0) * np.exp(-_t(int(0.08 * SR)) / 0.05) * (0.35 + 0.65 * at / n)
        y += _place(n, sn, at)
        k += gap
    return dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 2.0, 6.0), pan)


def riser_tight(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = _sine_sweep(110, 880, n) * (t / (n / SR)) ** 1.5 * 0.5
    y += _noise_sweep(n, rng, (600.0, 1500.0), (4000.0, 9000.0)) * (t / (n / SR)) * 0.5
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 3.0, 3.0), pan), 1.2)


def deep_rumble(n: int, t: np.ndarray, rng: np.random.Generator, pan: float = 0.0, **_) -> np.ndarray:
    y = dsp.lowpass(dsp.noise(n, rng, "brown"), 90.0) * (0.6 + 0.4 * np.sin(2 * np.pi * 0.7 * t)) * 2.0
    y += 0.4 * np.sin(2 * np.pi * 38 * t)
    return dsp.widen(dsp.stereo(dsp.fade_edges(y.astype(FLOAT), 40.0, 80.0), pan), 1.2)


GENERATORS: dict[str, Callable[..., np.ndarray]] = {
    "downlifter": downlifter, "cymbal_swell": cymbal_swell, "punch": punch, "slam": slam, "thud": thud, "door_close": door_close,
    "footstep": footstep, "camera_shutter": camera_shutter, "laser": laser, "powerup": powerup, "notification": notification,
    "message_pop": message_pop, "ui_tap": ui_tap, "toggle": toggle, "keyboard_burst": keyboard_burst, "beep_error": beep_error,
    "phone_ring": phone_ring, "cash_register": cash_register, "wind_gust": wind_gust, "water_drop": water_drop, "splash": splash,
    "bubble": bubble, "thunder": thunder, "fire_crackle": fire_crackle, "zap": zap, "power_down": power_down, "servo": servo,
    "ratchet": ratchet, "orchestral_stab": orchestral_stab, "tympani_hit": tympani_hit, "braam": braam, "glass_shatter": glass_shatter,
    "metal_clang": metal_clang, "blade_swoosh": blade_swoosh, "clock_tick": clock_tick, "bell_toll": bell_toll, "magic_cast": magic_cast,
    "portal": portal, "robot_beep": robot_beep, "data_stream": data_stream, "tape_stop": tape_stop, "rewind_tape": rewind_tape,
    "vinyl_scratch": vinyl_scratch, "snare_roll_build": snare_roll_build, "riser_tight": riser_tight, "deep_rumble": deep_rumble,
}

DEFAULT_DURATIONS: dict[str, float] = {
    "downlifter": 1.2, "cymbal_swell": 1.0, "punch": 0.25, "slam": 0.6, "thud": 0.35, "door_close": 0.6, "footstep": 0.15, "camera_shutter": 0.2,
    "laser": 0.35, "powerup": 0.7, "notification": 0.6, "message_pop": 0.15, "ui_tap": 0.06, "toggle": 0.14, "keyboard_burst": 0.9, "beep_error": 0.55,
    "phone_ring": 1.6, "cash_register": 0.6, "wind_gust": 2.0, "water_drop": 0.2, "splash": 0.7, "bubble": 0.1, "thunder": 1.8, "fire_crackle": 2.5,
    "zap": 0.3, "power_down": 0.8, "servo": 0.5, "ratchet": 0.5, "orchestral_stab": 1.0, "tympani_hit": 1.0, "braam": 2.2, "glass_shatter": 0.8,
    "metal_clang": 0.7, "blade_swoosh": 0.3, "clock_tick": 0.5, "bell_toll": 2.5, "magic_cast": 1.0, "portal": 1.5, "robot_beep": 0.6, "data_stream": 0.8,
    "tape_stop": 1.0, "rewind_tape": 0.8, "vinyl_scratch": 0.6, "snare_roll_build": 1.6, "riser_tight": 0.8, "deep_rumble": 2.5,
}

SHORT_DOC: dict[str, str] = {
    "downlifter": "Falling noise + tone sweep (end of a section)", "cymbal_swell": "Cymbal crescendo", "punch": "Short punchy hit", "slam": "Heavy slam with crack",
    "thud": "Soft low thud", "door_close": "Door with creak, slam and latch", "footstep": "Single footstep", "camera_shutter": "Camera click (two-stage)",
    "laser": "Falling laser zap", "powerup": "Ascending arpeggio blips", "notification": "Two-note app chime", "message_pop": "Tiny pop for messages",
    "ui_tap": "Very soft UI tap", "toggle": "Click-clack switch", "keyboard_burst": "Typing burst", "beep_error": "Double error buzz",
    "phone_ring": "Old phone ring (2 rings)", "cash_register": "Register ding + coins + drawer", "wind_gust": "Broadband wind gust", "water_drop": "Pitch-bending water drop",
    "splash": "Water splash with droplets", "bubble": "Rising bubble blip", "thunder": "Crack + long rumble", "fire_crackle": "Crackling fire bed",
    "zap": "Electric buzz", "power_down": "Machine whine descending to a halt", "servo": "Motor servo move", "ratchet": "Ratchet clicks",
    "orchestral_stab": "Cluster orchestral stab", "tympani_hit": "Single timpani", "braam": "Big brassy trailer braam", "glass_shatter": "Shattering glass",
    "metal_clang": "Inharmonic metal clang", "blade_swoosh": "Fast blade swoosh", "clock_tick": "Tick and tock", "bell_toll": "Church-bell toll",
    "magic_cast": "Rising shimmer with sparkle notes", "portal": "Deep swirling suction", "robot_beep": "Square-wave beeps", "data_stream": "Gated digital chatter",
    "tape_stop": "Sound slowing to a stop", "rewind_tape": "Tape rewind whistle", "vinyl_scratch": "Turntable scratches", "snare_roll_build": "Accelerating snare roll",
    "riser_tight": "Short tight riser", "deep_rumble": "Very low rumble",
}

_ROOM_IR: dict[tuple[float, str], np.ndarray] = {}


def _room_ir(seconds: float, kind: str = "room") -> np.ndarray:
    """Studio impulse for the design stage's reverb (early reflections + a tail that builds up and darkens)."""
    key = (round(seconds, 2), kind)
    if key not in _ROOM_IR:
        _ROOM_IR[key] = dsp.make_ir_v2(max(0.25, seconds), kind, rng=np.random.default_rng(5))
    return _ROOM_IR[key]


def loudness_fit(clip: np.ndarray, target_db: float) -> np.ndarray:
    """Scale a clip so its loudest 200 ms window has the target RMS; the peak never exceeds 0.98."""
    y = np.asarray(clip, dtype=np.float32)
    if y.size == 0:
        return y
    mono = y if y.ndim == 1 else y.mean(axis=1)
    w = min(len(mono), int(0.2 * SR))
    sq = np.square(mono.astype(np.float64))
    csum = np.concatenate([[0.0], np.cumsum(sq)])
    loudest = float((csum[w:] - csum[:-w]).max() / w) if len(mono) > w else float(sq.mean())
    rms = math.sqrt(loudest + 1e-12)
    y = y * (10 ** (target_db / 20) / rms)
    pk = float(np.max(np.abs(y)))
    if pk > 0.98:
        y = y * (0.98 / pk)
    return y.astype(np.float32)


def normalize_design(design: dict | None) -> dict:
    out = dict(DESIGN_DEFAULT)
    if not design:
        return out
    for k, v in design.items():
        if k in DESIGN_DEFAULT and v is not None:
            out[k] = v
    for k, (lo, hi, typ) in DESIGN_RANGES.items():
        if lo is not None:
            out[k] = float(min(max(float(out[k]), lo), hi))
    out["reverse"] = bool(out["reverse"])
    out["keepDuration"] = bool(out["keepDuration"])
    out["space"] = str(out.get("space") or "room") if str(out.get("space") or "room") in SPACES else "room"
    out["distortion"] = str(out.get("distortion") or "soft") if str(out.get("distortion") or "soft") in DISTORTIONS else "soft"
    return out


def apply_design(clip: np.ndarray, design: dict | None, seed: int = 1, rng: np.random.Generator | None = None) -> np.ndarray:
    """Sculpt a synthesized clip with the design stage."""
    d = normalize_design(design)
    n = len(clip)
    if n == 0:
        return clip
    rng = rng or np.random.default_rng(seed)
    y = clip.astype(np.float32)
    p = float(d["pitchSemitones"])
    if abs(p) > 0.01:
        if d["keepDuration"]:  # a true pitch shift (the duration is kept by construction, not by truncating the tail)
            y = dsp.pitch_shift(y, p)
        else:
            y = np.stack([dsp.resample_ratio(y[:, c], 2 ** (p / 12)) for c in range(2)], axis=1) if y.ndim == 2 else dsp.resample_ratio(y, 2 ** (p / 12))
    if d["lowCutHz"] > 20:
        y = np.stack([dsp.highpass(y[:, c], float(d["lowCutHz"])) for c in range(2)], axis=1)
    if abs(d["brightnessDb"]) > 0.05:
        y = np.stack([dsp.shelf(y[:, c], 4000.0, float(d["brightnessDb"])) for c in range(2)], axis=1)
    if d["drive"] > 0.05:
        amt, kind = float(d["drive"]), d["distortion"]
        if kind == "hard":
            y = np.clip(y * (1.0 + amt), -0.7, 0.7)
        elif kind == "tube":
            y = dsp.tape_sat(y, 1.0 + amt * 0.9, 0.8, 1.5)
        elif kind == "bitcrush":
            steps = max(2, int(round(16 - amt * 3)))
            y = np.round(y * (1.0 + amt * 0.5) * steps) / steps
            hold = max(1, int(1 + amt))
            y = np.repeat(y[::hold], hold, axis=0)[: len(y)]
        else:
            y = dsp.drive(y, 1.0 + amt, 0.8)
    if float(d["punch"]) != 1.0:
        y = dsp.transient(y, float(d["punch"]), 1.0)
    if float(d["width"]) != 1.0 and y.ndim == 2:
        y = dsp.stereo_width(y, float(d["width"]), 1.0, 200.0)
    if d["reverse"]:
        y = y[::-1].copy()
    if d["intensity"] != 1.0:
        y = y * float(np.clip(d["intensity"], 0.3, 2.0)) ** 0.5
    if d["reverb"] > 0.005:
        ir = _room_ir(0.35 + float(d["tailSeconds"]), d["space"])
        wet = np.stack([dsp.convolve(y[:, c].astype(np.float64), ir[:, c])[: len(y)] for c in range(2)], axis=1)
        y = (y * (1 - 0.5 * d["reverb"]) + wet * (d["reverb"] * 0.6)).astype(np.float32)
    return y


def synthesize_designed(kind: str, duration_s: float | None = None, seed: int = 1, pan: float = 0.0, design: dict | None = None) -> np.ndarray:
    """Any SFX (classic or new) with the design stage applied. Returns (n, 2) float32 of exactly `duration_s` seconds."""
    base = S.resolve_kind(kind) if kind in S.SFX_KINDS else (kind if kind in GENERATORS else None)
    if base is None:
        base = "whoosh"
    duration_s = max(0.02, float(duration_s or DEFAULT_DURATIONS.get(base) or S.DEFAULT_DURATIONS.get(base) or 0.5))
    if base in GENERATORS:
        n = int(round(duration_s * SR))
        t = _t(n)
        rng = np.random.default_rng(seed)
        clip = GENERATORS[base](n, t, rng, pan=pan)
        clip = np.nan_to_num(np.asarray(clip, dtype=np.float64), nan=0.0, posinf=0.0, neginf=0.0)
        pk = float(np.max(np.abs(clip))) if clip.size else 0.0
        if pk > 0.98:
            clip = clip / pk * 0.98
        f = min(n // 2, int(0.003 * SR))
        if f > 0:
            ramp = np.linspace(0, 1, f)
            clip[:f] *= ramp[:, None]
            clip[-f:] *= ramp[::-1][:, None]
    else:
        clip = S.synthesize_sfx(base, duration_s, seed, pan)
    clip = clip.astype(np.float32)
    n_target = int(round(duration_s * SR))
    if design:
        clip = apply_design(clip, design, seed)
    clip = np.asarray(clip, dtype=np.float32)
    if len(clip) != n_target:
        # a pitched-down clip is longer than its slot: fit_length truncates, so ring the end out instead of
        # cutting it mid-sound (a 4 ms cosine release — inaudible as an edit, removes the click)
        shortened = len(clip) > n_target
        clip = np.stack([dsp.fit_length(clip[:, c], n_target) for c in range(2)], axis=1)
        if shortened:
            fo = min(len(clip) // 2, int(0.004 * SR))
            if fo > 2:
                clip[-fo:] *= (0.5 + 0.5 * np.cos(np.linspace(0.0, np.pi, fo, dtype=np.float32)))[:, None]
    group = _group_of(base) if base in GENERATORS else CLASSIC_GROUPS.get(base, "designed")
    return loudness_fit(clip, _GROUP_LEVEL_DB.get(group, -16.0))


# ---- v3.2 families (UI, stingers, transitions, mechanical, sci-fi, nature beds, creatures, foley, impacts, whooshes)
from .sfxregistry import DURATIONS as _EXTRA_DURATIONS, extra_generators as _extra_generators, group_of as _group_of, short_doc as _short_doc  # noqa: E402

GENERATORS.update(_extra_generators())
DEFAULT_DURATIONS.update({k: v for k, v in _EXTRA_DURATIONS.items() if k in GENERATORS})
SHORT_DOC.update({k: _short_doc(k) for k in GENERATORS if k not in SHORT_DOC})
EXTRA_KINDS: tuple[str, ...] = tuple(k for k in GENERATORS if k not in NEW_KINDS)
CLASSIC_GROUPS = {"whoosh": "whoosh", "swipe": "whoosh", "transition_sweep": "whoosh", "riser": "transition", "riser_reverse": "transition", "impact": "impact", "cinematic_hit": "impact", "sub_drop": "sub_bass", "boom_soft": "impact", "reveal_chime": "ui", "success_chime": "ui", "sparkle": "stinger", "ui_click": "ui", "pop": "ui", "typewriter_key": "ui", "ambient_pad": "nature_bed", "heartbeat": "creature", "glitch": "scifi"}


def resolve_any(kind: str) -> str | None:
    """Resolve a cue kind across the classic library, the aliases and the designed library (None when unknown)."""
    k = (kind or "").strip().lower().replace("-", "_").replace(" ", "_")
    k = S._ALIASES.get(k, k)
    if k in GENERATORS:
        return k
    if k in S.SFX_KINDS:
        return k
    return None


def all_kinds() -> list[str]:
    return list(S.SFX_KINDS) + list(NEW_KINDS) + list(EXTRA_KINDS)


def groups() -> list[str]:
    return sorted({_group_of(k) for k in GENERATORS} | set(CLASSIC_GROUPS.values()))


def catalogue() -> list[dict]:
    out = []
    for k in S.SFX_KINDS:
        out.append({"kind": k, "defaultSeconds": S.DEFAULT_DURATIONS.get(k, 0.5), "group": CLASSIC_GROUPS.get(k, "classic")})
    for k in list(NEW_KINDS) + list(EXTRA_KINDS):
        out.append({"kind": k, "defaultSeconds": DEFAULT_DURATIONS.get(k, 0.5), "group": _group_of(k), "description": SHORT_DOC.get(k, "")})
    return out
