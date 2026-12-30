from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

from . import LOCKED_FPS
from .cache import sha256_file
from .checkpoint import CheckpointStore
from .creative import build_composition_html
from .manifest import AspectRatioProfile, ProductionManifest, build_timeline_chunks


def detect_chromium_executable() -> str | None:
    for candidate in ("chromium", "chromium-browser", "google-chrome", "google-chrome-stable"):
        path = shutil.which(candidate)
        if path:
            return path
    return None


def render_chunk_to_mp4(
    page,
    start_frame: int,
    end_frame: int,
    profile: AspectRatioProfile,
    output_mp4: Path,
    jpeg_quality: int = 92,
) -> int:
    """
    Deterministically seek Chromium to every single exact frame in [start_frame, end_frame)
    and pipe JPEG frames straight into native FFmpeg to encode CFR 60 FPS H.264 MP4.
    Zero temp PNG bloat on disk, exact frame count, genuine 60 FPS output!
    """
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    tmp_mp4 = output_mp4.with_suffix(".partial.mp4")
    if tmp_mp4.exists():
        tmp_mp4.unlink()

    ffmpeg_cmd = [
        "ffmpeg",
        "-y",
        "-loglevel", "error",
        "-f", "image2pipe",
        "-vcodec", "mjpeg",
        "-framerate", str(LOCKED_FPS),
        "-i", "-",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "20",
        "-pix_fmt", "yuv420p",
        "-vsync", "cfr",
        "-r", str(LOCKED_FPS),
        "-video_track_timescale", "60000",
        "-an",
        str(tmp_mp4),
    ]

    proc = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    rendered = 0
    try:
        for frame_idx in range(start_frame, end_frame):
            page.evaluate("(f) => window.__RKF_SEEK__(f)", frame_idx)
            frame_bytes = page.screenshot(type="jpeg", quality=jpeg_quality, animations="allow")
            assert proc.stdin is not None
            proc.stdin.write(frame_bytes)
            rendered += 1
        if proc.stdin:
            proc.stdin.close()
        stderr = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
        code = proc.wait(timeout=180)
        if code != 0:
            raise RuntimeError(f"FFmpeg chunk encode failed (exit {code}): {stderr}")
        tmp_mp4.replace(output_mp4)
        return rendered
    except Exception:
        if proc.poll() is None:
            proc.kill()
        if tmp_mp4.exists():
            tmp_mp4.unlink()
        raise


def render_profile_chunks(
    manifest: ProductionManifest,
    profile: AspectRatioProfile,
    job_dir: Path,
    checkpoint: CheckpointStore,
    *,
    stop_after_chunks: int | None = None,
    jpeg_quality: int = 92,
) -> tuple[list[Path], dict[str, int]]:
    """
    Render an aspect-ratio profile in resumable checkpoints using headless Chromium + Playwright.
    Returns (ordered chunk MP4 paths, stats dict).
    """
    html = build_composition_html(manifest, profile)
    profile_dir = job_dir / profile.id
    chunks_dir = profile_dir / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)
    html_path = profile_dir / "composition.html"
    html_path.write_text(html, encoding="utf-8")

    chunks = build_timeline_chunks(manifest.totalFrames, manifest.chunkDurationSeconds)
    chunk_paths: list[Path] = []
    skipped = 0
    rendered_now = 0
    browser_errors: list[str] = []

    pending = [c for c in chunks if checkpoint.get_chunk(profile.id, c["index"]) is None]

    if pending:
        executable = detect_chromium_executable()
        launch_kwargs = {
            "headless": True,
            "args": [
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-dev-shm-usage",
                "--disable-gpu-sandbox",
                "--headless=new",
            ],
        }
        if executable:
            launch_kwargs["executable_path"] = executable

        with sync_playwright() as p:
            browser = p.chromium.launch(**launch_kwargs)
            try:
                context = browser.new_context(
                    viewport={"width": profile.width, "height": profile.height},
                    device_scale_factor=1,
                )
                page = context.new_page()
                page.on("pageerror", lambda err: browser_errors.append(str(err)))
                page.goto(html_path.resolve().as_uri(), wait_until="load", timeout=30_000)
                page.wait_for_function("() => window.__RKF_READY__ === true", timeout=15_000)

                rendered_in_session = 0
                for c in chunks:
                    idx = c["index"]
                    existing = checkpoint.get_chunk(profile.id, idx)
                    if existing:
                        chunk_paths.append(Path(existing["path"]))
                        skipped += 1
                        continue

                    if stop_after_chunks is not None and rendered_in_session >= stop_after_chunks:
                        break

                    chunk_mp4 = chunks_dir / f"chunk_{idx:04d}.mp4"
                    count = render_chunk_to_mp4(
                        page,
                        c["startFrame"],
                        c["endFrame"],
                        profile,
                        chunk_mp4,
                        jpeg_quality=jpeg_quality,
                    )
                    digest = sha256_file(chunk_mp4)
                    checkpoint.mark_chunk_done(profile.id, idx, chunk_mp4, digest, count)
                    chunk_paths.append(chunk_mp4)
                    rendered_now += 1
                    rendered_in_session += 1
                context.close()
            finally:
                browser.close()
    else:
        for c in chunks:
            existing = checkpoint.get_chunk(profile.id, c["index"])
            assert existing is not None
            chunk_paths.append(Path(existing["path"]))
            skipped += 1

    if browser_errors:
        raise RuntimeError(f"Chromium scene JavaScript errors: {'; '.join(browser_errors[:3])}")

    return chunk_paths, {
        "totalChunks": len(chunks),
        "completedChunks": len(chunk_paths),
        "renderedChunks": rendered_now,
        "resumedChunks": skipped,
    }
