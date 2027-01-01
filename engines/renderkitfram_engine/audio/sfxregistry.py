"""Registry of the v3.2 SFX families: duration defaults, group and one-line doc for every generator of
`sfxextra` / `sfxextra2`. `extend()` merges them into the design stage (sfxdesign) so they are synthesised,
catalogued and exposed through MCP exactly like the classic kinds."""
from __future__ import annotations

import inspect
from typing import Callable

import numpy as np

from . import sfxextra, sfxextra2

HELPERS = {"tt", "at", "nz", "sine", "sweep", "dec", "ar", "place", "modal", "out", "bed", "train", "pulse"}

GROUPS: dict[str, tuple[str, ...]] = {
    "ui": ("ui_hover", "ui_confirm", "ui_deny", "ui_delete", "ui_lock", "ui_unlock", "menu_open", "menu_close", "toast_chime", "badge_unlock", "progress_complete", "send_whoosh", "receive_ding", "loading_tick", "mouse_click", "key_press", "swipe_soft", "toggle_switch", "slider_tick", "scroll_tick"),
    "stinger": ("logo_hit", "logo_soft", "ident_rise", "sting_comedy", "sting_suspense", "sting_horror", "sting_romantic", "sting_dramatic", "sting_short", "fanfare_short", "victory_fanfare", "level_up", "coin", "coin_drop", "jackpot", "treasure", "pluck_chord", "chord_swell", "choir_hit", "harp_gliss", "piano_hit", "brass_hit", "timpani_roll", "drum_roll", "gong", "rimshot_comedy", "boing", "slide_whistle", "sad_trombone"),
    "transition": ("reverse_cymbal", "reverse_piano", "swell_strings", "riser_tonal", "riser_noise", "riser_orchestral", "downlifter_soft", "alarm_clock", "countdown_beep", "countdown_end", "clock_accel", "time_reverse", "morse_beep"),
    "sub_bass": ("sub_boom", "sub_impact", "bass_drop", "earth_quake", "rumble_low"),
    "mechanical": ("engine_start", "engine_rev", "hydraulic", "pneumatic_hiss", "steam_burst", "drill", "chainsaw", "hammer_hit", "saw", "anvil", "gears_turning", "latch_clack", "elevator_ding", "train_horn", "car_pass", "tires_screech", "horn_honk", "rocket_launch", "jet_pass", "helicopter"),
    "scifi": ("warp_in", "warp_out", "hyperspace", "teleport", "force_field", "shield_hit", "beam_charge", "beam_fire", "tractor_beam", "alien_call", "droid_servo", "scanner_beep", "sonar_ping", "energy_hum", "glitch_burst", "geiger_click", "radio_static"),
    "nature_bed": ("rain_bed", "ocean_waves", "wind_bed", "fire_bed", "river_stream", "forest_birds", "night_crickets", "thunder_distant", "crowd_bed", "crowd_cheer", "crowd_gasp", "applause", "office_bed", "city_bed", "room_tone", "cave_drip", "snow_crunch", "leaves_rustle", "insect_buzz"),
    "creature": ("roar", "growl", "howl", "bark", "meow", "purr", "chirp", "screech", "owl_hoot", "frog_ribbit", "wing_flap", "snake_hiss", "bee_buzz"),
    "foley": ("paper_rustle", "page_turn", "book_close", "pen_scratch", "card_shuffle", "dice_roll", "glass_clink", "cup_set", "bottle_open", "liquid_pour", "can_open", "sizzle", "match_strike", "spray", "zipper", "scissors", "balloon_pop", "ball_bounce", "whip_crack", "arrow_release", "sword_draw", "sword_clash"),
    "impact": ("impact_soft", "impact_hard", "impact_metal", "impact_wood", "impact_glass", "impact_dirt", "impact_echo", "body_fall", "crash_small", "crash_big", "debris", "wood_break", "splat", "shatter_soft"),
    "whoosh": ("whoosh_soft", "whoosh_fast", "whoosh_long", "whoosh_air", "whoosh_reverse", "cloth_swoosh", "air_push", "pass_by"),
}

