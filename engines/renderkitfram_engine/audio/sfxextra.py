"""SFX library v3.2 — further synthesised sound-effect kinds in themed families (see sfxextra2.py for
mechanical, sci-fi, nature, creatures, foley, impacts and whooshes):

  UI / app        hover, confirm, deny, delete, lock, unlock, menu, toast, badge, progress, send, receive …
  Stingers        logo hits, idents, genre stings, fanfares, level-up, coins, gong, comedy …
  Transitions     tonal / noise / orchestral risers, downlifter, reverse cymbal / piano, swells, clocks, alarms
  Sub / bass       sub booms and impacts, bass drop, earthquake, low rumble

Everything is procedural (no samples): oscillators, filtered noise, modal synthesis, formant filters,
deterministic for a given seed, stereo float32 at 48 kHz. Every generator has the signature
``(n, t, rng, pan=0.0, **_) -> (n, 2) array`` so the generic design stage applies to all of them."""
from __future__ import annotations

import numpy as np

from . import dsp
from .dsp import FLOAT, SR

TAU = 2 * np.pi


# ---------------------------------------------------------------- helpers
def tt(n: int) -> np.ndarray:
    return np.arange(n) / SR


def at(seconds: float) -> int:
    return int(seconds * SR)


def nz(n: int, rng: np.random.Generator, color: str = "white") -> np.ndarray:
    return dsp.noise(n, rng, color)


def sine(f: float, n: int, amp: float = 1.0) -> np.ndarray:
    return amp * np.sin(TAU * f * tt(n))


def sweep(f0: float, f1: float, n: int, tau: float | None = None) -> np.ndarray:
    """Exponential sweep f0 -> f1 over the clip, or an exponentially decaying chirp when `tau` is given."""
    t = tt(n)
    if tau is None:
        f = f0 * (f1 / max(f0, 1e-6)) ** (t / (n / SR))
    else:
        f = f1 + (f0 - f1) * np.exp(-t / tau)
    return np.sin(TAU * np.cumsum(f) / SR)


def dec(t: np.ndarray, tau: float) -> np.ndarray:
    return np.exp(-t / max(tau, 1e-6))


def ar(t: np.ndarray, attack: float, tau: float) -> np.ndarray:
    """Attack (seconds) then exponential decay."""
    return (1 - np.exp(-t / max(attack, 1e-6))) * dec(t, tau)


def place(n: int, x: np.ndarray, at_s: float, gain: float = 1.0) -> np.ndarray:
    """Add clip `x` into a zero buffer of length n at `at_s` seconds."""
    out = np.zeros(n)
    pos = int(at_s * SR)
    if pos >= n:
        return out
    end = min(n, pos + len(x))
    out[pos:end] += x[: end - pos] * gain
    return out


def modal(n: int, partials: list[tuple[float, float, float]], hit: tuple[float, float, float] | None = None, rng=None, attack: float = 0.0008) -> np.ndarray:
    """Modal synthesis: partials = [(frequency, amplitude, decay-seconds), ...]. hit = (lo, hi, gain) adds a
    short band-passed excitation burst."""
    t = tt(n)
    y = np.zeros(n)
    for f, a, d in partials:
        if f <= 0 or a <= 0:
            continue
        y += a * np.sin(TAU * f * t + (f % 1.0)) * dec(t, d)
    y *= 1 - np.exp(-t / attack)
    if hit and rng is not None:
        y += dsp.bandpass(nz(n, rng), hit[0], hit[1]) * dec(t, 0.004) * hit[2]
    return y


def out(y: np.ndarray, pan: float = 0.0, fade_in: float = 1.0, fade_out: float = 10.0, width: float = 1.0, peak_db: float = -3.0) -> np.ndarray:
    """Common peak level (so every kind is audible at the same volumeDb), pan, width and edge fades."""
    st = dsp.stereo(y.astype(FLOAT), pan)
    if width != 1.0:
        st = dsp.widen(st, width)
    st = dsp.normalize_peak(st, peak_db)  # after widening: every kind lands at the same peak whatever its width
    return dsp.fade_edges(st, fade_in, fade_out)


def bed(n: int, x: np.ndarray, pan: float = 0.0, gain: float = 0.4) -> np.ndarray:
    """An ambience bed: faded, widened, and peaked 9 dB below one-shot effects (it sits under the mix)."""
    st = dsp.widen(dsp.stereo(x.astype(FLOAT), pan), 1.3)
    st = dsp.normalize_peak(st, -12.0) * min(1.0, gain * 2.5)
    return dsp.fade_edges(st, 60.0, 60.0)


