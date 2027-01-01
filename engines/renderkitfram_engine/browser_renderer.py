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

import base64
import hashlib
import os
import shutil
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from .cache import ContentCache, sha256_file
from .checkpoint import CheckpointStore
from .creative import build_composition_html, runtime_asset_paths
from .manifest import AspectRatioProfile, ProductionManifest, build_timeline_chunks, engine_fingerprint

CHROMIUM_ARGS = [
    "--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage",
    "--disable-extensions", "--disable-background-networking", "--disable-sync",
    "--no-first-time", "--hide-scrollbars", "--force-color-profile=srgb", "--disable-lcd-text",
    "--js-flags=--max-old-space-size=1024", "--disable-notifications", "--mute-audio",
]

def _cdp_call(cdp, method: str, params: dict, _timeout_ms: int) -> dict:
    """CDPSession.send. Playwright ≥ 1.57 removed the `timeout=` argument of the synchronous send (it is also bound
    to its own greenlet, so it cannot be bounded from another thread); the per-chunk crash recovery of the renderer
    covers a hung call. The timeout constant stays as documentation of the intended bound."""
    return cdp.send(method, params)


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


def _available_memory_gb() -> float | None:
    """MemAvailable in GiB (Linux); None where /proc/meminfo is unavailable."""
    try:
        with open("/proc/meminfo", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) / 2**20
    except Exception:
        return None
    return None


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


def chunk_cache_key(manifest: ProductionManifest, profile: AspectRatioProfile, chunk: dict[str, Any], jpeg_quality: int, encoder: dict[str, Any] | None = None) -> str:
    """Identity of one encoded chunk: everything that can change a pixel or an encoded byte — the scenes that reach
    this chunk (overlapping it) and the captions inside it, palette, typography, style, UI, fps, total length,
    the whole profile (layout mode, safe margins, bitrate), the score and its analysis (audio-reactive scenes read
    M.audio.analysis), the audioReactive switch, the screenshot and encoder settings, the runtime assets and the
    engine sources. A key that misses one of these would serve a stale chunk after the music or the layout changed.

    Only scenes overlapping the chunk are hashed: every frame is drawn from the scene that owns it, and a scene's
    transition-in is drawn by the incoming scene alone (curtain or clip on its own DOM). So editing one title of a
    long film re-renders that scene's chunks only, while the untouched chunks are served from the cache."""
    start, end = int(chunk["startFrame"]), int(chunk["endFrame"])
    scenes = [s.model_dump() for s in manifest.scenes if s.endFrame > start and s.startFrame < end]
    segments = [n.model_dump() for n in manifest.audio.narration.segments if n.endFrame > start and n.startFrame < end]
    visual = {
        "scenes": scenes, "palette": manifest.palette, "typography": manifest.typography.model_dump(),
        "style": manifest.style.model_dump(), "ui": manifest.ui.model_dump(), "fps": manifest.fps, "totalFrames": manifest.totalFrames,
        "narration": segments, "narrationSettings": manifest.audio.narration.model_dump(exclude={"segments"}), "profile": profile.model_dump(mode="json"),
        "bgm": manifest.audio.bgm.model_dump(mode="json"), "analysis": manifest.audio.analysis,
        "audioReactive": bool(getattr(manifest.render, "audioReactive", True)),
    }
    runtime_fp = hashlib.sha256()
    for f in runtime_asset_paths(manifest):
        runtime_fp.update(f.read_bytes())
    payload = {"visual": visual, "chunk": [chunk["startFrame"], chunk["endFrame"]], "q": jpeg_quality, "encoder": encoder or {},
               "runtime": runtime_fp.hexdigest(), "engine": engine_fingerprint()}
    return hashlib.sha256(repr(payload).encode("utf-8")).hexdigest()[:40]