# default durations in seconds (a cue may override durationSeconds)
DURATIONS: dict[str, float] = {
    "ui_hover": 0.08, "ui_confirm": 0.4, "ui_deny": 0.45, "ui_delete": 0.35, "ui_lock": 0.3, "ui_unlock": 0.35, "menu_open": 0.4, "menu_close": 0.35,
    "toast_chime": 0.9, "badge_unlock": 1.1, "progress_complete": 1.1, "send_whoosh": 0.3, "receive_ding": 0.8, "loading_tick": 0.6, "mouse_click": 0.06,
    "key_press": 0.08, "swipe_soft": 0.3, "toggle_switch": 0.16, "slider_tick": 0.4, "scroll_tick": 0.4,
    "logo_hit": 2.2, "logo_soft": 1.6, "ident_rise": 1.4, "sting_comedy": 1.0, "sting_suspense": 2.0, "sting_horror": 1.8, "sting_romantic": 1.8, "sting_dramatic": 1.8,
    "sting_short": 0.5, "fanfare_short": 1.3, "victory_fanfare": 1.6, "level_up": 0.7, "coin": 0.6, "coin_drop": 0.7, "jackpot": 1.4, "treasure": 1.4,
    "pluck_chord": 1.0, "chord_swell": 1.6, "choir_hit": 1.2, "harp_gliss": 1.0, "piano_hit": 1.8, "brass_hit": 0.6, "timpani_roll": 1.6, "drum_roll": 1.6, "gong": 3.5,
    "rimshot_comedy": 1.0, "boing": 0.9, "slide_whistle": 0.9, "sad_trombone": 1.9,
    "reverse_cymbal": 1.4, "reverse_piano": 1.5, "swell_strings": 2.0, "riser_tonal": 1.2, "riser_noise": 1.2, "riser_orchestral": 2.0, "downlifter_soft": 1.0,
    "alarm_clock": 1.4, "countdown_beep": 0.12, "countdown_end": 0.6, "clock_accel": 1.6, "time_reverse": 1.2, "morse_beep": 1.6,
    "sub_boom": 2.0, "sub_impact": 0.5, "bass_drop": 1.0, "earth_quake": 3.0, "rumble_low": 3.0,
    "engine_start": 1.6, "engine_rev": 1.4, "hydraulic": 1.2, "pneumatic_hiss": 1.2, "steam_burst": 0.5, "drill": 1.0, "chainsaw": 1.2, "hammer_hit": 0.5, "saw": 1.2,
    "anvil": 1.4, "gears_turning": 1.2, "latch_clack": 0.2, "elevator_ding": 1.2, "train_horn": 1.6, "car_pass": 1.6, "tires_screech": 1.0, "horn_honk": 0.7,
    "rocket_launch": 3.0, "jet_pass": 2.0, "helicopter": 2.0,
    "warp_in": 1.0, "warp_out": 1.0, "hyperspace": 1.0, "teleport": 1.0, "force_field": 2.0, "shield_hit": 0.7, "beam_charge": 1.2, "beam_fire": 0.4, "tractor_beam": 1.6,
    "alien_call": 1.2, "droid_servo": 0.7, "scanner_beep": 0.7, "sonar_ping": 1.2, "energy_hum": 2.5, "glitch_burst": 0.5, "geiger_click": 1.2, "radio_static": 1.4,
    "rain_bed": 4.0, "ocean_waves": 5.0, "wind_bed": 4.0, "fire_bed": 4.0, "river_stream": 4.0, "forest_birds": 4.0, "night_crickets": 4.0, "thunder_distant": 3.0,
    "crowd_bed": 4.0, "crowd_cheer": 3.0, "crowd_gasp": 1.2, "applause": 3.0, "office_bed": 4.0, "city_bed": 4.0, "room_tone": 4.0, "cave_drip": 2.5, "snow_crunch": 0.35,
    "leaves_rustle": 1.0, "insect_buzz": 1.2,
    "roar": 1.6, "growl": 1.2, "howl": 2.0, "bark": 0.4, "meow": 0.8, "purr": 1.5, "chirp": 0.25, "screech": 0.8, "owl_hoot": 0.9, "frog_ribbit": 0.5, "wing_flap": 0.8, "snake_hiss": 0.8, "bee_buzz": 1.2,
    "paper_rustle": 0.8, "page_turn": 0.4, "book_close": 0.35, "pen_scratch": 0.8, "card_shuffle": 0.7, "dice_roll": 0.9, "glass_clink": 0.8, "cup_set": 0.35, "bottle_open": 0.6,
    "liquid_pour": 1.4, "can_open": 0.8, "sizzle": 2.0, "match_strike": 0.35, "spray": 0.6, "zipper": 0.5, "scissors": 0.5, "balloon_pop": 0.3, "ball_bounce": 1.3, "whip_crack": 0.4,
    "arrow_release": 0.8, "sword_draw": 0.9, "sword_clash": 0.8,
    "impact_soft": 0.3, "impact_hard": 0.3, "impact_metal": 0.8, "impact_wood": 0.5, "impact_glass": 0.8, "impact_dirt": 0.3, "impact_echo": 1.6, "body_fall": 0.6, "crash_small": 0.8,
    "crash_big": 1.4, "debris": 1.0, "wood_break": 0.6, "splat": 0.35, "shatter_soft": 0.5,
    "whoosh_soft": 0.6, "whoosh_fast": 0.35, "whoosh_long": 1.6, "whoosh_air": 0.6, "whoosh_reverse": 0.35, "cloth_swoosh": 0.7, "air_push": 0.35, "pass_by": 0.6,
}


def _functions(mod) -> dict[str, Callable]:
    return {n: f for n, f in inspect.getmembers(mod, inspect.isfunction) if f.__module__ == mod.__name__ and n not in HELPERS and not n.startswith("_")}


def extra_kinds() -> list[str]:
    return list(_functions(sfxextra)) + [k for k in _functions(sfxextra2) if k not in _functions(sfxextra)]


def extra_generators() -> dict[str, Callable]:
    g = _functions(sfxextra2)
    g.update(_functions(sfxextra))  # part 1 wins on a name clash
    return g


def group_of(kind: str) -> str:
    for g, names in GROUPS.items():
        if kind in names:
            return g
    return "designed"


def short_doc(kind: str) -> str:
    f = extra_generators().get(kind)
    doc = (f.__doc__ or "").strip().split("\n")[0] if f else ""
    return doc.rstrip(".")
