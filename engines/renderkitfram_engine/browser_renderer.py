"""Playwright-controlled headless Chromium frame renderer.

Every frame is produced by seeking the deterministic scene runtime to an exact integer frame and
capturing a JPEG that is piped straight into FFmpeg. The result is a genuine constant-frame-rate
chunk (exactly `endFrame - startFrame` frames, no duplicates, no drops) that later concatenates
seamlessly with its neighbours.

Robustness features
-------------------
* Browser detection: Playwright's bundled Chromium (version-pinned), then system Chromium.
* Font/asset readiness: waits for every bundled @font-face to be loaded before the first frame.
* Crash recovery: a browser crash mid-chunk relaunches the browser and re-renders that chunk.
* Fail-fast on JavaScript errors: broken frames are never silently encoded.
* Checkpointing, cancellation hooks, heartbeats and throughput metrics.
* Content-addressed chunk cache shared across jobs on the same worker.
"""
from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from .cache import ContentCache, sha256_file
from .checkpoint import CheckpointStore
from .creative import ASSETS, build_composition_html
from .manifest import AspectRatioProfile, ProductionManifest, build_timeline_chunks, engine_fingerprint

CHROMIUM_ARGS = [
    "--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage",
    "--disable-extensions", "--disable-background-networking", "--disable-sync",
    "--no-first-time", "--hide-scrollbars", "--force-color-profile=srgb", "--disable-lcd-text",
    "--js-flags=--max-old-space-size=1024", "--disable-notifications", "--mute-audio",
]


class JobCancelled(Exception):
    """Raised inside the pipeline when a cancel signal has been observed."""


class BrowserCrash(RuntimeError):
    pass


class SceneScriptError(RuntimeError):
    pass


def detect_chromium_executable() -> str | None:
    """Prefer Playwright's pinned bundled Chromium; fall back to a system binary."""
    try:  # bundled (headless shell or full chromium)
        from playwright.sync_api import sync_playwright  # type: ignore

        with sync_playwright() as p:
            path = Path(p.chromium.executable_path)
            if path.exists():
                return str(path)
    except Exception:
        pass
    for candidate in ("chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome"):
        path = shutil.which(candidate)
        if path:
            return path
    return None


@dataclass
class ChunkResult:
    index: int
    path: Path
    frame_count: int
    sha256: str
    rendered: bool  # False when served from cache/checkpoint
    seconds: float = 0.0
    browser_restarts: int = 0


@dataclass
class RenderStats:
    total_chunks: int = 0
    completed_chunks: int = 0
    rendered_chunks: int = 0
    resumed_chunks: int = 0
    cached_chunks: int = 0
    frames: int = 0
    render_seconds: float = 0.0
    browser_restarts: int = 0
    errors: list[str] = field(default_factory=list)

    @property
    def frames_per_second(self) -> float:
        return round(self.frames / self.render_seconds, 2) if self.render_seconds > 0 else 0.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "totalChunks": self.total_chunks, "completedChunks": self.completed_chunks, "renderedChunks": self.rendered_chunks,
            "resumedChunks": self.resumed_chunks, "cachedChunks": self.cached_chunks, "frames": self.frames,
            "renderSeconds": round(self.render_seconds, 2), "framesPerSecond": self.frames_per_second,
            "browserRestarts": self.browser_restarts, "errors": self.errors[:5],
        }


class _BrowserLimiter:
    """Bounds the number of simultaneously open Chromium processes across threads/processes."""

    def __init__(self, max_browsers: int):
        self._sem = threading.BoundedSemaphore(max(1, max_browsers))

    def __enter__(self):
        self._sem.acquire()
        return self

    def __exit__(self, *exc):
        self._sem.release()


_limiters: dict[int, _BrowserLimiter] = {}


def browser_limiter(max_browsers: int) -> _BrowserLimiter:
    if max_browsers not in _limiters:
        _limiters[max_browsers] = _BrowserLimiter(max_browsers)
    return _limiters[max_browsers]


