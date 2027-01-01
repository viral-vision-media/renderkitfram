"""Procedural BGM composer v3 — a multi-track, multi-instrument score generated from the brief and
synthesised bar-by-bar at 48 kHz stereo (bounded memory, works for arbitrarily long timelines).

For every job the arrangement engine derives the mode, chord progression, song form (sections with energy
arcs that follow the scene `energy`), the instrument line-up per role (keys, pad, arpeggio, bass, lead,
counter-melody, drums, hand percussion, textures — 76 instruments + 64 percussion voices), melodic motifs,
bass/arp patterns and drum grooves. Notes are humanised (micro-timing, velocity accents, swing), each track
gets EQ/pan/reverb/delay sends, the master bus is glued and limited. Everything is deterministic per seed and
can be steered through the manifest (`audio.bgm`: instruments per role, mode, progression, drum style, density).
"""
from __future__ import annotations

import math

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt, sosfilt_zi

from .. import SAMPLE_RATE as SR
from ..manifest import ProductionManifest
from . import arrangement as A
from . import drums as D
from . import dsp
from . import instruments as I

MOODS: tuple[str, ...] = tuple(A.MOODS.keys())
# kept for the SuperCollider / Csound / FAUST adapters (score builders)
def _adapter_style(mood: str) -> dict:
    """Compact style descriptor for the SuperCollider / Csound / FAUST adapters (derived from the arrangement mood)."""
    d = A.MOODS.get(mood) or A.MOODS["cinematic_ambient"]
    roles = d.get("instruments", {}) or {}
    dens = float(d.get("density", 0.6))
    return {"mode": d["modes"][0], "div": 8, "lowpass": 12000, "bass": 1.0 if roles.get("bass") else 0.4,
            "drums": dens if d.get("drums") else 0.0, "arp": 0.7 if roles.get("arp") else 0.0, "hat": dens, "density": dens}


MOOD_STYLE = {m: _adapter_style(m) for m in A.MOODS}
PROGRESSIONS = {"minor": [(0, 3, 7, 10), (-4, 0, 3, 7), (-2, 2, 5, 10), (-5, -2, 2, 5)], "major": [(0, 4, 7, 11), (-3, 2, 4, 9), (-5, 0, 4, 7), (-7, -3, 0, 4)], "modal": [(0, 3, 7, 10), (3, 7, 10, 14), (-2, 2, 5, 10), (0, 3, 7, 12)]}
SUSTAINED = {"string_ensemble", "solo_violin", "cello", "choir_aah", "analog_pad", "soft_pad", "strings_synth", "organ", "flute", "pan_flute", "clarinet", "brass_section", "french_horn", "trumpet", "drone", "air_texture", "shimmer", "warm_sine_keys", "synth_keys"}
DUCKABLE = {"pad", "keys", "arp", "bass", "texture"}  # pumped by the kick in electronic styles
FILL_VOICES = {"snare", "snare_soft", "tom_hi", "tom_mid", "tom_low", "taiko", "timpani"}
BASS_FLOOR = 28  # E1


def resolve_mood(mood: str) -> str:
    return mood if mood in A.MOODS else "cinematic_ambient"


def root_hz(key: str) -> float:
    pc, _ = A.parse_key(key)
    return 440.0 * 2 ** ((pc - 9) / 12) / 2  # one octave below A4-region for a deep root (~C3)


def _lin(db: float) -> float:
    return 10 ** (db / 20)


def _bucket(dur: float) -> float:
    for b in (0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.65, 0.8, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0):
        if dur <= b:
            return b
    return dur


# ---------------------------------------------------------------- block FX
# Reverb character per mood family (the tail is where "cheap" is most audible: a hall forcinematic scores,
# a plate for pop / EDM, a room for jazz and lofi, a chamber for acoustic and orchestral music).
_REVERB_KIND: list[tuple[tuple[str, ...], str]] = [
    (("epic", "heroic", "trailer", "noir"), "hall"), (("cinematic", "dark", "ambient"), "cathedral"), (("lofi", "jazz", "city_pop", "gospel"), "room"),
    (("acoustic", "folk", "warm"), "chamber"), (("phonk", "drill"), "chamber"),
]


def reverb_kind(mood: str) -> str:
    for keys, kind in _REVERB_KIND:
        if any(k in mood for k in keys):
            return kind
    return "plate"


