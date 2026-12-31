"""
Execute REAL renderkitfram acceptance tests (A-F) using headless Chromium, Playwright,
procedural 48 kHz audio (BGM + >=3 SFX cues + offline narration), FFmpeg, and strict FFprobe QC.

Every single output is actually rendered and verified — zero mocks.  Usage:
    PYTHONPATH=engines python3 scripts/run-acceptance-tests.py
Exit code 0 only when every check passes.
"""
from __future__ import annotations

import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engines"))

from renderkitfram_engine import DEFAULT_FPS, SAMPLE_RATE, SAMPLES_PER_FRAME  # noqa: E402
from renderkitfram_engine.manifest import ProductionManifest, resolve_profile  # noqa: E402
from renderkitfram_engine.pipeline import run_production_pipeline  # noqa: E402

OUT_ROOT = ROOT / "renders" / "acceptance"


def build_showcase_manifest(project_id: str, title: str, duration_s: float, profiles, voiceover: bool = True, chunk_s: float = 2.0) -> ProductionManifest:
    """A validated manifest in the current schema (see tests/python/test_engine.py::make_manifest)."""
    frames = int(round(duration_s * DEFAULT_FPS))
    half = frames // 2
    scenes = [
        {"id": "scene_01", "index": 0, "kind": "kinetic_title", "title": title, "subtitle": "PURE-GENERATIVE 60 FPS CLOUD STUDIO",
         "body": "One MCP connection turns creative briefs into verified 60 FPS motion graphics with stereo audio.",
         "startFrame": 0, "durationFrames": half, "endFrame": half, "transitionIn": "fade", "transitionDurationFrames": 18, "energy": 0.9, "seed": 101},
        {"id": "scene_02", "index": 1, "kind": "data_infographic", "title": "Frame-Accurate Production", "subtitle": "CHROMIUM · PLAYWRIGHT · FFMPEG",
         "body": "Locked 60 FPS constant frame rate synced to exact 48 kHz stereo audio (800 samples per frame).",
         "startFrame": half, "durationFrames": frames - half, "endFrame": frames, "transitionIn": "zoom_through", "transitionDurationFrames": 18, "energy": 0.82, "seed": 202,
         "visual": {"metrics": [{"label": "Frame Rate", "value": 60, "unit": "FPS"}, {"label": "Audio Clock", "value": 48, "unit": "kHz"},
                               {"label": "SFX Cues", "value": 4, "unit": "cues"}, {"label": "QC Score", "value": 100, "unit": "pts"}]}},
    ]
    doc = {
        "projectId": project_id, "title": title, "brief": "Real acceptance verification film for renderkitfram.", "topic": title,
        "durationSeconds": duration_s, "totalFrames": frames, "fps": DEFAULT_FPS, "style": {"visualSystem": "cinema"},
        "profiles": [resolve_profile(p, DEFAULT_FPS).model_dump(mode="json") for p in profiles], "scenes": scenes,
        "render": {"chunkDurationSeconds": chunk_s, "maxParallelBrowsers": 1},
        "audio": {
            "bgm": {"enabled": True, "mood": "electronic_pulse", "bpm": 124, "key": "Dmin", "volumeDb": -11.0, "fadeInSeconds": 0.4, "fadeOutSeconds": 0.6},
            "sfx": [
                {"id": "sfx_01", "kind": "impact", "frame": 0, "durationSeconds": 0.6, "volumeDb": -6.0, "reason": "Opening title impact"},
                {"id": "sfx_02", "kind": "whoosh", "frame": max(1, half - 6), "durationSeconds": 0.45, "volumeDb": -7.0, "reason": "Scene transition whoosh"},
                {"id": "sfx_03", "kind": "reveal_chime", "frame": half + 8, "durationSeconds": 0.5, "volumeDb": -8.0, "reason": "Infographic reveal chime"},
                {"id": "sfx_04", "kind": "sub_drop", "frame": max(1, frames - 28), "durationSeconds": 0.65, "volumeDb": -9.0, "reason": "Outro resolution drop"},
            ],
            "narration": {"enabled": voiceover, "provider": "auto" if voiceover else "none", "generateSubtitles": voiceover, "segments": [
                {"id": "nar_01", "sceneId": "scene_01", "text": "Welcome to renderkitfram, the sixty frames per second cloud video studio.", "startFrame": 6, "endFrame": half - 8},
                {"id": "nar_02", "sceneId": "scene_02", "text": "Every frame and audio sample is verified with F F probe.", "startFrame": half + 8, "endFrame": frames - 8},
            ] if voiceover else []},
        },
        "output": {"format": "mp4", "generateThumbnail": True, "generatePreview": True, "previewDurationSeconds": min(4.0, duration_s), "preserveStems": True, "generateQaFrames": True},
    }
    return ProductionManifest.model_validate(doc)


