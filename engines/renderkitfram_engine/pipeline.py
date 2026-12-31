"""End-to-end production pipeline (the production plane's unit of work).

Stages: validate → audio (BGM + SFX + narration in parallel) → mix/master → visual rendering per
aspect-ratio profile (resumable chunks, one process per profile when parallelism is enabled) →
FFmpeg assembly → FFprobe QC → derivatives (thumbnail, preview, QA frames, captions) → report.

Long jobs call `on_event` with stage/progress/heartbeat events so a worker can report to the control
plane; `cancel_event` stops between frames; every stage is checkpointed so an interrupted job resumes
without re-rendering finished chunks."""
from __future__ import annotations

import hashlib
import json
import os
import resource
import time
import traceback
from concurrent.futures import ThreadPoolExecutor, wait, as_completed
from pathlib import Path
from typing import Any, Callable

from .audio import (
    measure_loudness,
    analyze_score,
    mix_master_audio,
    synthesize_bgm_stem,
    synthesize_narration_and_srt,
    synthesize_sfx_stem,
)
from .browser_renderer import JobCancelled, render_profile_chunks
from .cache import ContentCache, sha256_file
from . import ENGINE_VERSION
from .checkpoint import CheckpointStore
from .manifest import AspectRatioProfile, ProductionManifest, build_timeline_chunks, engine_fingerprint
from .media_engine import concat_and_mux_master, extract_qa_frames, contact_sheet, extract_thumbnail, generate_preview_clip
from .qc_engine import run_strict_qc

STAGE_PERCENT = {"validate": 2, "audio": 10, "mix": 18, "render": 80, "assemble": 88, "qc": 95, "derive": 100}


class Reporter:
    """Fan-out for pipeline events: callback + progress.json + heartbeat file."""

    def __init__(self, job_dir: Path, on_event: Callable[[dict[str, Any]], None] | None = None, heartbeat: Callable[[], None] | None = None):
        self.job_dir = job_dir
        self.on_event = on_event
        self.heartbeat_fn = heartbeat
        self.last_emit = 0.0

    def emit(self, type_: str, stage: str, message: str = "", percent: float | None = None, **extra: Any) -> None:
        ev = {"type": type_, "stage": stage, "message": message, "percent": percent, "ts": time.time(), **extra}
        if percent is not None:
            tmp = self.job_dir / "progress.json.tmp"
            tmp.write_text(json.dumps(ev, indent=1), encoding="utf-8")
            tmp.replace(self.job_dir / "progress.json")
        if self.on_event:
            try:
                self.on_event(ev)
            except Exception:
                pass

    def heartbeat(self) -> None:
        now = time.time()
        if self.heartbeat_fn:
            self.heartbeat_fn()
        if now - self.last_emit > 2.0:
            self.last_emit = now
            (self.job_dir / "heartbeat").write_text(str(now), encoding="utf-8")


def _die_with_parent() -> None:
    """Children of the render pool are killed by the kernel when the daemon dies (PR_SET_PDEATHSIG), so a
    daemon that is killed mid-render leaves no orphan Chromium/FFmpeg processes racing the resumed job."""
    try:
        import ctypes
        import signal

        ctypes.CDLL("libc.so.6", use_errno=True).prctl(1, signal.SIGKILL)  # PR_SET_PDEATHSIG = 1
    except Exception:
        pass  # non-Linux or restricted: the parent check in on_progress still applies