class _BlockFx:
    """Per-block processing: studio convolution reverb and a true ping-pong delay whose tails carry across blocks.
    The reverb send is band-limited (no mud below 280 Hz, no hiss above 7 kHz) so the tail adds space, not noise."""

    def __init__(self, arr: A.Arrangement, seed: int, block_samples: int, mood: str = ""):
        rng = np.random.default_rng(seed ^ 0x5A17)
        kind = reverb_kind(mood)
        secs = max(0.8, float(arr.reverb_s))
        self.ir = dsp.make_ir_v2(secs, kind, predelay_ms=(14.0 + 6 * (arr.reverb_s > 2.5)) if kind in ("hall", "cathedral", "chamber") else None, rng=rng)
        self.rev_tail = np.zeros((self.ir.shape[0] - 1, 2), dtype=np.float32)
        self.block = block_samples
        self.delay_s = 60.0 / arr.bpm * (0.75 if arr.pump else 1.5)  # dotted-8th for electronic, dotted-quarter otherwise
        self.taps = 8
        self.carry_len = int(self.delay_s * self.taps * SR) + 2
        self.del_carry = np.zeros((self.carry_len, 2), dtype=np.float32)
        self.pump_tau = 60.0 / arr.bpm * 0.45
        self.wet = 0.55 if kind in ("plate", "room") else 0.7

    def process(self, dry: np.ndarray, rev_send: np.ndarray, del_send: np.ndarray) -> np.ndarray:
        tail_in = self.rev_tail.shape[0]
        for ch in range(2):  # band-limit the send: the tail carries space, not rumble or hiss
            rev_send[:, ch] = dsp.rbj_highpass(rev_send[:, ch], 280.0, 0.7071)
            rev_send[:, ch] = dsp.lowpass(rev_send[:, ch], 7000.0, 2)
            del_send[:, ch] = dsp.lowpass(dsp.rbj_highpass(del_send[:, ch], 250.0, 0.7071), 6500.0, 1)
        rev_out = np.empty_like(rev_send)
        for ch in range(2):
            y = dsp.convolve(rev_send[:, ch].astype(np.float64), self.ir[:, ch], trim=False).astype(np.float32)
            y[:tail_in] += self.rev_tail[:, ch]
            rev_out[:, ch] = y[: self.block]
            self.rev_tail[:, ch] = y[self.block : self.block + tail_in]
        mono_send = del_send.mean(axis=1)
        pp = dsp.pingpong(mono_send, self.delay_s, feedback=0.36, damping=0.3, taps=self.taps)  # stereo echoes, alternating sides
        echoes = np.zeros((self.block + self.carry_len, 2), dtype=np.float32)
        take = min(echoes.shape[0], pp.shape[0])
        echoes[:take] += pp[:take]
        echoes[: self.carry_len] += self.del_carry  # the previous block's echoes keep ringing (added, never re-echoed)
        del_out = echoes[: self.block].copy()
        self.del_carry[:] = echoes[self.block : self.block + self.carry_len]
        return (dry + dsp.widen(rev_out, 1.45) * self.wet + del_out * 0.7).astype(np.float32)


def _pump_env(n: int, kick_times: list[float], tau: float, depth: float) -> np.ndarray:
    env = np.ones(n, dtype=np.float32)
    span = int(tau * SR * 5)
    for t in kick_times:
        s = max(0, int(t * SR))
        if s >= n:
            continue
        length = min(n - s, span)
        env[s : s + length] -= depth * np.exp(-np.arange(length) / (tau * SR))
    return np.clip(env, 0.25, 1.0)


def _riser(n: int, rng: np.random.Generator) -> np.ndarray:
    """Section-transition riser: noise bands cross-fading upward plus a rising sine."""
    t = np.arange(n) / SR
    dur = n / SR
    env = (t / dur) ** 2
    noise = dsp.noise(n, rng)
    low = dsp.bandpass(noise, 200.0, 600.0) * np.clip(1 - t / dur * 2, 0, 1)
    mid = dsp.bandpass(noise, 800.0, 2500.0)
    high = dsp.bandpass(noise, 2500.0, 9000.0) * np.clip(t / dur * 1.5, 0, 1)
    y = (low + mid + high) * env + 0.3 * np.sin(2 * np.pi * np.cumsum(np.geomspace(110, 880, n)) / SR) * env
    return dsp.fade_edges(y.astype(np.float32), 5.0, 2.0)