def train(n: int, rng: np.random.Generator, rate_hz: float, gen, jitter_s: float = 0.0, accelerate: float = 0.0) -> np.ndarray:
    """Repeat a short generator at rate_hz (accelerate > 0: the rate grows by that fraction per second)."""
    y = np.zeros(n)
    pos = 0.0
    while pos < n:
        y += place(n, gen(pos), (pos + rng.uniform(0, jitter_s) * SR) / SR)
        rate = rate_hz * (1 + accelerate * pos / SR)
        pos += SR / max(rate, 1e-3)
    return y


def pulse(f: float, n: int, duty: float = 0.5) -> np.ndarray:
    return dsp.osc_pulse(f, n, duty)


# ================================================================ UI / app
def ui_hover(n, t, rng, pan=0.0, **_):
    """Tiny airy tick when a pointer glides over something."""
    y = dsp.bandpass(nz(n, rng), 2500.0, 6500.0) * dec(t, 0.006) * 0.7 + sweep(1800, 2400, n) * dec(t, 0.01) * 0.2
    return out(y, pan, 0.2, 3)


def ui_confirm(n, t, rng, pan=0.0, **_):
    """Two-note rising confirm (tick + warm blip)."""
    m = at(0.08)
    y = place(n, sine(1320, m) * dec(tt(m), 0.03), 0.0)
    m = at(0.25)
    y += place(n, (sine(1760, m) + 0.3 * sine(3520, m)) * dec(tt(m), 0.08), 0.06)
    y += dsp.bandpass(nz(n, rng), 3000.0, 8000.0) * dec(t, 0.002) * 0.3
    return out(y, pan)


def ui_deny(n, t, rng, pan=0.0, **_):
    """Low double buzz: not allowed."""
    y = dsp.lowpass(np.sign(sine(220, n)), 1800.0) * (((t < 0.09) | ((t > 0.13) & (t < 0.24))).astype(float))
    return out(y, pan, 0.5, 10)


def ui_delete(n, t, rng, pan=0.0, **_):
    """Descending 'gone' blip with a tiny suck of air."""
    y = sweep(900, 180, n, 0.12) * dec(t, 0.16) + dsp.bandpass(nz(n, rng), 800.0, 4000.0) * dec(t, 0.05) * 0.3
    return out(y, pan)


def ui_lock(n, t, rng, pan=0.0, **_):
    """Heavy clunk + click (a lock engaging)."""
    y = sweep(160, 70, n, 0.03) * dec(t, 0.09) + modal(n, [(2100, 0.4, 0.02), (3300, 0.3, 0.015)], (2000, 7000, 0.5), rng)
    return out(y, pan)


def ui_unlock(n, t, rng, pan=0.0, **_):
    """Click then a light rising blip (released)."""
    y = modal(n, [(2600, 0.4, 0.012), (4100, 0.25, 0.01)], (2500, 9000, 0.6), rng)
    m = at(0.18)
    y += place(n, sweep(600, 1400, m) * dec(tt(m), 0.06), 0.04) * 0.5
    return out(y, pan)


def menu_open(n, t, rng, pan=0.0, **_):
    """Soft slide-up of clicks (a panel unfolding)."""
    dur = n / SR
    ticks = train(n, rng, 40.0, lambda p: dsp.bandpass(nz(at(0.01), rng), 2000.0, 7000.0) * dec(tt(at(0.01)), 0.002), jitter_s=0.002) * 0.25
    y = sweep(400, 1300, n) * np.sin(np.pi * t / dur) * 0.35 + ticks
    return out(y, pan)


def menu_close(n, t, rng, pan=0.0, **_):
    """Soft slide-down of clicks (a panel folding away)."""
    return menu_open(n, t[::-1], rng, pan)[::-1]


def toast_chime(n, t, rng, pan=0.0, **_):
    """Friendly three-note toast (C6 E6 G6, bell-like)."""
    y = np.zeros(n)
    for i, f in enumerate((1046.5, 1318.5, 1568.0)):
        y += place(n, modal(at(0.5), [(f, 0.5, 0.22), (f * 2.76, 0.15, 0.1)]), 0.07 * i)
    return out(y, pan)


def badge_unlock(n, t, rng, pan=0.0, **_):
    """Triumphant little arpeggio + sparkle (achievement unlocked)."""
    y = np.zeros(n)
    for i, f in enumerate((523.25, 659.25, 783.99, 1046.5, 1318.5)):
        m = at(0.6)
        y += place(n, (sine(f, m) + 0.3 * sine(f * 2, m)) * ar(tt(m), 0.003, 0.25), 0.055 * i)
    for _ in range(12):
        m = at(0.06)
        y += place(n, sine(rng.uniform(3000, 7000), m) * dec(tt(m), 0.02), rng.uniform(0.2, 0.9) * n / SR) * rng.uniform(0.2, 0.6)
    return out(y, pan)