def chunk_cache_key(manifest: ProductionManifest, profile: AspectRatioProfile, chunk: dict[str, Any], jpeg_quality: int) -> str:
    visual = {
        "scenes": [s.model_dump() for s in manifest.scenes], "palette": manifest.palette, "typography": manifest.typography.model_dump(),
        "style": manifest.style.model_dump(), "ui": manifest.ui.model_dump(), "fps": manifest.fps, "totalFrames": manifest.totalFrames,
        "narration": manifest.audio.narration.model_dump(), "profiles": [profile.id, profile.width, profile.height],
    }
    runtime_fp = hashlib.sha256()
    for name in ("runtime.js", "runtime.css"):
        runtime_fp.update((ASSETS / name).read_bytes())
    for f in sorted((ASSETS / "fonts").glob("*.woff2")):
        runtime_fp.update(f.read_bytes())
    payload = {"visual": visual, "chunk": [chunk["startFrame"], chunk["endFrame"]], "q": jpeg_quality,
               "runtime": runtime_fp.hexdigest(), "engine": engine_fingerprint()}
    return hashlib.sha256(repr(payload).encode("utf-8")).hexdigest()[:40]


def _ffmpeg_chunk_command(out_path: Path, fps: int, bitrate_kbps: int | None = None, crf: int = 20) -> list[str]:
    """Encode JPEG frames into a strict CFR H.264 chunk: limited-range BT.709 yuv420p (never the
    full-range yuvj that JPEG input would otherwise produce), capped bitrate so grain cannot explode
    file size, GOP locked to 2 s so chunk boundaries are always keyframes."""
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error",
        "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", str(fps), "-i", "-",
        "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
        "-c:v", "libx264", "-preset", "medium", "-crf", str(crf), "-pix_fmt", "yuv420p",
        "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
        "-fps_mode", "cfr", "-r", str(fps), "-video_track_timescale", str(fps * 1000),
        "-x264-params", f"keyint={fps * 2}:min-keyint={fps}:scenecut=0", "-an",
    ]
    if bitrate_kbps:
        cmd += ["-maxrate", f"{int(bitrate_kbps * 1.6)}k", "-bufsize", f"{int(bitrate_kbps * 3.2)}k"]
    return cmd + [str(out_path)]


