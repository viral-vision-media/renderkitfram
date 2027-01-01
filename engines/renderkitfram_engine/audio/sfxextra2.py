"""SFX library v3.2, part 2 — mechanical, sci-fi, nature beds, creatures, foley, impacts and whooshes.
Procedural only (no samples); signature ``(n, t, rng, pan=0.0, **_) -> (n, 2)`` like every other kind.
Helpers are shared with sfxextra.py."""
from __future__ import annotations

import numpy as np

from . import dsp
from .dsp import FLOAT, SR
from .sfxextra import TAU, ar, at, bed, dec, modal, nz, out, place, pulse, sweep, train, tt


# ================================================================ mechanical / industrial
def engine_start(n, t, rng, pan=0.0, **_):
    """Engine cranking, catching, revving and settling."""
    catch = np.clip((t - 0.5) / 0.15, 0, 1)
    f = 32 + 40 * catch * np.exp(-np.clip(t - 0.9, 0, None) * 1.5)
    y = train(n, rng, 5.0, lambda p: sweep(140, 90, at(0.08)) * dec(tt(at(0.08)), 0.03), jitter_s=0.01) * np.exp(-t * 1.2) * 0.6
    y += (np.sign(np.sin(TAU * np.cumsum(f) / SR)) * 0.4 + dsp.bandpass(nz(n, rng), 100.0, 900.0) * 0.3) * catch
    return out(dsp.lowpass(y, 2400.0), pan, 2, 80, width=1.1)


def engine_rev(n, t, rng, pan=0.0, **_):
    """Engine revving up and falling back."""
    x = t / (n / SR)
    f = 45 + 110 * np.sin(np.pi * x) ** 1.2
    y = np.sign(np.sin(TAU * np.cumsum(f) / SR)) * 0.35 + dsp.bandpass(nz(n, rng), 150.0, 2500.0) * 0.3
    return out(dsp.lowpass(y, 3500.0), pan, 3, 80)


def hydraulic(n, t, rng, pan=0.0, **_):
    """Hydraulic piston: hiss, groan, clunk."""
    y = dsp.bandpass(nz(n, rng), 1500.0, 6000.0) * dec(t, 0.3) * 0.6
    y += sweep(110, 70, n, 0.3) * np.sin(np.pi * t / (n / SR)) * 0.4
    y += place(n, modal(at(0.2), [(900, 0.5, 0.02), (1800, 0.3, 0.012)], (800, 5000, 0.6), rng), 0.75 * n / SR) * 0.8
    return out(y, pan, 2, 30)


def pneumatic_hiss(n, t, rng, pan=0.0, **_):
    """Air-brake / pneumatic hiss."""
    y = dsp.bandpass(nz(n, rng), 1200.0, 7000.0) * dec(t, 0.45) + dsp.bandpass(nz(n, rng), 300.0, 1200.0) * dec(t, 0.6) * 0.4
    return out(y, pan, 1, 60)


def steam_burst(n, t, rng, pan=0.0, **_):
    """Short steam blast."""
    y = dsp.bandpass(nz(n, rng), 2000.0, 9000.0) * ar(t, 0.004, 0.18) + dsp.lowpass(nz(n, rng), 600.0) * ar(t, 0.01, 0.2) * 0.4
    return out(y, pan, 0.5, 40)


def drill(n, t, rng, pan=0.0, **_):
    """Electric drill: motor whine + fast chatter."""
    y = dsp.osc_saw(90, n).astype(np.float64) * 0.25 + dsp.bandpass(nz(n, rng), 800.0, 4000.0) * (0.5 + 0.5 * np.sign(np.sin(TAU * 38 * t))) * 0.3
    return out(dsp.lowpass(y, 5000.0) * np.linspace(0.6, 1, n), pan, 5, 40)


def chainsaw(n, t, rng, pan=0.0, **_):
    """Chainsaw buzz."""
    y = dsp.osc_saw(70, n).astype(np.float64) * 0.35 + dsp.bandpass(nz(n, rng), 400.0, 3500.0) * (0.4 + 0.6 * np.abs(np.sin(TAU * 11 * t))) * 0.5
    return out(dsp.lowpass(y, 4500.0), pan, 5, 60)


def hammer_hit(n, t, rng, pan=0.0, **_):
    """Hammer strike with a small bounce."""
    y = modal(n, [(420, 0.5, 0.04), (980, 0.3, 0.03), (2300, 0.2, 0.015)], (800, 6000, 0.7), rng)
    y += place(n, modal(at(0.25), [(510, 0.3, 0.02), (2400, 0.15, 0.01)], (1500, 7000, 0.3), rng), 0.14) * 0.4
    return out(y, pan)


def saw(n, t, rng, pan=0.0, **_):
    """Hand saw cutting wood (rasping strokes)."""
    def stroke(pos: float) -> np.ndarray:
        m = at(0.18)
        return dsp.bandpass(nz(m, rng), 900.0, 5000.0) * np.hanning(m) * 0.6
    return out(train(n, rng, 2.2, stroke, jitter_s=0.02), pan, 5, 40)


def anvil(n, t, rng, pan=0.0, **_):
    """Anvil strike with a long ring."""
    return out(modal(n, [(1240, 0.5, 0.6), (1870, 0.4, 0.5), (2830, 0.3, 0.4), (4020, 0.2, 0.25), (730, 0.4, 0.8)], (1500, 9000, 0.6), rng), pan, 0.3, 120)


def gears_turning(n, t, rng, pan=0.0, **_):
    """Clockwork gears: regular clicks with a low groan."""
    def tooth(pos: float) -> np.ndarray:
        m = at(0.03)
        return (dsp.bandpass(nz(m, rng), 700.0, 3500.0) + sweep(300, 200, m) * 0.4) * dec(tt(m), 0.006) * 0.8
    return out(train(n, rng, 9.0, tooth) + dsp.lowpass(nz(n, rng), 200.0) * 0.1, pan, 3, 30)


def latch_clack(n, t, rng, pan=0.0, **_):
    """A bolt snapping shut."""
    y = modal(n, [(1700, 0.5, 0.008), (3100, 0.3, 0.006)], (1500, 8000, 0.9), rng)
    y += place(n, modal(at(0.15), [(2600, 0.4, 0.006)], (2500, 9000, 0.5), rng), 0.045) * 0.7
    return out(y, pan, 0.2, 6)


def elevator_ding(n, t, rng, pan=0.0, **_):
    """Bright elevator ding."""
    return out(modal(n, [(1568, 0.5, 0.7), (3920, 0.2, 0.4), (5376, 0.1, 0.25)]), pan, 1, 90)