def progress_complete(n, t, rng, pan=0.0, **_):
    """Loading-bar finish: quick ticks then a bright chord."""
    ticks = train(n, rng, 60.0, lambda p: dsp.bandpass(nz(at(0.01), rng), 3000.0, 9000.0) * dec(tt(at(0.01)), 0.0015)) * np.exp(-t * 3)
    k = int(0.45 * n)
    m = n - k
    chord = (sine(880, m) + sine(1108.7, m) + sine(1318.5, m)) * ar(tt(m), 0.01, 0.3) * 0.3
    y = ticks
    y[k:] += chord
    return out(y, pan)


def send_whoosh(n, t, rng, pan=0.0, **_):
    """Message sent: a quick upward puff of air + pop."""
    dur = n / SR
    y = dsp.bandpass(nz(n, rng), 600.0, 5000.0) * np.exp(-((t / dur - 0.3) ** 2) / 0.03) * 0.6 + sweep(500, 2200, n) * dec(t, 0.08) * 0.3
    return out(y, pan)


def receive_ding(n, t, rng, pan=0.0, **_):
    """Single glassy ding (message received)."""
    return out(modal(n, [(1760, 0.6, 0.5), (3520, 0.2, 0.25), (2637, 0.15, 0.3)]), pan)


def loading_tick(n, t, rng, pan=0.0, **_):
    """Soft periodic tick (a spinner)."""
    return out(train(n, rng, 3.0, lambda p: dsp.bandpass(nz(at(0.02), rng), 1800.0, 5000.0) * dec(tt(at(0.02)), 0.004)) * 0.8, pan)


def mouse_click(n, t, rng, pan=0.0, **_):
    """Muted plastic mouse click."""
    return out(modal(n, [(1400, 0.5, 0.006), (2700, 0.3, 0.004)], (1200, 6000, 0.7), rng), pan, 0.1, 3)


def key_press(n, t, rng, pan=0.0, **_):
    """Deeper mechanical keyboard press (thock + clack)."""
    y = sweep(220, 140, n, 0.01) * dec(t, 0.012) * 0.5 + dsp.bandpass(nz(n, rng), 1500.0, 6000.0) * dec(t, 0.003) * 0.6
    return out(y, pan, 0.1, 4)


def swipe_soft(n, t, rng, pan=0.0, **_):
    """Gentle swipe of a finger across glass."""
    y = dsp.bandpass(nz(n, rng), 900.0, 5000.0) * np.sin(np.pi * t / (n / SR)) ** 1.5
    return out(y, pan, 3, 8)


def toggle_switch(n, t, rng, pan=0.0, **_):
    """Physical flip switch: clack + tiny spring resonance."""
    m = at(0.08)
    y = modal(n, [(1200, 0.5, 0.01), (2400, 0.3, 0.008)], (1500, 7000, 0.8), rng) + place(n, sweep(900, 600, m) * dec(tt(m), 0.03), 0.02) * 0.3
    return out(y, pan)


def slider_tick(n, t, rng, pan=0.0, **_):
    """Ratchet-like micro ticks of a slider being dragged."""
    return out(train(n, rng, 55.0, lambda p: dsp.bandpass(nz(at(0.01), rng), 2500.0, 8000.0) * dec(tt(at(0.01)), 0.0015)), pan, 1, 6)


def scroll_tick(n, t, rng, pan=0.0, **_):
    """Very soft wheel ticks, slowing down."""
    return out(train(n, rng, 45.0, lambda p: dsp.bandpass(nz(at(0.01), rng), 1500.0, 4500.0) * dec(tt(at(0.01)), 0.0015), accelerate=-0.7) * (1 - t / (n / SR)), pan, 1, 6)


# ================================================================ stingers / musical
def logo_hit(n, t, rng, pan=0.0, **_):
    """Big warm logo hit: sub + chord bloom + airy tail (brand ident)."""
    f0 = 55.0
    y = sine(f0, n) * ar(t, 0.002, 0.5) * 0.9
    for i, m in enumerate((1.0, 1.5, 2.0, 2.5, 3.0, 4.0)):
        y += sine(f0 * 4 * m, n) * ar(t, 0.004, 0.35 + 0.08 * i) * (0.22 / (i + 1))
    y += dsp.bandpass(nz(n, rng), 400.0, 8000.0) * ar(t, 0.002, 0.25) * 0.25
    return out(dsp.drive(y, 1.4, 0.3), pan, 0.5, 120, width=1.3)


