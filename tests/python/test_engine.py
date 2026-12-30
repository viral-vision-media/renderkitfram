"""renderkitfram production-plane tests. Unit tests are fast; tests marked `real` launch actual
Chromium + FFmpeg and verify real decoded output with FFprobe (no mocks, no simulated success)."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import numpy as np
import pytest

from renderkitfram_engine import ALLOWED_FPS, DEFAULT_FPS, ENGINE_VERSION, SAMPLE_RATE
from renderkitfram_engine.audio import (
    MOODS, SFX_KINDS, adapter_status, mix_master_audio, provider_availability, synthesize_bgm_stem,
    synthesize_narration_and_srt, synthesize_sfx_stem,
)
from renderkitfram_engine.audio import sfx as sfx_lib
from renderkitfram_engine.audio.adapters import FAUST_MASTER_DSP, build_csound_score, build_supercollider_score, dispatch_bgm
from renderkitfram_engine.browser_renderer import chunk_cache_key, detect_chromium_executable
from renderkitfram_engine.checkpoint import CheckpointStore
from renderkitfram_engine.creative import build_composition_html
from renderkitfram_engine.manifest import (
    ProductionManifest, build_timeline_chunks, format_srt_timestamp, resolve_profile, verify_timeline,
)
from renderkitfram_engine.media_engine import framemd5
from renderkitfram_engine.pipeline import run_production_pipeline
from renderkitfram_engine.plugins import CATEGORIES, detect_capabilities, discover_runtime_plugins
from renderkitfram_engine.qc_engine import measure_loudness, run_strict_qc

def _try(name: str) -> bool:
    try:
        __import__(name)
        return True
    except Exception:
        return False


HAS_CHROMIUM = detect_chromium_executable() is not None and _try("playwright")


def make_manifest(duration_s: float = 2.0, *, profiles=("16:9",), fps: int = DEFAULT_FPS, voiceover: bool = False, scenes=None, system: str = "aurora", chunk_s: float = 1.0, kinds=("kinetic_title", "big_stat")) -> ProductionManifest:
    frames = int(round(duration_s * fps))
    half = frames // 2
    scenes = scenes or [
        {"id": "s1", "index": 0, "kind": kinds[0], "title": "Renderkit <Studio>", "subtitle": "UNIT TEST", "body": "First scene copy.", "startFrame": 0, "durationFrames": half, "endFrame": half, "energy": 0.9, "seed": 11},
        {"id": "s2", "index": 1, "kind": kinds[1], "title": "Closing", "subtitle": "DONE", "body": "Second scene copy.", "startFrame": half, "durationFrames": frames - half, "endFrame": frames, "energy": 0.7, "seed": 12,
         "visual": {"statValue": 60, "statUnit": "FPS", "statLabel": "frames"}},
    ]
    return ProductionManifest.model_validate({
        "projectId": "proj_test", "title": "Unit Test Film", "brief": "Testing deterministic rendering and mastering.", "fps": fps,
        "durationSeconds": duration_s, "totalFrames": frames, "style": {"visualSystem": system},
        "profiles": [resolve_profile(p, fps).model_dump(mode="json") for p in profiles], "scenes": scenes,
        "render": {"chunkDurationSeconds": chunk_s, "maxParallelBrowsers": 1},
        "audio": {
            "bgm": {"enabled": True, "mood": "electronic_pulse", "bpm": 120, "key": "Dmin", "volumeDb": -12},
            "sfx": [{"id": "s1", "kind": "impact", "frame": 0, "durationSeconds": 0.4, "volumeDb": -8, "reason": "open"},
                    {"id": "s2", "kind": "whoosh", "frame": max(1, half - 6), "durationSeconds": 0.35, "volumeDb": -8, "reason": "transition"},
                    {"id": "s3", "kind": "reveal_chime", "frame": half + 8, "durationSeconds": 0.4, "volumeDb": -8, "reason": "reveal"}],
            "narration": {"enabled": voiceover, "provider": "auto", "generateSubtitles": True,
                          "segments": [{"id": "n1", "sceneId": "s1", "text": "Hello from the renderkitfram test suite.", "startFrame": 4, "endFrame": half - 4}]},
        },
        "output": {"format": "mp4", "generateThumbnail": True, "generatePreview": False, "preserveStems": False, "generateQaFrames": True},
    })


# ------------------------------------------------------------------ timeline / manifest

@pytest.mark.parametrize("fps", ALLOWED_FPS)
def test_integer_timeline_math_for_every_allowed_fps(fps):
    m = make_manifest(2.0, fps=fps)
    assert m.fps == fps
    assert m.totalAudioSamples == m.totalFrames * (SAMPLE_RATE // fps)
    assert m.samples_per_frame * fps == SAMPLE_RATE
    chunks = build_timeline_chunks(m.totalFrames, 1.0, fps)
    assert chunks[-1]["endFrame"] == m.totalFrames
    assert chunks[-1]["endSample"] == m.totalAudioSamples


def test_platform_default_is_strict_60_and_800_samples_per_frame():
    assert DEFAULT_FPS == 60
    m = make_manifest(1.0)
    assert m.samples_per_frame == 800
    assert m.totalAudioSamples == 48000


def test_timeline_rejects_gaps_and_unknown_fps():
    with pytest.raises(ValueError):
        verify_timeline(120, [{"startFrame": 0, "durationFrames": 60, "endFrame": 60}, {"startFrame": 61, "durationFrames": 59, "endFrame": 120}])
    with pytest.raises(ValueError):
        ProductionManifest.model_validate({**make_manifest(1.0).model_dump(mode="json"), "fps": 29})


def test_profiles_cover_mandatory_formats_and_custom():
    for key, (w, h, mode) in {"16:9": (1920, 1080, "wide"), "9:16": (1080, 1920, "vertical"), "1:1": (1080, 1080, "square"), "4:5": (1080, 1350, "tall"), "16:9@4k": (3840, 2160, "wide")}.items():
        p = resolve_profile(key)
        assert (p.width, p.height, p.layoutMode, p.fps) == (w, h, mode, 60)
    c = resolve_profile({"width": 1281, "height": 721})
    assert c.width % 2 == 0 and c.height % 2 == 0 and c.fps == 60


def test_srt_timestamps():
    assert format_srt_timestamp(0.0) == "00:00:00,000"
    assert format_srt_timestamp(65.25) == "00:01:05,250"


# ------------------------------------------------------------------ audio

def test_sfx_library_synthesizes_every_kind_exactly():
    for kind in SFX_KINDS:
        clip = sfx_lib.synthesize_sfx(kind, 0.3, seed=3)
        assert clip.shape == (int(round(0.3 * SAMPLE_RATE)), 2), kind
        assert np.isfinite(clip).all(), kind
        assert float(np.max(np.abs(clip))) <= 0.981, kind
    assert sfx_lib.resolve_kind("chime") == "reveal_chime" and sfx_lib.resolve_kind("nonsense") == "whoosh"


def test_sfx_stem_places_cues_on_exact_sample_positions(tmp_path: Path):
    m = make_manifest(1.0)
    m.audio.sfx = [type(m.audio.sfx[0])(id="x", kind="impact", frame=30, durationSeconds=0.1, volumeDb=0, reason="t")]
    out = tmp_path / "sfx.wav"
    synthesize_sfx_stem(m, out)
    import soundfile as sf

    data, _ = sf.read(str(out), always_2d=True)
    assert len(data) == m.totalAudioSamples
    assert np.abs(data[: 30 * 800 - 200]).max() < 1e-9  # silence until the cue's exact sample
    assert np.abs(data[30 * 800 :]).max() > 0.05


@pytest.mark.parametrize("mood", MOODS)
def test_bgm_composer_every_mood_exact_length(tmp_path: Path, mood):
    m = make_manifest(1.5)
    m.audio.bgm.mood = mood
    out = tmp_path / "bgm.wav"
    info = synthesize_bgm_stem(m, out)
    import soundfile as sf

    data, _ = sf.read(str(out), always_2d=True)
    assert len(data) == m.totalAudioSamples and data.shape[1] == 2
    assert np.isfinite(data).all() and float(np.max(np.abs(data))) > 0.01
    assert info["source"] == "procedural" or info.get("fallbackReason")


def test_bgm_external_engine_unavailable_reports_fallback(tmp_path: Path):
    m = make_manifest(1.0)
    m.audio.bgm.source = "supercollider"
    out = tmp_path / "bgm.wav"
    info = synthesize_bgm_stem(m, out)
    if adapter_status()["supercollider"]["available"]:
        assert info["source"] == "supercollider"
    else:
        assert info["source"] == "procedural" and "not installed" in info["fallbackReason"]


def test_narration_bus_and_captions(tmp_path: Path):
    m = make_manifest(3.0, voiceover=True)
    out, srt, report = synthesize_narration_and_srt(m, tmp_path / "nar.wav", tmp_path / "c.srt")
    import soundfile as sf

    data, _ = sf.read(str(out), always_2d=True)
    assert len(data) == m.totalAudioSamples
    assert report["provider"] in ("kokoro", "espeak-ng", "piper")
    assert report["segments"][0]["status"] == "ok"
    assert float(np.max(np.abs(data))) > 1e-3, "narration must actually contain speech"
    assert srt and srt.exists() and "-->" in srt.read_text()
    assert report["captionFiles"] and Path(report["captionFiles"][-1]).suffix == ".vtt"


def test_mixer_normalizes_loudness_and_reports_sync(tmp_path: Path):
    m = make_manifest(3.0, voiceover=True)
    a = tmp_path / "a"
    bgm = synthesize_bgm_stem(m, a / "bgm.wav") and a / "bgm.wav"
    sfx = a / "sfx.wav"
    synthesize_sfx_stem(m, sfx)
    nar = a / "nar.wav"
    synthesize_narration_and_srt(m, nar, a / "c.srt")
    stats = mix_master_audio(m, bgm, sfx, nar, a / "master.wav")
    assert stats["samples"] == m.totalAudioSamples
    assert stats["normalization"]["normalized"] and stats["normalization"]["withinTarget"]
    assert stats["normalization"]["after"]["truePeakDb"] <= -1.2
    assert stats["ducked"] is True
    assert stats["clippingDetected"] is False


def test_loudness_meter_reads_real_file(tmp_path: Path):
    wav = tmp_path / "tone.wav"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "1", "-ac", "2", str(wav)], check=True)
    m = measure_loudness(wav)
    assert m["integratedLufs"] is not None and -40 < m["integratedLufs"] < -3


# ------------------------------------------------------------------ creative / composition

@pytest.mark.parametrize("system", ["aurora", "paper", "blueprint", "cinema", "neon", "minimal", "organic", "mono", "gradient_mesh"])
@pytest.mark.parametrize("profile", ["16:9", "9:16"])
def test_composition_html_is_self_contained_and_layout_aware(system, profile):
    m = make_manifest(1.0, system=system, kinds=("kinetic_title", "outro_cta"))
    p = resolve_profile(profile)
    html = build_composition_html(m, p)
    assert "@font-face" in html and "data:font/woff2;base64," in html
    assert "window.__RKF_SEEK__" in html and "window.__RKF_READY__" in html
    assert f'"width":{p.width}' in html.replace(" ", "")  # profile embedded
    assert "<script>window.__RKF_MANIFEST__" in html
    assert 'http://' not in html and "https://" not in html.split("<script>")[-1]  # no remote fetches in runtime
    assert "\\u003c" in html  # embedded text cannot close the script element
    assert html.count("<script>") == 2 and html.count("</script>") == 2


def test_chunk_cache_key_changes_with_visual_inputs():
    m = make_manifest(1.0)
    p = m.profiles[0]
    c = build_timeline_chunks(m.totalFrames, 1.0)[0]
    base = chunk_cache_key(m, p, c, 92)
    assert chunk_cache_key(m, p, c, 90) != base  # jpeg quality
    m2 = make_manifest(1.0, system="paper")
    assert chunk_cache_key(m2, p, c, 92) != base  # visual system
    assert chunk_cache_key(m, resolve_profile("9:16"), c, 92) != base  # profile


# ------------------------------------------------------------------ checkpoint

def test_checkpoint_roundtrip_and_cleanup(tmp_path: Path):
    cp = CheckpointStore(tmp_path)
    f = tmp_path / "chunk_0000.mp4"
    f.write_bytes(b"mp4")
    cp.mark_chunk_done("p", 0, f, "abc", 60)
    cp2 = CheckpointStore(tmp_path)
    assert cp2.get_chunk("p", 0)["frameCount"] == 60
    assert len(cp2.chunks_for("p")) == 1
    f.unlink()
    assert CheckpointStore(tmp_path).get_chunk("p", 0) is None  # missing file invalidates the checkpoint
    cp.mark_format_done("p", {"videoPath": str(f)})
    assert cp.format_done("p") is None


# ------------------------------------------------------------------ QC against synthetic media

def _synthetic(tmp_path: Path, fps: int, seconds: float = 1.0) -> Path:
    out = tmp_path / f"synthetic_{fps}.mp4"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x256:rate=%d" % fps, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", str(seconds), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(fps), "-fps_mode", "cfr", "-c:a", "aac", "-ac", "2", "-ar", "48000", str(out)], check=True)
    return out


def test_qc_passes_real_60fps_file_and_fails_30fps(tmp_path: Path):
    prof = resolve_profile({"width": 320, "height": 256})
    ok = run_strict_qc(_synthetic(tmp_path, 60), prof, 60, 60, loudness_target=None)
    assert ok["passed"] and ok["videoChecks"]["decodedFrames"] == 60 and ok["videoChecks"]["isExactFps"]
    bad = run_strict_qc(_synthetic(tmp_path, 30), prof, 60, 60)
    assert not bad["passed"] and any("CFR violation" in h for h in bad["hardFailures"])
    short = run_strict_qc(_synthetic(tmp_path, 60), prof, 600, 60)
    assert not short["passed"] and any("frame count" in h for h in short["hardFailures"])


# ------------------------------------------------------------------ real rendering

@pytest.mark.skipif(not HAS_CHROMIUM, reason="Chromium/Playwright not available")
def test_real_render_exact_cfr_frames(tmp_path: Path):
    m = make_manifest(1.0, profiles=({"width": 320, "height": 180},), voiceover=True, chunk_s=0.5)
    report = run_production_pipeline(m, tmp_path)
    assert report["status"] == "COMPLETED", report
    entry = next(iter(report["formats"].values()))
    qc = entry["qc"]
    assert qc["videoChecks"]["decodedFrames"] == 60 and qc["videoChecks"]["isCfr60"]
    assert qc["videoChecks"]["pixelFormat"] == "yuv420p" and qc["videoChecks"]["blackSeconds"] == 0
    assert Path(entry["thumbnailPath"]).exists() and qc["qaFrames"]
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate,avg_frame_rate", "-of", "csv=p=0", entry["videoPath"]], capture_output=True, text=True).stdout.strip()
    assert probe.rstrip(",") == "60/1,60/1"


@pytest.mark.skipif(not HAS_CHROMIUM, reason="Chromium/Playwright not available")
def test_real_checkpoint_resume_does_not_rerender_finished_chunks(tmp_path: Path):
    m = make_manifest(2.0, profiles=({"width": 320, "height": 180},), chunk_s=0.5)  # 2 x 1 s chunks (1 s minimum)
    first = run_production_pipeline(m, tmp_path, stop_after_chunks=1)
    assert first["status"] == "PARTIALLY_COMPLETED"
    entry = next(iter(first["formats"].values()))
    assert entry["completedChunks"] == 1 and entry["status"] == "PARTIAL_CHECKPOINT"
    second = run_production_pipeline(m, tmp_path)
    assert second["status"] == "COMPLETED"
    stats = next(iter(second["formats"].values()))["chunkStats"]
    assert stats["resumedChunks"] == 1 and stats["renderedChunks"] == 1
    assert stats["completedChunks"] == 2


@pytest.mark.skipif(not HAS_CHROMIUM, reason="Chromium/Playwright not available")
def test_real_render_is_deterministic(tmp_path: Path):
    m = make_manifest(0.5, profiles=({"width": 320, "height": 180},), chunk_s=0.5)
    m.audio.bgm.enabled = False
    m.audio.sfx = []
    r1 = run_production_pipeline(m, tmp_path / "a")
    r2 = run_production_pipeline(m, tmp_path / "b")
    p1 = next(iter(r1["formats"].values()))["videoPath"]
    p2 = next(iter(r2["formats"].values()))["videoPath"]
    # x264 at a fixed CRF on identical input frames yields identical output; verify at the frame level
    assert framemd5(Path(p1)) == framemd5(Path(p2))


# ------------------------------------------------------------------ plugins

def test_plugin_registry_covers_ten_categories_with_real_status():
    res = discover_runtime_plugins()
    assert len(CATEGORIES) == 10 and set(res["categories"]) == set(CATEGORIES)
    ids = {p["id"]: p["status"] for p in res["plugins"]}
    assert ids["encoding.ffmpeg-native"] == "available" and ids["qa.ffprobe-strict"] == "available"
    assert ids["browser.chromium-playwright"] == ("available" if HAS_CHROMIUM else "unavailable")
    assert "chromium" in detect_capabilities() or not HAS_CHROMIUM


def test_engine_adapters_generate_real_programs_and_fall_back():
    m = make_manifest(2.0)
    csd = build_csound_score(m)
    assert csd.startswith("f0 ") and "i1 0.0000" in csd and "i2 0.0000" in csd
    sc = build_supercollider_score(m)
    assert "\\s_new, \\rkfpad" in sc and "\\n_set" in sc
    assert "process" in FAUST_MASTER_DSP and "stdfaust.lib" in FAUST_MASTER_DSP
    m.audio.bgm.source = "csound"
    d = dispatch_bgm(m, Path("/nonexistent/x.wav"), Path("/nonexistent"))
    assert d["available"] in (True, False) and d["source"] in ("csound", "procedural")


def test_engine_version_is_reported():
    assert ENGINE_VERSION == "2.0.0"