def qc_line(pid: str, entry: dict) -> str:
    qc = entry["qc"]
    return f"  [{pid}] {entry['resolution']} CFR60={qc['videoChecks'].get('isCfr60')} fps={qc['videoChecks'].get('fps')} sync={qc['audioChecks'].get('syncDeltaMs')}ms score={qc['score']} passed={qc['passed']}"


def main() -> int:
    OUT_ROOT.mkdir(parents=True, exist_ok=True)
    summary: dict[str, object] = {}
    SAMPLES_PER_FRAME  # documented constant: the timeline is 800 samples per frame at 60 FPS
    assert SAMPLE_RATE == 48000, SAMPLE_RATE

    print("=== TESTS A, B & C: Landscape 16:9 + Portrait 9:16 + Audio (BGM + 4 SFX + Narration) ===")
    m_ab = build_showcase_manifest("rkf_showcase_v1", "renderkitfram", duration_s=6.0, profiles=["16:9", "9:16"], voiceover=True, chunk_s=3.0)
    rep_ab = run_production_pipeline(m_ab, OUT_ROOT / "tests_abc", jpeg_quality=88)
    summary["tests_abc"] = rep_ab
    print("  status:", rep_ab["status"], "elapsed:", rep_ab["resourceUsage"].get("elapsedSeconds") if isinstance(rep_ab.get("resourceUsage"), dict) else rep_ab.get("elapsedSeconds"), "s")
    for pid, entry in rep_ab["formats"].items():
        print(qc_line(pid, entry))

    print("\n=== TESTS D & E: Chunked Long-Form (12s = 720 frames, 6 chunks) + Interrupted Recovery ===")
    m_de = build_showcase_manifest("rkf_recovery_v1", "Chunked Recovery Test", duration_s=12.0, profiles=["16:9"], voiceover=False, chunk_s=2.0)
    de_dir = OUT_ROOT / "tests_de"
    part1 = run_production_pipeline(m_de, de_dir, stop_after_chunks=2, jpeg_quality=82)
    print("  Pass 1 (simulated interrupt after 2 chunks):", part1["status"], part1["formats"].get("landscape_1080p60", {}).get("chunkStats"))
    part2 = run_production_pipeline(m_de, de_dir, stop_after_chunks=None, jpeg_quality=82)
    print("  Pass 2 (resumed from checkpoint):", part2["status"], part2["formats"]["landscape_1080p60"]["chunkStats"])
    summary["test_de_interrupt"] = part1
    summary["test_de_resumed"] = part2

    print("\n=== TEST F: Concurrent Multi-Job Execution (2 parallel 60 FPS jobs) ===")
    m_f1 = build_showcase_manifest("rkf_parallel_1", "Parallel Job Alpha", 3.0, ["1:1"], voiceover=False, chunk_s=3.0)
    m_f2 = build_showcase_manifest("rkf_parallel_2", "Parallel Job Beta", 3.0, ["4:5"], voiceover=False, chunk_s=3.0)
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(run_production_pipeline, m_f1, OUT_ROOT / "test_f1", jpeg_quality=84)
        f2 = pool.submit(run_production_pipeline, m_f2, OUT_ROOT / "test_f2", jpeg_quality=84)
        r1, r2 = f1.result(), f2.result()
    print(f"  Parallel elapsed: {time.time() - t0:.2f}s | Job1={r1['status']} (1:1) | Job2={r2['status']} (4:5)")
    summary["test_f_parallel"] = {"job1": r1, "job2": r2}

    (OUT_ROOT / "acceptance_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    resumed = part2["formats"]["landscape_1080p60"].get("chunkStats", {}).get("resumedChunks")
    all_ok = (
        rep_ab["status"] == "COMPLETED"
        and part1["status"] == "PARTIALLY_COMPLETED"
        and part2["status"] == "COMPLETED"
        and resumed == 2
        and r1["status"] == "COMPLETED"
        and r2["status"] == "COMPLETED"
    )
    print("\n=== ALL ACCEPTANCE TESTS PASSED ===" if all_ok else f"\n=== SOME ACCEPTANCE TESTS FAILED === (resumedChunks={resumed})")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