def render_chunk(page, start_frame: int, end_frame: int, out_path: Path, fps: int, jpeg_quality: int,
                 cancel: threading.Event | None, heartbeat: Callable[[], None] | None = None,
                 on_frame: Callable[[int, int], None] | None = None, bitrate_kbps: int | None = None) -> tuple[int, float]:
    """Seek to every frame in [start_frame, end_frame) and encode a CFR chunk. Returns (frames, seconds)."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out_path.with_suffix(".partial.mp4")
    for stale in (tmp_out, out_path):
        if stale.exists():
            stale.unlink()
    cmd = _ffmpeg_chunk_command(tmp_out, fps, bitrate_kbps)
    env = dict(os.environ, TMPDIR=os.environ.get("RKF_TMPDIR", os.environ.get("TMPDIR", "/tmp")))
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    rendered, t0 = 0, time.time()
    last_beat = 0.0
    try:
        assert proc.stdin is not None
        for frame in range(start_frame, end_frame):
            if cancel is not None and cancel.is_set():
                raise JobCancelled("cancel signal observed while rendering")
            now = time.time()
            if heartbeat and now - last_beat > 2.0:
                heartbeat()
                last_beat = now
            page.evaluate("(f) => window.__RKF_SEEK__(f)", frame)
            if frame % 30 == 0:
                errors = page.evaluate("() => window.__RKF_ERRORS__ || []")
                if errors:
                    raise SceneScriptError(f"Scene JavaScript error: {errors[0][:400]}")
                if on_frame:
                    on_frame(frame - start_frame, end_frame - start_frame)
            proc.stdin.write(page.screenshot(type="jpeg", quality=jpeg_quality, animations="allow", caret="hide"))
            rendered += 1
        proc.stdin.close()
        stderr = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
        code = proc.wait(timeout=300)
        if code != 0:
            raise RuntimeError(f"FFmpeg chunk encode failed (exit {code}): {stderr[-600:]}")
        tmp_out.replace(out_path)
        return rendered, time.time() - t0
    except Exception:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=10)
        if tmp_out.exists():
            tmp_out.unlink()
        raise
    finally:
        if proc.stderr:
            proc.stderr.close()


def _open_page(browser, html_path: Path, profile: AspectRatioProfile):
    context = browser.new_context(viewport={"width": profile.width, "height": profile.height}, device_scale_factor=1)
    page = context.new_page()
    page.set_default_timeout(60_000)
    errors: list[str] = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("requestfailed", lambda req: errors.append(f"resource failed: {req.url[:120]}"))
    page.goto(html_path.resolve().as_uri(), wait_until="load", timeout=60_000)
    page.wait_for_function("() => window.__RKF_READY__ === true", timeout=30_000)
    # Force every @font-face to load (unused faces stay "unloaded" until requested), then wait for
    # the FontFaceSet to settle; any face in `error` state is a hard failure (deterministic text metrics).
    page.evaluate("async () => { await Promise.all([...document.fonts].map((f) => f.load().catch(() => null))); await document.fonts.ready; return document.fonts.size; }")
    failed = page.evaluate("() => [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family)")
    if failed:
        raise SceneScriptError(f"Fonts failed to load: {failed}")
    return context, page, errors


def render_profile_chunks(
    manifest: ProductionManifest,
    profile: AspectRatioProfile,
    job_dir: Path,
    checkpoint: CheckpointStore,
    *,
    stop_after_chunks: int | None = None,
    jpeg_quality: int | None = None,
    cache: ContentCache | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    cancel: threading.Event | None = None,
    heartbeat: Callable[[], None] | None = None,
    max_browser_restarts: int = 2,
) -> tuple[list[Path], RenderStats]:
    """Render one aspect-ratio profile in resumable chunks. Returns (ordered chunk paths, stats)."""
    from playwright.sync_api import sync_playwright  # type: ignore

    jpeg_quality = jpeg_quality or manifest.render.jpegQuality
    profile_dir = job_dir / profile.id
    chunks_dir = profile_dir / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)
    html_path = profile_dir / "composition.html"
    html_path.write_text(build_composition_html(manifest, profile), encoding="utf-8")

    chunks = build_timeline_chunks(manifest.totalFrames, manifest.render.chunkDurationSeconds, manifest.fps)
    stats = RenderStats(total_chunks=len(chunks))
    limiter = browser_limiter(manifest.render.maxParallelBrowsers)
    rendered_in_session = 0
    restarts_total = 0
    browser_errors: list[str] = []

    def emit(stage: str, **extra: Any) -> None:
        if on_progress:
            on_progress({"stage": stage, "profileId": profile.id, "profile": profile.aspectRatio,
                         "completedChunks": stats.completed_chunks, "totalChunks": stats.total_chunks,
                         "resumedChunks": stats.resumed_chunks, "cachedChunks": stats.cached_chunks, **extra})

    with limiter, sync_playwright() as p:
        browser = None
        context = None
        page = None
        page_errors: list[str] = []
        executable = detect_chromium_executable()

        def launch():
            nonlocal browser, context, page, page_errors, restarts_total
            if context:
                try:
                    context.close()
                except Exception:
                    pass
            if browser:
                try:
                    browser.close()
                except Exception:
                    pass
            kwargs: dict[str, Any] = {"headless": True, "args": list(CHROMIUM_ARGS)}
            if executable and not executable.startswith(str(Path(p.chromium.executable_path).parent)):
                kwargs["executable_path"] = executable
            browser = p.chromium.launch(**kwargs)
            context, page, page_errors = _open_page(browser, html_path, profile)
            restarts_total += 1

        emit("preparing_browser")
        launch()
        restarts_total = 0  # first launch is not a restart
        try:
            for c in chunks:
                idx = c["index"]
                existing = checkpoint.get_chunk(profile.id, idx)
                chunk_path = chunks_dir / f"chunk_{idx:04d}.mp4"
                if existing:
                    stats.completed_chunks += 1
                    stats.resumed_chunks += 1
                    emit("resuming_chunks")
                    continue
                if stop_after_chunks is not None and rendered_in_session >= stop_after_chunks:
                    break
                if cancel is not None and cancel.is_set():
                    raise JobCancelled("cancel signal observed before chunk")

                # Content-addressed cache (exact same visuals, profile, runtime & frame range).
                served_from_cache = False
                if cache is not None:
                    key = chunk_cache_key(manifest, profile, c, jpeg_quality)
                    hit = cache.lookup("chunks", key, ".mp4")
                    if hit and hit.stat().st_size > 0:
                        shutil.copy2(hit, chunk_path)
                        stats.cached_chunks += 1
                        served_from_cache = True
                        count = c["frameCount"]

                if not served_from_cache:
                    attempts = 0
                    while True:
                        attempts += 1
                        if heartbeat:
                            heartbeat()
                        try:
                            emit("rendering_chunk", chunkIndex=idx)
                            count, secs = render_chunk(page, c["startFrame"], c["endFrame"], chunk_path, manifest.fps, jpeg_quality, cancel, heartbeat,
                                                       on_frame=(lambda done, total, idx=idx: emit("rendering_chunk", chunkIndex=idx, chunkProgress=round(done / max(total, 1), 3))), bitrate_kbps=profile.bitrateKbps)
                            late = page.evaluate("() => (window.__RKF_ERRORS__ || []).concat(window.__RKF_PAGEERRORS__ || [])")
                            if late:
                                raise SceneScriptError(f"Scene JavaScript error: {str(late[0])[:400]}")
                            if page_errors and any("pageerror" in e or "Error" in e for e in page_errors):
                                raise SceneScriptError(f"Page error during chunk: {page_errors[0][:400]}")
                            stats.frames += count
                            stats.render_seconds += secs
                            break
                        except (JobCancelled, SceneScriptError):
                            raise
                        except Exception as err:  # browser crash / pipe break → relaunch and retry chunk
                            if attempts > max_browser_restarts:
                                raise BrowserCrash(f"Chromium crashed repeatedly while rendering chunk {idx}: {err}") from err
                            browser_errors.append(str(err)[:200])
                            stats.browser_restarts += 1
                            restarts_total += 1
                            emit("browser_restarted", attempt=attempts, error=str(err)[:120])
                            time.sleep(0.5 * attempts)
                            launch()

                digest = sha256_file(chunk_path)
                checkpoint.mark_chunk_done(profile.id, idx, chunk_path, digest, count)
                stats.completed_chunks += 1
                if served_from_cache:
                    pass
                else:
                    stats.rendered_chunks += 1
                    rendered_in_session += 1
                    if cache is not None:
                        cache.store("chunks", chunk_cache_key(manifest, profile, c, jpeg_quality), ".mp4", chunk_path)
                emit("chunk_complete", chunkIndex=idx)
        finally:
            if context:
                try:
                    context.close()
                except Exception:
                    pass
            if browser:
                try:
                    browser.close()
                except Exception:
                    pass

    ordered: list[Path] = []
    for c in chunks:
        entry = checkpoint.get_chunk(profile.id, c["index"])
        if entry:
            ordered.append(Path(entry["path"]))
        else:
            break
    stats.browser_restarts = restarts_total
    stats.errors = browser_errors + browser_errors
    return ordered, stats
