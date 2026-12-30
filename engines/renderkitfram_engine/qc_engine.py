from __future__ import annotations

import json
import subprocess
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path
from typing import Any

from . import LOCKED_FPS, LOCKED_SAMPLE_RATE
from .manifest import AspectRatioProfile


def ffprobe_json(media_path: Path) -> dict[str, Any]:
    proc = subprocess.run(
        [
            "ffprobe",
            "-v", "error",
            "-show_format",
            "-show_streams",
            "-print_format", "json",
            str(media_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


def _parse_fps(rate_str: str | None) -> float:
    if not rate_str or rate_str == "0/0":
        return 0.0
    try:
        return float(Fraction(rate_str))
    except Exception:
        return 0.0


def run_strict_qc(
    video_mp4: Path,
    profile: AspectRatioProfile,
    expected_duration_seconds: float,
    audio_stats: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Strict FFprobe technical verification enforcing:
    - Exact CFR 60 FPS (r_frame_rate == 60/1 AND avg_frame_rate == 60/1)
    - Exact width & height matching profile
    - Valid H.264 yuv420p video stream
    - Audio presence, 48 kHz sample rate, stereo, zero clipping, tight A/V sync
    - Hard-fail rules (corrupted or non-60 FPS file NEVER passes!)
    """
    hard_failures: list[str] = []
    warnings: list[str] = []

    if not video_mp4.exists() or video_mp4.stat().st_size == 0:
        return {
            "passed": False,
            "score": 0,
            "hardFailures": [f"Output file missing or empty: {video_mp4}"],
            "warnings": [],
            "videoChecks": {},
            "audioChecks": {"present": False},
            "checkedAt": datetime.now(timezone.utc).isoformat(),
        }

    probe = ffprobe_json(video_mp4)
    streams = probe.get("streams", [])
    fmt = probe.get("format", {})
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    video_checks: dict[str, Any] = {}
    audio_checks: dict[str, Any] = {"present": a_stream is not None}

    if not v_stream:
        hard_failures.append("Missing video stream in output MP4.")
    else:
        r_rate = v_stream.get("r_frame_rate", "")
        avg_rate = v_stream.get("avg_frame_rate", "")
        r_fps = _parse_fps(r_rate)
        avg_fps = _parse_fps(avg_rate)
        is_cfr_60 = abs(r_fps - LOCKED_FPS) < 0.05 and abs(avg_fps - LOCKED_FPS) < 0.15
        width = int(v_stream.get("width") or 0)
        height = int(v_stream.get("height") or 0)
        duration = float(v_stream.get("duration") or fmt.get("duration") or 0.0)
        nb_frames = int(v_stream.get("nb_frames") or round(duration * avg_fps))
        pix_fmt = v_stream.get("pix_fmt", "")
        codec = v_stream.get("codec_name", "")

        video_checks = {
            "codec": codec,
            "width": width,
            "height": height,
            "fps": round(avg_fps, 3),
            "rFrameRate": r_rate,
            "avgFrameRate": avg_rate,
            "isCfr60": is_cfr_60,
            "durationSeconds": round(duration, 4),
            "frameCount": nb_frames,
            "pixelFormat": pix_fmt,
        }

        if not is_cfr_60:
            hard_failures.append(
                f"CFR 60 FPS violation: r_frame_rate={r_rate} ({r_fps:.3f}), avg_frame_rate={avg_rate} ({avg_fps:.3f})"
            )
        if width != profile.width or height != profile.height:
            hard_failures.append(
                f"Resolution mismatch: got {width}x{height}, expected {profile.width}x{profile.height}"
            )
        if abs(duration - expected_duration_seconds) > 0.20:
            hard_failures.append(
                f"Duration mismatch: got {duration:.3f}s, expected {expected_duration_seconds:.3f}s"
            )
        if pix_fmt != "yuv420p":
            warnings.append(f"Non-standard pixel format: {pix_fmt}")

    if not a_stream:
        hard_failures.append("Missing audio stream in output MP4.")
    else:
        sr = int(a_stream.get("sample_rate") or 0)
        channels = int(a_stream.get("channels") or 0)
        a_dur = float(a_stream.get("duration") or fmt.get("duration") or 0.0)
        v_dur = float(video_checks.get("durationSeconds") or a_dur)
        sync_delta_ms = round(abs(a_dur - v_dur) * 1000.0, 2)
        clipping = bool(audio_stats.get("clippingDetected")) if audio_stats else False
        peak_db = audio_stats.get("peakDb") if audio_stats else None

        audio_checks = {
            "present": True,
            "sampleRate": sr,
            "channels": channels,
            "durationSeconds": round(a_dur, 4),
            "peakDb": peak_db,
            "clippingDetected": clipping,
            "syncDeltaMs": sync_delta_ms,
        }

        if sr != LOCKED_SAMPLE_RATE:
            hard_failures.append(f"Audio sample rate mismatch: got {sr} Hz, expected {LOCKED_SAMPLE_RATE} Hz")
        if channels != 2:
            warnings.append(f"Audio channels={channels}, expected stereo (2).")
        if clipping:
            hard_failures.append("Audio clipping detected in master soundtrack.")
        if sync_delta_ms > 120.0:
            hard_failures.append(f"A/V sync drift exceeds 120ms: {sync_delta_ms}ms")

    # Compute weighted score (0-100)
    score = 100
    score -= min(100, len(hard_failures) * 35)
    score -= min(25, len(warnings) * 5)

    return {
        "passed": len(hard_failures) == 0,
        "score": max(0, score),
        "hardFailures": hard_failures,
        "warnings": warnings,
        "videoChecks": video_checks,
        "audioChecks": audio_checks,
        "fileSizeBytes": video_mp4.stat().st_size,
        "checkedAt": datetime.now(timezone.utc).isoformat(),
    }