def logo_soft(n, t, rng, pan=0.0, **_):
    """Soft logo: warm major chord swell with shimmer."""
    y = np.zeros(n)
    for i, m in enumerate((1.0, 1.25, 1.5, 2.0, 3.0)):
        y += sine(220 * m, n) * (1 - np.exp(-t / 0.06)) * dec(t, 0.5 + 0.1 * i) * 0.2
    y += dsp.bandpass(nz(n, rng), 6000.0, 12000.0) * dec(t, 0.3) * 0.04
    return out(y, pan, 2, 80, width=1.2)


def ident_rise(n, t, rng, pan=0.0, **_):
    """Rising arpeggio ident landing on a bright sustained chord."""
    y = np.zeros(n)
    for i, f in enumerate((261.6, 329.6, 392.0, 523.3, 659.3, 784.0, 1046.5)):
        m = at(0.5)
        y += place(n, (sine(f, m) + 0.3 * sine(f * 2, m)) * dec(tt(m), 0.18), 0.07 * i)
    k = int(0.6 * n)
    m = n - k
    y[k:] += (sine(1046.5, m) + sine(1318.5, m) + sine(1568.0, m)) * np.linspace(1, 0, m) * 0.15
    return out(y, pan)


def sting_comedy(n, t, rng, pan=0.0, **_):
    """Cartoon 'wah-wah' muted-trumpet sting."""
    y = np.zeros(n)
    for i, f in enumerate((233.1, 220.0, 207.7, 196.0)):
        m = at(0.22)
        wob = dsp.osc_saw(f * (1 + 0.006 * np.sin(TAU * 6 * tt(m))), m).astype(np.float64)
        y += place(n, dsp.lowpass(wob, 1400.0) * np.hanning(m) * (0.7 - 0.1 * i), 0.2 * i)
    return out(y, pan, 1, 30)


def sting_suspense(n, t, rng, pan=0.0, **_):
    """Low string cluster that swells and hangs (dread)."""
    y = np.zeros(n)
    for f, a in ((55.0, 0.3), (58.3, 0.3), (82.4, 0.2), (110.0, 0.15), (116.5, 0.12)):
        y += dsp.osc_saw(f, n).astype(np.float64) * a
    y = dsp.swept_lowpass(y, np.geomspace(200, 2400, n), segments=20)
    y *= (1 - np.exp(-t / (0.4 * n / SR))) * np.linspace(1, 0.4, n)
    return out(dsp.drive(y, 1.5, 0.4), pan, 10, 80, width=1.3)


def sting_horror(n, t, rng, pan=0.0, **_):
    """Dissonant high string stab with a metallic scrape (horror hit)."""
    y = np.zeros(n)
    for f, a in ((880.0, 0.2), (932.3, 0.2), (1244.5, 0.12), (1318.5, 0.12)):
        y += dsp.osc_saw(f, n).astype(np.float64) * a * np.exp(-t / 1.2)
    y += dsp.bandpass(nz(n, rng), 2000.0, 9000.0) * dec(t, 0.06) * 0.8
    y = dsp.tremolo(y, 7.0, 0.5)
    return out(y, pan, 0.3, 100, width=1.4)


def sting_romantic(n, t, rng, pan=0.0, **_):
    """Warm major-seventh swell with a harp-like sparkle."""
    y = np.zeros(n)
    for f in (261.6, 329.6, 392.0, 493.9, 659.3):
        y += sine(f, n) * (1 - np.exp(-t / 0.15)) * dec(t, 0.6) * 0.2
    for i, f in enumerate((1046.5, 1318.5, 1568.0, 1975.5)):
        m = at(0.5)
        y += place(n, sine(f, m) * dec(tt(m), 0.2), 0.08 * i) * 0.12
    return out(y, pan, 5, 100)


def sting_dramatic(n, t, rng, pan=0.0, **_):
    """Single low piano-like stab with a long decaying overtone series (a drama beat)."""
    y = modal(n, [(110, 0.7, 1.6), (220, 0.35, 1.1), (330, 0.2, 0.8), (440, 0.12, 0.5), (554, 0.08, 0.35)], (200, 3000, 0.35), rng, attack=0.003)
    return out(y, pan, 0.5, 150, width=1.15)


def sting_short(n, t, rng, pan=0.0, **_):
    """Very short orchestral stab (section punctuation)."""
    y = np.zeros(n)
    for f in (146.8, 220.0, 293.7, 370.0):
        y += dsp.osc_saw(f, n).astype(np.float64) * np.exp(-t / 0.22) * 0.15
    y += dsp.bandpass(nz(n, rng), 300.0, 4000.0) * dec(t, 0.02) * 0.3
    return out(dsp.lowpass(y, 5000.0), pan)


