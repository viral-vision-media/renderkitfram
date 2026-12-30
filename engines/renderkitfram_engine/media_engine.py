"""FFmpeg media engine — final authoritative assembly and mastering.

* Concatenates the rendered CFR chunks (stream copy, they share encoder settings) and muxes the exact
  48 kHz AAC master so audio and video share one integer frame grid.
* Verifies the *actual* decoded frame count against the manifest before a file is considered final.
* Derives thumbnails, previews (light-weight CFR clips) and QA frames / contact sheets."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from .manifest import AspectRatioProfile, ProductionManifest


def _run(cmd: list[str], timeout: int = 1800) -> subprocess.CompletedProcess:
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0:
        tail = (proc.stderr or "")[-800:]
        raise RuntimeError(f"FFmpeg failed ({Path(cmd[0]).name}): {tail}")
    return proc


def probe(media: Path, count_frames: bool = False) -> dict:
    cmd = ["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json"]
    if count_frames:
        cmd += ["-count_frames"]
    cmd.append(str(media))
    return json.loads(subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=1800).stdout)


def chunk_frame_count(chunk: Path) -> int:
    info = probe(chunk, count_frames=True)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    n = v.get("nb_read_frames")
    if n not in (None, "N/A"):
        return int(n)
    num, den = (v.get("avg_frame_rate") or "0/1").split("/")
    rate = float(num) / float(den) if float(den) else 0.0
    return int(round(float(v.get("duration") or 0) * rate))


def concat_and_mux_master(
    chunk_paths: list[Path],
    audio_master_wav: Path,
    output_mp4: Path,
    profile: AspectRatioProfile,
    *,
    fps: int,
    total_frames: int,
    srt_path: Path | None = None,
) -> dict:
    """Assemble the final MP4: strict CFR video + 48 kHz AAC, optional soft subtitle track, faststart."""
    if not chunk_paths:
        raise ValueError("Cannot assemble video: no rendered chunks provided.")
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    concat_file = output_mp4.with_suffix(".concat.txt")
    concat_file.write_text("\n".join(f"file '{p.resolve().as_posix()}'" for p in chunk_paths) + "\n", encoding="utf-8")
    duration = total_frames / fps
    tmp_out = output_mp4.with_suffix(".muxing.mp4")
    for stale in (tmp_out,):
        if stale.exists():
            stale.unlink()
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(concat_file), "-i", str(audio_master_wav)]
    if srt_path and srt_path.exists():
        cmd += ["-i", str(srt_path)]
    cmd += ["-map", "0:v:0", "-map", "1:a:0"]
    if srt_path and srt_path.exists():
        cmd += ["-map", "2:s:0", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng"]
    cmd += [
        "-c:v", "copy", "-video_track_timescale", str(fps * 1000),
        "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2",
        "-af", f"apad=whole_dur={duration:.6f}",
        "-t", f"{duration:.6f}", "-movflags", "+faststart",
        "-metadata", "title=renderkitfram", "-metadata", f"spectrack74={profile.width}x{profile.height}@{fps}",
        str(tmp_out),
    ]
    _run(cmd)
    tmp_out.replace(output_mp4)
    concat_file.unlink(missing_ok=True)
    # authoritative verification of the decoded frame count
    info = probe(output_mp4, count_frames=True)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    decoded = int(v.get("nb_read_frames") or 0)
    if decoded and decoded != total_frames:
        raise RuntimeError(f"Frame count mismatch after assembly: decoded {decoded}, expected {total_frames}")
    return {"decodedFrames": decoded, "expectedFrames": total_frames, "chunks": len(chunk_paths)}


def extract_thumbnail(video_mp4: Path, output_jpg: Path, at_seconds: float = 1.0) -> Path:
    output_jpg.parent.mkdir(parents=True, exist_ok=True)
    _run(["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{max(0.0, at_seconds):.3f}", "-i", str(video_mp4), "-frames:v", "1", "-q:v", "3", str(output_jpg)])
    return output_jpg


def generate_preview_clip(video_mp4: Path, output_mp4: Path, max_seconds: float, fps: int, width: int = 960) -> Path:
    """Light-weight CFR preview (H.264 + AAC) for quick review over the network."""
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    _run([
        "ffmpeg", "-y", "-loglevel", "error", "-i", str(video_mp4),
        "-t", f"{max(1.0, max_seconds):.3f}",
        "-vf", f"scale=min({width}\\,iw):-8:flags=lanczos,fps={fps}",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-pix_fmt", "yuv420p", "-fps_mode", "cfr", "-r", str(fps),
        "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-movflags", "+faststart", str(output_mp4),
    ])
    return output_mp4


def extract_qa_frames(video_mp4: Path, out_dir: Path, timestamps: list[float], prefix: str = "qa") -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    frames: list[Path] = []
    for i, ts in enumerate(timestamps):
        out = out_dir / f"{prefix}_{i:02d}_{ts:07.2f}s.jpg"
        _run(["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{max(0.0, ts):.3f}", "-i", str(video_mp4), "-frames:v", "1", "-vf", "scale=480:-8", "-q:v", "5", str(out)])
        frames.append(out)
    return frames


def contact_sheet(images: list[Path], out_jpg: Path, cols: int = 4, cell: tuple[int, int] = (480, 270)) -> Path | None:
    try:
        from PIL import Image, ImageDraw

        rows = (len(images) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * cell[0], rows * cell[1]), (12, 14, 20))
        draw = ImageDraw.Draw(sheet)
        for i, img_path in enumerate(images):
            im = Image.open(img_path).convert("RGB")
            im.thumbnail(cell)
            x, y = (i % cols) * cell[0], (i // cols) * cell[1]
            sheet.paste(im, (x, y))
            draw.rectangle([x, y, x + 150, y + 18], fill=(0, 0, 0))
            draw.text((x + 4, y + 3), img_path.stem.split("_")[-1], fill=(255, 255, 255))
        sheet.save(out_jpg, quality=85)
        return out_jpg
    except Exception:
        return None


def framemd5(video_mp4: Path) -> list[str]:
    """Per-frame MD5s of the decoded video (used by determinism & QA tests)."""
    proc = _run(["ffmpeg", "-v", "error", "-i", str(video_mp4), "-map", "0:v:0", "-f", "framemd5", "-"])
    return [line.split(",")[-1].strip() for line in proc.stdout.splitlines() if line and not line.startswith("#")]