def _frame_rms(chunk: np.ndarray, fps: int) -> list[float]:
    spf = SR / fps
    n = int(len(chunk) // spf)
    if n <= 0:
        return []
    m = chunk[: int(n * spf)].reshape(n, int(spf), 2)
    return [float(v) for v in np.sqrt(np.mean(m**2, axis=(1, 2)))]


# ---------------------------------------------------------------- note placement
def _human_offset(ms: float, rng: np.random.Generator, humanize: bool, swing: float, step: int, beat_sec: float) -> float:
    off = float(rng.normal(0, ms / 1000.0)) if humanize and ms else 0.0
    if swing and step % 4 == 2:  # off-beat 8th in a 16-step grid
        off += swing * 0.17 * beat_sec
    return off


def _add(buf, note, start, gain, pan=0.0, rev=None, rev_amt=0.0, dly=None, dly_amt=0.0) -> None:
    n = len(note)
    if start >= buf.shape[0]:
        return
    end = min(buf.shape[0], start + n)
    if start < 0:
        note = note[-start:]
        start = 0
        end = min(buf.shape[0], start + len(note))
    seg = note[: end - start]
    if seg.ndim == 1:
        seg = dsp.stereo(seg, pan)
    g = gain * seg
    buf[start:end] += g
    if rev is not None and rev_amt:
        rev[start:end] += g * rev_amt
    if dly is not None and dly_amt:
        dly[start:end] += g * dly_amt


def _note(inst: str, midi: int, dur: float, vel: float, seed: int) -> tuple[np.ndarray, float]:
    dq = _bucket(dur)
    note = I.play(inst, midi, dq, vel, seed, cache=dq <= 4.0)
    return note, I.instrument_gain(inst)


def _chord_tones(chord: A.Chord, arr: A.Arrangement, octave: int = 0) -> list[int]:
    return [int(arr.tonic + t + 12 * octave) for t in chord.tones]


# Every instrument is levelled per note, so a 3–4 note chord carries 5–6 dB more energy than a single bass
# note. These trims restore a mix engineer's balance: the bass forward, the chords back off, the lead up.
_ROLE_TRIM_DB = {"bass": 3.5, "pad": -2.5, "keys": -1.5, "arp": -1.0, "lead": 1.0, "counter": -2.0, "texture": -3.0}
# where each role's chords sit (semitones above the tonic octave) and how they are spaced
_ROLE_CENTER = {"pad": 12, "keys": 7}


def _voicing(chord: A.Chord, arr: A.Arrangement, track: A.TrackSpec, rng: np.random.Generator, sustained: bool) -> list[int]:
    """A chord voicing with voice leading: each upper voice moves to the nearest chord tone of the new chord
    (no more blocky root-position triads). Pads get an open spread (root low, 5th, then the colour tones on
    top); rhythmic keys get a compact, led triad/seventh. The root is kept in the bass for every role."""
    tones = sorted(set(_chord_tones(chord, arr, 0) + _chord_tones(chord, arr, 1)))
    pcs = sorted({t % 12 for t in _chord_tones(chord, arr, 0)})
    state = arr.__dict__.setdefault("_voicing_state", {})
    prev = state.get(track.role)
    center = arr.tonic + _ROLE_CENTER.get(track.role, 7) + 12 * track.octaves
    n_upper = 3 if len(pcs) >= 4 else 2
    upper_pcs = [p for p in pcs if p != pcs[0]] or pcs[1:]
    if sustained:  # open pad voicing: fifth low, colour tones (3rd, 7th, 9th) on top
        upper_pcs = (upper_pcs[1:] + upper_pcs[:1]) if rng.random() < 0.35 and len(upper_pcs) > 2 else upper_pcs
        upper_pcs = [pcs[0]] + upper_pcs
        n_upper = min(3, len(upper_pcs))
    if prev:
        upper = []
        for i in range(n_upper):
            target = prev[1 + i] if 1 + i < len(prev) else prev[-1] + 2
            cands = [center + ((p - center) % 12) + 12 * k for p in upper_pcs for k in (-1, 0, 1)]
            upper.append(min(cands, key=lambda c: (abs(c - target), c)))
        upper = sorted(upper)
        if len(set(upper)) < n_upper:  # voices collapsed onto one note: spread them again
            upper = sorted({min((center + ((p - center) % 12) + 12 * k for p in upper_pcs for k in (-1, 0, 1)), key=lambda c: abs(c - center + 3 * i)) for i in range(n_upper)})[:n_upper]
    else:
        upper = sorted({center + ((p - center) % 12) + 12 * k for p in upper_pcs for k in (0, 1)})[:n_upper]
        if len(upper) < n_upper:
            upper = [center + ((p - center) % 12) for p in upper_pcs][:n_upper]
    low = center - 12 + ((pcs[0] - center) % 12)
    if sustained:  # the fifth between the bass and the top voices (an open, orchestral spread)
        fifth = pcs[0] + 7
        voicing = [low, low + ((fifth - low) % 12)] + upper
    else:
        voicing = [low] + upper
    voicing[0] = max(voicing[0], arr.tonic - 12)
    state[track.role] = voicing
    return voicing


def _place_chord(buf, rev, dly, inst, chord, arr, track, bar_offset, bar_sec, energy, rng, humanize, pan, *, sustained=False, rhythm=None, gate=1.0) -> None:
    voicing = _voicing(chord, arr, track, rng, sustained)
    root = voicing[0]
    g = _lin(track.gain_db + _ROLE_TRIM_DB.get(track.role, 0.0)) * gate
    if sustained:
        start = bar_offset + int(_human_offset(arr.humanize_ms, rng, humanize, 0, 0, bar_sec / 4) * SR)
        vel = 0.55 + 0.25 * energy
        for v in voicing:
            note, ng = _note(inst, v, bar_sec * (0.95 if inst in SUSTAINED else 0.85), vel, arr.seed)
            _add(buf, note, start, g * ng, track.pan + (v - root) / 36, rev, track.reverb, dly, track.delay)
        return
    for step, length in rhythm or [(0, 4), (4, 4), (8, 4), (12, 4)]:
        off = _human_offset(arr.humanize_ms, rng, humanize, arr.swing, step, bar_sec / 4)
        start = bar_offset + int(step / 16 * bar_sec * SR + off * SR)
        vel = (0.62 + 0.18 * (step % 8 == 0) + float(rng.uniform(-0.05, 0.05))) * (0.75 + 0.25 * energy)
        sel = voicing if rng.random() < 0.85 else voicing[:2]
        for v in sel:
            note, ng = _note(inst, v, length / 16 * bar_sec * 0.9, vel, arr.seed)
            _add(buf, note, start, g * ng, track.pan + (v - root) / 36, rev, track.reverb, dly, track.delay)


def _keys_rhythm(rng: np.random.Generator, density: float) -> list[tuple[int, int]]:
    r = rng.random()
    if density < 0.5:
        return [(0, 8), (8, 8)] if r < 0.6 else [(0, 16)]
    if r < 0.5:
        return [(0, 4), (6, 2), (8, 8)]
    if r < 0.75:
        return [(0, 3), (3, 3), (6, 2), (8, 4), (12, 4)]
    return [(0, 2), (2, 2), (4, 4), (8, 2), (10, 2), (12, 4)]


def _place_arp(buf, rev, dly, inst, chord, arr, track, bar_offset, bar_sec, energy, rng, humanize, pan, *, gate=1.0) -> None:
    tones = _chord_tones(chord, arr, 0)
    seq = [tones[p % len(tones)] for p in arr.arp_pattern]
    rate = 16 if (arr.arp_rate == 16 and energy > 0.65) else 8
    step_sec = bar_sec / rate
    g = _lin(track.gain_db) * gate
    pidx = int(rng.integers(0, max(1, len(seq))))
    for s in range(rate):
        if energy < 0.5 and s % 2 == 1 and rng.random() < 0.5:
            continue
        off = _human_offset(arr.humanize_ms, rng, humanize, arr.swing, s * (16 // rate), bar_sec / 4)
        start = bar_offset + int(s * step_sec * SR + off * SR)
        v = seq[pidx % len(seq)] + track.octaves
        pidx += 1
        vel = (0.55 + 0.25 * (s % 4 == 0) + 0.1 * (s == rate - 1)) * (0.7 + 0.3 * energy)
        note, ng = _note(inst, v, step_sec * 0.9, vel, arr.seed)
        _add(buf, note, start, g * ng, pan + (0.3 if s % 2 else -0.3), rev, track.reverb, dly, track.delay)


def _place_bass(buf, rev, dly, inst, chord, arr, track, bar_offset, bar_sec, energy, rng, humanize, pan, *, chord_seq, bar: int, gate=1.0) -> None:
    root = arr.tonic + chord.root - 12
    while root < BASS_FLOOR:
        root += 12
    beat = bar_sec / 4
    evs: list[tuple[float, int, float, float]] = []
    style = arr.bass_style
    if style == "sustained":
        evs = [(0.0, root, bar_sec * 0.95, 0.7)]
    elif style == "root_pulse":
        evs = [(k * beat, root, beat * 0.8, 0.75 + 0.15 * (k % 2 == 0)) for k in range(4)]
    elif style == "root_eighths":
        evs = [(k * beat / 2, root + (12 if k % 2 == 1 and rng.random() < 0.5 else 0), beat / 2 * 0.85, 0.7 + 0.15 * (k % 2 == 0)) for k in range(8)]
    elif style == "octave_bounce":
        evs = [(k * beat / 2, root + (12 if k % 2 else 0), beat / 2 * 0.8, 0.8 if k % 2 == 0 else 0.6) for k in range(8)]
    elif style == "walking":
        tones = _chord_tones(chord, arr, 0)
        nxt = chord_seq[(bar + 1) % len(chord_seq)]
        line = [root, tones[1] - 12, tones[2] - 12, arr.tonic + nxt.root - 12 + (-1 if rng.random() < 0.5 else 1)]
        evs = [(k * beat, max(BASS_FLOOR, line[k]), beat * 0.9, 0.65 + 0.15 * (k % 2 == 0)) for k in range(4)]
    else:  # root_syncopated
        grid = [0, 3, 6, 10, 12, 14] if rng.random() < 0.6 else [0, 6, 8, 11]
        for i, s in enumerate(grid):
            nxt = (grid[i + 1] if i + 1 < len(grid) else 16) - s
            evs.append((s / 16 * bar_sec, root + (12 if s in (6, 14) and rng.random() < 0.4 else 0), nxt / 16 * bar_sec * 0.85, 0.8 if s in (0, 8) else 0.6))
    g = _lin(track.gain_db) * gate
    for t, midi, dur, vel in evs:
        off = _human_offset(arr.humanize_ms, rng, humanize, arr.swing, int(t / beat * 4), beat)
        note, ng = _note(inst, midi, dur, vel * (0.8 + 0.2 * energy), arr.seed)
        _add(buf, note, bar_offset + int(t * SR + off * SR), g * ng, pan, rev, track.reverb, dly, track.delay)


def _place_melody(buf, rev, dly, inst, chord, arr, track, bar_offset, bar_sec, energy, rng, humanize, pan, *, phrases, bar_in_phrase, register, section_name, gate=1.0, sparse=False) -> None:
    """Melodic phrases in scale degrees; strong beats lean on chord tones; the motif lifts in climax sections."""
    if not phrases:
        return
    phrase = phrases[int(rng.integers(0, len(phrases))) % len(phrases)]
    bar_notes = [n for n in phrase if (n[0] // 16) == bar_in_phrase] or phrase
    if sparse and len(bar_notes) > 3 and rng.random() < 0.5:
        bar_notes = bar_notes[::2]
    tones = {t % 12 for t in _chord_tones(chord, arr, 1)}  # pitch classes (relative to tonic), not MIDI numbers
    lift = 1 if section_name in ("a2", "b2") else 0
    g = _lin(track.gain_db) * gate
    for step, degree, length, vel in bar_notes:
        s = step % 16
        midi = arr.tonic + 12 + A.degree_to_semitone(arr.scale, degree + lift) + track.octaves
        while midi < register - 7:
            midi += 12
        while midi > register + 9:
            midi -= 12
        if s % 8 == 0 and (midi - arr.tonic) % 12 not in tones:
            cands = sorted(_chord_tones(chord, arr, 1), key=lambda t: abs(t - midi))
            if cands and abs(cands[0] - midi) <= 2:  # nudge onto the chord tone only when it is a step away
                midi = cands[0]
        off = _human_offset(arr.humanize_ms, rng, humanize, arr.swing, s, bar_sec / 4)
        start = bar_offset + int(s / 16 * bar_sec * SR + off * SR)
        dur = length / 16 * bar_sec * (0.95 if inst in SUSTAINED else 0.9)
        v = vel * (0.75 + 0.25 * energy) * (1.0 + 0.08 * (s in (0, 8)))
        note, ng = _note(inst, midi, dur, v, arr.seed)
        _add(buf, note, start, g * ng, pan + float(rng.uniform(-0.04, 0.04)), rev, track.reverb, dly, track.delay)


def _place_texture(buf, rev, dly, inst, chord, arr, track, bar_offset, bar_sec, energy, pan, *, gate=1.0) -> None:
    midi = int(arr.tonic + chord.root + 12)
    note, ng = _note(inst, midi, bar_sec * 0.98, 0.5 + 0.2 * energy, arr.seed)
    _add(buf, note, bar_offset, _lin(track.gain_db) * ng * gate, pan, rev, track.reverb, dly, track.delay)


def _place_drums(buf, rev, dly, arr, bar_offset, bar_sec, energy, rng, humanize, kick_times, *, fill=False) -> None:
    beat = bar_sec / 4
    for track in arr.drums:
        if not track.role.startswith("drums:"):
            continue
        voice = track.instrument
        if voice in ("crash",):
            continue
        base = A.drum_hits_for(arr.drum_style, voice)
        if not base:
            continue
        hits = list(base)
        if fill and voice in FILL_VOICES:
            hits = sorted(set(base) | {10, 12, 13, 14, 15})  # roll into the next section
        if voice == "hat_closed" and energy < 0.45 and arr.drum_style in ("four_on_floor", "trap", "rock"):
            hits = base[::2]
        ghosts = A.drum_ghosts_for(arr.drum_style, voice)
        for step in hits + [g for g in ghosts if g not in hits]:
            off = _human_offset(arr.humanize_ms * 0.6, rng, humanize, arr.swing, step, beat)
            start = bar_offset + int(step / 16 * bar_sec * SR + off * SR)
            if step in ghosts and step not in hits:
                hit = D.hit(voice, 0.28, arr.seed + step + 99)
                _add(buf, hit, start, _lin(track.gain_db), track.pan - 0.05, rev, track.reverb * 0.4)
                continue
            vel = (0.5 + 0.4 * (step % 8 == 0) + 0.12 * (step % 4 == 0)) * (0.65 + 0.35 * energy) * float(rng.uniform(0.92, 1.05))
            if step in (4, 12) and voice in ("snare", "snare_soft", "snare_trap", "clap", "clap_909"):
                vel = 0.9 * (0.7 + 0.3 * energy)
            if voice in ("kick", "kick_soft", "kick_808", "kick_punch", "kick_trap") and step == 0:
                vel = 1.0
            if voice in ("kick", "kick_soft", "kick_808"):
                kick_times.append(start / SR)
            hit = D.hit(voice, min(1.0, vel), arr.seed + step)
            _add(buf, hit, start, _lin(track.gain_db), track.pan, rev, track.reverb)


def _place_perc(buf, rev, dly, arr, bar_offset, bar_sec, energy, rng) -> None:
    beat = bar_sec / 4
    for track in arr.drums:
        if not track.role.startswith("perc:"):
            continue
        voice = track.instrument
        grid = [0, 4, 8, 12] if voice in ("woodblock", "snap", "rimshot", "cabasa", "guiro") else [2, 6, 10, 14]
        if energy > 0.65 and rng.random() < 0.5:
            grid = [0, 2, 4, 6, 8, 10, 12, 14]
        for s in grid:
            if rng.random() > 0.35 + 0.65 * energy:
                continue
            off = _human_offset(arr.humanize_ms * 0.8, rng, True, arr.swing, s, beat)
            start = bar_offset + int(s / 16 * bar_sec * SR + off * SR)
            hit = D.hit(voice, float(rng.uniform(0.5, 0.8)) * (0.6 + 0.4 * energy), arr.seed + s)
            _add(buf, hit, start, _lin(track.gain_db), track.pan, rev, track.reverb)


# ---------------------------------------------------------------- composer
def _mix_buses(buses: dict[str, np.ndarray], arr: A.Arrangement, kick_times: list[float], fx: _BlockFx) -> np.ndarray:
    """The mix bus per role: EQ carving (every chord instrument leaves the bass its room), stereo width,
    drive where it helps, parallel drum compression — then the sidechain pump on the duckable roles."""
    def ch(x: np.ndarray, fn) -> np.ndarray:  # apply a mono processor to both channels
        return np.stack([fn(x[:, 0]), fn(x[:, 1])], axis=1).astype(np.float32)

    pad, keys, arp, bass = buses["pad"], buses["keys"], buses["arp"], buses["bass"]
    pad[:] = ch(pad, lambda c: dsp.lowpass(dsp.rbj_highpass(c, 160.0, 0.7071), 7500.0, 2))
    pad[:] = dsp.stereo_width(pad, 1.55, 1.0, 200.0)
    keys[:] = ch(keys, lambda c: dsp.rbj_highpass(c, 130.0, 0.7071))
    # "mud cut": the chord instruments give back the 250–450 Hz region they share with the bass
    pad[:] = ch(pad, lambda c: dsp.peaking(c, 320.0, -2.5, 1.2))
    keys[:] = ch(keys, lambda c: dsp.peaking(c, 320.0, -2.5, 1.2))
    arp[:] = ch(arp, lambda c: dsp.lowpass(dsp.rbj_highpass(c, 300.0, 0.7071), 9500.0, 2))
    arp[:] = dsp.stereo_width(arp, 1.45, 1.0, 300.0)
    bass[:] = ch(bass, lambda c: dsp.tape_sat(dsp.lowpass(c, 2100.0, 2), 1.3, 0.35))
    bass[:] = dsp.bass_mono(bass, 110.0)
    buses["lead"][:] = ch(buses["lead"], lambda c: dsp.rbj_highpass(c, 220.0, 0.7071))
    buses["counter"][:] = ch(buses["counter"], lambda c: dsp.rbj_highpass(c, 300.0, 0.7071))
    buses["texture"][:] = ch(buses["texture"], lambda c: dsp.rbj_highpass(c, 500.0, 0.7071))
    buses["texture"][:] = dsp.stereo_width(buses["texture"], 1.6, 1.0, 500.0)
    buses["lead"][:] = dsp.stereo_decorr(buses["lead"], 0.6)
    drums = buses["drums"]
    drums[:] = ch(drums, lambda c: dsp.rbj_highpass(c, 38.0, 0.7071))
    drums += 0.4 * ch(drums, lambda c: dsp.compressor(c, threshold_db=-26.0, ratio=4.0, attack_ms=2.0, release_ms=90.0, knee_db=4.0))  # parallel punch
    duckable = pad + keys + arp + bass + buses["texture"]
    steady = buses["lead"] + buses["counter"] + drums + buses["fx"]
    if arr.pump:
        return (duckable * _pump_env(duckable.shape[0], kick_times, fx.pump_tau, 0.45)[:, None] + steady).astype(np.float32)
    return (duckable + steady).astype(np.float32)


def compose_bgm(manifest: ProductionManifest, out_path, *, seed: int | None = None, progress=None) -> dict:  # noqa: ANN001
    """Render the BGM stem to `out_path` (float32 WAV, 48 kHz stereo, exactly totalAudioSamples)."""
    bgm = manifest.audio.bgm
    n_samples = manifest.totalFrames * manifest.samples_per_frame
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if not bgm.enabled:
        sf.write(str(out_path), np.zeros((n_samples, 2), dtype=np.float32), SR)
        return {"enabled": False, "samples": n_samples, "source": "procedural"}

    mood = resolve_mood(bgm.mood)
    seconds = n_samples / SR
    bpm = int(bgm.bpm)
    bar_sec = 60.0 / bpm * 4
    energies = [float(sc.energy) for sc in manifest.scenes] or [0.75]
    starts = [sc.startFrame / manifest.fps / bar_sec for sc in manifest.scenes] or [0.0]
    seed = int(seed if seed is not None else (bpm * 131 + int(root_hz(bgm.key) * 10) + len(bgm.key) + manifest.totalFrames) % 2**31)
    override: dict = {}
    if getattr(bgm, "motif", None):
        override["motif"] = bgm.motif
    if getattr(bgm, "motifEvery", None):
        override["motifEvery"] = int(bgm.motifEvery)
    for key in ("mode", "progression", "drumStyle", "bassStyle", "density", "leadRegister"):
        val = getattr(bgm, key, None)
        if val:
            override[key] = val
    if getattr(bgm, "instruments", None):
        override["instruments"] = {k: v for k, v in bgm.instruments.items() if v}
    arr = A.plan_arrangement(mood, seconds, bgm.key, bpm, seed, scene_energy=energies, scene_bars=starts, override=override)
    for xt in getattr(bgm, "tracks", None) or []:
        inst = xt.get("instrument") if isinstance(xt, dict) else xt.instrument
        if inst in I.INSTRUMENTS:
            opt = (lambda k, d: xt.get(k, d)) if isinstance(xt, dict) else (lambda k, d: getattr(xt, k, d))
            arr.tracks.append(A.TrackSpec("extra", inst, float(opt("gainDb", -12)), float(opt("pan", 0.0)), 0.3, 0.0, octaves=int(opt("octaves", 0))))
    n_bars = arr.total_bars
    bar_n = int(round(bar_sec * SR))
    bars_per_block = max(1, round(16.0 / bar_sec))
    block_n = bar_n * bars_per_block
    tail_n = int(5.0 * SR)
    fx = _BlockFx(arr, seed, block_n + tail_n, mood)
    humanize = bool(getattr(bgm, "humanize", True))

    written = 0
    carry = np.zeros((tail_n, 2), dtype=np.float32)
    envelope: list[float] = []
    peak = 0.0
    with sf.SoundFile(str(out_path), "w", samplerate=SR, channels=2, subtype="FLOAT") as w:
        for block_start in range(0, n_bars, bars_per_block):
            bars = range(block_start, min(n_bars, block_start + bars_per_block))
            buses = {role: np.zeros((block_n + tail_n, 2), dtype=np.float32) for role in ("pad", "keys", "arp", "bass", "lead", "counter", "texture", "drums", "fx")}
            rev_send = np.zeros((block_n + tail_n, 2), dtype=np.float32)
            del_send = np.zeros_like(rev_send)
            kick_times: list[float] = []
            for bi, b in enumerate(bars):
                bar_offset = bi * bar_n
                brng = np.random.default_rng((seed & 0xFFFF) * 131 + b * 977)
                section = A.section_at(arr, b)
                energy = arr.bar_energy[b] if b < len(arr.bar_energy) else 0.7
                chord = arr.chords[b % len(arr.chords)]
                in_intro = b < arr.intro_bars
                in_outro = bool(arr.outro_bars) and b >= n_bars - arr.outro_bars
                section_end = (b + 1 < n_bars) and (A.section_at(arr, b + 1).name != section.name)
                energy = max(energy, 0.45) if b == 0 and n_bars <= 2 else energy  # tiny clips still sound full

                for ti, track in enumerate(arr.tracks):
                    role, inst = track.role, track.instrument
                    target = buses[role] if role in buses else buses["fx"]
                    if in_intro and role not in ("pad", "texture", "keys"):
                        continue
                    if in_outro and role in ("arp", "counter", "lead", "extra"):  # the outro resolves; melodic layers thin out
                        continue
                    trng = np.random.default_rng(seed ^ (b * 7919 + ti * 104729))
                    pan = track.pan + float(trng.uniform(-0.03, 0.03))
                    if role == "pad":
                        _place_chord(target, rev_send, del_send, inst, chord, arr, track, bar_offset, bar_sec, energy, trng, humanize, pan, sustained=True, gate=0.7 + 0.3 * energy)
                    elif role == "keys":
                        if section.name != "bridge" or trng.random() < 0.5:
                            _place_chord(target, rev_send, del_send, inst, chord, arr, track, bar_offset, bar_sec, energy, trng, humanize, pan, rhythm=_keys_rhythm(trng, arr.density * energy), gate=0.5 + 0.5 * energy)
                    elif role == "arp":
                        if energy > 0.42:
                            _place_arp(target, rev_send, del_send, inst, chord, arr, track, bar_offset, bar_sec, energy, trng, humanize, pan)
                    elif role == "bass":
                        _place_bass(target, rev_send, del_send, inst, chord, arr, track, bar_offset, bar_sec, energy, trng, humanize, pan, chord_seq=arr.chords, bar=b)
                    elif role == "lead":
                        if section.name not in ("intro", "outro"):
                            _place_melody(buses["lead"], rev_send, del_send, inst, chord, arr, track, bar_offset, bar_sec, energy, trng, humanize, pan, phrases=arr.phrases, bar_in_phrase=b % 2, register=arr.lead_register, section_name=section.name, gate=0.55 + 0.45 * energy)
                    elif role == "counter":
                        if energy > 0.55 and section.name not in ("intro", "outro"):
                            _place_melody(buses["counter"], rev_send, del_send, inst, chord, arr, track, bar_offset, bar_sec, energy, trng, humanize, pan, phrases=arr.counter_phrases, bar_in_phrase=(b + 1) % 2, register=arr.lead_register - 5, section_name=section.name, gate=0.8, sparse=True)
                    elif role == "texture":
                        _place_texture(target, rev_send, del_send, inst, chord, arr, track, bar_offset, bar_sec, energy, pan, gate=0.8 + 0.2 * energy)
                    else:
                        _place_arp(target, rev_send, del_send, inst, chord, arr, track, bar_offset, bar_sec, max(energy, 0.6), trng, humanize, pan)

                if not in_intro:
                    _place_drums(buses["drums"], rev_send, del_send, arr, bar_offset, bar_sec, 0.35 if in_outro else energy, brng, humanize, kick_times, fill=section_end)
                    if not in_outro:
                        _place_perc(buses["drums"], rev_send, del_send, arr, bar_offset, bar_sec, energy, brng)

                if section_end and section.name != "intro" and (arr.pump or mood in ("epic_trailer", "dark_tension", "warm_inspirational")):
                    r = _riser(bar_n, brng) * (0.4 if arr.pump else 0.25)
                    _add(buses["fx"], dsp.stereo(r), bar_offset, 1.0, rev=rev_send, rev_amt=0.3)
                if section.start_bar == b and section.name != "intro" and b > 0:
                    hit = D.hit("ride" if arr.drum_style in ("soft_kit", "jazz_brushes") else "crash", 0.75, seed + b)
                    _add(buses["drums"], hit, bar_offset, _lin(-6.0), rev=rev_send, rev_amt=0.25)
                if arr.pump and section.start_bar == b and b > 0 and section.name in ("b", "b2"):  # sub drop into the drop
                    drop = D.hit("kick_808", 1.0, seed + 3 * b, tune_semitones=-5)
                    _add(buses["drums"], drop, bar_offset, _lin(-2.0))

            out = _mix_buses(buses, arr, kick_times, fx)
            out = fx.process(out, rev_send, del_send)
            out[:tail_n] += carry
            n_out = min(block_n, n_samples - written)  # the rendered tail belongs to the next block
            if n_out <= 0:
                break
            chunk = out[:n_out]
            peak = max(peak, float(np.max(np.abs(chunk))))
            w.write(chunk.astype(np.float32))
            envelope.extend(_frame_rms(chunk, manifest.fps))
            carry = out[n_out : n_out + tail_n].copy() if n_out + tail_n <= out.shape[0] else np.pad(out[n_out:], ((0, tail_n - (out.shape[0] - n_out)), (0, 0)))
            written += n_out
            if progress:
                progress(written / n_samples)
        if written < n_samples:
            w.write(np.zeros((n_samples - written, 2), dtype=np.float32))
    _finish_level_and_fades(out_path, n_samples, bgm.volumeDb, bgm.fadeInSeconds, bgm.fadeOutSeconds, retro=arr.retro, mood=mood, pump=arr.pump)
    used = sorted({t.instrument for t in arr.tracks} | {t.instrument for t in arr.drums})
    return {
        "enabled": True, "source": "procedural", "engine": "arrangement-v3", "mood": mood, "bpm": arr.bpm, "key": bgm.key, "mode": arr.mode,
        "bars": n_bars, "sections": [{"name": s.name, "bars": s.bars, "energy": round(s.energy, 2)} for s in arr.sections],
        "tracks": [{"role": t.role, "instrument": t.instrument, "gainDb": t.gain_db, "pan": round(t.pan, 2), "reverb": t.reverb} for t in arr.tracks],
        "drums": [{"voice": t.instrument, "gainDb": t.gain_db} for t in arr.drums], "drumStyle": arr.drum_style, "bassStyle": arr.bass_style,
        "instruments": used, "instrumentCount": len(used), "peakBeforeLevel": round(peak, 3), "samples": n_samples,
        "beats": [round(i * bar_sec / 4, 4) for i in range(min(n_bars * 4, 20000))], "envelopeFrames": len(envelope),
        "envelope": [round(float(v), 4) for v in envelope],
    }


# "retro" used to low-pass whole moods at 4.6 kHz (which threw away every cymbal and all the air).
# Only the lofi genre keeps a deliberate tape-roll-off; the other retro moods keep their top end.
_RETRO_LP_HZ = {"lofi_study": 7200.0, "phonk": 13000.0}
_OTT_MOODS = ("electronic_pulse", "dance_pop", "future_bass", "tech_house", "drum_n_bass", "synthwave_retro", "sports_energy", "drill", "reggaeton", "trap")


def _finish_level_and_fades(path, n_samples: int, volume_db: float, fade_in: float, fade_out: float, *, retro: bool = False, mood: str = "", pump: bool = False) -> None:
    """Master bus in 10 s blocks (bounded memory): sub clean-up, bass made mono (phone-safe), stereo image,
    optional tape colour (driven saturation, wow, a trace of hiss) for retro moods, multiband 'OTT' density
    for club moods, glue compression, limiter, fades and the configured volume. Final pass rescales to the
    true peak."""
    peak = 0.0
    for blk in sf.blocks(str(path), blocksize=SR * 10, dtype="float64", always_2d=True):
        peak = max(peak, float(np.max(np.abs(blk))))
    gain = _lin(volume_db) * _lin(-1.0) / (peak if peak > 1e-6 else 1.0)
    fi = min(n_samples // 2, int(fade_in * SR))
    fo = min(n_samples // 2, int(fade_out * SR))
    sos_hp = butter(2, 28 / (SR * 0.5), btype="high", output="sos")
    zi_hp = np.repeat(sosfilt_zi(sos_hp)[:, :, None], 2, axis=2)
    lp_hz = _RETRO_LP_HZ.get(mood) if retro else None
    sos_lp = butter(2, lp_hz / (SR * 0.5), btype="low", output="sos") if lp_hz else None
    zi_lp = np.repeat(sosfilt_zi(sos_lp)[:, :, None], 2, axis=2) if sos_lp is not None else None
    tmp = path.with_suffix(".proc.wav")
    final = path.with_suffix(".lvl.wav")
    vinyl = np.random.default_rng(11)
    ott = mood in _OTT_MOODS
    tape = retro

    def shaped(blk: np.ndarray, pos: int) -> np.ndarray:
        idx = np.arange(pos, pos + len(blk))
        envp = np.ones(len(blk))
        if fi > 0:
            envp *= np.sin(np.clip(idx / fi, 0, 1) * np.pi / 2) ** 2
        if fo > 0:
            envp *= np.cos(np.clip((idx - (n_samples - fo)) / fo, 0, 1) * np.pi / 2) ** 2
        return blk * envp[:, None]

    pos = 0
    peak2 = 0.0
    with sf.SoundFile(str(tmp), "w", samplerate=SR, channels=2, subtype="FLOAT") as out:
        for blk in sf.blocks(str(path), blocksize=SR * 10, dtype="float64", always_2d=True):
            blk, zi_hp = sosfilt(sos_hp, blk, axis=0, zi=zi_hp)
            blk = blk.astype(np.float32)
            blk = dsp.bass_mono(blk, 110.0)
            blk = dsp.stereo_width(blk, 1.2, 1.0, 160.0)
            if tape:
                blk = ch2(blk, lambda c: dsp.wow_flutter(dsp.tape_sat(c, 1.25, 0.3, 1.0)))
                blk = blk + vinyl.standard_normal(blk.shape).astype(np.float32) * (0.004 if lp_hz else 0.0015)  # a trace of hiss
            if ott:
                blk = dsp.multiband_compress(blk, 180.0, 2400.0, threshold_db=-18.0, ratio=2.0, upward=0.3)
            else:
                blk = blk + 0.18 * dsp.exciter(blk, 0.35)  # air and presence without level change
                blk = ch2(blk, lambda c: dsp.shelf(c, 6000.0, 1.5, True))
            if pump:  # a little more weight and bite for club moods
                blk = ch2(blk, lambda c: dsp.shelf(dsp.shelf(c, 110.0, 1.5, False), 3000.0, 0.8, True))
            blk = dsp.compressor(blk.astype(np.float32), threshold_db=-16.0, ratio=2.2, attack_ms=12.0, release_ms=160.0, knee_db=8.0)
            if sos_lp is not None:
                blk, zi_lp = sosfilt(sos_lp, blk.astype(np.float64), axis=0, zi=zi_lp)
                blk = blk.astype(np.float32)
            blk = shaped(blk, pos)
            blk = dsp.limiter((blk * gain).astype(np.float32), -3.0)
            peak2 = max(peak2, float(np.max(np.abs(blk))))
            out.write(blk.astype(np.float32))
            pos += len(blk)
    # the configured BGM volume is the final true-peak target (volumeDb − 1 dBFS)
    fix = _lin(volume_db) * _lin(-1.0) / peak2 if peak2 > 1e-6 else 1.0
    with sf.SoundFile(str(final), "w", samplerate=SR, channels=2, subtype="FLOAT") as out:
        for blk in sf.blocks(str(tmp), blocksize=SR * 10, dtype="float32", always_2d=True):
            out.write((blk * fix).astype(np.float32))
    tmp.unlink(missing_ok=True)
    final.replace(path)


def ch2(x: np.ndarray, fn) -> np.ndarray:
    """Apply a mono processor to both channels of a stereo block."""
    return np.stack([fn(x[:, 0]), fn(x[:, 1])], axis=1).astype(np.float32)