def fanfare_short(n, t, rng, pan=0.0, **_):
    """Triumphant brass fanfare (four notes + sustained fifth)."""
    y = np.zeros(n)
    for f, start, d in ((392.0, 0.0, 0.16), (523.3, 0.17, 0.16), (659.3, 0.34, 0.16), (784.0, 0.51, 0.6)):
        m = at(d)
        tone = (dsp.osc_saw(f, m) + 0.5 * dsp.osc_saw(f * 1.004, m)).astype(np.float64)
        y += place(n, dsp.lowpass(tone, 3500.0) * (1 - np.exp(-tt(m) / 0.01)) * np.hanning(m) ** 0.3, start)
    return out(dsp.drive(y, 1.3, 0.4), pan, 1, 60, width=1.25)


def victory_fanfare(n, t, rng, pan=0.0, **_):
    """Game victory theme: melody over brass + timpani."""
    y = np.zeros(n)
    for f, start in ((523.3, 0.0), (523.3, 0.11), (523.3, 0.22), (659.3, 0.33), (784.0, 0.44), (1046.5, 0.58)):
        m = at(0.3 if start < 0.5 else 0.7)
        y += place(n, (sine(f, m) + 0.4 * sine(f * 2, m) + 0.15 * sine(f * 3, m)) * ar(tt(m), 0.005, 0.25), start) * 0.6
    for start in (0.0, 0.22, 0.44):
        m = at(0.3)
        y += place(n, sweep(120, 60, m, 0.04) * dec(tt(m), 0.15), start) * 0.5
    return out(y, pan, 1, 120)


def level_up(n, t, rng, pan=0.0, **_):
    """Rapid ascending coin-like arpeggio (level up)."""
    y = np.zeros(n)
    for i in range(8):
        m = at(0.09)
        y += place(n, pulse(440 * (2 ** (i / 6)), m, 0.25) * dec(tt(m), 0.04), 0.045 * i) * 0.35
    return out(dsp.lowpass(y, 7000.0), pan)


def coin(n, t, rng, pan=0.0, **_):
    """Classic arcade coin (B5 then E6, square waves)."""
    y = place(n, pulse(988, at(0.08), 0.5) * 0.4, 0.0) + place(n, pulse(1319, at(0.5)) * 0.4, 0.08)
    return out(dsp.lowpass(y, 8000.0), pan, 0.1, 15)


def coin_drop(n, t, rng, pan=0.0, **_):
    """Coin landing on a table: ring, bounce, settle."""
    y = np.zeros(n)
    f = 4200 * rng.uniform(0.9, 1.1)
    for i, start in enumerate((0.0, 0.12, 0.19, 0.24)):
        y += place(n, modal(at(0.4), [(f, 0.5, 0.25), (f * 1.5, 0.3, 0.18), (f * 2.1, 0.15, 0.1)]), start) * (1 - 0.25 * i)
    return out(y, pan)


def jackpot(n, t, rng, pan=0.0, **_):
    """Coin shower + happy chime."""
    y = np.zeros(n)
    for _ in range(40):
        y += place(n, modal(at(0.15), [(rng.uniform(3500, 6000), 0.4, 0.06)]), rng.uniform(0, 0.8) * n / SR) * rng.uniform(0.2, 0.6)
    k = int(0.6 * n)
    y += place(n, badge_unlock(k, tt(k), rng)[:, 0], 0.1) * 0.5
    return out(y, pan)


def treasure(n, t, rng, pan=0.0, **_):
    """Mystery chime + shimmer (a chest opening)."""
    y = modal(n, [(1318.5, 0.3, 0.5), (1975.5, 0.2, 0.4), (2637.0, 0.12, 0.3)])
    y += dsp.bandpass(nz(n, rng), 5000.0, 12000.0) * (t / (n / SR)) ** 2 * 0.15
    return out(y, pan, 1, 60)


def pluck_chord(n, t, rng, pan=0.0, **_):
    """Plucked chord (guitar / ukulele strum, Karplus-Strong)."""
    y = np.zeros(n)
    for i, m in enumerate((1.0, 1.26, 1.5, 2.0)):
        y += place(n, dsp.karplus_strong(196 * m, min(1.2, n / SR), 0.5, 0.996, rng), 0.02 * i) * 0.3
    return out(y, pan, 0.5, 30)