def train_horn(n, t, rng, pan=0.0, **_):
    """Two-tone train / ship horn."""
    y = np.zeros(n)
    for f, a in ((138, 0.3), (174.6, 0.3), (277, 0.15), (349, 0.1)):
        y += (dsp.osc_saw(f, n) + dsp.osc_saw(f * 1.006, n)).astype(np.float64) * a * 0.5
    y = dsp.lowpass(y, 2200.0) * (1 - np.exp(-t / 0.08)) * np.linspace(1, 0.7, n) * (t < 0.85 * n / SR)
    return out(dsp.drive(y, 1.4, 0.4), pan, 5, 120, width=1.2)


def car_pass(n, t, rng, pan=0.0, **_):
    """A car passing by: tire noise with a doppler-like drop."""
    x = t / (n / SR)
    env = np.exp(-((x - 0.5) ** 2) / 0.05)
    f = 90 + 60 * (0.5 - x)
    y = dsp.bandpass(nz(n, rng), 200.0, 2500.0) * env + np.sign(np.sin(TAU * np.cumsum(f) / SR)) * env * 0.15
    return out(y, pan, 5, 60, width=1.2)


def tires_screech(n, t, rng, pan=0.0, **_):
    """Tire screech."""
    f = 1500 + 400 * np.sin(TAU * 3 * t) + 100 * np.sin(TAU * 17 * t)
    y = dsp.osc_saw(f, n).astype(np.float64) * np.sin(np.pi * t / (n / SR)) ** 0.6 * 0.5 + dsp.bandpass(nz(n, rng), 2000.0, 6000.0) * 0.2
    return out(y, pan, 3, 30)


def horn_honk(n, t, rng, pan=0.0, **_):
    """Car horn: two quick honks."""
    def honk(m: int) -> np.ndarray:
        tm = tt(m)
        return dsp.lowpass(np.sign(np.sin(TAU * 370 * tm)) + 0.6 * np.sign(np.sin(TAU * 466 * tm)), 3000.0) * np.hanning(m) * 0.4
    return out(place(n, honk(at(0.22)), 0.0) + place(n, honk(at(0.3)), 0.3), pan, 1, 20)


def rocket_launch(n, t, rng, pan=0.0, **_):
    """Rocket launch: ignition crack, roaring build, long rumble."""
    x = t / (n / SR)
    y = dsp.bandpass(nz(n, rng), 100.0, 4000.0) * (0.2 + 0.8 * x ** 0.6) * 0.6
    y += dsp.lowpass(dsp.noise(n, rng, "brown"), 150.0) * (0.3 + 0.7 * x ** 0.4) * 1.8
    y += dsp.bandpass(nz(n, rng), 3000.0, 9000.0) * dec(t, 0.04) * 0.8
    return out(y, pan, 1, 200, width=1.3)


def jet_pass(n, t, rng, pan=0.0, **_):
    """A jet flying past."""
    x = t / (n / SR)
    y = dsp.bandpass(nz(n, rng), 200.0, 5000.0) * np.exp(-((x - 0.5) ** 2) / 0.06) * 0.8
    y += dsp.bandpass(nz(n, rng), 100.0, 600.0) * np.exp(-((x - 0.5) ** 2) / 0.12) * 0.8
    return out(y, pan, 5, 120, width=1.3)


def helicopter(n, t, rng, pan=0.0, **_):
    """Helicopter blades thumping with a turbine whine."""
    def thump(pos: float) -> np.ndarray:
        m = at(0.08)
        return sweep(140, 70, m, 0.02) * dec(tt(m), 0.03) * 0.9
    y = train(n, rng, 13.0, thump, jitter_s=0.002) + dsp.bandpass(nz(n, rng), 800.0, 3000.0) * 0.12 + np.sin(TAU * 2400 * t) * 0.04
    return out(y, pan, 10, 120)


# ================================================================ sci-fi
def warp_in(n, t, rng, pan=0.0, **_):
    """Warp-in: a rising tone and rush of air."""
    x = t / (n / SR)
    y = sweep(80, 2400, n) * x ** 1.3 * 0.5 + dsp.bandpass(nz(n, rng), 400.0, 9000.0) * x ** 2 * 0.5
    return out(y, pan, 1, 2, width=1.4)


def warp_out(n, t, rng, pan=0.0, **_):
    """Warp-out (warp-in reversed)."""
    return warp_in(n, t[::-1], rng, pan)[::-1]


def hyperspace(n, t, rng, pan=0.0, **_):
    """Hyperspace streak: accelerating tone + airy rush."""
    x = t / (n / SR)
    f = 200 * 16 ** x
    y = np.sin(TAU * np.cumsum(f) / SR) * x ** 1.4 * 0.5 + dsp.highpass(nz(n, rng), 3000.0) * x ** 2 * 0.4
    return out(y, pan, 1, 1, width=1.4)


def teleport(n, t, rng, pan=0.0, **_):
    """Teleport: chirp up, twinkle, chirp down."""
    m = at(0.35)
    tm = tt(m)
    up = sweep(300, 3000, m) * dec(tm, 0.15) * 0.6
    down = sweep(3000, 300, m) * dec(tm, 0.15) * 0.6
    y = place(n, up, 0.0) + place(n, dsp.bandpass(nz(m, rng), 4000.0, 10000.0) * np.hanning(m) * 0.3, 0.3) + place(n, down, 0.55)
    return out(y, pan)


def force_field(n, t, rng, pan=0.0, **_):
    """Energy shield hum with a warble."""
    y = (np.sin(TAU * 110 * t) + 0.5 * np.sin(TAU * 220.5 * t) + 0.25 * np.sin(TAU * 443 * t)) * (0.7 + 0.3 * np.sin(TAU * 6 * t)) + dsp.bandpass(nz(n, rng), 3000.0, 8000.0) * 0.06
    return out(y, pan, 10, 100, width=1.4)


def shield_hit(n, t, rng, pan=0.0, **_):
    """An impact on an energy shield (metallic wobble)."""
    y = dsp.tremolo(modal(n, [(520, 0.4, 0.25), (780, 0.3, 0.2), (1180, 0.2, 0.15)], (400, 6000, 0.6), rng), 18.0, 0.6)
    return out(y, pan, 0.3, 50)


def beam_charge(n, t, rng, pan=0.0, **_):
    """Weapon charging: a rising whine with an accelerating tremolo."""
    x = t / (n / SR)
    f = 180 * (1 + 9 * x ** 1.6)
    y = dsp.osc_saw(f, n).astype(np.float64) * (0.3 + 0.7 * x) * 0.4
    y = dsp.tremolo(y, 4.0 + 28 * x, 0.5)
    return out(dsp.swept_lowpass(y, np.geomspace(600, 8000, n), segments=20), pan, 3, 5, width=1.3)


