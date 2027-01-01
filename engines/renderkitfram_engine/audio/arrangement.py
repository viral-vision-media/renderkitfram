"""Arrangement engine — the musical brain behind every BGM. For a given mood, duration, key and seed it
derives the mode and chord progression, the song form (sections with energy arcs), the instrument line-up per
role, motifs for lead and counter-melody, bass / arpeggio patterns and drum grooves. Nothing is a fixed loop:
every decision is generated from the seed and can be overridden through the manifest (`audio.bgm`).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

NOTE_PC = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}

SCALES: dict[str, list[int]] = {
    "major": [0, 2, 4, 5, 7, 9, 11], "minor": [0, 2, 3, 5, 7, 8, 10], "dorian": [0, 2, 3, 5, 7, 9, 10],
    "phrygian": [0, 1, 3, 5, 7, 8, 10], "lydian": [0, 2, 4, 6, 7, 9, 11], "mixolydian": [0, 2, 4, 5, 7, 9, 10],
    "harmonic_minor": [0, 2, 3, 5, 7, 8, 11], "pent_major": [0, 2, 4, 7, 9], "pent_minor": [0, 3, 5, 7, 10],
}
ROLES = ("pad", "keys", "arp", "bass", "lead", "counter", "drums", "perc", "texture")

# mood → mode, progression candidates (scale degrees), instrument line-up per role, drum style, feel
MOODS: dict[str, dict] = {
    "cinematic_ambient": {
        "modes": ["dorian", "minor"], "progressions": [[0, 5, 3, 4], [0, 3, 5, 4], [0, 6, 3, 4], [0, 5, 2, 4]],
        "instruments": {"pad": ["string_ensemble", "choir_aah"], "keys": ["grand_piano"], "arp": ["harp", "celesta"], "bass": ["cello", "synth_bass"], "lead": ["solo_violin", "celesta", "flute"], "counter": ["harp", "glass_harp"], "texture": ["air_texture", "shimmer"]},
        "drums": "cinematic", "perc": ["timpani", "taiko", "shaker"], "density": 0.45, "swing": 0.0, "humanize_ms": 14, "sevenths": True, "bpm_range": (70, 92), "reverb_s": 3.4, "mix": {"pad": -9, "keys": -12, "arp": -15, "bass": -9, "lead": -10, "counter": -16, "drums": -14, "perc": -14, "texture": -20},
    },
    "warm_inspirational": {
        "modes": ["major", "lydian"], "progressions": [[0, 4, 5, 3], [0, 3, 4, 3], [0, 5, 3, 4], [5, 3, 0, 4]],
        "instruments": {"pad": ["string_ensemble", "soft_pad"], "keys": ["grand_piano"], "arp": ["harp", "guitar_acoustic"], "bass": ["bass_acoustic", "bass_electric"], "lead": ["solo_violin", "flute", "french_horn"], "counter": ["harp", "celesta"], "texture": ["shimmer"]},
        "drums": "soft_kit", "perc": ["shaker", "tambourine"], "density": 0.6, "swing": 0.0, "humanize_ms": 12, "sevenths": False, "bpm_range": (88, 108), "reverb_s": 2.6, "mix": {"pad": -11, "keys": -8, "arp": -14, "bass": -9, "lead": -8, "counter": -15, "drums": -12, "perc": -16, "texture": -22},
    },
    "corporate_clean": {
        "modes": ["major", "mixolydian"], "progressions": [[0, 3, 0, 4], [0, 5, 3, 4], [3, 4, 0, 0], [0, 4, 5, 3]],
        "instruments": {"pad": ["soft_pad", "analog_pad"], "keys": ["electric_piano", "warm_sine_keys"], "arp": ["pluck", "marimba", "harp"], "bass": ["bass_electric"], "lead": ["flute", "marimba", "electric_piano"], "counter": ["celesta", "pluck"], "texture": ["shimmer"]},
        "drums": "four_on_floor_soft", "perc": ["shaker", "hat_closed"], "density": 0.62, "swing": 0.0, "humanize_ms": 9, "sevenths": True, "bpm_range": (100, 118), "reverb_s": 1.9, "mix": {"pad": -12, "keys": -8, "arp": -13, "bass": -9, "lead": -9, "counter": -15, "drums": -11, "perc": -15, "texture": -24},
    },
    "electronic_pulse": {
        "modes": ["minor", "phrygian", "dorian"], "progressions": [[0, 5, 6, 5], [0, 0, 5, 6], [0, 3, 6, 5], [0, 6, 5, 3]],
        "instruments": {"pad": ["analog_pad", "strings_synth"], "keys": ["synth_keys", "warm_sine_keys"], "arp": ["arp_synth", "pluck"], "bass": ["synth_bass", "bass_electric"], "lead": ["saw_lead", "square_lead", "electric_piano"], "counter": ["pluck", "arp_synth"], "texture": ["shimmer", "air_texture"]},
        "drums": "four_on_floor", "perc": ["clap", "hat_open", "rimshot"], "density": 0.8, "swing": 0.0, "humanize_ms": 4, "sevenths": False, "bpm_range": (118, 132), "reverb_s": 1.4, "pump": True, "mix": {"pad": -10, "keys": -13, "arp": -10, "bass": -7, "lead": -8, "counter": -14, "drums": -7, "perc": -11, "texture": -22},
    },
    "dark_tension": {
        "modes": ["phrygian", "harmonic_minor"], "progressions": [[0, 1, 0, 6], [0, 1, 4, 0], [0, 5, 1, 0], [0, 1, 0, 5]],
        "instruments": {"pad": ["analog_pad", "string_ensemble"], "keys": ["grand_piano"], "arp": ["pluck", "pizzicato"], "bass": ["cello", "synth_bass", "bass_acoustic"], "lead": [], "counter": ["solo_violin", "cello"], "texture": ["drone", "air_texture"]},
        "drums": "cinematic", "perc": ["taiko", "timpani", "stomp"], "density": 0.4, "swing": 0.0, "humanize_ms": 8, "sevenths": True, "bpm_range": (66, 90), "reverb_s": 3.6, "mix": {"pad": -8, "keys": -14, "arp": -15, "bass": -8, "lead": -20, "counter": -12, "drums": -10, "perc": -10, "texture": -15},
    },
    "playful_tech": {
        "modes": ["major", "lydian", "mixolydian"], "progressions": [[0, 4, 1, 4], [0, 1, 4, 0], [0, 3, 1, 4], [0, 4, 0, 1]],
        "instruments": {"pad": ["soft_pad"], "keys": ["marimba", "celesta", "electric_piano"], "arp": ["arp_synth", "pluck", "harp"], "bass": ["bass_electric", "synth_bass"], "lead": ["flute", "marimba", "square_lead"], "counter": ["celesta", "pluck"], "texture": ["shimmer"]},
        "drums": "boom_bap_light", "perc": ["woodblock", "shaker", "snap"], "density": 0.78, "swing": 0.12, "humanize_ms": 8, "sevenths": False, "bpm_range": (100, 122), "reverb_s": 1.5, "mix": {"pad": -14, "keys": -8, "arp": -10, "bass": -9, "lead": -8, "counter": -13, "drums": -9, "perc": -13, "texture": -24},
    },
    "lofi_study": {
        "modes": ["dorian", "major", "minor"], "progressions": [[1, 4, 0, 5], [0, 3, 1, 4], [3, 0, 1, 4], [0, 5, 1, 4]],
        "instruments": {"pad": ["soft_pad", "warm_sine_keys"], "keys": ["electric_piano"], "arp": ["harp", "pluck"], "bass": ["bass_acoustic"], "lead": ["vibraphone", "flute", "glass_harp"], "counter": ["electric_piano", "harp"], "texture": ["air_texture"]},
        "drums": "boom_bap", "perc": ["snap", "rimshot", "shaker"], "density": 0.55, "swing": 0.3, "humanize_ms": 16, "sevenths": True, "bpm_range": (68, 86), "reverb_s": 1.1, "retro": True, "mix": {"pad": -13, "keys": -7, "arp": -13, "bass": -8, "lead": -9, "counter": -13, "drums": -8, "perc": -14, "texture": -18},
    },
    "epic_trailer": {
        "modes": ["minor", "harmonic_minor", "phrygian"], "progressions": [[0, 5, 6, 5], [0, 1, 0, 5], [0, 6, 5, 4], [0, 5, 3, 6]],
        "instruments": {"pad": ["string_ensemble", "choir_aah"], "keys": ["grand_piano"], "arp": ["harp", "pizzicato"], "bass": ["synth_bass", "cello"], "lead": ["brass_section", "french_horn", "solo_violin"], "counter": ["brass_section", "trumpet"], "texture": ["drone", "shimmer"]},
        "drums": "epic", "perc": ["taiko", "timpani", "crash"], "density": 0.7, "swing": 0.0, "humanize_ms": 5, "sevenths": False, "bpm_range": (96, 124), "reverb_s": 3.0, "mix": {"pad": -8, "keys": -12, "arp": -10, "bass": -7, "lead": -7, "counter": -11, "drums": -7, "perc": -9, "texture": -18},
    },
    # ---- v3.2 moods
    "synthwave_retro": {
        "modes": ["minor", "dorian"], "progressions": [[0, 5, 6, 5], [0, 3, 5, 6], [0, 6, 5, 4], [0, 5, 3, 4]],
        "instruments": {"pad": ["analog_pad", "strings_synth"], "keys": ["synth_keys", "warm_sine_keys"], "arp": ["arp_synth", "pluck"], "bass": ["synth_bass"], "lead": ["saw_lead", "square_lead"], "counter": ["music_box", "bell"], "texture": ["shimmer", "air_texture"]},
        "drums": "retro_eight", "perc": ["shaker", "cowbell"], "density": 0.72, "swing": 0.0, "humanize_ms": 6, "sevenths": False, "bpm_range": (92, 112), "reverb_s": 2.2, "retro": True, "pump": True,
        "mix": {"pad": -9, "keys": -12, "arp": -10, "bass": -7, "lead": -8, "counter": -15, "drums": -9, "perc": -16, "texture": -22},
    },
    "funky_groove": {
        "modes": ["dorian", "mixolydian"], "progressions": [[0, 0, 3, 4], [0, 3, 0, 5], [0, 0, 5, 3], [3, 0, 0, 4]],
        "instruments": {"pad": ["soft_pad"], "keys": ["electric_piano", "harpsichord"], "arp": ["guitar_electric", "pluck"], "bass": ["bass_electric"], "lead": ["brass_section", "trumpet", "vibraphone"], "counter": ["marimba", "electric_piano"], "texture": ["shimmer"]},
        "drums": "funk", "perc": ["conga_hi", "bongo_hi", "cabasa"], "density": 0.8, "swing": 0.1, "humanize_ms": 10, "sevenths": True, "bpm_range": (100, 118), "reverb_s": 1.3,
        "mix": {"pad": -15, "keys": -8, "arp": -12, "bass": -7, "lead": -9, "counter": -13, "drums": -8, "perc": -13, "texture": -24},
    },
    "acoustic_folk": {
        "modes": ["major", "dorian", "mixolydian"], "progressions": [[0, 4, 5, 3], [0, 5, 3, 4], [0, 3, 4, 5], [5, 3, 0, 4]],
        "instruments": {"pad": ["soft_pad"], "keys": ["harpsichord", "grand_piano"], "arp": ["guitar_acoustic", "harp"], "bass": ["bass_acoustic"], "lead": ["flute", "solo_violin", "pan_flute"], "counter": ["guitar_acoustic", "harp"], "texture": ["air_texture"]},
        "drums": "folk_kit", "perc": ["shaker", "tambourine", "stomp"], "density": 0.55, "swing": 0.06, "humanize_ms": 16, "sevenths": False, "bpm_range": (90, 114), "reverb_s": 1.8,
        "mix": {"pad": -15, "keys": -12, "arp": -8, "bass": -8, "lead": -8, "counter": -13, "drums": -11, "perc": -13, "texture": -20},
    },
    "jazz_cafe": {
        "modes": ["dorian", "major", "mixolydian"], "progressions": [[1, 4, 0, 5], [0, 3, 1, 4], [3, 0, 1, 4], [0, 5, 1, 4]],
        "instruments": {"pad": ["soft_pad"], "keys": ["electric_piano", "grand_piano"], "arp": ["vibraphone", "harp"], "bass": ["bass_acoustic"], "lead": ["clarinet", "flute", "vibraphone"], "counter": ["electric_piano", "harp"], "texture": ["air_texture"]},
        "drums": "jazz_brushes", "perc": ["snap", "rimshot", "shaker"], "density": 0.5, "swing": 0.55, "humanize_ms": 20, "sevenths": True, "bpm_range": (98, 134), "reverb_s": 1.6,
        "mix": {"pad": -16, "keys": -7, "arp": -13, "bass": -7, "lead": -8, "counter": -14, "drums": -10, "perc": -16, "texture": -22},
    },
    "afro_latin": {
        "modes": ["mixolydian", "dorian", "major"], "progressions": [[0, 3, 4, 3], [0, 0, 5, 4], [0, 3, 0, 4], [0, 5, 3, 3]],
        "instruments": {"pad": ["soft_pad", "organ"], "keys": ["marimba"], "arp": ["steel_drum", "guitar_acoustic", "pluck"], "bass": ["bass_electric"], "lead": ["trumpet", "steel_drum", "flute"], "counter": ["marimba", "xylophone"], "texture": ["shimmer"]},
        "drums": "afro", "perc": ["conga_hi", "conga_mid", "bongo_hi", "djembe", "cabasa", "guiro"], "density": 0.85, "swing": 0.08, "humanize_ms": 9, "sevenths": False, "bpm_range": (100, 120), "reverb_s": 1.5,
        "mix": {"pad": -15, "keys": -9, "arp": -9, "bass": -8, "lead": -8, "counter": -13, "drums": -9, "perc": -12, "texture": -24},
    },
    "tropical_house": {
        "modes": ["major", "lydian"], "progressions": [[0, 5, 3, 4], [0, 3, 5, 4], [0, 4, 5, 3], [0, 5, 1, 4]],
        "instruments": {"pad": ["soft_pad", "strings_synth"], "keys": ["marimba", "synth_keys"], "arp": ["steel_drum", "pluck"], "bass": ["synth_bass"], "lead": ["steel_drum", "flute", "square_lead"], "counter": ["marimba", "pluck"], "texture": ["shimmer", "air_texture"]},
        "drums": "tropical", "perc": ["shaker", "snap"], "density": 0.68, "swing": 0.0, "humanize_ms": 7, "sevenths": True, "bpm_range": (108, 124), "reverb_s": 1.7, "pump": True,
        "mix": {"pad": -10, "keys": -11, "arp": -9, "bass": -7, "lead": -9, "counter": -14, "drums": -8, "perc": -15, "texture": -22},
    },
    "cinematic_noir": {
        "modes": ["harmonic_minor", "phrygian", "minor"], "progressions": [[0, 1, 0, 4], [0, 5, 1, 0], [0, 1, 4, 0], [0, 0, 1, 5]],
        "instruments": {"pad": ["string_ensemble", "drone"], "keys": ["grand_piano"], "arp": ["pizzicato", "harp"], "bass": ["cello", "bass_acoustic"], "lead": ["solo_violin", "clarinet", "french_horn"], "counter": ["solo_violin", "cello"], "texture": ["air_texture"]},
        "drums": "noir", "perc": ["rimshot", "snap"], "density": 0.4, "swing": 0.3, "humanize_ms": 18, "sevenths": True, "bpm_range": (68, 90), "reverb_s": 3.8,
        "mix": {"pad": -9, "keys": -10, "arp": -15, "bass": -8, "lead": -9, "counter": -13, "drums": -14, "perc": -17, "texture": -18},
    },
    "heroic_orchestral": {
        "modes": ["major", "lydian", "mixolydian"], "progressions": [[0, 4, 5, 3], [0, 5, 3, 4], [5, 3, 0, 4], [0, 3, 4, 0]],
        "instruments": {"pad": ["string_ensemble", "choir_aah"], "keys": ["grand_piano"], "arp": ["harp", "pizzicato"], "bass": ["cello", "synth_bass"], "lead": ["brass_section", "french_horn", "trumpet"], "counter": ["solo_violin", "french_horn"], "texture": ["shimmer", "drone"]},
        "drums": "epic", "perc": ["timpani", "taiko", "crash", "tambourine"], "density": 0.72, "swing": 0.0, "humanize_ms": 6, "sevenths": False, "bpm_range": (104, 126), "reverb_s": 2.8,
        "mix": {"pad": -8, "keys": -12, "arp": -11, "bass": -7, "lead": -7, "counter": -11, "drums": -8, "perc": -10, "texture": -19},
    },
    "future_bass": {
        "modes": ["major", "lydian", "minor"], "progressions": [[0, 4, 5, 3], [0, 3, 0, 4], [0, 5, 3, 4], [0, 4, 1, 4]],
        "instruments": {"pad": ["strings_synth", "analog_pad", "choir_aah"], "keys": ["synth_keys", "electric_piano"], "arp": ["bell", "arp_synth", "pluck"], "bass": ["synth_bass"], "lead": ["saw_lead", "square_lead", "bell"], "counter": ["glass_harp", "music_box"], "texture": ["shimmer", "air_texture"]},
        "drums": "future_bass", "perc": ["snap", "clap"], "density": 0.75, "swing": 0.0, "humanize_ms": 5, "sevenths": True, "bpm_range": (136, 152), "reverb_s": 2.0, "pump": True,
        "mix": {"pad": -8, "keys": -12, "arp": -10, "bass": -6, "lead": -7, "counter": -14, "drums": -7, "perc": -13, "texture": -21},
    },
    "ambient_drone": {
        "modes": ["lydian", "major", "dorian"], "progressions": [[0, 4, 1, 4], [0, 3, 4, 3], [0, 5, 1, 4], [0, 4, 0, 3]],
        "instruments": {"pad": ["drone", "analog_pad", "choir_aah"], "keys": ["music_box", "warm_sine_keys"], "arp": ["glass_harp", "celesta"], "bass": ["warm_sine_keys"], "lead": ["glass_harp", "choir_aah"], "counter": ["harp"], "texture": ["air_texture", "shimmer"]},
        "drums": "none", "perc": ["shaker"], "density": 0.3, "swing": 0.0, "humanize_ms": 20, "sevenths": True, "bpm_range": (60, 78), "reverb_s": 4.5,
        "mix": {"pad": -7, "keys": -14, "arp": -13, "bass": -11, "lead": -12, "counter": -16, "drums": -30, "perc": -22, "texture": -16},
    },
    "dance_pop": {
        "modes": ["major", "mixolydian", "minor"], "progressions": [[0, 4, 5, 3], [0, 3, 0, 4], [0, 5, 3, 4], [0, 4, 0, 3]],
        "instruments": {"pad": ["soft_pad", "strings_synth"], "keys": ["synth_keys", "electric_piano"], "arp": ["pluck", "marimba", "arp_synth"], "bass": ["synth_bass", "bass_electric"], "lead": ["saw_lead", "square_lead", "electric_piano"], "counter": ["pluck", "bell"], "texture": ["shimmer"]},
        "drums": "dance_pop", "perc": ["clap", "snap", "shaker"], "density": 0.8, "swing": 0.0, "humanize_ms": 4, "sevenths": False, "bpm_range": (118, 128), "reverb_s": 1.4, "pump": True,
        "mix": {"pad": -11, "keys": -11, "arp": -10, "bass": -7, "lead": -7, "counter": -14, "drums": -7, "perc": -12, "texture": -22},
    },
    "sports_energy": {
        "modes": ["minor", "mixolydian", "phrygian"], "progressions": [[0, 0, 5, 6], [0, 5, 6, 5], [0, 3, 0, 5], [0, 6, 5, 3]],
        "instruments": {"pad": ["string_ensemble", "strings_synth"], "keys": ["synth_keys", "grand_piano"], "arp": ["arp_synth", "pluck"], "bass": ["synth_bass", "bass_electric"], "lead": ["brass_section", "saw_lead", "trumpet"], "counter": ["trumpet", "pluck"], "texture": ["drone", "shimmer"]},
        "drums": "stadium", "perc": ["taiko", "stomp", "crash", "clap"], "density": 0.85, "swing": 0.0, "humanize_ms": 4, "sevenths": False, "bpm_range": (120, 142), "reverb_s": 1.8,
        "mix": {"pad": -9, "keys": -12, "arp": -9, "bass": -7, "lead": -7, "counter": -12, "drums": -6, "perc": -10, "texture": -20},
    },
}


@dataclass
class Section:
    name: str
    start_bar: int
    bars: int
    energy: float


@dataclass
class Chord:
    degree: int  # scale degree index (0-based) of the chord root
    tones: list[int]  # midi offsets from the tonic (incl. extensions)
    quality: str

    @property
    def root(self) -> int:
        return self.tones[0]


@dataclass
class TrackSpec:
    role: str
    instrument: str
    gain_db: float
    pan: float
    reverb: float
    delay: float = 0.0
    hp_hz: float = 0.0
    lp_hz: float = 0.0
    octaves: int = 0  # octave shift applied to all notes


@dataclass
class Arrangement:
    mood: str
    bpm: int
    tonic: int  # midi of the tonic in the middle register (C3=48 region)
    mode: str
    scale: list[int]
    chords: list[Chord]  # one per chord-slot (repeats through the song)
    progression_degrees: list[int | list[int]]  # scale-degree roots and/or explicit semitone stacks
    sections: list[Section]
    tracks: list[TrackSpec]
    drums: list[TrackSpec]  # drum voices
    drum_style: str
    total_bars: int
    seed: int
    density: float
    swing: float
    humanize_ms: float
    sevenths: bool
    pump: bool
    reverb_s: float
    retro: bool
    lead_register: int = 72  # center midi for melodies
    phrases: list[list[tuple[int, int, int, float]]] = field(default_factory=list)  # (16th step, scale degree, length in 16ths, velocity)
    counter_phrases: list[list[tuple[int, int, int, float]]] = field(default_factory=list)
    arp_pattern: list[int] = field(default_factory=list)
    bass_style: str = "root"
    arp_rate: int = 8  # notes per bar (8 or 16)
    intro_bars: int = 0
    motif_every: int = 0  # authored motif cadence in bars (0 = every lead bar)
    outro_bars: int = 0
    bar_energy: list[float] = field(default_factory=list)


def parse_key(key: str) -> tuple[int, bool]:
    """'Emin', 'C#maj', 'F', 'Gm' → (tonic pitch class, is_minor)."""
    k = (key or "Emin").strip()
    minor = k.lower().endswith("min") or k.lower().endswith("m")
    name = k[:-3] if k.lower().endswith("min") else (k[:-1] if k.lower().endswith("maj") else (k[:-1] if k.lower().endswith("m") and len(k) > 1 else k))
    pc = NOTE_PC.get(name[0].upper() + name[1:], 4)
    return pc, minor


def degree_to_semitone(scale: list[int], degree: int) -> int:
    octv, idx = divmod(int(degree), len(scale))
    return scale[idx] + 12 * octv


def build_chord(scale: list[int], degree: int, sevenths: bool, rng: np.random.Generator, *, add9: bool = False) -> Chord:
    tones = [degree_to_semitone(scale, degree + i) for i in (0, 2, 4)]
    quality = "maj" if ((tones[1] - tones[0]) % 12 == 4) else "min"
    if quality == "min" and (tones[2] - tones[1]) % 12 == 6:
        quality = "dim"
    if sevenths and rng.random() < 0.75:
        tones.append(degree_to_semitone(scale, degree + 6))
    elif add9 and rng.random() < 0.6:
        tones.append(degree_to_semitone(scale, degree + 8) + 12)
    return Chord(degree, tones, quality)


def _build_chord_spec(spec: int | list[int], scale: list[int], sevenths: bool, rng: np.random.Generator, *, add9: bool = False) -> Chord:
    """One chord of the progression. A number is a scale-degree root (voiced automatically as triad/seventh);
    a list is an explicit chord as a semitone stack relative to the tonic (0 = tonic), e.g. [0, 3, 7, 10] = minor seventh
    or [-4, 0, 3, 7] = the major chord a major third below the tonic. Explicit stacks are moved into the tonic octave so
    they sit in the same register as the automatically voiced chords."""
    if not isinstance(spec, (list, tuple)):
        return build_chord(scale, int(spec), sevenths, rng, add9=add9)
    tones = sorted({int(round(float(t))) for t in spec}) or [0, 3, 7]
    root = tones[0] % 12  # the root moves into the tonic octave; the stack keeps its shape ([-4, 0, 3, 7] → [8, 12, 15, 19])
    tones = [root + t - tones[0] for t in tones]
    quality = "explicit"
    if len(tones) >= 3:
        third, fifth = (tones[1] - tones[0]) % 12, (tones[2] - tones[0]) % 12
        quality = {(4, 7): "maj", (3, 7): "min", (3, 6): "dim", (4, 8): "aug", (2, 7): "sus2", (5, 7): "sus4"}.get((third, fifth), "explicit")
    return Chord(0, tones, quality)


def _sections(total_bars: int, rng: np.random.Generator) -> list[Section]:
    """Song form scaled to the length: short clips get one arc, long-form gets intro / A / B / A' / bridge / B' / outro."""
    if total_bars <= 2:
        return [Section("a", 0, total_bars, 0.7)]
    if total_bars <= 8:
        a = max(1, total_bars - 2)
        return [Section("a", 0, a, 0.7), Section("b", a, total_bars - a, 0.9)]
    plan = [("intro", 4, 0.35), ("a", 8, 0.55), ("b", 8, 0.8), ("a2", 8, 0.7), ("bridge", 4, 0.45), ("b2", 8, 1.0), ("outro", 4, 0.3)]
    if total_bars < 48:
        plan = [("a", 8, 0.55), ("b", 8, 0.85), ("a2", 8, 0.7), ("b2", 8, 1.0), ("outro", 4, 0.3)]
    if total_bars < 32:
        plan = [("intro", 2, 0.4), ("a", 8, 0.6), ("b", 8, 0.9), ("outro", 2, 0.35)]
    total = sum(p[1] for p in plan)
    scale = total_bars / total
    out: list[Section] = []
    cursor = 0
    for i, (name, bars, energy) in enumerate(plan):
        b = max(1, int(round(bars * scale))) if i < len(plan) - 1 else total_bars - cursor
        if total_bars - cursor <= 0:
            break
        b = min(b, total_bars - cursor)
        out.append(Section(name, cursor, b, energy))
        cursor += b
        if cursor >= total_bars:
            break
    out[-1].bars += total_bars - cursor
    return out


def _motif_phrase(motif) -> list[tuple[int, int, int, float]] | None:
    """An authored melody → one 2-bar phrase on the 16th-note grid. Items: {at|step, degree|deg, len, vel}
    or [at, degree, len, vel]. Degrees are scale indices around 7 (the 5th above the tonic octave)."""
    if not motif or not isinstance(motif, list):
        return None
    out: list[tuple[int, int, int, float]] = []
    for i, item in enumerate(motif[:48]):
        if isinstance(item, dict):
            at = item.get("at", item.get("step", i * 4)); deg = item.get("degree", item.get("deg", 7)); ln = item.get("len", item.get("length", 2)); vel = item.get("vel", 1.0)
        elif isinstance(item, (list, tuple)) and len(item) >= 2:
            at, deg = item[0], item[1]; ln = item[2] if len(item) > 2 else 2; vel = item[3] if len(item) > 3 else 1.0
        else:
            continue
        try:
            out.append((int(np.clip(float(at), 0, 31)), int(np.clip(float(deg), 0, 15)), int(np.clip(float(ln), 1, 16)), float(np.clip(float(vel), 0.2, 1.0))))
        except (TypeError, ValueError):
            continue
    return out or None


def _phrases(scale: list[int], rng: np.random.Generator, density: float, n: int, *, center_degree: int = 7, wide: bool = False) -> list[list[tuple[int, int, int, float]]]:
    """Melodic 2-bar phrases in 16th-note grid: (step, scale degree, length, velocity) — contour + rhythm cells."""
    out = []
    cells = [(0, 3, 6, 8, 10, 12, 14), (0, 2, 4, 6, 8, 10, 12, 14), (0, 4, 8, 10, 12), (0, 3, 6, 10, 14, 16, 20), (0, 6, 8, 12, 16, 18, 22, 26)]
    for _ in range(n):
        shape = rng.choice(["arch", "descend", "ascend", "wave", "valley"])
        steps = [s for s in cells[int(rng.integers(0, len(cells)))] if rng.random() < 0.35 + 0.65 * density]
        if len(steps) < 3:
            steps = [0, 4, 8, 12]
        phrase = []
        deg = center_degree + int(rng.integers(-2, 3))
        for i, s in enumerate(steps):
            nxt = steps[i + 1] if i + 1 < len(steps) else 32
            length = max(1, min(nxt - s, 8 if rng.random() < 0.85 else 12))
            move = {"arch": (1 if i < len(steps) / 2 else -1) * int(rng.integers(1, 3)), "descend": -int(rng.integers(1, 3)), "ascend": int(rng.integers(1, 3)), "wave": int(rng.choice([-1, 1])) * int(rng.integers(1, 4)), "valley": (-1 if i < len(steps) / 2 else 1) * int(rng.integers(1, 3))}[shape]
            deg += move if i else 0
            lo, hi = center_degree - (4 if wide else 3), center_degree + (5 if wide else 3)
            deg = int(np.clip(deg, lo, hi))
            phrase.append((s, deg, length, float(np.clip(0.55 + 0.35 * rng.random() + (0.1 if s % 8 == 0 else 0), 0.4, 1.0))))
        if rng.random() < 0.5:
            steps = [s for s in steps]
        out.append(phrase)
    return out


def _arp_pattern(n_tones: int, rng: np.random.Generator) -> list[int]:
    kind = rng.choice(["up", "down", "updown", "out_in", "random"])
    idx = list(range(n_tones))
    if kind == "up":
        return idx
    if kind == "down":
        return idx[::-1]
    if kind == "updown":
        return idx + idx[-2:0:-1]
    if kind == "out_in":
        mid = len(idx) // 2
        out = []
        for i in range(mid + 1):
            out.append(idx[i])
            if len(idx) - 1 - i != i:
                out.append(idx[len(idx) - 1 - i])
        return out
    return [int(rng.integers(0, n_tones)) for _ in range(max(4, n_tones + 2))]


def plan_arrangement(mood: str, total_seconds: float, key: str, bpm: int, seed: int, *, scene_energy: list[float] | None = None, scene_bars: list[float] | None = None, override: dict | None = None) -> Arrangement:
    """Derive a complete arrangement. `scene_energy`/`scene_bars` map per-scene energy to bars (from the manifest)."""
    st = MOODS.get(mood, MOODS["cinematic_ambient"])
    rng = np.random.default_rng(seed & 0x7FFFFFFF)
    override = override or {}
    mode = override.get("mode") or str(rng.choice(st["modes"]))
    scale = SCALES[mode]
    pc, minor = parse_key(key)
    tonic = pc + 48  # C3 register
    if mode in ("minor", "dorian", "phrygian", "harmonic_minor", "pent_minor") and not minor and not override.get("mode"):
        pass  # key is given explicitly; mode colours it
    bpm = int(min(max(bpm, 50), 200))
    beat = 60.0 / bpm
    bar_sec = beat * 4
    total_bars = max(1, math.ceil(total_seconds / bar_sec))
    sections = _sections(total_bars, rng)
    progression = list(override.get("progression") or st["progressions"][int(rng.integers(0, len(st["progressions"])))])
    sevenths = bool(override.get("sevenths", st["sevenths"]))
    chords = [_build_chord_spec(d, scale, sevenths, rng, add9=(mood in ("warm_inspirational", "corporate_clean", "playful_tech"))) for d in progression]
    density = float(override.get("density", st["density"]))
    mix = st["mix"]

    # ---- instrument line-up (one instrument per role; several voices per track through the arrangement) ----
    inst = override.get("instruments") or {}
    def pick(role: str) -> str:
        if role in inst and inst[role]:
            return str(inst[role])
        opts = st["instruments"].get(role) or []
        return str(opts[int(rng.integers(0, len(opts)))]) if opts else ""
    tracks = []
    role_oct = {"pad": 0, "keys": 0, "arp": 12, "bass": -12, "lead": 0, "counter": 0, "texture": 0}
    role_rev = {"pad": 0.45, "keys": 0.25, "arp": 0.3, "bass": 0.03, "lead": 0.3, "counter": 0.35, "texture": 0.5}
    role_pan = {"pad": 0.0, "keys": -0.12, "arp": 0.25, "bass": 0.0, "lead": 0.08, "counter": -0.2, "texture": 0.0}
    for role in ("pad", "keys", "arp", "bass", "lead", "counter", "texture"):
        name = pick(role)
        if not name:
            continue
        if role in ("lead", "counter") and not st["instruments"].get(role) and role not in inst:
            continue
        tracks.append(TrackSpec(role, name, float(mix[role]), role_pan[role], role_rev[role], 0.2 if (role in ("arp", "lead") and mood in ("electronic_pulse", "playful_tech", "lofi_study")) else 0.0, octaves=role_oct[role]))
    drum_style = override.get("drumStyle") or st["drums"]
    drum_voices = DRUM_STYLES[drum_style]
    drums = []
    for voice, gain in drum_voices["gains"].items():
        drums.append(TrackSpec(f"drums:{voice}", voice, float(gain), 0.1 if "hat" in voice or "ride" in voice else 0.0, 0.06 if "kick" in voice or "bass" in voice else 0.1))
    for name in st["perc"]:
        drums.append(TrackSpec(f"perc:{name}", name, -16.0, float(rng.uniform(-0.35, 0.35)), 0.2))

    arr = Arrangement(
        mood=mood, bpm=bpm, tonic=tonic, mode=mode, scale=scale, chords=chords, progression_degrees=progression, sections=sections,
        tracks=tracks, drums=drums, drum_style=drum_style, total_bars=total_bars, seed=seed, density=density, swing=float(st["swing"]),
        humanize_ms=float(st["humanize_ms"]), sevenths=sevenths, pump=bool(st.get("pump")), reverb_s=float(st["reverb_s"]), retro=bool(st.get("retro")),
        lead_register=int(override.get("leadRegister", 72)),
    )
    arr.phrases = _phrases(scale, rng, density, 6, center_degree=7, wide=mood in ("epic_trailer", "warm_inspirational"))
    authored = _motif_phrase(override.get("motif"))
    if authored:  # the agent's melody is THE lead line; the generated counter-melody answers it
        arr.phrases = [authored]
    arr.counter_phrases = _phrases(scale, rng, density * 0.7, 4, center_degree=11)
    arr.arp_pattern = _arp_pattern(max(3, len(chords[0].tones)), rng)
    arr.bass_style = override.get("bassStyle") or str(rng.choice(BASS_STYLES[drum_style]))
    arr.arp_rate = 16 if density > 0.7 else 8
    names = [s.name for s in sections]
    arr.intro_bars = sections[0].bars if names and names[0] == "intro" else 0
    arr.outro_bars = sections[-1].bars if names and names[-1] == "outro" else 0

    # ---- per-bar energy: section arc × scene energy (the music follows the edit) ----
    bar_energy = np.ones(total_bars)
    for s in sections:
        bar_energy[s.start_bar : s.start_bar + s.bars] = s.energy
    if scene_energy and scene_bars:
        # scene_bars: start bar index per scene
        for i, e in enumerate(scene_energy):
            start = int(scene_bars[i])
            end = int(scene_bars[i + 1]) if i + 1 < len(scene_bars) else total_bars
            bar_energy[start:end] *= 0.55 + 0.45 * float(np.clip(e, 0, 1.5))
    arr.bar_energy = [float(x) for x in bar_energy]
    return arr


def section_at(arr: Arrangement, bar: int) -> Section:
    for s in reversed(arr.sections):
        if bar >= s.start_bar:
            return s
    return arr.sections[0]


# ---- groove vocabulary (16 steps per bar) -----------------------------------------------------
BASS_STYLES: dict[str, list[str]] = {
    "four_on_floor": ["octave_bounce", "root_eighths", "sustained"],
    "four_on_floor_soft": ["root_eighths", "sustained"],
    "boom_bap": ["root_syncopated", "walking", "root_pulse"],
    "boom_bap_light": ["root_syncopated", "root_eighths"],
    "soft_kit": ["root_pulse", "sustained", "walking"],
    "cinematic": ["sustained", "root_pulse"],
    "epic": ["root_eighths", "octave_bounce", "sustained"],
    "half_time": ["root_syncopated", "sustained"],
    "trap": ["root_syncopated", "octave_bounce"],
    "rock": ["root_eighths", "octave_bounce"],
    "jazz_brushes": ["walking"],
    "latin": ["root_syncopated", "root_eighths"],
    "retro_eight": ["octave_bounce", "root_eighths"], "funk": ["root_syncopated", "walking", "octave_bounce"], "folk_kit": ["root_pulse", "sustained"], "afro": ["root_syncopated", "root_eighths"],
    "tropical": ["root_pulse", "octave_bounce"], "noir": ["walking", "sustained"], "future_bass": ["root_syncopated", "octave_bounce"], "none": ["sustained"], "dance_pop": ["root_eighths", "octave_bounce"],
    "stadium": ["root_eighths", "octave_bounce", "sustained"],
}
DRUM_STYLES: dict[str, dict] = {
    "four_on_floor": {"gains": {"kick": -6, "hat_open": -14, "clap": -11, "hat_closed": -16, "snare": -30}, "pattern": "house"},
    "four_on_floor_soft": {"gains": {"kick": -8, "hat_closed": -14, "snare_soft": -15, "shaker": -16}, "pattern": "pop"},
    "boom_bap": {"gains": {"kick": -7, "snare": -8, "hat_closed": -12, "hat_open": -16}, "pattern": "boombap"},
    "boom_bap_light": {"gains": {"kick": -8, "snare_soft": -13, "hat_closed": -12, "woodblock": -17}, "pattern": "boombap"},
    "soft_kit": {"gains": {"kick_soft": -10, "snare_soft": -14, "hat_closed": -15, "shaker": -14, "ride": -18}, "pattern": "pop"},
    "cinematic": {"gains": {"kick_soft": -9, "taiko": -9, "timpani": -11, "hat_closed": -22}, "pattern": "cinematic"},
    "epic": {"gains": {"kick": -6, "taiko": -7, "snare": -10, "hat_closed": -14, "crash": -13, "timpani": -12}, "pattern": "epic"},
    "half_time": {"gains": {"kick": -6, "snare": -8, "hat_closed": -13, "hat_open": -16}, "pattern": "halftime"},
    "trap": {"gains": {"kick_808": -5, "snare": -8, "hat_closed": -12, "hat_open": -16, "hat_pedal": -18}, "pattern": "trap"},
    "rock": {"gains": {"kick": -6, "snare": -7, "hat_closed": -12, "ride": -16, "crash": -15}, "pattern": "rock"},
    "jazz_brushes": {"gains": {"ride": -9, "snare_soft": -12, "kick_soft": -14, "hat_pedal": -20}, "pattern": "jazz"},
    "latin": {"gains": {"conga_hi": -10, "conga_mid": -11, "bongo_hi": -12, "clap": -12, "kick_soft": -10, "shaker": -13, "guiro": -14}, "pattern": "latin"},
    "retro_eight": {"gains": {"kick": -7, "snare": -11, "hat_closed": -14, "hat_open": -17, "snare_soft": -20}, "pattern": "retro"},
    "funk": {"gains": {"kick": -7, "snare": -9, "hat_closed": -11, "hat_open": -16, "conga_hi": -16}, "pattern": "funk"},
    "folk_kit": {"gains": {"kick_soft": -9, "snare_soft": -13, "stomp": -11, "shaker": -14, "tambourine": -15}, "pattern": "folk"},
    "afro": {"gains": {"kick_soft": -8, "djembe": -9, "conga_hi": -11, "conga_mid": -11, "bongo_hi": -12, "shaker": -13, "cabasa": -15}, "pattern": "afro"},
    "tropical": {"gains": {"kick": -7, "clap": -11, "hat_open": -13, "hat_closed": -16, "shaker": -14}, "pattern": "tropical"},
    "noir": {"gains": {"ride": -9, "snare_soft": -12, "kick_soft": -13, "hat_pedal": -20}, "pattern": "noir"},
    "future_bass": {"gains": {"kick_808": -5, "snare": -8, "hat_closed": -13, "hat_open": -16, "clap": -12}, "pattern": "futurebass"},
    "none": {"gains": {"shaker": -22}, "pattern": "none"},
    "dance_pop": {"gains": {"kick": -6, "clap": -10, "hat_closed": -12, "hat_open": -16, "shaker": -14}, "pattern": "dancepop"},
    "stadium": {"gains": {"kick": -6, "snare": -8, "hat_closed": -12, "hat_open": -16, "clap": -10, "crash": -13}, "pattern": "stadium"},
}
DRUM_PATTERNS: dict[str, dict[str, list[int]]] = {
    # 16-step grid (0 = downbeat, 4 = beat 2, 8 = beat 3, 12 = beat 4)
    "house": {"kick": [0, 4, 8, 12], "clap": [4, 12], "hat_open": [2, 6, 10, 14], "hat_closed": [1, 3, 5, 7, 9, 11, 13, 15], "snare": []},
    "pop": {"kick_soft": [0, 8, 10], "kick": [0, 8, 10], "snare_soft": [4, 12], "snare": [4, 12], "hat_closed": [2, 6, 10, 14, 4, 12], "shaker": [0, 2, 4, 6, 8, 10, 12, 14], "ride": [0, 4, 8, 12], "hat_open": []},
    "boombap": {"kick": [0, 7, 10], "snare": [4, 12], "snare_soft": [4, 12], "hat_closed": [0, 2, 4, 6, 8, 10, 12, 14], "hat_open": [14], "woodblock": [3, 11]},
    "cinematic": {"kick_soft": [0, 8], "taiko": [0, 3, 8, 11], "timpani": [0, 8], "hat_closed": [4, 12], "kick": [0, 8], "snare": []},
    "epic": {"kick": [0, 4, 8, 12], "taiko": [0, 3, 6, 8, 11, 14], "snare": [4, 12], "hat_closed": [2, 6, 10, 14], "crash": [], "timpani": [0, 8]},
    "halftime": {"kick": [0, 10], "snare": [8], "hat_closed": [0, 2, 4, 5, 6, 8, 10, 12, 14], "hat_open": [7, 15]},
    "trap": {"kick_808": [0, 6, 10], "snare": [8], "hat_closed": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], "hat_open": [4, 12], "hat_pedal": [2, 10]},
    "rock": {"kick": [0, 8, 10], "snare": [4, 12], "hat_closed": [0, 2, 4, 6, 8, 10, 12, 14], "ride": [0, 2, 4, 6, 8, 10, 12, 14], "crash": []},
    "jazz": {"ride": [0, 3, 6, 8, 11, 14], "swing_hat": [2, 5, 10, 13], "snare_soft": [2, 3, 7, 10, 11, 15], "kick_soft": [0, 4, 8, 12], "hat_pedal": [0, 4, 8, 12]},
    "latin": {"conga_hi": [0, 3, 6, 10, 12], "conga_mid": [4, 8, 14], "bongo_hi": [2, 7, 11, 15], "clap": [0, 6, 8, 14], "kick_soft": [0, 8], "shaker": [0, 2, 4, 6, 8, 10, 12, 14], "guiro": [1, 5, 9, 13]},
    "retro": {"kick": [0, 4, 8, 12], "snare": [4, 12], "hat_closed": [0, 2, 4, 6, 8, 10, 12, 14], "hat_open": [14, 6], "cowbell": [0, 8]},
    "funk": {"kick": [0, 3, 7, 10], "snare": [4, 12], "hat_closed": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], "hat_open": [7, 15], "conga_hi": [2, 6, 10, 14]},
    "folk": {"kick_soft": [0, 8, 10], "snare_soft": [4, 12], "stomp": [0, 8], "shaker": [0, 2, 4, 6, 8, 10, 12, 14], "tambourine": [4, 12]},
    "afro": {"kick_soft": [0, 3, 8, 11], "djembe": [0, 4, 6, 8, 12, 14], "conga_hi": [2, 6, 10, 14], "conga_mid": [0, 4, 8, 12], "bongo_hi": [3, 7, 11, 15], "shaker": [0, 2, 4, 6, 8, 10, 12, 14], "cabasa": [1, 5, 9, 13], "guiro": [1, 5, 9, 13]},
    "tropical": {"kick": [0, 4, 8, 12], "clap": [4, 12], "hat_open": [2, 6, 10, 14], "hat_closed": [0, 4, 8, 12], "shaker": [0, 2, 4, 6, 8, 10, 12, 14]},
    "noir": {"ride": [0, 3, 6, 8, 11, 14], "snare_soft": [2, 3, 7, 10, 11, 15], "kick_soft": [0, 8], "hat_pedal": [0, 4, 8, 12]},
    "futurebass": {"kick_808": [0, 10, 13], "snare": [8], "hat_closed": [0, 2, 4, 6, 8, 10, 12, 14], "hat_open": [4, 12], "clap": [8]},
    "none": {"shaker": []},
    "dancepop": {"kick": [0, 4, 8, 12], "clap": [4, 12], "hat_closed": [2, 6, 10, 14], "hat_open": [2, 6, 10, 14], "shaker": [0, 2, 4, 6, 8, 10, 12, 14]},
    "stadium": {"kick": [0, 4, 8, 12], "snare": [4, 12], "hat_closed": [0, 2, 4, 6, 8, 10, 12, 14], "hat_open": [6, 14], "clap": [4, 12], "crash": []},
}


def drum_hits_for(style: str, voice: str) -> list[int]:
    """Base grid of a drum voice for a style (16 steps per bar)."""
    pat = DRUM_PATTERNS.get(DRUM_STYLES.get(style, {}).get("pattern", "pop"), {})
    for key in (voice, voice.replace("_soft", "")):
        if key in pat:
            return list(pat[key])
    return []