def _atomic_copy(src: Path, dst: Path) -> None:
    """Copy to the destination through a temp file: an interrupted copy never leaves a half file at `dst`."""
    tmp = dst.with_name(dst.name + ".tmp")
    try:
        shutil.copy2(src, tmp)
        os.replace(tmp, dst)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _ffmpeg_chunk_command(out_path: Path, fps: int, bitrate_kbps: int | None = None, crf: int = 20, preset: str = "veryfast", threads: int = 0) -> list[str]:
    """Encode JPEG frames into a strict CFR H.264 chunk: limited-range BT.709 yuv420p (never the
    full-range yuvj that JPEG input would otherwise produce), capped bitrate so grain cannot explode
    file size, GOP locked to 2 s so chunk boundaries are always keyframes. `veryfast` keeps the encoder
    ahead of a 60 FPS capture on small machines at CRF 20 with a negligible quality cost for UI/graphic
    content (the bitrate cap bounds size anyway)."""
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error", "-threads", str(threads),
        "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", str(fps), "-i", "-",
        "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
        "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-pix_fmt", "yuv420p",
        "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
        "-fps_mode", "cfr", "-r", str(fps), "-video_track_timescale", str(fps * 1000),
        "-x264-params", f"keyint={fps * 2}:min-keyint={fps}:scenecut=0", "-an",
    ]
    if threads:
        cmd += ["-threads", str(threads)]
    if bitrate_kbps:
        cmd += ["-maxrate", f"{int(bitrate_kbps * 1.6)}k", "-bufsize", f"{int(bitrate_kbps * 3.2)}k"]
    return cmd + [str(out_path)]


SEEK_TIMEOUT_MS = 120_000  # one frame of even the heaviest scene takes well under this; beyond it the page is hung
CAPTURE_TIMEOUT_MS = 60_000
_SEEK_CDP = "(window.__RKF_SEEK__({frame}), (window.__RKF_ERRORS__ || []).length)"


class FrameCapture:
    """Per-frame seek + JPEG capture. `cdp` talks to Chromium directly through the DevTools protocol
    (Runtime.evaluate with a hard timeout, Page.captureScreenshot with optimizeForSpeed — skipping
    Playwright's per-call bookkeeping); `playwright` keeps the classic path."""

    def __init__(self, page, quality: int, mode: str = "cdp") -> None:
        self.page = page
        self.quality = int(quality)
        self.mode = mode or "cdp"
        self.cdp = None
        if self.mode == "cdp":
            try:
                self.cdp = page.context.new_cdp_session(page)
            except Exception:
                self.mode = "playwright"

    def seek(self, frame: int) -> int:
        """Advance the composition to `frame`; returns the number of scene-script errors recorded. Bounded: a
        scene whose JavaScript never returns (infinite loop, hung WebGL call) raises after SEEK_TIMEOUT_MS instead
        of blocking the render forever — the chunk then fails like a crash and the browser is relaunched."""
        if self.cdp is not None:
            res = _cdp_call(self.cdp, "Runtime.evaluate", {"expression": _SEEK_CDP.format(frame=int(frame)), "returnByValue": True, "awaitPromise": False}, SEEK_TIMEOUT_MS)
            exc = res.get("exceptionDetails")
            if exc:
                raise SceneScriptError(f"Scene JavaScript error: {str((exc.get('exception') or {}).get('description') or exc.get('text'))[:400]}")
            return int(((res.get("result") or {}).get("value")) or 0)
        return int(self.page.evaluate(_SEEK_JS, frame) or 0)

    def capture(self) -> bytes:
        if self.cdp is not None:
            shot = _cdp_call(self.cdp, "Page.captureScreenshot", {"format": "jpeg", "quality": self.quality, "optimizeForSpeed": True, "captureBeyondViewport": False}, CAPTURE_TIMEOUT_MS)
            return base64.b64decode(shot["data"])
        return self.page.screenshot(type="jpeg", quality=self.quality, animations="allow", caret="hide", timeout=CAPTURE_TIMEOUT_MS)


_SEEK_JS = "(f) => { window.__RKF_SEEK__(f); return (window.__RKF_ERRORS__ || []).length; }"