def beam_fire(n, t, rng, pan=0.0, **_):
    """Plasma bolt: zap + descending tone."""
    y = dsp.bandpass(nz(n, rng), 2500.0, 9000.0) * dec(t, 0.02) * 0.9 + sweep(2200, 180, n, 0.08) * dec(t, 0.14) * 0.7
    return out(dsp.drive(y, 1.6, 0.5), pan, 0.2, 10)


def tractor_beam(n, t, rng, pan=0.0, **_):
    """Pulsing suction beam."""
    x = t / (n / SR)
    f = 160 + 60 * np.sin(TAU * 0.8 * t)
    y = dsp.osc_saw(f, n).astype(np.float64) * (0.5 + 0.5 * np.sign(np.sin(TAU * 9 * t))) * 0.35 + dsp.bandpass(nz(n, rng), 600.0, 4000.0) * (0.4 + 0.6 * x) * 0.25
    return out(dsp.lowpass(y, 4000.0), pan, 5, 80)


def alien_call(n, t, rng, pan=0.0, **_):
    """Alien call: a formant-shaped growl-chirp."""
    f = 180 + 120 * np.sin(TAU * 2.5 * t)
    y = dsp.osc_saw(f, n).astype(np.float64)
    y = dsp.formants(y, [(900, 10, 8), (1900, 8, 10), (3200, 5, 12)])
    y *= np.sin(np.pi * t / (n / SR)) ** 0.8
    return out(dsp.tremolo(y, 11.0, 0.5), pan, 5, 60, width=1.3)


def droid_servo(n, t, rng, pan=0.0, **_):
    """Robot servo moves with beeps."""
    def move(pos: float) -> np.ndarray:
        m = at(0.05)
        return sweep(500, 900, m) * dec(tt(m), 0.012) * 0.35
    y = train(n, rng, 14.0, move, jitter_s=0.01) + place(n, pulse(1320, at(0.06)) * 0.2, 0.3) + place(n, pulse(990, at(0.08)) * 0.2, 0.4)
    return out(dsp.lowpass(y, 5000.0), pan, 2, 20)


def scanner_beep(n, t, rng, pan=0.0, **_):
    """Scanner sweep blips (alternating two pitches)."""
    y = np.zeros(n)
    for k in range(6):
        m = at(0.05)
        y += place(n, np.sin(TAU * (1400 + 300 * (k % 2)) * tt(m)) * dec(tt(m), 0.02) * 0.4, 0.1 * k)
    return out(y, pan)


def sonar_ping(n, t, rng, pan=0.0, **_):
    """Single sonar ping with two echoes."""
    m = at(0.6)
    ping = np.sin(TAU * 1200 * tt(m)) * dec(tt(m), 0.08) * 0.6
    return out(place(n, ping, 0.0) + place(n, ping, 0.25) * 0.4 + place(n, ping, 0.5) * 0.2, pan, 0.5, 30)


def energy_hum(n, t, rng, pan=0.0, **_):
    """Arc-reactor hum with a slow throb."""
    y = (np.sin(TAU * 60 * t) * 0.5 + np.sin(TAU * 120.3 * t) * 0.3 + np.sin(TAU * 180.7 * t) * 0.2 + np.sin(TAU * 480 * t) * 0.08) * (0.75 + 0.25 * np.sin(TAU * 0.6 * t))
    return out(y, pan, 10, 200, width=1.2)


def glitch_burst(n, t, rng, pan=0.0, **_):
    """Harsh digital glitch burst."""
    st = np.zeros((n, 2))
    block = at(0.02)
    for s in range(0, n, block):
        length = min(block, n - s)
        if rng.uniform() < 0.6:
            fq = rng.uniform(200, 5000)
            tb = tt(length)
            st[s : s + length, 0] = np.sign(np.sin(TAU * fq * tb)) * rng.uniform(0.2, 0.6)
            st[s : s + length, 1] = np.sign(np.sin(TAU * fq * 1.7 * tb)) * rng.uniform(0.2, 0.6)
    st *= dec(t, n / SR / 4.0)[:, None]
    return out(st[:, 0] + st[:, 1] * 0.5, pan, 0.5, 5)


def geiger_click(n, t, rng, pan=0.0, **_):
    """Random Geiger clicks."""
    y = np.zeros(n)
    for _ in range(max(6, int(n / SR * 30))):
        y += place(n, dsp.highpass(nz(at(0.004), rng), 2000.0), rng.uniform(0, 0.98) * n / SR)
    return out(y, pan, 0.5, 10)


def radio_static(n, t, rng, pan=0.0, **_):
    """Radio static with tuning whistles."""
    y = dsp.bandpass(nz(n, rng), 800.0, 5000.0) * 0.5
    for _ in range(3):
        center = rng.uniform(0.1, 0.9) * n / SR
        y += sweep(rng.uniform(800, 3000), rng.uniform(400, 2500), n) * np.exp(-((t - center) ** 2) / 0.004) * 0.15
    return out(y, pan, 3, 30)


# ================================================================ nature / ambience beds
def rain_bed(n, t, rng, pan=0.0, **_):
    """Steady rain with audible drops."""
    y = dsp.bandpass(dsp.noise(n, rng, "pink"), 400.0, 6000.0) * 0.5
    for _ in range(max(5, int(n / SR * 40))):
        y += place(n, dsp.bandpass(nz(at(0.01), rng), 2000.0, 8000.0) * dec(tt(at(0.01)), 0.003), rng.uniform(0, n) / SR) * 0.15
    return bed(n, y, pan, 0.35)


def ocean_waves(n, t, rng, pan=0.0, **_):
    """Ocean waves washing in."""
    env = 0.3 + 0.7 * (0.5 + 0.5 * np.sin(TAU * 0.22 * t + 1.1)) ** 1.5
    y = dsp.bandpass(dsp.noise(n, rng, "pink"), 150.0, 3500.0) * env * 0.6 + dsp.bandpass(nz(n, rng), 3000.0, 9000.0) * env ** 2 * 0.08
    return bed(n, y, pan, 0.5)


def wind_bed(n, t, rng, pan=0.0, **_):
    """Wind with slow gusts."""
    gust = 0.5 + 0.5 * np.sin(TAU * 0.13 * t + 0.4) * np.sin(TAU * 0.07 * t)
    return bed(n, dsp.bandpass(dsp.noise(n, rng, "pink"), 200.0, 1800.0) * (0.4 + 0.6 * gust) * 0.6, pan, 0.45)