def chord_swell(n, t, rng, pan=0.0, **_):
    """Synth pad chord swell (soft, warm)."""
    y = np.zeros(n)
    for m in (1.0, 1.26, 1.5, 2.0, 2.52):
        for det in (-0.004, 0.004):
            y += dsp.osc_saw(130.8 * m * (1 + det), n).astype(np.float64) * 0.08
    y = dsp.swept_lowpass(y, np.geomspace(300, 2600, n), segments=20)
    y *= np.sin(np.pi * t / (n / SR)) ** 0.7
    return out(y, pan, 5, 60, width=1.3)


def choir_hit(n, t, rng, pan=0.0, **_):
    """Vowel-formant 'aah' cluster (a choir stab)."""
    y = np.zeros(n)
    for m, a in ((1.0, 0.3), (1.5, 0.25), (2.0, 0.2), (2.5, 0.1)):
        for det in (-0.006, 0.006):
            y += dsp.osc_saw(220 * m * (1 + det), n).astype(np.float64) * a * 0.3
    y = dsp.formants(y, [(800, 12, 8), (1150, 10, 10), (2900, 6, 14)])
    y *= (1 - np.exp(-t / 0.04)) * dec(t, 0.45)
    return out(y, pan, 2, 60, width=1.4)


def harp_gliss(n, t, rng, pan=0.0, **_):
    """Upward harp glissando."""
    y = np.zeros(n)
    k = 0
    while k * 0.035 * SR < n * 0.7:
        f = 261.6 * (2 ** ((k * 2 % 12) / 12)) * (1 + k // 6)
        y += place(n, dsp.karplus_strong(f, 0.5, 0.8, 0.995, rng) * 0.4, 0.035 * k)
        k += 1
    return out(y, pan)


def piano_hit(n, t, rng, pan=0.0, **_):
    """Single low piano note (hammer + strings) — a dramatic beat."""
    return sting_dramatic(n, t, rng, pan)


def brass_hit(n, t, rng, pan=0.0, **_):
    """Brass hit: bright, wide, short."""
    y = np.zeros(n)
    for f, a in ((110, 0.3), (165, 0.25), (220, 0.2), (277, 0.12), (330, 0.1)):
        y += (dsp.osc_saw(f, n) + dsp.osc_saw(f * 1.005, n)).astype(np.float64) * a * 0.35
    y = dsp.swept_lowpass(y, np.geomspace(2400, 800, n), segments=20) * ar(t, 0.01, 0.3)
    return out(dsp.drive(y, 1.6, 0.5), pan, 1, 40, width=1.3)


def timpani_roll(n, t, rng, pan=0.0, **_):
    """Accelerating timpani roll crescendo."""
    def hit(pos: float) -> np.ndarray:
        m = at(0.12)
        return (sine(82, m) * dec(tt(m), 0.1) + dsp.bandpass(nz(m, rng), 150.0, 2000.0) * dec(tt(m), 0.01) * 0.4) * (0.4 + 0.6 * pos / n)
    return out(train(n, rng, 7.0, hit, jitter_s=0.004, accelerate=3.5), pan, 2, 20)


def drum_roll(n, t, rng, pan=0.0, **_):
    """Snare drum roll, crescendo."""
    def hit(pos: float) -> np.ndarray:
        m = at(0.08)
        return dsp.bandpass(nz(m, rng), 1200.0, 9000.0) * dec(tt(m), 0.03) * (0.35 + 0.65 * pos / n)
    return out(train(n, rng, 18.0, hit, jitter_s=0.002, accelerate=1.2), pan, 2, 12)


def gong(n, t, rng, pan=0.0, **_):
    """Gong strike: inharmonic partials, long shimmering decay, slow beating."""
    parts = [(98, 0.5, 3.5), (147, 0.35, 3.0), (211, 0.3, 2.4), (289, 0.25, 2.0), (405, 0.2, 1.5), (583, 0.15, 1.0), (99.2, 0.4, 3.6)]
    y = modal(n, parts, (150, 4000, 0.4), rng, attack=0.004)
    y += dsp.bandpass(nz(n, rng), 3000.0, 9000.0) * dec(t, 0.08) * 0.25
    return out(dsp.tremolo(y, 4.5, 0.25), pan, 1, 300, width=1.35)


def rimshot_comedy(n, t, rng, pan=0.0, **_):
    """Ba-dum-tss (rim + rim + cymbal)."""
    def rim() -> np.ndarray:
        m = at(0.05)
        return (dsp.bandpass(nz(m, rng), 1500.0, 6000.0) * dec(tt(m), 0.01) + sine(800, m) * dec(tt(m), 0.01) * 0.3) * 0.7
    m = at(0.5)
    y = place(n, rim(), 0.0) + place(n, rim(), 0.16) + place(n, dsp.highpass(nz(m, rng), 3500.0) * dec(tt(m), 0.12), 0.32)
    return out(y, pan, 0.5, 40)


def boing(n, t, rng, pan=0.0, **_):
    """Cartoon spring boing (fast pitch wobble decaying)."""
    f = 260 * (1 + 0.9 * np.exp(-t / 0.25) * np.sin(TAU * 14 * t)) * (1 + 0.5 * np.exp(-t / 0.5))
    y = dsp.osc_saw(np.maximum(f, 30), n).astype(np.float64) * dec(t, 0.35)
    return out(dsp.lowpass(y, 4000.0), pan)


def slide_whistle(n, t, rng, pan=0.0, **_):
    """Cartoon slide whistle glide (design `reverse` flips the direction)."""
    x = t / (n / SR)
    f = 600 + 900 * np.sin(np.pi * x) ** 1.3
    y = (np.sin(TAU * np.cumsum(f) / SR) + 0.2 * dsp.osc_sine(f * 2, n)) * (0.6 + 0.4 * np.sin(np.pi * x))
    return out(y, pan, 3, 20)


def sad_trombone(n, t, rng, pan=0.0, **_):
    """Descending 'wah wah wah waaah' (comedy fail)."""
    y = np.zeros(n)
    for f, start, d in ((233.1, 0.0, 0.28), (220.0, 0.3, 0.28), (207.7, 0.6, 0.28), (185.0, 0.9, 0.9)):
        m = at(d)
        glide = f * (1 - 0.06 * np.linspace(0, 1, m) ** 2) if d > 0.5 else np.full(m, f)
        tone = dsp.osc_saw(glide, m).astype(np.float64)
        y += place(n, dsp.lowpass(tone, 1500.0) * np.hanning(m) ** 0.4, start) * 0.8
    return out(y, pan, 1, 80)


# ================================================================ transitions / clocks / sub
def reverse_cymbal(n, t, rng, pan=0.0, **_):
    """Reverse cymbal swell that cuts off at the end."""
    x = t / (n / SR)
    y = dsp.highpass(nz(n, rng), 3500.0) * x ** 3 + dsp.bandpass(nz(n, rng), 6000.0, 12000.0) * x ** 2.5 * 0.5
    return out(y, pan, 2, 1)


def reverse_piano(n, t, rng, pan=0.0, **_):
    """A piano note played backwards (the attack lands at the very end)."""
    k = int(1.5 * SR) if n > 1.5 * SR else n
    y = sting_dramatic(k, tt(k), rng)[:, 0][::-1]
    y = dsp.fit_length(y, n)
    return out(y, pan, 1, 3, width=1.15)


def swell_strings(n, t, rng, pan=0.0, **_):
    """String-section crescendo (filtered saws, rising cut-off)."""
    y = np.zeros(n)
    for f, a in ((110, 0.3), (165, 0.2), (220, 0.2), (330, 0.1)):
        for det in (-0.007, 0.007):
            y += dsp.osc_saw(f * (1 + det), n).astype(np.float64) * a * 0.25
    y = dsp.swept_lowpass(y, np.geomspace(250, 5000, n), segments=24) * (t / (n / SR)) ** 1.6
    return out(y, pan, 5, 40, width=1.35)


def riser_tonal(n, t, rng, pan=0.0, **_):
    """Tonal riser: detuned saws rising an octave through an opening filter."""
    x = t / (n / SR)
    f = 110 * 2 ** x
    y = (dsp.osc_saw(f, n) + 0.7 * dsp.osc_saw(f * 1.01, n) + 0.5 * dsp.osc_saw(f * 0.5, n)).astype(np.float64) * x ** 1.5
    y = dsp.swept_lowpass(y, np.geomspace(400, 9000, n), segments=24)
    return out(y, pan, 3, 2, width=1.3)


def riser_noise(n, t, rng, pan=0.0, **_):
    """Noise riser with a rising flutter."""
    x = t / (n / SR)
    y = dsp.bandpass(nz(n, rng), 300.0, 8000.0) * x ** 2
    y += train(n, rng, 12.0, lambda p: dsp.highpass(nz(at(0.03), rng), 3000.0) * dec(tt(at(0.03)), 0.005), accelerate=3.0) * (0.2 + 0.8 * x) * 0.25
    return out(y, pan, 3, 1)


def riser_orchestral(n, t, rng, pan=0.0, **_):
    """Orchestral riser: string swell + timpani roll."""
    y = dsp.normalize_peak(swell_strings(n, t, rng)[:, 0]) * 0.7 + dsp.normalize_peak(timpani_roll(n, t, rng)[:, 0]) * 0.5
    return out(y, pan, 3, 2, width=1.3)


def downlifter_soft(n, t, rng, pan=0.0, **_):
    """Gentle falling air + tone (a soft section ending)."""
    y = dsp.bandpass(nz(n, rng), 200.0, 6000.0) * np.linspace(1, 0, n) ** 0.8 + sweep(880, 110, n) * np.linspace(1, 0, n) * 0.3
    return out(y, pan, 1, 60)


def sub_boom(n, t, rng, pan=0.0, **_):
    """Deep sub boom with a long tail (trailer impact)."""
    y = sine(38, n) * ar(t, 0.004, 0.6) * 0.9 + sine(57, n) * ar(t, 0.004, 0.4) * 0.3
    return out(y, pan, 0.5, 200)


def sub_impact(n, t, rng, pan=0.0, **_):
    """Short punchy sub hit."""
    return out(sweep(120, 40, n, 0.05) * dec(t, 0.14), pan, 0.3, 40)


def bass_drop(n, t, rng, pan=0.0, **_):
    """EDM bass drop: a pitched-down saw with a sub thump."""
    f = 320 * (0.08 ** (t / (n / SR)))
    y = dsp.osc_saw(np.maximum(f, 28), n).astype(np.float64) * dec(t, 0.35) * 0.7 + sweep(160, 45, n, 0.08) * dec(t, 0.2) * 0.6
    return out(dsp.swept_lowpass(y, np.geomspace(5000, 150, n), segments=20), pan)


def earth_quake(n, t, rng, pan=0.0, **_):
    """Long low rumble with an irregular shake (earthquake / avalanche)."""
    y = dsp.lowpass(dsp.noise(n, rng, "brown"), 120.0) * (0.5 + 0.5 * np.abs(np.sin(TAU * 1.7 * t + 0.3))) * 2.0
    y += dsp.bandpass(nz(n, rng), 200.0, 900.0) * rng.random(n) * 0.15
    return out(y, pan, 20, 300, width=1.2)


def rumble_low(n, t, rng, pan=0.0, **_):
    """Sustained low rumble bed (tension)."""
    return out(dsp.lowpass(dsp.noise(n, rng, "brown"), 80.0) * (0.6 + 0.4 * np.sin(TAU * 0.4 * t)) * 2.0, pan, 30, 300)


def alarm_clock(n, t, rng, pan=0.0, **_):
    """Old bell alarm: a fast metallic ring."""
    def ring(pos: float) -> np.ndarray:
        return modal(at(0.05), [(2400, 0.5, 0.02), (3170, 0.3, 0.015), (4100, 0.2, 0.01)])
    return out(train(n, rng, 22.0, ring), pan, 1, 15)


def countdown_beep(n, t, rng, pan=0.0, **_):
    """Single countdown beep (880 Hz, short)."""
    return out(pulse(880, n, 0.5) * (t < 0.08) * 0.6, pan, 0.5, 4)


def countdown_end(n, t, rng, pan=0.0, **_):
    """Long final beep (1320 Hz)."""
    return out(pulse(1320, n, 0.5) * (t < 0.5) * 0.6, pan, 0.5, 20)


def clock_accel(n, t, rng, pan=0.0, **_):
    """Ticking that accelerates into an urgent race (time pressure)."""
    def tick(pos: float) -> np.ndarray:
        m = at(0.02)
        return dsp.bandpass(nz(m, rng), 2000.0, 7000.0) * dec(tt(m), 0.002) + sine(2500, m) * dec(tt(m), 0.003) * 0.3
    return out(train(n, rng, 2.0, tick, accelerate=1.4), pan)


def time_reverse(n, t, rng, pan=0.0, **_):
    """Time rewinding: a swelling suction that snaps at the end."""
    x = t / (n / SR)
    y = dsp.bandpass(nz(n, rng), 300.0, 4000.0) * x ** 2 + sweep(100, 1600, n) * x ** 1.5 * 0.4
    k = at(0.02)
    y[n - k:] += modal(k, [(3000, 0.5, 0.005)]) * 0.8
    return out(y, pan, 1, 2)


def morse_beep(n, t, rng, pan=0.0, **_):
    """Morse code beeps (600 Hz) spelling R-K-F."""
    pattern = [1, 0, 3, 0, 1, 0, 3, 0, 1, 0, 3, 0, 3, 0, 1, 1, 0, 0, 3, 0, 1, 0, 3, 0, 3, 0, 1, 1]
    y = np.zeros(n)
    cursor, unit = 0.0, 0.05
    for u in pattern:
        if u == 0:
            cursor += unit
        else:
            y += place(n, sine(600, at(unit * u)) * 0.5, cursor)
            cursor += unit * u + unit
        if cursor * SR >= n:
            break
    return out(y, pan, 2, 10)
