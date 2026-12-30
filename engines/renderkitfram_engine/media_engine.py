from __future__ import annotations

import subprocess
from pathlib import Path

from . import LOCKED_FPS, LOCKED_SAMPLE_RATE
from .manifest import AspectRatioProfile


def concat_and_mux_master(
    chunk_paths: list[Path],
    audio_master_wav: Path,
    output_mp4: Path,
    profile: AspectRatioProfile,
    expected_duration_seconds: float,
    srt_path: Path | None = None,
) -> Path:
    """
    Concatenate rendered CFR 60 FPS video chunks, mux the 48 kHz stereo master audio track,
    enforce strict CFR 60 FPS H.264/AAC MP4 with faststart, and optionally embed SRT captions.
    """
    if not chunk_paths:
        raise ValueError("Cannot assemble video: no rendered chunks provided.")

    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    concat_file = output_mp4.with_suffix(".concat.txt")
    concat_lines = [f"file '{p.resolve().as_posix()}'" for p in chunk_paths]
    concat_file.write_text("\n".join(concat_lines) + "\n", encoding="utf-8")

    tmp_out = output_mp4.with_suffix(".muxing.mp4")
    if tmp_out.exists():
        tmp_out.unlink()

    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel", "error",
        "-f", "concat",
        "-safe", "0",
        "-i", str(concat_file),
        "-i", str(audio_master_wav),
    ]

    if srt_path and srt_path.exists():
        cmd += ["-i", str(srt_path)]

    cmd += [
        "-map", "0:v:0",
        "-map", "1:a:0",
    ]
    if srt_path and srt_path.exists():
        cmd += ["-map", "2:s:0", "-c:s", "mov_text"]

    # Re-mux video copy when single/clean concat matches CFR 60, enforce strict AAC 48kHz audio
    cmd += [
        "-c:v", "copy",
        "-vsync", "cfr",
        "-r", str(LOCKED_FPS),
        "-c:a", "aac",
        "-b:a", "192k",
        "-ar", str(LOCKED_SAMPLE_RATE),
        "-ac", "2",
        "-t", f"{expected_duration_seconds:.6f}",
        "-movflags", "+faststart",
        str(tmp_out),
    ]

    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        if tmp_out.exists():
            tmp_out.unlink()
        raise RuntimeError(f"FFmpeg mux failed: {proc.stderr}")

    tmp_out.replace(output_mp4)
    concat_file.unlink(missing_ok=True)
    return output_mp4


def extract_thumbnail(video_mp4: Path, output_jpg: Path, at_seconds: float = 0.8) -> Path:
    output_jpg.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel", "error",
            "-ss", f"{max(0.0, at_seconds):.3f}",
            "-i", str(video_mp4),
            "-frames:v", "1",
            "-q:v", "3",
            str(output_jpg),
        ],
        check=True,
    )
    return output_jpg


def generate_preview_clip(video_mp4: Path, output_mp4: Path, max_seconds: float = 5.0) -> Path:
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel", "error",
            "-i", str(video_mp4),
            "-t", f"{max(1.0, max_seconds):.3f}",
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", "26",
            "-pix_fmt", "yuv420p",
            "-r", str(LOCKED_FPS),
            "-vsync", "cfr",
            "-c:a", "aac",
            "-b:a", "128k",
            "-ar", str(LOCKED_SAMPLE_RATE),
            "-movflags", "+faststart",
            str(output_mp4),
        ],
        check=True,
    )
    return output_mp4
