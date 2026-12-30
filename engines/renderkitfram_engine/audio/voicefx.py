"""Voice direction chain — the narration "sound director": high-pass, presence, air, de-esser, compressor,
stereo width, pitch shift and a short room send. Every parameter is a number; the `style` names only
provide starting values that the brief (or the MCP call) can override individually."""
from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np

from . import dsp
from .dsp import SR

STYLE_PARAMS: dict[str, dict] = {
    "natural": dict(lowCutHz=80.0, presenceDb=1.5, airDb=1.0, compressDb=3.0, deEssDb=4.0, roomReverb=0.0, stereoWidth=1.0),
    "warm": dict(lowCutHz=60.0, presenceDb=-1.0, airDb=-2.0, compressDb=4.0, deEssDb=2.0, roomReverb=0.05, stereoWidth=0.9),
    "bright": dict(lowCutHz=85.0, presenceDb=3.5, airDb=3.0, compressDb=3.0, deEssDb=5.0, roomReverb=0.0, stereoWidth=1.05),
    "crisp": dict(lowCutHz=110.0, presenceDb=4.0, airDb=2.0, compressDb=4.0, deEssDb=6.0, roomReverb=0.0, stereoWidth=1.0),
    "intimate": dict(lowCutHz=55.0, presenceDb=1.0, airDb=0.0, compressDb=5.0, deEssDb=3.0, roomReverb=0.0, stereoWidth=0.85),
    "broadcast": dict(lowCutHz=95.0, presenceDb=3.0, airDb=0.5, compressDb=6.0, deEssDb=5.0, roomReverb=0.0, stereoWidth=1.0),
    "story": dict(lowCutHz=70.0, presenceDb=2.0, airDb=1.5, compressDb=3.5, deEssDb=4.0, roomReverb=0.08, stereoWidth=1.0),
    "energetic": dict(lowCutHz=85.0, presenceDb=3.0, airDb=2.5, compressDb=5.0, deEssDb=5.0, roomReverb=0.03, stereoWidth=1.1),
}

PARAM_BOUNDS: dict[str, tuple[float, float]] = {
    "lowCutHz": (30.0, 300.0), "presenceDb": (-12.0, 12.0), "airDb": (-12.0, 12.0), "compressDb": (0.0, 12.0),
    "deEssDb": (0.0, 12.0), "roomReverb": (0.0, 1.0), "stereoWidth": (0.0, 1.5),
}


def resolve_voice_params(nar) -> dict:
    """Merge style defaults with explicit narration overrides (and clamp to the documented ranges)."""
    style = str(getattr(nar, "style", "natural") or "natural")
    if style not in STYLE_PARAMS:
        style = "natural"
    params = dict(STYLE_PARAMS[style])
    for key in PARAM_BOUNDS:
        val = getattr(nar, key, None)
        if val is not None:
            lo, hi = PARAM_BOUNDS[key]
            params[key] = float(min(max(float(val), lo), hi))
    params["style"] = style
    params["pitchSemitones"] = float(np.clip(float(getattr(nar, "pitchSemitones", 0.0) or 0.0), -12.0, 12.0))
    params["speed"] = float(np.clip(float(getattr(nar, "speed", 1.0) or 1.0), 0.6, 1.5))
    return params


def style_catalogue() -> list[dict]:
    return [{"style": k, **{kk: vv for kk, vv in v.items()}} for k, v in STYLE_PARAMS.items()]


def pitch_shift_file(src: Path, semitones: float, dst: Path) -> None:
    """Pitch-shift a voice file (resample + tempo compensation) with FFmpeg."""
    factor = 2.0 ** (float(np.clip(semitones, -12, 12)) / 12.0)
    af = f"asetrate={int(SR)}*{factor:.6f},aresample={SR},atempo={1 / factor:.6f}"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-filter:a", af, "-ar", str(SR), "-ac", "2", str(dst)], check=True, capture_output=True, timeout=300)


def _de_ess(x: np.ndarray, reduce_db: float) -> np.ndarray:
    if reduce_db <= 0.1:
        return x
    out = x.copy()
    thr = 0.09
    amount = 1 - 10 ** (-reduce_db / 20)
    for c in range(x.shape[1]):
        band = dsp.bandpass(x[:, c].astype(np.float64), 5000.0, 9500.0)
        env = dsp.envelope_follower(np.abs(band), attack_ms=1.5, release_ms=50.0)
        g = np.clip(thr / (env + 1e-9), 0.0, 1.0) ** 0.5 * amount
        out[:, c] = x[:, c] - band * g
    return out


def _width(st: np.ndarray, amount: float) -> np.ndarray:
    if abs(amount - 1.0) < 0.01:
        return st
    mid = 0.5 * (st[:, 0] + st[:, 1])
    side = 0.5 * (st[:, 0] - st[:, 1]) * amount
    return np.stack([mid + side, mid - side], axis=1)


def polish_voice(clip: np.ndarray, params: dict, peak: float = 0.72) -> np.ndarray:
    """Apply the voice direction chain to a mono/stereo clip (float64 in → float64 out, same length)."""
    x = np.asarray(clip, dtype=np.float64)
    if x.ndim == 1:
        x = np.stack([x, x], axis=1)
    if len(x) < 256:
        return x
    for c in range(2):
        y = dsp.highpass(x[:, c], float(params.get("lowCutHz", 80.0)), 2)
        pres = float(params.get("presenceDb", 0.0))
        if abs(pres) > 0.05:
            y = dsp.peaking(y, 3200.0, pres, q=0.9)
        air = float(params.get("airDb", 0.0))
        if abs(air) > 0.05:
            y = dsp.shelf(y, 8000.0, air, high=True)
        x[:, c] = y
    x = _de_ess(x, float(params.get("deEssDb", 0.0)))
    comp = float(params.get("compressDb", 0.0))
    if comp > 0.1:
        x = dsp.compressor(x, threshold_db=-24.0, ratio=1.0 + comp / 2.5, attack_ms=6.0, release_ms=90.0, knee_db=6.0, makeup_db=comp)
    x = _width(x, float(params.get("stereoWidth", 1.0)))
    pk = float(np.max(np.abs(x))) if x.size else 0.0
    if pk > peak:
        x = x / pk * peak
    return x


_ROOM: dict[str, np.ndarray] = {}


def room_ir(seconds: float = 0.7) -> np.ndarray:
    key = f"{seconds:.2f}"
    if key not in _ROOM:
        _ROOM[key] = dsp.make_ir(seconds, predelay_ms=14.0, brightness_hz=5200.0, rng=np.random.default_rng(11))
    return _ROOM[key]


def add_room(bus: np.ndarray, amount: float, seconds: float = 0.7) -> np.ndarray:
    """Short room send on the narration bus (keeps the exact bus length)."""
    if amount <= 0.005:
        return bus
    ir = room_ir(seconds)
    wet = np.stack([dsp.convolve(bus[:, c].astype(np.float64), ir[:, c])[: len(bus)] for c in range(2)], axis=1)
    return (bus * (1.0 - 0.25 * amount) + wet * (0.45 * amount)).astype(bus.dtype)