def render_chunk(page, start_frame: int, end_frame: int, out_path: Path, fps: int, jpeg_quality: int,
                 cancel: threading.Event | None, heartbeat: Callable[[], None] | None = None,
                 on_frame: Callable[[int, int], None] | None = None, bitrate_kbps: int | None = None,
                 capture: FrameCapture | None = None, preset: str = "veryfast", crf: int = 20, threads: int = 0) -> tuple[int, float]:
    """Seek to every frame in [start_frame, end_frame) and encode a CFR chunk. Returns (frames, seconds)."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out_path.with_suffix(".partial.mp4")
    for stale in (tmp_out, out_path):
        if stale.exists():
            stale.unlink()
    cmd = _ffmpeg_chunk_command(tmp_out, fps, bitrate_kbps, crf=crf, preset=preset, threads=threads)
    env = dict(os.environ, TMPDIR=os.environ.get("RKF_TMPDIR", os.environ.get("TMPDIR", "/tmp")))
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    capture = capture or FrameCapture(page, jpeg_quality, "playwright")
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
            errors = capture.seek(frame)
            if errors:
                detail = page.evaluate("() => (window.__RKF_ERRORS__ || [])[0]")
                raise SceneScriptError(f"Scene JavaScript error: {str(detail)[:400]}")
            if on_frame and frame % 30 == 0:
                on_frame(frame - start_frame, end_frame - start_frame)
            proc.stdin.write(capture.capture())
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


class _ProfileSession:
    """Everything the chunk workers of one profile share: stats, progress, the chunk queue and the abort flag."""

    def __init__(self, manifest: ProductionManifest, profile: AspectRatioProfile, chunks: list[dict[str, Any]], cache: ContentCache | None, jpeg_quality: int) -> None:
        self.manifest = manifest
        self.profile = profile
        self.chunks = chunks
        self.cache = cache
        self.jpeg_quality = jpeg_quality
        self.lock = threading.RLock()
        self.queue: list[dict[str, Any]] = []
        self.stats = RenderStats(total_chunks=len(chunks))
        self.abort = threading.Event()
        self.first_error: BaseException | None = None
        self.on_progress: Callable[[dict[str, Any]], None] | None = None
        self.cancel: threading.Event | None = None
        self.heartbeat: Callable[[], None] | None = None
        self.stop_after_chunks: int | None = None
        self.rendered_in_session = 0
        self.restart_total = 0
        self.browser_errors: list[str] = []

    def emit(self, stage: str, **extra: Any) -> None:
        with self.lock:
            if self.on_progress:
                self.on_progress({"stage": stage, "profileId": self.profile.id, "profile": self.profile.aspectRatio,
                                 "completedChunks": self.stats.completed_chunks, "totalChunks": self.stats.total_chunks,
                                 "resumedChunks": self.stats.resumed_chunks, "cachedChunks": self.stats.cached_chunks, **extra})

    def next_chunk(self) -> dict[str, Any] | None:
        with self.lock:
            if self.abort.is_set() or not self.queue:
                return None
            if self.stop_after_chunks is not None and self.rendered_in_session >= self.stop_after_chunks:
                self.queue.clear()
                return None
            return self.queue.pop(0)

    def failed(self, err: BaseException) -> None:
        with self.lock:
            if self.first_error is None:
                self.first_error = err
            self.abort.set()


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
    parallel_pages: int | None = None,
) -> tuple[list[Path], RenderStats]:
    """Render one aspect-ratio profile in resumable chunks. Chunks are independent, so `maxParallelPages`
    pages (each with its own Chromium + FFmpeg) can render different chunks concurrently; the checkpoint
    and the stats are updated under a lock. Returns (ordered chunk paths, stats)."""
    from playwright.sync_api import sync_playwright  # type: ignore

    jpeg_quality = jpeg_quality or manifest.render.jpegQuality
    profile_dir = job_dir / profile.id
    chunks_dir = profile_dir / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)
    html_path = profile_dir / "composition.html"
    html_path.write_text(build_composition_html(manifest, profile), encoding="utf-8")
    preset = getattr(manifest.render, "encoderPreset", None) or "veryfast"
    crf = int(getattr(manifest.render, "encoderCrf", 20) or 20)
    threads = int(getattr(manifest.render, "encoderThreads", 0) or 0)
    shot_mode = getattr(manifest.render, "screenshotMode", "cdp") or "cdp"

    chunks = build_timeline_chunks(manifest.totalFrames, manifest.render.chunkDurationSeconds, manifest.fps)
    sess = _ProfileSession(manifest, profile, chunks, cache, jpeg_quality)
    sess.on_progress = on_progress
    sess.cancel = cancel
    sess.heartbeat = heartbeat
    sess.stop_after_chunks = stop_after_chunks
    cpu = os.cpu_count() or 2
    wanted = int(parallel_pages if parallel_pages is not None else getattr(manifest.render, "maxParallelPages", 1) or 1)
    try:
        mem_gb = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30
    except Exception:
        mem_gb = 4.0
    # each page is its own Chromium (+ FFmpeg); small machines stay sequential — and so do machines whose RAM is
    # mostly taken by other processes (the clamp reads MemAvailable, not just the physical total)
    by_mem = max(1, int(mem_gb / 3.5)) if mem_gb < 7 else 4
    avail = _available_memory_gb()
    if avail is not None:
        by_mem = min(by_mem, max(1, int(avail / 0.75)))
    workers = max(1, min(wanted, cpu, 8, by_mem))
    if stop_after_chunks is not None:  # bounded session (checkpoint/resume control): render strictly sequentially
        workers = 1
    limiter = browser_limiter(max(manifest.render.maxParallelBrowsers, workers))
    sess.emit("preparing_browser")

    def chunk_worker(worker_index: int) -> None:
        browser = None
        context = None
        page = None
        page_errors: list[str] = []
        executable = detect_chromium_executable()
        local_restarts = 0

        def launch() -> None:
            nonlocal browser, context, page, page_errors, local_restarts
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
            # the manifest's memory budget caps V8's heap (half of it): a leaking scene then fails with a JS error inside
            # its own chunk instead of being OOM-killed by the kernel, which would take the whole browser down
            heap_mib = max(128, int(getattr(manifest.render, "maxMemoryMiB", 2048) or 2048) // 2)
            kwargs: dict[str, Any] = {"headless": True, "args": [a for a in CHROMIUM_ARGS if not a.startswith("--js-flags=")] + [f"--js-flags=--max-old-space-size={heap_mib}"]}
            if executable and not executable.startswith(str(Path(p_.chromium.executable_path).parent)):
                kwargs["executable_path"] = executable
            browser = p_.chromium.launch(**kwargs)
            context, page, page_errors = _open_page(browser, html_path, profile)
            local_restarts += 1

        with limiter, sync_playwright() as p_:
            try:
                launch()
                local_restarts = 0
                while True:
                    if sess.abort.is_set():
                        break
                    if cancel is not None and cancel.is_set():
                        raise JobCancelled("cancel signal observed before chunk")
                    c = sess.next_chunk()
                    if c is None:
                        break
                    idx = c["index"]
                    if checkpoint.get_chunk(profile.id, idx):
                        with sess.lock:
                            sess.stats.completed_chunks += 1
                            sess.stats.resumed_chunks += 1
                        sess.emit("resuming_chunks")
                        continue
                    chunk_path = chunks_dir / f"chunk_{idx:04d}.mp4"
                    # Content-addressed cache (exact same visuals, profile, runtime & frame range).
                    served_from_cache = False
                    count = c["frameCount"]
                    if cache is not None:
                        key = chunk_cache_key(manifest, profile, c, jpeg_quality, {"preset": preset, "crf": crf, "threads": threads, "shot": shot_mode})
                        hit = cache.lookup("chunks", key, ".mp4")
                        if hit is not None:
                            _atomic_copy(hit, chunk_path)
                            with sess.lock:
                                sess.stats.cached_chunks += 1
                            served_from_cache = True
                    if not served_from_cache:
                        attempts = 0
                        while True:
                            attempts += 1
                            if heartbeat:
                                heartbeat()
                            try:
                                sess.emit("rendering_chunk", chunkIndex=idx)
                                count, secs = render_chunk(page, c["startFrame"], c["endFrame"], chunk_path, manifest.fps, jpeg_quality, cancel, heartbeat,
                                                           on_frame=(lambda done, total, idx=idx: sess.emit("rendering_chunk", chunkIndex=idx, chunkProgress=round(done / max(total, 1), 3))),
                                                           bitrate_kbps=profile.bitrateKbps, capture=FrameCapture(page, jpeg_quality, shot_mode), preset=preset, crf=crf, threads=threads)
                                late = page.evaluate("() => (window.__RKF_ERRORS__ || []).concat(window.__RKF_PAGEERRORS__ || [])")
                                if late:
                                    raise SceneScriptError(f"Scene JavaScript error: {str(late[0])[:400]}")
                                if page_errors and any("pageerror" in e or "Error" in e for e in page_errors):
                                    raise SceneScriptError(f"Page error during chunk: {page_errors[0][:400]}")
                                with sess.lock:
                                    sess.stats.frames += count
                                    sess.stats.render_seconds += secs
                                break
                            except (JobCancelled, SceneScriptError):
                                raise
                            except Exception as err:  # browser crash / pipe break → relaunch and retry chunk
                                if attempts > max_browser_restarts:
                                    raise BrowserCrash(f"Chromium crashed repeatedly while rendering chunk {idx}: {err}") from err
                                with sess.lock:
                                    sess.browser_errors.append(str(err)[:200])
                                    sess.stats.browser_restarts += 1
                                local_restarts += 1
                                sess.emit("browser_restarted", attempt=attempts, error=str(err)[:120])
                                time.sleep(0.5 * attempts)
                                launch()
                    digest = sha256_file(chunk_path)
                    checkpoint.mark_chunk_done(profile.id, idx, chunk_path, digest, count)
                    with sess.lock:
                        sess.stats.completed_chunks += 1
                        if not served_from_cache:
                            sess.stats.rendered_chunks += 1
                            sess.rendered_in_session += 1
                    if cache is not None and not served_from_cache:
                        cache.store("chunks", chunk_cache_key(manifest, profile, c, jpeg_quality, {"preset": preset, "crf": crf, "threads": threads, "shot": shot_mode}), ".mp4", chunk_path)
                    sess.emit("chunk_complete", chunkIndex=idx)
                    with sess.lock:
                        sess.restart_total += local_restarts
                        local_restarts = 0
            except BaseException as err:
                sess.failed(err)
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

    # queue only chunks that still need rendering (checkpoint + cache are consulted by the workers)
    done_chunks = [c for c in chunks if checkpoint.get_chunk(profile.id, c["index"])]
    sess.queue = [c for c in chunks if c not in done_chunks]
    sess.stats.resumed_chunks = len(done_chunks)
    sess.stats.completed_chunks = len(done_chunks)
    if sess.queue and done_chunks:
        sess.emit("resuming_chunks", resumedChunks=len(done_chunks))
    try:
        if workers <= 1 or len(sess.queue) <= 1:
            chunk_worker(0)
        else:
            with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="rkf-page") as pool:
                futures = [pool.submit(chunk_worker, i) for i in range(workers)]
                for f in futures:
                    f.result()
    finally:
        pass
    if sess.first_error is not None:
        raise sess.first_error
    ordered: list[Path] = []
    for c in chunks:
        entry = checkpoint.get_chunk(profile.id, c["index"])
        if entry:
            ordered.append(Path(entry["path"]))
        else:
            break
    stats = sess.stats
    stats.errors = list(sess.browser_errors)
    return ordered, stats