def _render_profile_worker(args: tuple[dict[str, Any], str]) -> dict[str, Any]:
    """Runs in a child process: render one profile's chunks; progress is shared through a json file."""
    payload, progress_path = args
    parent_pid = os.getppid()
    _die_with_parent()
    manifest = ProductionManifest.model_validate(payload["manifest"])
    profile = AspectRatioProfile.model_validate(payload["profile"])
    job_dir = Path(payload["job_dir"])
    checkpoint = CheckpointStore(job_dir)
    cache = ContentCache(Path(payload["cache_dir"])) if payload.get("cache_dir") else None
    cancel_path = job_dir / "CANCEL"

    def on_progress(info: dict[str, Any]) -> None:
        Path(progress_path).write_text(json.dumps({**info, "ts": time.time()}), encoding="utf-8")
        if cancel_path.exists():
            raise JobCancelled("cancel requested")
        if os.getppid() != parent_pid:
            # the parent died: stop rendering instead of racing the resumed job for the same directory
            raise JobCancelled("parent render process exited")

    paths, stats = render_profile_chunks(
        manifest, profile, job_dir, checkpoint, stop_after_chunks=payload.get("stop_after_chunks"), cache=cache,
        on_progress=on_progress, heartbeat=lambda: None,
    )
    return {"profile": profile.id, "chunks": [str(p) for p in paths], "stats": stats.as_dict()}