def fire_bed(n, t, rng, pan=0.0, **_):
    """Crackling fire bed."""
    y = dsp.bandpass(dsp.noise(n, rng, "pink"), 150.0, 1500.0) * 0.3
    for _ in range(max(10, n // 1200)):
        y += place(n, dsp.highpass(nz(at(0.006), rng), 3000.0) * rng.uniform(0.15, 0.5), rng.uniform(0, n) / SR)
    return bed(n, y, pan, 0.4)


def river_stream(n, t, rng, pan=0.0, **_):
    """Bubbling stream."""
    y = dsp.bandpass(dsp.noise(n, rng, "pink"), 300.0, 4000.0) * 0.4
    for _ in range(max(8, n // 800)):
        m = at(0.04)
        y += place(n, sweep(rng.uniform(600, 1400), rng.uniform(1000, 2600), m) * dec(tt(m), 0.01) * 0.12, rng.uniform(0, n) / SR)
    return bed(n, y, pan, 0.4)


def forest_birds(n, t, rng, pan=0.0, **_):
    """Forest ambience: chirps over a soft leaf bed."""
    y = dsp.bandpass(dsp.noise(n, rng, "pink"), 200.0, 2000.0) * 0.08
    for _ in range(max(4, int(n / SR * 4))):
        m = at(rng.uniform(0.08, 0.25))
        f0 = rng.uniform(2200, 4200)
        y += place(n, sweep(f0, f0 * rng.uniform(0.7, 1.4), m) * np.hanning(m) * 0.12, rng.uniform(0, 0.9) * n / SR)
    return bed(n, y, pan, 0.6)


def night_crickets(n, t, rng, pan=0.0, **_):
    """Night crickets chirping."""
    def chirp(pos: float) -> np.ndarray:
        m = at(0.03)
        return np.sin(TAU * 4300 * tt(m)) * dec(tt(m), 0.012) * 0.3
    return bed(n, train(n, rng, 25.0, chirp) * (0.5 + 0.5 * (np.sin(TAU * 0.6 * t) > 0)), pan, 0.35)


def thunder_distant(n, t, rng, pan=0.0, **_):
    """Far-away thunder: a soft low rumble."""
    return out(dsp.lowpass(dsp.noise(n, rng, "brown"), 150.0) * (0.5 + 0.5 * np.sin(TAU * 0.5 * t + 1.0)) * 1.5, pan, 30, 400, width=1.3)


def crowd_bed(n, t, rng, pan=0.0, **_):
    """Murmuring crowd bed."""
    return bed(n, dsp.bandpass(dsp.noise(n, rng, "pink"), 200.0, 2500.0) * (0.5 + 0.5 * np.abs(np.sin(TAU * 0.9 * tt(n)))) * 0.35, pan, 0.5)


def crowd_cheer(n, t, rng, pan=0.0, **_):
    """A crowd bursts into cheering (broadband swell + whistles)."""
    x = t / (n / SR)
    y = dsp.bandpass(dsp.noise(n, rng, "pink"), 300.0, 4000.0) * (1 - np.exp(-t / 0.08)) * np.linspace(1, 0.5, n) * 0.8
    for _ in range(5):
        center = rng.uniform(0.3, 0.8)
        y += sweep(rng.uniform(1500, 2200), rng.uniform(2200, 3200), n) * np.exp(-((x - center) ** 2) / 0.004) * 0.08
    return out(y, pan, 5, 300, width=1.4)


def crowd_gasp(n, t, rng, pan=0.0, **_):
    """A crowd gasps (an inhale swell, then silence)."""
    x = t / (n / SR)
    return out(dsp.bandpass(dsp.noise(n, rng, "pink"), 400.0, 3500.0) * np.sin(np.pi * x) ** 0.7 * np.exp(-x * 2) * 0.7, pan, 5, 20, width=1.4)


def applause(n, t, rng, pan=0.0, **_):
    """Applause: dense random claps that swell and fade."""
    def clap(pos: float) -> np.ndarray:
        m = at(0.03)
        return dsp.bandpass(nz(m, rng), 1000.0, 5000.0) * dec(tt(m), 0.005) * rng.uniform(0.3, 0.8)
    return out(train(n, rng, 60.0, clap, jitter_s=0.012) * np.sin(np.pi * t / (n / SR)) ** 0.5, pan, 5, 300, width=1.4)


def office_bed(n, t, rng, pan=0.0, **_):
    """Office room tone with keyboard clicks."""
    def key(pos: float) -> np.ndarray:
        m = at(0.01)
        return dsp.bandpass(nz(m, rng), 1500.0, 6000.0) * dec(tt(m), 0.002)
    return bed(n, dsp.bandpass(dsp.noise(n, rng, "pink"), 200.0, 3000.0) * 0.06 + train(n, rng, 4.0, key) * 0.1, pan, 0.4)


def city_bed(n, t, rng, pan=0.0, **_):
    """City traffic bed."""
    y = dsp.lowpass(dsp.noise(n, rng, "brown"), 400.0) * (0.6 + 0.4 * np.sin(TAU * 0.11 * t)) * 1.2
    m = at(0.8)
    y += place(n, dsp.highpass(nz(m, rng), 4000.0) * np.hanning(m) * 0.2, 0.2 * n / SR) + place(n, dsp.highpass(nz(m, rng), 4000.0) * np.hanning(m) * 0.1, 0.7 * n / SR)
    return bed(n, y, pan, 0.4)


def room_tone(n, t, rng, pan=0.0, **_):
    """Nearly silent room tone (continuity under quiet cuts)."""
    return bed(n, dsp.bandpass(dsp.noise(n, rng, "pink"), 100.0, 2000.0), pan, 0.12)


def cave_drip(n, t, rng, pan=0.0, **_):
    """Water dripping in a cave with echoes."""
    y = np.zeros(n)
    for _ in range(max(2, int(n / SR * 2))):
        m = at(0.08)
        drop = sweep(900, 400, m, 0.01) * dec(tt(m), 0.02) * 0.5
        start = rng.uniform(0, 0.6) * n / SR
        for k in range(3):
            y += place(n, drop, start + k * 0.12) * (0.6 ** k)
    return out(y, pan, 1, 100, width=1.3)


def snow_crunch(n, t, rng, pan=0.0, **_):
    """A crunching step in snow."""
    dur = n / SR
    y = dsp.bandpass(nz(n, rng), 800.0, 6000.0) * np.exp(-((t - 0.3 * dur) ** 2) / 0.002) + dsp.lowpass(nz(n, rng), 400.0) * dec(t, 0.05) * 0.3
    return out(y, pan, 1, 15)


def leaves_rustle(n, t, rng, pan=0.0, **_):
    """Leaves rustling."""
    dur = n / SR
    y = dsp.bandpass(nz(n, rng), 2000.0, 8000.0) * (0.4 + 0.6 * np.abs(np.sin(TAU * 3.1 * t)) * (1 - t / dur)) * 0.35
    return out(y, pan, 5, 60)


def insect_buzz(n, t, rng, pan=0.0, **_):
    """A flying insect (harmonic-rich, drifting)."""
    f = 240 + 40 * np.sin(TAU * 0.9 * t)
    y = (dsp.osc_saw(f, n) + 0.5 * dsp.osc_saw(f * 1.015, n)).astype(np.float64) * 0.3
    return out(dsp.swept_lowpass(y, np.geomspace(1200, 3800, n), segments=16), pan, 5, 60)


# ================================================================ creatures
def roar(n, t, rng, pan=0.0, **_):
    """Monster / lion roar (formant-shaped saw with a rough growl)."""
    f = 110 * (1 - 0.25 * np.linspace(0, 1, n)) * (1 + 0.03 * np.sin(TAU * 25 * t))
    y = (dsp.osc_saw(f, n) + 0.5 * dsp.osc_saw(f * 1.5, n)).astype(np.float64)
    y = dsp.formants(y, [(700, 12, 6), (1100, 10, 8), (2500, 6, 10)])
    y *= (1 - np.exp(-t / 0.05)) * np.linspace(1, 0.3, n)
    y += dsp.bandpass(nz(n, rng), 200.0, 2000.0) * 0.25 * np.sin(np.pi * t / (n / SR))
    return out(dsp.drive(y, 2.0, 0.5), pan, 5, 150, width=1.3)


def growl(n, t, rng, pan=0.0, **_):
    """Low growl (dog / creature)."""
    f = 70 + 12 * np.sin(TAU * 18 * t)
    y = dsp.formants(dsp.osc_saw(f, n).astype(np.float64), [(400, 10, 6), (800, 6, 8)])
    y *= (0.5 + 0.5 * np.sign(np.sin(TAU * 22 * t))) * np.sin(np.pi * t / (n / SR)) ** 0.6
    return out(dsp.drive(y, 1.8, 0.5), pan, 5, 80)


def howl(n, t, rng, pan=0.0, **_):
    """Wolf howl: a rising then falling glide with vibrato."""
    x = t / (n / SR)
    f = 300 * (1 + 0.5 * np.sin(np.pi * x) ** 1.2) * (1 + 0.012 * np.sin(TAU * 5.5 * t))
    y = dsp.formants(dsp.osc_saw(f, n).astype(np.float64) * np.sin(np.pi * x) ** 0.7, [(700, 10, 8), (1200, 8, 9), (2600, 5, 12)])
    return out(y, pan + 0.2, 10, 150)


def bark(n, t, rng, pan=0.0, **_):
    """Single dog bark (two short formant bursts)."""
    def yip(f0: float) -> np.ndarray:
        m = at(0.09)
        tm = tt(m)
        y = dsp.formants(dsp.osc_saw(f0 * (1 - 0.3 * tm / (m / SR)), m).astype(np.float64), [(700, 12, 6), (1800, 8, 8)])
        return y * ar(tm, 0.003, 0.03)
    return out(place(n, yip(240), 0.0) + place(n, yip(210), 0.13) * 0.7, pan, 1, 15)


def meow(n, t, rng, pan=0.0, **_):
    """Cat meow (a formant glide 'm-ia-oo')."""
    x = t / (n / SR)
    f = 420 + 260 * np.sin(np.pi * x) ** 1.3
    y = dsp.formants(dsp.osc_saw(f, n).astype(np.float64), [(900, 12, 7), (2200, 9, 10)])
    return out(y * np.sin(np.pi * x) ** 0.8, pan, 8, 60, width=1.1)


def purr(n, t, rng, pan=0.0, **_):
    """Cat purr (a low pulsing rumble)."""
    def pulse_low(pos: float) -> np.ndarray:
        m = at(0.05)
        return dsp.lowpass(nz(m, rng), 300.0) * dec(tt(m), 0.02) * 0.6 + np.sin(TAU * 45 * tt(m)) * 0.3
    return out(train(n, rng, 24.0, pulse_low, jitter_s=0.001), pan, 20, 80)


def chirp(n, t, rng, pan=0.0, **_):
    """A bright bird chirp (two quick rising notes)."""
    m = at(0.08)
    note = sweep(2400, 3600, m) * np.hanning(m)
    return out(place(n, note, 0.0) + place(n, note * 0.8, 0.11), pan, 1, 8)


def screech(n, t, rng, pan=0.0, **_):
    """Eagle / hawk screech."""
    m = n
    f = 1800 - 900 * (t / (n / SR))
    y = dsp.formants(dsp.osc_saw(f, n).astype(np.float64), [(2300, 10, 8), (3800, 6, 10)]) * ar(t, 0.03, 0.4)
    return out(dsp.drive(y, 1.4, 0.4), pan, 5, 60)


def owl_hoot(n, t, rng, pan=0.0, **_):
    """Owl hoot (two soft round notes)."""
    def hoot() -> np.ndarray:
        m = at(0.3)
        tm = tt(m)
        return dsp.formants(np.sin(TAU * 340 * tm) * ar(tm, 0.04, 0.18), [(500, 12, 6), (800, 8, 8)])
    return out(place(n, hoot(), 0.0) + place(n, hoot() * 0.9, 0.4), pan, 5, 40)


def frog_ribbit(n, t, rng, pan=0.0, **_):
    """Frog croak (a pulsing low buzz)."""
    m = n
    y = dsp.osc_saw(140, m).astype(np.float64) * (0.5 + 0.5 * np.sign(np.sin(TAU * 28 * t))) * ar(t, 0.05, 0.25)
    return out(dsp.lowpass(y, 1500.0), pan, 5, 30)


def wing_flap(n, t, rng, pan=0.0, **_):
    """Bird wings flapping (soft air beats)."""
    def flap(pos: float) -> np.ndarray:
        m = at(0.12)
        return dsp.bandpass(nz(m, rng), 200.0, 1800.0) * np.hanning(m)
    return out(train(n, rng, 6.0, flap, jitter_s=0.01), pan, 3, 40, width=1.3)


def snake_hiss(n, t, rng, pan=0.0, **_):
    """Snake hiss."""
    return out(dsp.bandpass(nz(n, rng), 3000.0, 9000.0) * np.sin(np.pi * t / (n / SR)) ** 0.7, pan, 10, 60)


def bee_buzz(n, t, rng, pan=0.0, **_):
    """Bee buzzing around (doppler wobble)."""
    f = 210 + 30 * np.sin(TAU * 0.7 * t)
    y = (dsp.osc_saw(f, n) + 0.4 * dsp.osc_saw(f * 2.02, n)).astype(np.float64) * 0.25 * (0.6 + 0.4 * np.sin(TAU * 0.7 * t + 1))
    return out(dsp.lowpass(y, 3000.0), pan, 10, 60)


# ================================================================ foley
def paper_rustle(n, t, rng, pan=0.0, **_):
    """Paper rustling."""
    return out(dsp.bandpass(nz(n, rng), 1500.0, 8000.0) * (0.3 + 0.7 * np.abs(np.sin(TAU * 7 * t))) * np.sin(np.pi * t / (n / SR)) ** 0.5 * 0.4, pan, 2, 30)


def page_turn(n, t, rng, pan=0.0, **_):
    """A page turning (one soft swish)."""
    dur = n / SR
    return out(dsp.bandpass(nz(n, rng), 1200.0, 7000.0) * np.exp(-((t - 0.45 * dur) ** 2) / 0.004) * 0.6, pan, 2, 20)


def book_close(n, t, rng, pan=0.0, **_):
    """A book closing: thud + paper slap."""
    k = at(0.25)
    y = place(n, modal(k, [(180, 0.5, 0.03), (240, 0.3, 0.02)], None), 0.0) + place(n, dsp.bandpass(nz(k, rng), 1000.0, 6000.0) * dec(tt(k), 0.01), 0.0)
    return out(y, pan, 0.5, 15)


def pen_scratch(n, t, rng, pan=0.0, **_):
    """Pen scratching on paper."""
    return out(dsp.bandpass(nz(n, rng), 2500.0, 9000.0) * (0.4 + 0.6 * np.abs(np.sin(TAU * 4.3 * t))) * np.sin(np.pi * t / (n / SR)) ** 0.6 * 0.3, pan, 3, 30)


def card_shuffle(n, t, rng, pan=0.0, **_):
    """A deck of cards being shuffled (rapid flicks)."""
    def flick(pos: float) -> np.ndarray:
        m = at(0.015)
        return dsp.bandpass(nz(m, rng), 2000.0, 9000.0) * dec(tt(m), 0.002)
    return out(train(n, rng, 90.0, flick, jitter_s=0.002) * np.sin(np.pi * t / (n / SR)) ** 0.5 * 0.5, pan, 2, 15)


def dice_roll(n, t, rng, pan=0.0, **_):
    """Dice rolling on a table (clicks that decelerate)."""
    def clack(pos: float) -> np.ndarray:
        m = at(0.02)
        return modal(m, [(rng.uniform(1800, 3200), 0.5, 0.004)], (1500, 8000, 0.6), rng)
    return out(train(n, rng, 22.0, clack, accelerate=-0.5) * np.linspace(1, 0.2, n), pan, 1, 20)


def glass_clink(n, t, rng, pan=0.0, **_):
    """Two glasses clinking."""
    f = 2100 * rng.uniform(0.95, 1.05)
    m = at(0.6)
    clink = modal(m, [(f, 0.5, 0.4), (f * 1.51, 0.3, 0.3), (f * 2.44, 0.15, 0.2)], (3000, 9000, 0.5), rng)
    return out(place(n, clink, 0.0) + place(n, clink * 0.5, 0.07), pan, 0.2, 60, width=1.2)


def cup_set(n, t, rng, pan=0.0, **_):
    """A cup set down on a table."""
    return out(modal(n, [(900 * rng.uniform(0.9, 1.1), 0.4, 0.05), (2100, 0.3, 0.03), (150, 0.4, 0.04)], (600, 5000, 0.6), rng), pan, 0.3, 20)


def bottle_open(n, t, rng, pan=0.0, **_):
    """Bottle cap popping off."""
    m = at(0.1)
    pop = sweep(700, 180, m, 0.02) * dec(tt(m), 0.03) * 0.9 + dsp.bandpass(nz(m, rng), 2000.0, 8000.0) * dec(tt(m), 0.003) * 0.5
    y = place(n, dsp.highpass(nz(at(0.03), rng), 1500.0) * 0.3, 0.0) + place(n, pop, 0.035)
    k = at(0.4)
    y += place(n, modal(k, [(1500, 0.3, 0.08)], None), 0.05) * 0.3
    return out(y, pan, 0.5, 15)


def liquid_pour(n, t, rng, pan=0.0, **_):
    """Liquid being poured (glugs + splash bed)."""
    y = dsp.bandpass(dsp.noise(n, rng, "pink"), 600.0, 5000.0) * np.sin(np.pi * t / (n / SR)) ** 0.5 * 0.4
    for _ in range(max(4, int(n / SR * 8))):
        m = at(0.06)
        y += place(n, sweep(rng.uniform(400, 800), rng.uniform(150, 300), m) * dec(tt(m), 0.02) * 0.3, rng.uniform(0, n) / SR)
    return out(y, pan, 3, 60)


def can_open(n, t, rng, pan=0.0, **_):
    """Can opening: click, crack, fizz."""
    m = at(0.08)
    y = modal(n, [(2200, 0.4, 0.006), (3400, 0.3, 0.004)], (2000, 9000, 0.8), rng)
    y += place(n, dsp.bandpass(nz(at(0.05), rng), 1500.0, 6000.0) * 0.5, 0.05)
    k = int(0.1 * n)
    fizz = dsp.highpass(nz(n - k, rng), 3000.0) * np.linspace(0.6, 0, n - k) * 0.15
    y[k:] += fizz
    return out(y, pan, 0.3, 40)


def sizzle(n, t, rng, pan=0.0, **_):
    """Food sizzling in a pan."""
    y = dsp.bandpass(nz(n, rng), 3000.0, 10000.0) * (0.5 + 0.5 * np.abs(np.sin(TAU * 3 * t))) * 0.3
    for _ in range(max(10, n // 1500)):
        y += place(n, dsp.highpass(nz(at(0.004), rng), 4000.0) * rng.uniform(0.2, 0.5), rng.uniform(0, n) / SR)
    return out(y, pan, 10, 60)


def match_strike(n, t, rng, pan=0.0, **_):
    """A match striking (scratch + flare)."""
    m = at(0.12)
    y = place(n, dsp.bandpass(nz(m, rng), 1500.0, 7000.0) * np.hanning(m) * 0.7, 0.0)
    k = at(0.1)
    y += place(n, dsp.bandpass(nz(k, rng), 800.0, 4000.0) * np.exp(-tt(k) / 0.04) * 0.4, 0.1)
    return out(y, pan, 0.5, 10)


def spray(n, t, rng, pan=0.0, **_):
    """Aerosol spray burst."""
    return out(dsp.bandpass(nz(n, rng), 1500.0, 9000.0) * ar(t, 0.01, 0.3) * 0.6 + dsp.bandpass(nz(n, rng), 300.0, 1200.0) * 0.15, pan, 2, 40)


def zipper(n, t, rng, pan=0.0, **_):
    """Zipper pulled (fast teeth)."""
    def tooth(pos: float) -> np.ndarray:
        m = at(0.008)
        return dsp.bandpass(nz(m, rng), 3000.0, 10000.0) * 0.5
    return out(train(n, rng, 120.0, tooth) * np.sin(np.pi * t / (n / SR)) ** 0.6 * 0.5, pan, 2, 15)


def scissors(n, t, rng, pan=0.0, **_):
    """Scissor snips."""
    def snip(pos: float) -> np.ndarray:
        m = at(0.05)
        return (dsp.bandpass(nz(m, rng), 2000.0, 8000.0) * np.hanning(m) * 0.6 + modal(m, [(3200, 0.3, 0.004)], None))
    return out(train(n, rng, 5.0, snip), pan, 1, 15)


def balloon_pop(n, t, rng, pan=0.0, **_):
    """Balloon popping."""
    m = at(0.3)
    y = dsp.highpass(nz(m, rng), 800.0) * dec(tt(m), 0.004) * 1.0 + sweep(300, 90, m, 0.02) * dec(tt(m), 0.04) * 0.5
    return out(place(n, y, 0.006), pan, 0.2, 10)


def ball_bounce(n, t, rng, pan=0.0, **_):
    """A ball bouncing and settling."""
    y = np.zeros(n)
    start, gap, gain = 0.0, 0.32, 1.0
    for _ in range(12):  # bounded: the gaps shrink geometrically
        if start * SR >= n * 0.95:
            break
        m = at(0.07)
        y += place(n, sweep(260, 130, m, 0.01) * dec(tt(m), 0.02) * 0.8 + dsp.bandpass(nz(m, rng), 800.0, 3000.0) * dec(tt(m), 0.004) * 0.3, start) * gain
        start += gap
        gap *= 0.72
        gain *= 0.75
    return out(y, pan, 0.5, 15)


def whip_crack(n, t, rng, pan=0.0, **_):
    """Whip crack (a sharp snap + tail)."""
    m = at(0.4)
    tm = tt(m)
    y = dsp.highpass(nz(m, rng), 2000.0) * dec(tm, 0.002) * 1.0 + sweep(1800, 300, m, 0.01) * dec(tm, 0.02) * 0.5 + dsp.bandpass(nz(m, rng), 300.0, 2000.0) * np.exp(-np.clip(tm - 0.02, 0, None) / 0.06) * 0.3
    return out(place(n, y, 0.006), pan, 0.1, 10)


def arrow_release(n, t, rng, pan=0.0, **_):
    """Bowstring releasing an arrow (twang + hiss)."""
    m = at(0.5)
    twang = dsp.karplus_strong(140, 0.5, 0.7, 0.994, rng) * 0.6
    k = int(0.6 * n)
    hiss = dsp.bandpass(nz(n - k, rng), 3000.0, 10000.0) * np.linspace(0.5, 0, n - k)
    y = place(n, twang, 0.0)
    y[k:] += hiss
    return out(y, pan, 0.3, 20)


def sword_draw(n, t, rng, pan=0.0, **_):
    """A sword sliding out of its scabbard (metallic scrape)."""
    f = 900 + 700 * (t / (n / SR))
    y = dsp.bandpass(nz(n, rng), 1500.0, 6000.0) * np.sin(np.pi * t / (n / SR)) ** 0.5 * 0.5 + np.sin(TAU * np.cumsum(f) / SR) * 0.06
    k = int(0.85 * n)
    y += place(n, modal(n - k, [(2400, 0.4, 0.08), (3700, 0.2, 0.05)], None), 0.85 * n / SR) * 0.6
    return out(y, pan, 2, 10, width=1.2)


def sword_clash(n, t, rng, pan=0.0, **_):
    """Swords clashing (metal ring + scrape)."""
    f = 1900 * rng.uniform(0.9, 1.1)
    y = modal(n, [(f, 0.5, 0.35), (f * 1.58, 0.4, 0.25), (f * 2.67, 0.3, 0.18), (f * 3.9, 0.2, 0.1)], (2000, 10000, 0.8), rng)
    y += dsp.bandpass(nz(n, rng), 1500.0, 7000.0) * dec(t, 0.03) * 0.3
    return out(y, pan, 0.1, 60, width=1.2)


# ================================================================ impacts (family)
def impact_soft(n, t, rng, pan=0.0, **_):
    """Soft padded impact."""
    return out(sweep(140, 60, n, 0.03) * dec(t, 0.12) + dsp.lowpass(nz(n, rng), 500.0) * dec(t, 0.02) * 0.3, pan, 0.3, 20)


def impact_hard(n, t, rng, pan=0.0, **_):
    """Hard, dry impact."""
    y = sweep(200, 50, n, 0.02) * dec(t, 0.1) * 1.0 + dsp.highpass(nz(n, rng), 2000.0) * dec(t, 0.003) * 0.6 + dsp.bandpass(nz(n, rng), 400.0, 2500.0) * dec(t, 0.015) * 0.5
    return out(dsp.drive(y, 1.8, 0.6), pan, 0.1, 12)


def impact_metal(n, t, rng, pan=0.0, **_):
    """Impact on metal (ring)."""
    return sword_clash(n, t, rng, pan)


def impact_wood(n, t, rng, pan=0.0, **_):
    """Impact on wood."""
    return hammer_hit(n, t, rng, pan)


def impact_glass(n, t, rng, pan=0.0, **_):
    """Light glass tap / small break."""
    return glass_clink(n, t, rng, pan)


def impact_dirt(n, t, rng, pan=0.0, **_):
    """Dull impact on dirt / mud."""
    return out(dsp.lowpass(nz(n, rng), 700.0) * dec(t, 0.05) * 0.9 + sweep(120, 50, n, 0.03) * dec(t, 0.1) * 0.5, pan, 0.3, 15)


def impact_echo(n, t, rng, pan=0.0, **_):
    """Impact with a long echo tail (canyon / hall)."""
    y = np.zeros(n)
    start, gain = 0.0, 1.0
    while start * SR < n:
        m = at(0.25)
        y += place(n, sweep(180, 60, m, 0.03) * dec(tt(m), 0.08) * 0.8 + dsp.bandpass(nz(m, rng), 400.0, 3000.0) * dec(tt(m), 0.01) * 0.3, start) * gain
        start += 0.28
        gain *= 0.55
    return out(y, pan, 0.2, 60, width=1.3)


def body_fall(n, t, rng, pan=0.0, **_):
    """Heavy body fall (thud + cloth)."""
    m = at(0.4)
    y = sweep(110, 40, m, 0.04) * dec(tt(m), 0.15) * 1.0 + dsp.bandpass(nz(m, rng), 200.0, 1500.0) * dec(tt(m), 0.03) * 0.5
    return out(dsp.fit_length(y, n), pan, 0.5, 30)


def crash_small(n, t, rng, pan=0.0, **_):
    """A small crash (a few objects falling)."""
    y = dsp.bandpass(nz(n, rng), 800.0, 8000.0) * dec(t, 0.08) * 0.5
    for _ in range(6):
        m = at(0.2)
        y += place(n, modal(m, [(rng.uniform(900, 3000), 0.4, 0.05)], None), rng.uniform(0, 0.6) * n / SR) * rng.uniform(0.3, 0.7)
    return out(y, pan, 0.3, 30)


def crash_big(n, t, rng, pan=0.0, **_):
    """A big crash (glass + metal + debris)."""
    y = dsp.highpass(nz(n, rng), 1500.0) * dec(t, 0.15) * 0.8 + dsp.lowpass(nz(n, rng), 400.0) * dec(t, 0.1) * 0.6
    for _ in range(24):
        m = at(0.15)
        y += place(n, modal(m, [(rng.uniform(1500, 8000), 0.4, rng.uniform(0.03, 0.12))], None), rng.uniform(0, 0.9) * n / SR) * rng.uniform(0.2, 0.6)
    return out(y, pan, 0.2, 80, width=1.3)


def debris(n, t, rng, pan=0.0, **_):
    """Debris settling (rubble ticks, slowing down)."""
    def tick(pos: float) -> np.ndarray:
        m = at(0.03)
        return modal(m, [(rng.uniform(300, 1400), 0.5, 0.006)], (200, 3000, 0.5), rng) * (1 - pos / n) * 0.8
    return out(train(n, rng, 30.0, tick, accelerate=-0.6), pan, 1, 40, width=1.2)


def wood_break(n, t, rng, pan=0.0, **_):
    """Wood cracking and breaking."""
    def crack(pos: float) -> np.ndarray:
        m = at(0.04)
        return modal(m, [(rng.uniform(300, 900), 0.6, 0.01)], (200, 4000, 0.8), rng)
    y = place(n, crack(0), 0.0) * 1.2 + train(n, rng, 45.0, crack, jitter_s=0.003) * dec(t, 0.12) * 0.6 + dsp.bandpass(nz(n, rng), 200.0, 3000.0) * dec(t, 0.04) * 0.4
    return out(dsp.drive(y, 1.5, 0.5), pan, 0.2, 40)


def splat(n, t, rng, pan=0.0, **_):
    """Wet splat."""
    y = dsp.lowpass(nz(n, rng), 1200.0) * dec(t, 0.05) * 0.9 + sweep(300, 80, n, 0.02) * dec(t, 0.04) * 0.5
    for _ in range(5):
        m = at(0.05)
        y += place(n, sweep(rng.uniform(500, 1200), rng.uniform(150, 300), m) * dec(tt(m), 0.01) * 0.2, rng.uniform(0, 0.25) * n / SR)
    return out(y, pan, 0.3, 15)


def shatter_soft(n, t, rng, pan=0.0, **_):
    """Light glass shatter (a tumbler)."""
    y = dsp.highpass(nz(n, rng), 3000.0) * dec(t, 0.04) * 0.8
    for _ in range(10):
        m = at(0.15)
        y += place(n, modal(m, [(rng.uniform(2500, 7000), 0.4, 0.03)], None), rng.uniform(0, 0.35) * n / SR) * rng.uniform(0.2, 0.5)
    return out(y, pan, 0.2, 25, width=1.3)


# ================================================================ whooshes (family)
def whoosh_soft(n, t, rng, pan=0.0, **_):
    """Gentle, airy whoosh."""
    x = t / (n / SR)
    return out(dsp.bandpass(nz(n, rng), 500.0, 4000.0) * np.sin(np.pi * x) ** 1.3 * 0.5, pan, 3, 15, width=1.2)


def whoosh_fast(n, t, rng, pan=0.0, **_):
    """Fast, snappy whoosh."""
    x = t / (n / SR)
    y = dsp.bandpass(nz(n, rng), 800.0, 8000.0) * np.exp(-((x - 0.45) ** 2) / 0.02) * 0.7 + sweep(400, 2400, n) * np.exp(-((x - 0.45) ** 2) / 0.02) * 0.2
    return out(y, pan, 1, 8)


def whoosh_long(n, t, rng, pan=0.0, **_):
    """Long sweeping whoosh (slow-mo pass)."""
    x = t / (n / SR)
    y = dsp.bandpass(nz(n, rng), 200.0, 5000.0) * np.sin(np.pi * x) ** 2 * 0.6 + sweep(150, 900, n) * np.sin(np.pi * x) * 0.15
    return out(y, pan, 10, 80, width=1.3)


def whoosh_air(n, t, rng, pan=0.0, **_):
    """Breathy air push."""
    x = t / (n / SR)
    return out(dsp.highpass(nz(n, rng), 1500.0) * np.sin(np.pi * x) ** 1.5 * 0.4, pan, 5, 30, width=1.4)


def whoosh_reverse(n, t, rng, pan=0.0, **_):
    """Whoosh that swells in and cuts (reversed whoosh)."""
    return whoosh_fast(n, t[::-1], rng, pan)[::-1]


def cloth_swoosh(n, t, rng, pan=0.0, **_):
    """Fabric swoosh (cape / curtain)."""
    x = t / (n / SR)
    return out(dsp.bandpass(nz(n, rng), 300.0, 3000.0) * (np.sin(np.pi * x) ** 2) * (0.6 + 0.4 * np.sin(TAU * 9 * x)) * 0.4, pan, 5, 40, width=1.2)


def air_push(n, t, rng, pan=0.0, **_):
    """A puff of air (balloon exhale)."""
    return out(dsp.bandpass(nz(n, rng), 400.0, 3000.0) * ar(t, 0.01, 0.15) * 0.6, pan, 2, 30)


def pass_by(n, t, rng, pan=0.0, **_):
    """An object flying past (doppler tone + air)."""
    x = t / (n / SR)
    f = 900 - 500 * x
    y = dsp.bandpass(nz(n, rng), 600.0, 6000.0) * np.exp(-((x - 0.5) ** 2) / 0.03) * 0.5 + np.sin(TAU * np.cumsum(f) / SR) * np.exp(-((x - 0.5) ** 2) / 0.03) * 0.15
    return out(y, pan, 3, 20, width=1.3)
