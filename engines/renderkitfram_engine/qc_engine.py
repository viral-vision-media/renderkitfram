"""Automated quality control — technical verification of a finished master with FFprobe/FFmpeg.

A successful FFmpeg command is not proof of a good video, so every deliverable is inspected:

* Video integrity — full decode (every frame decoded without error), exact CFR frame rate, exact
  decoded frame count, resolution, codec, pixel format, black/frozen-frame detection.
* Audio integrity — stream presence, 48 kHz stereo AAC, loudness vs target, true peak, silence.
* Synchronization — audio vs video duration delta, narration presence where expected.
* Scene completeness / metadata — chunk count, captions, expected outputs.

Hard-failure rules override the score: a non-60-FPS, short, corrupted or silent-when-narrated file
never passes. The weighted score (video 25 / audio 20 / sync 20 / scenes 15 / visuals 10 /
metadata 10) summarises the rest for agents and dashboards."""
from __future__ import annotations

import json
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .manifest import AspectRatioProfile, ProductionManifest
from .media_engine import probe

WEIGHTS = {"video": 25, "audio": 20, "sync": 20, "scenes": 15, "visual": 10, "metadata": 10}


def _run(cmd: list[str], timeout: int = 1800) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def _fps(rate: str | None) -> float:
    if not rate or rate in ("0/0", "0/1"):
        return 0.0
    n, d = rate.split("/")
    return float(n) / float(d) if float(d) else 0.0


def decode_errors(video: Path) -> list[str]:
    proc = _run(["ffmpeg", "-v", "error", "-i", str(video), "-f", "null", "-"])
    return [ln for ln in (proc.stderr or "").splitlines() if ln.strip()][:20]


def detect_black(video: Path, min_duration: float = 0.5) -> dict:
    proc = _run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(video), "-vf", f"blackdetect=d={min_duration}:pic_th=0.98:pix_th=0.06", "-an", "-f", "null", "-"])
    starts = [float(x) for x in re.findall(r"black_start:\s*(-?\d+(?:\.\d+)?)", proc.stderr)]
    ends = [float(x) for x in re.findall(r"black_end:\s*(-?\d+(?:\.\d+)?)", proc.stderr)]
    durs = [float(x) for x in re.findall(r"black_duration:\s*(-?\d+(?:\.\d+)?)", proc.stderr)]
    return {"count": len(starts), "starts": starts[:20], "ends": ends[:20], "seconds": round(sum(durs), 3)}


def detect_frozen(video: Path, min_duration: float = 1.0) -> dict:
    proc = _run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(video), "-vf", f"freezedetect=n=0.002:d={min_duration}", "-an", "-f", "null", "-"])
    starts = [float(x) for x in re.findall(r"freeze_start:\s*(-?\d+(?:\.\d+)?)", proc.stderr)]
    durs = [float(x) for x in re.findall(r"freeze_duration:\s*(-?\d+(?:\.\d+)?)", proc.stderr)]
    return {"count": len(starts), "seconds": round(sum(durs), 3)}


def measure_loudness(video: Path) -> dict:
    proc = _run(["ffmpeg", "-nostats", "-hide_banner", "-i", str(video), "-vn", "-filter_complex", "ebur128=peak=true", "-f", "null", "-"])
    text = proc.stderr
    summary = text[text.rfind("Summary:") :] if "Summary:" in text else text

    def grab(p: str) -> float | None:
        m = re.search(p, summary)
        return float(m.group(1)) if m else None

    return {"integratedLufs": grab(r"I:\s+(-?\d+(?:\.\d+)?)\s+LUFS"), "truePeakDb": grab(r"Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS"), "loudnessRangeLu": grab(r"LRA:\s+(-?\d+(?:\.\d+)?)\s+LU")}


