"""renderkitfram engine CLI — used by sandboxes, CI and local development.

    rkf health | plugins | render | qc | worker | benchmark | bootstrap-check
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from . import ENGINE_VERSION
from .manifest import AspectRatioProfile, ProductionManifest, STANDARD_PROFILES, resolve_profile
from .pipeline import run_production_pipeline


def _print(data, indent: int = 2) -> None:
    print(json.dumps(data, indent=indent, default=str))


def _load_manifest(path: str) -> ProductionManifest:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return ProductionManifest.model_validate(data)


def _benchmark(args: argparse.Namespace) -> int:
    """Real throughput measurements on this host (frames/s, audio, encode, QC) — no promises until measured."""
    from .browser_renderer import detect_chromium_executable, render_chunk_to_mp4
    from .qc_engine import run_strict_qc
    from .plugins import discover_runtime_plugins
    from .media_engine import concat_and_mux_master

    results: list[dict] = []
    profiles = [p for p in args.profiles.split(",") if p]
    for prof_key in profiles:
        for fps in [int(x) for x in args.fps.split(",")]:
            profile = resolve_profile(prof_key, fps)
            frames = min(args.frames, int(args.seconds * fps))
            manifest = ProductionManifest.model_validate(_demo_manifest(f"bench_{profile.id}_{fps}", frames, fps, profile.model_dump(mode="json")))
            import tempfile

            with tempfile.TemporaryDirectory() as tmp:
                tmp = Path(tmp)
                from .audio import mix_master_audio, synthesize_bgm_stem, synthesize_narration_and_srt, synthesize_sfx_stem

                audio_dir = tmp / "audio"
                t0 = time.time()
                bgm = synthesize_bgm_stem(manifest, audio_dir / "bgm.wav", audio_dir / "w")
                sfx = synthesize_sfx_stem(manifest, audio_dir / "sfx.wav")
                nar_wav, srt, _ = synthesize_narration_and_srt(manifest, audio_dir / "nar.wav", audio_dir / "cap.srt")
                stats = mix_master_audio(manifest, Path(bgm), Path(sfx), Path(nar_wav), audio_dir / "master.wav") if False else mix_master_audio(manifest, audio_dir / "bgm.wav", audio_dir / "sfx.wav", audio_dir / "nar.wav", audio_dir / "master.wav")
                audio_s = time.time() - t0
                from playwright.sync_api import sync_playwright
                from .creative import write_composition

                html = write_composition(manifest, profile, tmp)
                t0 = time.time()
                exe = detect_chromium_executable()
                with sync_playwright() as p:
                    kw: dict = {"headless": True, "args": ["--no-sandbox", "--disable-dev-shm-usage"]}
                    if exe and not exe.startswith(str(Path(p.chromium.executable_path).parent)):
                        kw["executable_path"] = exe
                    browser = p.chromium.launch(**kw)
                    launch_s = time.time() - t0
                    ctx = browser.new_context(viewport={"width": profile.width, "height": profile.height}, device_scale_factor=1)
                    page = ctx.new_page()
                    page.goto(html.resolve().as_uri(), wait_until="load")
                    page.wait_for_function("() => window.__RKF_READY__ === true")
                    chunk = tmp / "bench.mp4"
                    t0 = time.time()
                    render_chunk_to_mp4(page, 0, frames, chunk, fps, args.jpeg)
                    render_s = time.time() - t0
                    ctx.close()
                    browser.close()
                final = tmp / "final.mp4"
                t0 = time.time()
                concat_and_mux_master([chunk], audio_dir / "master.wav", final, profile, fps=fps, total_frames=frames)
                mux_s = time.time() - t0
                t0 = time.time()
                qc = run_strict_qc(final, profile, frames, fps, audio_stats=stats)
                qc_s = time.time() - t0
                results.append({
                    "profile": profile.id, "resolution": profile.resolution, "fps": fps, "frames": frames, "jpegQuality": args.jpeg,
                    "browserLaunchSeconds": round(launch_s, 2), "framesPerSecond": round(frames / render_s, 2), "renderSeconds": round(render_s, 2),
                    "audioSeconds": round(audio_s, 2), "muxSeconds": round(mux_s, 2), "qcSeconds": round(qc_s, 2), "realtimeFactor": round((frames / fps) / (render_s + audio_s + mux_s + qc_s), 3),
                    "qc": {"passed": qc["passed"], "score": qc["score"], "isExactFps": qc["videoChecks"].get("isExactFps"), "decodedFrames": qc["videoChecks"].get("decodedFrames")},
                })
    _print({"engineVersion": ENGINE_VERSION, "host": {"cpus": __import__("os").cpu_count()}, "plugins": discover_runtime_plugins()["available"], "results": results, "note": "Measured on this host; sandbox capacity must be benchmarked separately."})
    return 0 if all(r["qc"]["passed"] for r in results) else 1


def _demo_manifest(project_id: str, frames: int, fps: int, profile: dict | None = None) -> dict:
    from . import SAMPLE_RATE

    n = frames
    half = n // 2
    return {
        "schemaVersion": "1.1.0", "projectId": project_id, "title": "renderkitfram benchmark", "brief": "Deterministic frame rendering benchmark.",
        "style": {"visualSystem": "aurora", "motionIntensity": 0.8}, "durationSeconds": frames / fps, "totalFrames": frames, "fps": fps,
        "profiles": [profile or STANDARD_PROFILES["16:9"].model_dump(mode="json")],
        "scenes": [
            {"id": "s1", "index": 0, "kind": "kinetic_title", "title": "Benchmark Render", "subtitle": "DETERMINISTIC SEEK", "startFrame": 0, "durationFrames": half, "endFrame": half, "energy": 0.9, "seed": 1},
            {"id": "s2", "index": 1, "kind": "data_infographic", "title": "Throughput", "subtitle": "MEASURED", "startFrame": half, "durationFrames": n - half, "endFrame": n, "energy": 0.8, "seed": 2,
             "visual": {"metrics": [{"label": "FPS", "value": 60, "unit": ""}, {"label": "Samples", "value": 800, "unit": "/frame"}, {"label": "QC", "value": 100, "unit": ""}, {"label": "Sync", "value": 99, "unit": "%"}]}},
        ],
        "audio": {"sampleRate": SAMPLE_RATE, "channels": 2, "bgm": {"enabled": True, "mood": "electronic_pulse", "bpm": 124, "key": "Dmin", "volumeDb": -12},
                  "sfx": [{"id": "x1", "kind": "impact", "frame": 0, "timestampSeconds": 0, "durationSeconds": 0.6, "volumeDb": -8, "reason": "bench"},
                          {"id": "x2", "kind": "whoosh", "frame": max(1, half - 6), "timestampSeconds": 0, "durationSeconds": 0.45, "volumeDb": -8, "reason": "bench"},
                          {"id": "x3", "kind": "reveal_chime", "frame": half + 6, "timestampSeconds": 0, "durationSeconds": 0.5, "volumeDb": -8, "reason": "bench"}],
                  "narration": {"enabled": True, "provider": "auto", "generateSubtitles": True, "segments": [{"id": "n1", "sceneId": "s1", "text": "Benchmark narration line one.", "startFrame": 4, "endFrame": half - 4}]}},
        "output": {"format": "mp4", "generateThumbnail": False, "generatePreview": False, "preserveStems": False, "generateQaFrames": False},
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="rkf", description="renderkitfram production engine")
    sub = ap.add_subparsers(dest="command", required=True)
    sub.add_parser("health", help="Probe real plugin availability on this host")
    sub.add_parser("plugins", help="List runtime plugins across all 10 categories")
    pr = sub.add_parser("render", help="Render a ProductionManifest JSON to verified CFR MP4(s)")
    pr.add_argument("--manifest", required=True)
    pr.add_argument("--out", required=True)
    pr.add_argument("--stop-after-chunks", type=int, default=None, help="Pause after N chunks (checkpoint/recovery tests)")
    pr.add_argument("--cache-dir", default=None)
    pq = sub.add_parser("qc", help="Run strict QC on an existing MP4")
    pq.add_argument("--video", required=True)
    pq.add_argument("--profile", default="16:9")
    pq.add_argument("--frames", type=int, required=True)
    pq.add_argument("--fps", type=int, default=60)
    pw = sub.add_parser("worker", help="Run the pull-based production worker daemon")
    pw.add_argument("--gateway", required=True)
    pw.add_argument("--key", default=None)
    pw.add_argument("--worker-id", default=None)
    pw.add_argument("--name", default=None)
    pw.add_argument("--jobs-dir", default=None)
    pw.add_argument("--cache-dir", default=None)
    pw.add_argument("--no-cache", action="store_true")
    pw.add_argument("--poll-interval", type=float, default=3.0)
    pw.add_argument("--max-concurrency", type=int, default=1)
    pb = sub.add_parser("benchmark", help="Measure real render/audio/encode/QC throughput")
    pb.add_argument("--profiles", default="16:9")
    pb.add_argument("--fps", default="60")
    pb.add_argument("--seconds", type=float, default=2.0)
    pb.add_argument("--frames", type=int, default=120)
    pb.add_argument("--jpeg", type=int, default=92)
    sub.add_parser("bootstrap-check", help="Verify a prepared sandbox: tools, fonts, Chromium, FFmpeg, TTS, QC")
    args = ap.parse_args(argv)

    if args.command in ("health", "plugins", "bootstrap-check"):
        from .plugins import detect_capabilities, discover_runtime_plugins

        res = discover_runtime_plugins()
        res["capabilities"] = detect_capabilities()
        required = ("browser.chromium-playwright", "visual.generative-html", "music.procedural-dsp", "sfx.procedural-foley", "encoding.ffmpeg-native", "qa.ffprobe-strict")
        res["ready"] = all(next(p for p in res["plugins"] if p["id"] == r)["status"] == "available" for r in required)
        _print(res)
        return 0 if res["ready"] else 1

    if args.command == "render":
        manifest = _load_manifest(args.manifest)
        report = run_production_pipeline(manifest, Path(args.out), stop_after_chunks=args.stop_after_chunks, cache_dir=Path(args.cache_dir) if args.cache_dir else None,
                                        on_event=lambda ev: print(json.dumps({k: ev[k] for k in ("type", "stage", "percent", "message") if k in ev}), file=sys.stderr))
        _print(report)
        return 0 if report["status"] in ("COMPLETED", "PARTIALLY_COMPLETED") else 1

    if args.command == "qc":
        from .qc_engine import run_strict_qc

        profile = resolve_profile(args.profile, args.fps)
        res = run_strict_qc(Path(args.video), profile, args.frames, args.fps)
        _print(res)
        return 0 if res["passed"] else 1

    if args.command == "worker":
        from .worker import main as worker_main

        return worker_main(["--gateway", args.gateway] + (["--key", args.key] if args.key else []) + (["--worker-id", args.worker_id] if args.worker_id else []) + (["--name", args.name] if args.name else []) + (["--jobs-dir", args.jobs_dir] if args.jobs_dir else []) + (["--cache-dir", args.cache_dir] if args.cache_dir else []) + (["--no-cache"] if args.no_cache else []) + ["--poll-interval", str(args.poll_interval), "--max-concurrency", str(args.max_concurrency)])

    if args.command == "benchmark":
        return _benchmark(args)
    return 1


if __name__ == "__main__":
    sys.exit(main())
