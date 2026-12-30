from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from .audio_engine import (
    mix_master_audio,
    synthesize_bgm_stem,
    synthesize_narration_and_srt,
    synthesize_sfx_stem,
)
from .browser_renderer import render_profile_chunks
from .cache import sha256_file
from .checkpoint import CheckpointStore
from .manifest import ProductionManifest
from .media_engine import concat_and_mux_master, extract_thumbnail, generate_preview_clip
from .qc_engine import run_strict_qc


def run_production_pipeline(
    manifest: ProductionManifest,
    output_dir: Path,
    *,
    stop_after_chunks: int | None = None,
    jpeg_quality: int = 92,
) -> dict[str, Any]:
    """
    Execute the complete end-to-end 60 FPS video production pipeline:
    1. Validate strict locked 60 FPS + 48 kHz integer clock
    2. Synthesize BGM + >=3 timed SFX cues + optional narration (with SRT captions) in parallel
    3. Mix stereo 48 kHz master audio with sidechain ducking & soft limiting
    4. Render each requested aspect ratio profile in resumable checkpoints via Chromium + Playwright
    5. Concatenate chunks & mux final H.264/AAC MP4 via FFmpeg
    6. Generate thumbnail & preview clip
    7. Run strict FFprobe QC verification (hard-fail on non-60 FPS or sync violation!)
    """
    started = time.time()
    manifest.validate_locked_60fps()
    output_dir.mkdir(parents=True, exist_ok=True)
    checkpoint = CheckpointStore(output_dir)

    # Save manifest snapshot
    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest.model_dump(), indent=2), encoding="utf-8")

    # Stage 1: Audio Production (BGM + SFX + Narration)
    audio_dir = output_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    bgm_wav = audio_dir / "bgm.wav"
    sfx_wav = audio_dir / "sfx.wav"
    nar_wav = audio_dir / "narration.wav"
    srt_path = audio_dir / "captions.srt"
    master_wav = audio_dir / "master_48k.wav"

    nar_provider = "none"
    srt_out: Path | None = None
    audio_stats: dict[str, Any] = {}

    if not checkpoint.get_audio("master"):
        with ThreadPoolExecutor(max_workers=3) as pool:
            f_bgm = pool.submit(synthesize_bgm_stem, manifest, bgm_wav)
            f_sfx = pool.submit(synthesize_sfx_stem, manifest, sfx_wav)
            f_nar = pool.submit(synthesize_narration_and_srt, manifest, nar_wav, srt_path)
            f_bgm.result()
            f_sfx.result()
            _, srt_out, nar_provider = f_nar.result()

        audio_stats = mix_master_audio(manifest, bgm_wav, sfx_wav, nar_wav, master_wav)
        audio_stats["narrationProvider"] = nar_provider
        checkpoint.set_audio("bgm", bgm_wav)
        checkpoint.set_audio("sfx", sfx_wav)
        checkpoint.set_audio("narration", nar_wav)
        checkpoint.set_audio("master", master_wav)
        if srt_out:
            checkpoint.set_audio("srt", srt_out)
        checkpoint.state["metadata"]["audioStats"] = audio_stats
        checkpoint.save()
    else:
        master_wav = checkpoint.get_audio("master") or master_wav
        srt_out = checkpoint.get_audio("srt")
        audio_stats = checkpoint.state.get("metadata", {}).get("audioStats", {})

    # Stage 2: Visual Rendering + Muxing + Strict FFprobe QC per Aspect-Ratio Profile
    formats_out: dict[str, Any] = {}
    all_passed = True
    interrupted = False

    for profile in manifest.profiles:
        chunk_paths, chunk_stats = render_profile_chunks(
            manifest,
            profile,
            output_dir,
            checkpoint,
            stop_after_chunks=stop_after_chunks,
            jpeg_quality=jpeg_quality,
        )

        if chunk_stats["completedChunks"] < chunk_stats["totalChunks"]:
            interrupted = True
            formats_out[profile.id] = {
                "profileId": profile.id,
                "aspectRatio": profile.aspectRatio,
                "status": "PARTIAL_CHECKPOINT",
                "chunkStats": chunk_stats,
            }
            continue

        profile_dir = output_dir / profile.id
        final_mp4 = profile_dir / f"{manifest.projectId}_{profile.id}.mp4"
        concat_and_mux_master(
            chunk_paths,
            master_wav,
            final_mp4,
            profile,
            expected_duration_seconds=manifest.durationSeconds,
            srt_path=srt_out if srt_out and srt_out.exists() else None,
        )

        thumb_path: Path | None = None
        if manifest.output.generateThumbnail:
            thumb_path = extract_thumbnail(
                final_mp4,
                profile_dir / f"{manifest.projectId}_{profile.id}_thumb.jpg",
                at_seconds=min(1.0, manifest.durationSeconds * 0.3),
            )

        preview_path: Path | None = None
        if manifest.output.generatePreview:
            preview_path = generate_preview_clip(
                final_mp4,
                profile_dir / f"{manifest.projectId}_{profile.id}_preview.mp4",
                max_seconds=manifest.output.previewDurationSeconds,
            )

        qc = run_strict_qc(final_mp4, profile, manifest.durationSeconds, audio_stats=audio_stats)
        if not qc["passed"]:
            all_passed = False

        qc_path = profile_dir / "qc_report.json"
        qc_path.write_text(json.dumps(qc, indent=2), encoding="utf-8")

        result_entry = {
            "profileId": profile.id,
            "aspectRatio": profile.aspectRatio,
            "resolution": f"{profile.width}x{profile.height}",
            "status": "COMPLETED" if qc["passed"] else "QC_FAILED",
            "videoPath": str(final_mp4),
            "videoSha256": sha256_file(final_mp4),
            "videoSizeBytes": final_mp4.stat().st_size,
            "thumbnailPath": str(thumb_path) if thumb_path else None,
            "previewPath": str(preview_path) if preview_path else None,
            "qcReportPath": str(qc_path),
            "qc": qc,
            "chunkStats": chunk_stats,
        }
        checkpoint.mark_format_done(profile.id, result_entry)
        formats_out[profile.id] = result_entry

    elapsed = round(time.time() - started, 2)
    report = {
        "projectId": manifest.projectId,
        "title": manifest.title,
        "status": "PARTIALLY_COMPLETED" if interrupted else ("COMPLETED" if all_passed else "QC_FAILED"),
        "elapsedSeconds": elapsed,
        "fpsLocked": manifest.fps,
        "audioStats": audio_stats,
        "audioMasterPath": str(master_wav),
        "captionsPath": str(srt_out) if srt_out else None,
        "formats": formats_out,
    }
    report_path = output_dir / "production_report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report