def run_strict_qc(
    video_mp4: Path,
    profile: AspectRatioProfile,
    expected_frames: int,
    fps: int,
    *,
    audio_stats: dict[str, Any] | None = None,
    narration_expected: bool = False,
    render_errors: list[str] | None = None,
    srt_path: Path | None = None,
    loudness_target: float | None = None,
    qa_dir: Path | None = None,
) -> dict[str, Any]:
    hard: list[str] = []
    warnings: list[str] = []
    info: list[str] = []
    now = datetime.now(timezone.utc).isoformat()
    expected_duration = expected_frames / fps
    if not video_mp4.exists() or video_mp4.stat().st_size == 0:
        return {"passed": False, "score": 0, "hardFailures": [f"Output file missing or empty: {video_mp4}"], "warnings": [], "info": [], "videoChecks": {}, "audioChecks": {"present": False}, "checkedAt": now}

    probe_data = probe(video_mp4, count_frames=True)
    streams = probe_data.get("streams", [])
    fmt = probe_data.get("format", {})
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)

    # ---------------- video integrity (25)
    video_score = 1.0
    video_checks: dict[str, Any] = {}
    if not v:
        hard.append("Missing video stream in output MP4.")
        video_score = 0.0
    else:
        r_rate, avg_rate = v.get("r_frame_rate", ""), v.get("avg_frame_rate", "")
        r_fps, avg_fps = _fps(r_rate), _fps(avg_rate)
        decoded = int(v.get("nb_read_frames") or 0)
        duration = float(v.get("duration") or fmt.get("duration") or 0)
        width, height = int(v.get("width") or 0), int(v.get("height") or 0)
        video_checks = {
            "codec": v.get("codec_name"), "profile": v.get("profile"), "width": width, "height": height, "aspectRatio": f"{width}:{height}",
            "fps": round(avg_fps, 4), "rFrameRate": r_rate, "avgFrameRate": avg_rate,
            "isCfr60": abs(r_fps - 60) < 0.01 and abs(avg_fps - 60) < 0.01,
            "isExactFps": abs(r_fps - fps) < 0.01 and abs(avg_fps - fps) < 0.01,
            "durationSeconds": round(duration, 4), "expectedDurationSeconds": round(expected_duration, 4),
            "decodedFrames": decoded, "expectedFrames": expected_frames, "pixelFormat": v.get("pix_fmt"),
            "bitrateKbps": round(int(v.get("bit_rate") or fmt.get("bit_rate") or 0) / 1000), "colorSpace": v.get("color_space"),
        }
        if not video_checks["isExactFps"]:
            hard.append(f"CFR violation: r_frame_rate={r_rate}, avg_frame_rate={avg_rate}; expected exactly {fps}/1")
            video_score -= 1.0
        if decoded != expected_frames:
            hard.append(f"Decoded frame count {decoded} != expected {expected_frames} ({decoded - expected_frames:+d} frames)")
            video_score -= 1.0
        if width != profile.width or height != profile.height:
            hard.append(f"Resolution mismatch: got {width}x{height}, expected {profile.width}x{profile.height}")
            video_score -= 1.0
        if abs(duration - expected_duration) > 0.1:
            hard.append(f"Duration mismatch: got {duration:.3f}s, expected {expected_duration:.3f}s")
            video_score -= 1.0
        if v.get("codec_name") != "h264":
            warnings.append(f"Unexpected video codec: {v.get('codec_name')}")
            video_score -= 0.3
        if v.get("pix_fmt") != "yuv420p":
            warnings.append(f"Unexpected pixel format: {v.get('pix_fmt')}")
            video_score -= 0.2
        errs = decode_errors(video_mp4)
        if errs:
            hard.append(f"Decode errors ({len(errs)}): {errs[0][:200]}")
            video_score -= 1.0
        black = detect_black(video_mp4)
        frozen = detect_frozen(video_mp4)
        video_checks.update({"blackSegments": black["count"], "blackSeconds": black["seconds"], "frozenSegments": frozen["count"], "frozenSeconds": frozen["seconds"]})
        if black["seconds"] > expected_duration * 0.10:
            warnings.append(f"Black frames total {black['seconds']}s ({black['seconds'] / max(expected_duration, 1e-6) * 100:.1f}% of duration)")
            video_score -= 0.25
        if frozen["seconds"] > expected_duration * 0.25:
            warnings.append(f"Frozen (static) frames total {frozen['seconds']}s ({frozen['seconds'] / max(expected_duration, 1e-6) * 100:.1f}% of duration)")
            video_score -= 0.2
    video_score = max(0.0, video_score)

    # ---------------- audio integrity (20)
    audio_score = 1.0
    audio_checks: dict[str, Any] = {"present": a is not None}
    loud = {}
    if not a:
        hard.append("Missing audio stream in output MP4.")
        audio_score = 0.0
    else:
        sr = int(a.get("sample_rate") or 0)
        channels = int(a.get("channels") or 0)
        a_dur = float(a.get("duration") or fmt.get("duration") or 0)
        loud = measure_loudness(video_mp4)
        audio_checks = {
            "present": True, "codec": a.get("codec_name"), "sampleRate": sr, "channels": channels, "durationSeconds": round(a_dur, 4),
            "integratedLufs": loud.get("integratedLufs"), "truePeakDb": loud.get("truePeakDb"), "loudnessRangeLu": loud.get("loudnessRangeLu"),
            "peakDb": audio_stats.get("peakDb") if audio_stats else None, "clippingDetected": bool(audio_stats.get("clippingDetected")) if audio_stats else False,
        }
        if sr != 48000:
            hard.append(f"Audio sample rate mismatch: got {sr} Hz, expected 48000 Hz")
            audio_score -= 1.0
        if channels != 2:
            warnings.append(f"Audio channels={channels}, expected stereo (2)")
            audio_score -= 0.3
        if audio_checks["clippingDetected"] or (loud.get("truePeakDb") is not None and loud["truePeakDb"] > -0.1):
            hard.append(f"Audio clipping detected (true peak {loud.get('truePeakDb')} dBFS)")
            audio_score -= 1.0
        target = loudness_target if loudness_target is not None else (audio_stats or {}).get("targetLufs")
        if loud.get("integratedLufs") is not None and target is not None and abs(loud["integratedLufs"] - float(target)) > 1.5:
            warnings.append(f"Loudness {loud['integratedLufs']} LUFS is outside ±1.5 LU of target {target} LUFS")
            audio_score -= 0.3
        if loud.get("integratedLufs") is not None and loud["integratedLufs"] < -45:
            hard.append(f"Audio is effectively silent ({loud['integratedLufs']} LUFS)")
            audio_score -= 1.0

    # ---------------- synchronization (20)
    sync_score = 1.0
    v_dur = float(video_checks.get("durationSeconds") or 0)
    a_dur = float(audio_checks.get("durationSeconds") or 0)
    sync_delta_ms = round(abs(a_dur - v_dur) * 1000.0, 2) if v_dur and a_dur else None
    audio_checks["syncDeltaMs"] = sync_delta_ms
    if sync_delta_ms is not None and sync_delta_ms > 100:
        hard.append(f"A/V duration drift {sync_delta_ms} ms exceeds 100 ms")
        sync_score -= 1.0
    if narration_expected:
        if (audio_stats or {}).get("narrationSegments", 0) > 0:
            info.append(f"Narration present: {audio_stats['narrationSegments']} segments spoken ({(audio_stats or {}).get('narrationProvider', 'unknown')})")
        else:
            hard.append("Narration was requested but no narration was actually synthesized")
            sync_score -= 1.0

    # ---------------- scene completeness (15)
    scene_score = 1.0
    for e in render_errors or []:
        scene_score -= 0.5
        warnings.append(f"Render warning: {e[:160]}")
    if (audio_stats or {}).get("expectedChunks") and (audio_stats or {}).get("completedChunks") not in (None, (audio_stats or {}).get("expectedChunks")):
        hard.append("Not every timeline chunk completed")
        scene_score = 0.0

    # ---------------- visual consistency (10) — QA frames for human/agent inspection
    visual_score = 1.0
    qa_frames: list[str] = []
    if qa_dir is not None and expected_duration > 0:
        try:
            from .media_engine import contact_sheet, extract_qa_frames

            stamps = sorted({round(min(expected_duration * f, expected_duration - 0.05), 2) for f in (0.02, 0.2, 0.4, 0.6, 0.8, 0.98)})
            frames = extract_qa_frames(video_mp4, qa_dir, stamps, prefix="qa")
            qa_frames = [str(f) for f in frames]
            sheet = contact_sheet(frames, qa_dir / "contact_sheet.jpg")
            if sheet:
                qa_frames.append(str(sheet))
        except Exception as err:
            warnings.append(f"QA frame extraction failed: {err}")
            visual_score -= 0.2

    # ---------------- metadata & captions (10)
    meta_score = 1.0
    captions = 0
    if srt_path and srt_path.exists():
        captions = sum(1 for ln in srt_path.read_text(encoding="utf-8").splitlines() if ln.strip() and ln.strip().isdigit())
        if narration_expected and captions == 0:
            warnings.append("Caption file exists but contains no cues")
            meta_score -= 0.5
        last_end = re.findall(r"-->\s*(\d\d:\d\d:\d\d,\d\d\d)", srt_path.read_text(encoding="utf-8"))
        if last_end:
            hh, mm, ssms = last_end[-1].split(":")
            ss, ms = ssms.split(",")
            end_s = int(hh) * 3600 + int(mm) * 60 + int(ss) + int(ms) / 1000
            if end_s > expected_duration + 0.05:
                warnings.append(f"Caption cues extend beyond the video ({end_s:.2f}s > {expected_duration:.2f}s)")
                meta_score -= 0.5
    subs = [s for s in streams if s.get("codec_type") == "subtitle"]
    info.append(f"Container: {fmt.get('format_name')}, size {int(fmt.get('size') or 0) / 1e6:.2f} MB, bitrate {int(fmt.get('bit_rate') or 0) // 1000} kbps, subtitle streams: {len(subs)}")

    score = 100 * sum(max(0.0, min(1.0, s)) * w for s, w in zip((video_score, audio_score, sync_score, scene_score, visual_score, meta_score), WEIGHTS.values())) / sum(WEIGHTS.values())
    return {
        "passed": len(hard) == 0, "score": round(score, 1), "hardFailures": hard, "warnings": warnings[:30], "info": info,
        "videoChecks": video_checks, "audioChecks": audio_checks, "fileSizeBytes": video_mp4.stat().st_size,
        "categories": {k: round(max(0.0, min(1.0, s)) * 100) for k, s in zip(WEIGHTS.keys(), (video_score, audio_score, sync_score, scene_score, visual_score, meta_score))},
        "qaFrames": qa_frames, "captionCues": captions, "checkedAt": now,
    }