def run_production_pipeline(
    manifest: ProductionManifest,
    output_dir: Path,
    *,
    stop_after_chunks: int | None = None,
    jpeg_quality: int | None = None,
    on_event: Callable[[dict[str, Any]], None] | None = None,
    heartbeat: Callable[[], None] | None = None,
    cancel_event: Any | None = None,
    cache_dir: Path | None = None,
    skip_render: bool = False,
) -> dict[str, Any]:
    started = time.time()
    cpu0 = resource.getrusage(resource.RUSAGE_SELF)
    output_dir.mkdir(parents=True, exist_ok=True)
    # The checkpoint belongs to one cut of the film: re-rendering an edited manifest into the same directory
    # must never hand back the previous cut's chunks, audio or finished formats as if they were new.
    # (the score analysis the pipeline writes back into the manifest is derived, not an input: it is excluded)
    cut = manifest.model_dump(exclude={"contentHash", "createdAt"}, mode="json")
    cut["audio"]["analysis"] = None
    cut_hash = hashlib.sha256(f"{json.dumps(cut, sort_keys=True, separators=(',', ':'))}:{engine_fingerprint()}".encode("utf-8")).hexdigest()[:32]
    checkpoint = CheckpointStore(output_dir, manifest_hash=cut_hash)
    rep = Reporter(output_dir, on_event, heartbeat)
    cache = ContentCache(cache_dir) if cache_dir else None

    def cancelled() -> bool:
        return bool(cancel_event is not None and cancel_event.is_set()) or (output_dir / "CANCEL").exists()

    def wait_workers(futs: list[Any], payloads: list[tuple[dict[str, Any], str]], total_units: int, base_pct: float, span_pct: float) -> dict[str, dict[str, Any]]:
        """Collect child processes while relaying their per-profile progress to the reporter."""
        results: dict[str, dict[str, Any]] = {}
        done_units = 0
        progress_files = {pl[0]["profile"]["id"]: Path(pl[1]) for pl in payloads}
        units_by_id = {pl[0]["profile"]["id"]: pl[0]["chunks_total"] for pl in payloads}
        fut_by_id = {pl[0]["profile"]["id"]: f for pl, f in zip(payloads, futs)}
        pending = set(futs)
        while pending:
            just = [f for f in pending if f.done()]
            for f in just:
                pid = next(k for k, ff in fut_by_id.items() if ff is f)
                results[pid] = f.result()
                done_units += units_by_id[pid]
                pending.discard(f)
            units_done = done_units
            for pid, p in progress_files.items():
                try:
                    info = json.loads(p.read_text(encoding="utf-8"))
                    if pid not in results:
                        units_done += info.get("completedChunks", 0)
                except Exception:
                    pass
            if cancelled():
                for f in pending:
                    f.cancel()
                raise JobCancelled("cancel requested")
            rep.emit("progress", "render", f"Rendering {len(pending)} profile(s)", base_pct + span_pct * units_done / max(total_units, 1))
            rep.heartbeat()
            if not just:
                time.sleep(1.0)
        return results

    try:
        # ---------------- 1. validate
        rep.emit("stage", "validate", f"Validating {manifest.fps} FPS / 48 kHz integer timeline ({manifest.totalFrames} frames)", STAGE_PERCENT["validate"])
        (output_dir / "manifest.json").write_text(json.dumps(manifest.model_dump(mode="json"), indent=2), encoding="utf-8")
        if stop_after_chunks is not None:
            checkpoint.state["metadata"]["testStopAfterChunks"] = stop_after_chunks
        checkpoint.save()

        # ---------------- 2. audio
        audio_dir = output_dir / "audio"
        audio_dir.mkdir(parents=True, exist_ok=True)
        bgm_wav, sfx_wav, nar_wav = audio_dir / "bgm.wav", audio_dir / "sfx.wav", audio_dir / "narration.wav"
        srt_path = audio_dir / "captions.srt"
        master_wav = audio_dir / "master_48k.wav"
        bgm_info: dict[str, Any] = {}
        sfx_info: dict[str, Any] = {}
        nar_report: dict[str, Any] = {}
        audio_stats: dict[str, Any] = {}

        if checkpoint.get_audio("master"):
            master_wav = checkpoint.get_audio("master") or master_wav
            srt_path = checkpoint.get_audio("srt") or srt_path
            audio_stats = checkpoint.state.get("metadata", {}).get("audioStats", {})
            bgm_info = checkpoint.state.get("metadata", {}).get("bgm", {})
            sfx_info = checkpoint.state.get("metadata", {}).get("sfx", {})
            nar_report = checkpoint.state.get("metadata", {}).get("narration", {})
            manifest.audio.analysis = checkpoint.state.get("metadata", {}).get("analysis") or None
            rep.emit("stage", "audio", "Audio already produced (checkpoint) — skipping synthesis", STAGE_PERCENT["mix"])
        else:
            rep.emit("stage", "audio", "Synthesizing BGM, SFX cues and narration", STAGE_PERCENT["audio"])
            with ThreadPoolExecutor(max_workers=3) as pool:
                f_bgm = pool.submit(synthesize_bgm_stem, manifest, bgm_wav, audio_dir / "work")
                f_sfx = pool.submit(synthesize_sfx_stem, manifest, sfx_wav)
                f_nar = pool.submit(synthesize_narration_and_srt, manifest, nar_wav, srt_path)
                # A long film's audio (10 min of score, hundreds of cues, dozens of narration segments) can take
                # minutes: keep the gateway lease alive and report progress while the stems are synthesised.
                pending = {f_bgm, f_sfx, f_nar}
                while pending:
                    _, pending = wait(pending, timeout=5.0)
                    if cancelled():
                        for f in pending:
                            f.cancel()
                        raise JobCancelled("cancel requested")
                    if pending:
                        rep.emit("progress", "audio", "Synthesizing score, sound effects and narration", STAGE_PERCENT["audio"] + 2)
                    rep.heartbeat()
                bgm_info = f_bgm.result()
                sfx_info = f_sfx.result()
                _, srt_out, nar_report = f_nar.result()
                srt_path = srt_out or srt_path
            rep.emit("stage", "mix", f"Mixing and normalizing to {manifest.audio.master.targetLufs} LUFS", STAGE_PERCENT["mix"])
            audio_stats = mix_master_audio(manifest, bgm_wav, sfx_wav, nar_wav, master_wav)
            if getattr(manifest.render, "audioReactive", True) and manifest.audio.bgm.enabled and bgm_info.get("samples"):
                rep.emit("stage", "analysis", "Analysing the score for audio-reactive visuals")
                try:
                    manifest.audio.analysis = analyze_score(bgm_wav, manifest.fps, manifest.totalFrames, beats=bgm_info.get("beats"), bpm=bgm_info.get("bpm"))
                except Exception as exc:  # analysis is an enhancement: visuals still render without it
                    rep.emit("warning", "analysis", f"score analysis skipped: {type(exc).__name__}: {str(exc)[:160]}")
            else:
                manifest.audio.analysis = None
            audio_stats.update({
                "narrationSegments": sum(1 for s in nar_report.get("segments", []) if s.get("status") == "ok"),
                "narrationProvider": nar_report.get("provider", "none"),
                "sfxCueCount": sfx_info.get("cues", 0), "targetLufs": manifest.audio.master.targetLufs,
            })
            checkpoint.set_audio("bgm", bgm_wav)
            checkpoint.set_audio("sfx", sfx_wav)
            checkpoint.set_audio("narration", nar_wav)
            checkpoint.set_audio("master", master_wav)
            if srt_path and srt_path.exists():
                checkpoint.set_audio("srt", srt_path)
            dropped = checkpoint.drop_formats()  # a master muxed with the previous audio is not a master of this audio
            if dropped:
                rep.emit("warning", "audio", f"{dropped} finished format(s) invalidated: the audio was regenerated, they are assembled again")
            checkpoint.state["metadata"].update({"audioStats": audio_stats, "bgm": bgm_info, "sfx": sfx_info, "narration": nar_report, "analysis": manifest.audio.analysis})
            checkpoint.save()

        # ---------------- 3. visual rendering per profile
        formats_out: dict[str, Any] = {}
        profiles = manifest.profiles
        if skip_render:
            for profile in profiles:
                entry = checkpoint.format_done(profile.id)
                if entry:
                    formats_out[profile.id] = entry
        else:
            n_chunks = len(build_timeline_chunks(manifest.totalFrames, manifest.render.chunkDurationSeconds, manifest.fps))
            chunks_total = len(profiles) * n_chunks
            pending_profiles = [p for p in profiles if not checkpoint.format_done(p.id)]
            if pending_profiles:
                rep.emit("stage", "render", f"Rendering {len(pending_profiles)} aspect-ratio profile(s) with Chromium/Playwright at {manifest.fps} FPS", STAGE_PERCENT["mix"])
                payloads = []
                for profile in pending_profiles:
                    prog = output_dir / profile.id / "profile_progress.json"
                    payloads.append(({"manifest": manifest.model_dump(mode="json"), "profile": profile.model_dump(mode="json"), "job_dir": str(output_dir),
                                      "cache_dir": str(cache_dir) if cache_dir else None, "stop_after_chunks": stop_after_chunks,
                                      "chunks_total": n_chunks}, str(prog)))
                import multiprocessing
                from concurrent.futures import ProcessPoolExecutor

                workers = min(manifest.render.maxParallelBrowsers, len(payloads))
                with ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context("spawn")) as ex:
                    render_results = wait_workers([ex.submit(_render_profile_worker, a) for a in payloads], payloads, chunks_total, STAGE_PERCENT["mix"], STAGE_PERCENT["render"] - STAGE_PERCENT["mix"])
            else:
                render_results = {}
            checkpoint.refresh()  # the children recorded their chunk entries on disk
            rep.emit("stage", "assemble", "Assembling final masters with FFmpeg", STAGE_PERCENT["assemble"])

            for profile in profiles:
                entry = checkpoint.format_done(profile.id)
                if entry:
                    formats_out[profile.id] = entry
                    continue
                res = render_results.get(profile.id) or {}
                chunk_paths = [Path(p) for p in res.get("chunks", [])] or [Path(e["path"]) for e in checkpoint.valid_chunks(profile.id)]
                total_chunks = n_chunks
                if len(chunk_paths) < total_chunks:
                    formats_out[profile.id] = {"profileId": profile.id, "aspectRatio": profile.aspectRatio, "status": "PARTIAL_CHECKPOINT",
                                              "completedChunks": len(chunk_paths), "totalChunks": total_chunks, "chunkStats": res.get("stats")}
                    continue
                profile_dir = output_dir / profile.id
                final_mp4 = profile_dir / f"{manifest.projectId}_{profile.id}.mp4"
                assembly = concat_and_mux_master(chunk_paths, master_wav, final_mp4, profile, fps=manifest.fps, total_frames=manifest.totalFrames, srt_path=srt_path if srt_path.exists() else None)
                audio_stats["expectedChunks"] = audio_stats["completedChunks"] = total_chunks  # all chunks verified present before assembly
                rep.emit("stage", "qc", f"Running FFprobe QC on {profile.aspectRatio} master", STAGE_PERCENT["qc"])
                qc = run_strict_qc(final_mp4, profile, manifest.totalFrames, manifest.fps, audio_stats=audio_stats,
                                   narration_expected=manifest.audio.narration.enabled, render_errors=res.get("stats", {}).get("errors"),
                                   srt_path=srt_path if srt_path.exists() else None, loudness_target=manifest.audio.master.targetLufs,
                                   qa_dir=profile_dir / "qa" if manifest.output.generateQaFrames else None)
                qc["assembly"] = assembly
                (profile_dir / "qc_report.json").write_text(json.dumps(qc, indent=2), encoding="utf-8")
                rep.emit("stage", "derive", f"Deriving thumbnail/preview for {profile.aspectRatio}", STAGE_PERCENT["qc"] + 3)
                thumb = extract_thumbnail(final_mp4, profile_dir / f"{manifest.projectId}_{profile.id}_thumb.jpg", at_seconds=manifest.output.thumbnailSeconds if manifest.output.thumbnailSeconds is not None else min(1.0, manifest.seconds * 0.3)) if manifest.output.generateThumbnail else None
                preview = generate_preview_clip(final_mp4, profile_dir / f"{manifest.projectId}_{profile.id}_preview.mp4", min(manifest.output.previewDurationSeconds, manifest.seconds), manifest.fps) if manifest.output.generatePreview else None
                formats_out[profile.id] = {
                    "profileId": profile.id, "aspectRatio": profile.aspectRatio, "resolution": profile.resolution, "layoutMode": profile.layoutMode,
                    "status": "COMPLETED" if qc["passed"] else "QC_FAILED", "videoPath": str(final_mp4), "videoSha256": sha256_file(final_mp4),
                    "videoSizeBytes": final_mp4.stat().st_size, "thumbnailPath": str(thumb) if thumb else None, "previewPath": str(preview) if preview else None,
                    "qcReportPath": str(profile_dir / "qc_report.json"), "qc": qc, "chunkStats": res.get("stats"),
                }
                checkpoint.mark_format_done(profile.id, formats_out[profile.id])

        # ---------------- 4. report
        all_passed = all(f.get("status") == "COMPLETED" for f in formats_out.values()) and len(formats_out) == len(profiles)
        interrupted = any(f.get("status") == "PARTIAL_CHECKPOINT" for f in formats_out.values())
        cpu1 = resource.getrusage(resource.RUSAGE_SELF)
        usage = {
            "elapsedSeconds": round(time.time() - started, 2), "cpuSecondsSelf": round((cpu1.ru_utime - cpu0.ru_utime) + (cpu1.ru_stime - cpu0.ru_stime), 2),
            "peakRssMiBChildren": round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024, 1), "peakRssMiBSelf": round(cpu1.ru_maxrss / 1024, 1),
        }
        report = {
            "projectId": manifest.projectId, "title": manifest.title, "fps": manifest.fps, "frames": manifest.totalFrames, "durationSeconds": round(manifest.seconds, 3),
            "status": "CANCELLED" if cancelled() else "PARTIALLY_COMPLETED" if interrupted else "COMPLETED" if all_passed else "QC_FAILED",
            "engineVersion": ENGINE_VERSION, "audioMasterPath": str(master_wav), "captionsPath": str(srt_path) if srt_path and srt_path.exists() else None,
            "audio": {"stats": audio_stats, "bgm": bgm_info, "sfx": sfx_info, "narration": nar_report}, "formats": formats_out, "resourceUsage": usage,
        }
        (output_dir / "production_report.json").write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
        return report
    except JobCancelled as err:
        rep.emit("cancelled", "render", str(err))
        return {"projectId": manifest.projectId, "title": manifest.title, "fps": manifest.fps, "status": "CANCELLED", "message": str(err), "formats": {}}
    except Exception as err:
        rep.emit("failed", "pipeline", f"{type(err).__name__}: {err}", error=traceback.format_exc()[-1500:])
        raise
    finally:
        (output_dir / "heartbeat").unlink(missing_ok=True)
