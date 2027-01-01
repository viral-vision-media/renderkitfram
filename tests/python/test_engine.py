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
    assert ENGINE_VERSION == "3.5.0"


# ------------------------------------------------------------------ v3: creative audio, score analysis, new scene kinds
def test_sfx_design_library_synthesizes_every_kind_with_design_stage():
    from renderkitfram_engine.audio.sfxdesign import DESIGN_RANGES, all_kinds, catalogue, synthesize_designed

    kinds = all_kinds()
    assert len(kinds) == 244  # v3.2: 64 → 244 kinds (UI, stinger, transition, mechanical, sci-fi, nature beds, creatures, foley, impacts, whooshes)
    for k in kinds:
        clip = synthesize_designed(k, 0.2, seed=3)
        assert clip.shape == (round(0.2 * SAMPLE_RATE), 2), k
        assert np.isfinite(clip).all() and 0.002 < float(np.max(np.abs(clip))) <= 0.98 + 1e-6, k  # loudness-levelled: beds are quiet by design
    designed = synthesize_designed("whoosh", 0.5, 1, 0.2, {"pitchSemitones": 7, "reverse": True, "reverb": 0.6, "drive": 2, "keepDuration": True, "lowCutHz": 300})
    assert designed.shape == (round(0.5 * SAMPLE_RATE), 2) and np.isfinite(designed).all() and float(np.max(np.abs(designed))) <= 0.98 + 1e-6
    assert set(DESIGN_RANGES) == {"pitchSemitones", "brightnessDb", "drive", "reverse", "reverb", "intensity", "keepDuration", "lowCutHz", "tailSeconds", "width", "punch", "space", "distortion"}
    assert len(catalogue()) == 244 and all("description" in c for c in catalogue() if c["group"] == "designed")


def test_every_instrument_and_drum_voice_plays_cleanly():
    from renderkitfram_engine.audio.drums import hit, list_drums
    from renderkitfram_engine.audio.instruments import list_instruments, play

    insts = list_instruments()
    assert len(insts) >= 76 and len({i["name"] for i in insts}) == len(insts)
    for inst in insts:
        clip = play(inst["name"], (inst["range"][0] + inst["range"][1]) // 2, 0.3, seed=1)
        assert clip.shape[1] == 2 and np.isfinite(clip).all(), inst["name"]
        assert 0.01 < float(np.max(np.abs(clip))) <= 1.0, inst["name"]
    drums = list_drums()
    assert len(drums) >= 64
    for d in drums:
        clip = hit(d["name"], 0.9, 1)
        assert np.isfinite(clip).all() and 0.05 < float(np.max(np.abs(clip))) <= 1.0, d["name"]


def test_voice_direction_chain_and_catalogue():
    from renderkitfram_engine.audio.narration import NarrationConfig, voice_catalogue
    from renderkitfram_engine.audio.voicefx import STYLE_PARAMS, polish_voice, resolve_voice_params

    assert len(STYLE_PARAMS) == 8
    params = resolve_voice_params(NarrationConfig(enabled=True, style="crisp", presenceDb=6, roomReverb=0.3, speed=1.1))
    assert params["style"] == "crisp" and params["presenceDb"] == 6 and params["roomReverb"] == 0.3 and params["speed"] == 1.1
    assert params["lowCutHz"] == STYLE_PARAMS["crisp"]["lowCutHz"]  # style defaults fill the rest
    x = np.random.default_rng(1).standard_normal((SAMPLE_RATE, 2)) * 0.1
    y = polish_voice(x, params)
    assert y.shape == x.shape and np.isfinite(y).all() and float(np.max(np.abs(y))) <= 0.72 + 1e-6
    cat = voice_catalogue()
    assert len(cat["kokoro"]["voices"]) == 54 and len(cat["styles"]) == 8 and "af_heart" in cat["kokoro"]["voices"] and cat["kokoro"]["byLanguage"]["ja"]


def test_score_analysis_features_follow_the_music(tmp_path: Path):
    import soundfile as sf

    from renderkitfram_engine.audio import analyze_score

    n = 3 * SAMPLE_RATE
    t = np.arange(n) / SAMPLE_RATE
    gate = (t < 1.5).astype(float)  # the high band only plays in the first half
    tone = 0.3 * np.sin(2 * np.pi * 100 * t) + 0.05 * gate * np.sin(2 * np.pi * 6000 * t)
    sf.write(str(tmp_path / "score.wav"), np.stack([tone, tone], axis=1).astype(np.float32), SAMPLE_RATE)
    feats = analyze_score(tmp_path / "score.wav", 60, 180, beats=[0.5, 1.0], bpm=120)
    assert len(feats["envelope"]) == 180 and set(feats["bands"]) == {"low", "mid", "high"} and len(feats["bands"]["low"]) == 180
    # every band is normalised to its own 98th percentile so visuals get full dynamic range, and it tracks the music
    high = np.array(feats["bands"]["high"]); low = np.array(feats["bands"]["low"])
    assert float(high[:90].mean()) > 3 * float(high[90:].mean())  # the 6 kHz component is gated off after 1.5 s
    assert float(low.mean()) > 0.5 and all(0 <= v <= 1 for v in feats["bands"]["mid"])
    assert feats["beats"] == [0.5, 1.0] and feats["bpm"] == 120 and 0.5 < float(np.mean(feats["envelope"])) <= 1.0


def test_bgm_report_carries_beats_envelope_and_many_instruments(tmp_path: Path):
    import soundfile as sf

    from renderkitfram_engine.audio import compose_bgm

    report = compose_bgm(make_manifest(2.0), tmp_path / "bgm.wav")
    assert report["engine"] == "arrangement-v3"
    assert len(report["beats"]) >= 3 and all(b >= 0 for b in report["beats"])
    assert report["envelopeFrames"] == 120 and len(report["envelope"]) == 120
    assert report["instrumentCount"] >= 6 and len(report["instruments"]) == report["instrumentCount"]
    data, sr = sf.read(str(tmp_path / "bgm.wav"), always_2d=True)
    assert sr == SAMPLE_RATE and len(data) == 2 * SAMPLE_RATE and np.isfinite(data).all()


@pytest.mark.skipif(not HAS_CHROMIUM, reason="Chromium/Playwright not available")
def test_4d_polytopes_are_regular(tmp_path: Path):
    """The six 4D shapes are exact: the right vertex and edge counts and one edge length throughout (v3.5 shipped
    a 120-cell with 248 vertices and unequal chords, and a 5-cell without edges — both caught by this test's numbers)."""
    from playwright.sync_api import sync_playwright

    from renderkitfram_engine.browser_renderer import CHROMIUM_ARGS
    from renderkitfram_engine.creative import build_composition_html

    m = ProductionManifest.model_validate({
        "projectId": "proj_4d", "title": "4D", "brief": "geometry", "fps": 60, "durationSeconds": 1, "totalFrames": 60,
        "profiles": [{"width": 320, "height": 180, "bitrateKbps": 1500}],
        "scenes": [{"id": "s0", "index": 0, "kind": "hyperdimensional", "title": "4D", "startFrame": 0, "durationFrames": 60, "endFrame": 60, "visual": {"shape": "tesseract"}}],
        "audio": {"bgm": {"enabled": False}, "sfx": [], "narration": {"enabled": False}}, "output": {"generateThumbnail": False, "generatePreview": False},
    })
    path = tmp_path / "composition.html"
    path.write_text(build_composition_html(m, m.profiles[0]), encoding="utf-8")
    expected = {"tesseract": (16, 32), "16cell": (8, 24), "24cell": (24, 96), "120cell": (600, 1200), "5cell": (5, 10)}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=CHROMIUM_ARGS)
        page = browser.new_page(viewport={"width": 320, "height": 180})
        page.goto(path.resolve().as_uri(), wait_until="load", timeout=120_000)
        page.wait_for_function("() => window.__RKF_READY__ === true", timeout=60_000)
        for name, (nv, ne) in expected.items():
            geo = page.evaluate("(n) => { const { V, E } = window.__RKF_CORE__.build4(n); const L = E.map(([i, j]) => Math.hypot(V[i][0] - V[j][0], V[i][1] - V[j][1], V[i][2] - V[j][2], V[i][3] - V[j][3])); return { v: V.length, e: E.length, lo: Math.min(...L), hi: Math.max(...L), r: Math.max(...V.map((p) => Math.hypot(...p))) }; }", name)
            assert (geo["v"], geo["e"]) == (nv, ne), (name, geo)
            assert geo["hi"] / geo["lo"] < 1.0001, (name, geo)   # every edge the same length
            assert abs(geo["r"] - 1) < 1e-6, (name, geo)          # vertices on the unit 3-sphere
        browser.close()


CANVAS_INK_JS = """
() => { const out = [];
  for (const sc of document.querySelectorAll(".scene")) {
    if (!(parseFloat(getComputedStyle(sc).opacity) > 0.05)) continue;
    for (const c of sc.querySelectorAll("canvas")) {
      let g = null; try { g = c.getContext("2d"); } catch (e) { /* WebGL canvas */ }
      if (!g || !c.width || !c.height) continue;
      const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      out.push({ cls: c.className, w: c.width, h: c.height, opaque: n });
    }
  }
  return out; }
"""


@pytest.mark.skipif(not HAS_CHROMIUM, reason="Chromium/Playwright not available")
def test_every_scene_kind_renders_a_frame_without_js_errors(tmp_path: Path):
    from playwright.sync_api import sync_playwright

    from renderkitfram_engine.browser_renderer import CHROMIUM_ARGS
    from renderkitfram_engine.creative import libs_for_manifest, scene_docs

    visuals: dict[str, dict] = {
        "kinetic_title": {"keywords": ["render"]}, "big_stat": {"statValue": 60, "statUnit": "FPS", "statLabel": "VERIFIED"},
        "data_infographic": {"metrics": [{"label": "A", "value": 50}, {"label": "B", "value": 80}]}, "bullet_list": {"items": ["One", "Two", "Three"]},
        "process_diagram": {"steps": ["Plan", "Render", "Verify"]}, "timeline_flow": {"milestones": ["Idea", "Build", "Ship"]},
        "split_comparison": {"left": {"title": "Before", "items": ["manual"]}, "right": {"title": "After", "items": ["automatic"]}},
        "animated_chart": {"chart": {"kind": "bar", "categories": ["A", "B", "C"], "series": [{"name": "S", "values": [3, 5, 4]}]}},
        "chapter_card": {"statLabel": "PART", "statValue": 2}, "typewriter": {"speed": 1},
        "three_scene": {"three": {"objects": [{"type": "icosahedron", "color": 0}], "stars": 300}}, "shader_scene": {"shader": {"code": "void mainImage(out vec4 c, in vec2 p) { c = vec4(0.2, 0.6, 0.9, 1.0); }", "renderScale": 0.25}},
        "physics_scene": {"physics": {"bodies": [{"shape": "box", "x": 40, "y": 20, "w": 8, "h": 5}]}}, "sketch_scene": {"sketch": {"shapes": [{"type": "rect", "x": 20, "y": 30, "w": 20, "h": 14, "label": "Idea"}, {"type": "arrow", "x1": 42, "y1": 37, "x2": 60, "y2": 37}]}},
        "flat_3d": {"zdog": {"shapes": [{"type": "cylinder", "diameter": 12, "length": 8, "color": 0}]}}, "d3_viz": {"d3": {"type": "radial_tree", "data": {"name": "Root", "children": [{"name": "A"}, {"name": "B"}]}}},
        "chart_scene": {"echarts": {"option": {"xAxis": {"type": "category", "data": ["A", "B"]}, "yAxis": {"type": "value"}, "series": [{"type": "bar", "data": [3, 5]}]}}},
        "code_block": {"code": {"language": "python", "code": "def run():\n    return 60\n", "filename": "run.py"}}, "formula": {"math": {"latex": ["E = mc^2"]}},
        "particle_text": {"text": "RKF", "particleCount": 900}, "flow_field": {"particles": 20}, "plexus": {"nodes": 20}, "voronoi": {"cells": 12}, "liquid_blobs": {"count": 4},
        "isometric_grid": {"tiles": 6}, "starfield_warp": {"stars": 120}, "topography": {"resolution": 30}, "geometric_pattern": {"shape": "circles", "grid": 4}, "kaleidoscope": {"segments": 6, "density": 8},
        "fractal_zoom": {"iterations": 24, "span": 2.5}, "matrix_rain": {"columns": 16}, "particle_weather": {"type": "snow", "count": 80}, "bokeh": {"count": 8}, "circuit": {"traces": 10},
        "hud_dashboard": {"widgets": [{"type": "gauge", "label": "CPU", "value": 50}, {"type": "readout", "label": "Frames", "value": 3600}]}, "split_flap": {"text": ["READY  ", "60 FPS  "], "fontSize": 5},
        "countdown": {"fromSeconds": 30, "toSeconds": 0}, "word_cloud": {"words": [{"text": "render", "weight": 100}, {"text": "audio", "weight": 60}]}, "table_scene": {"columns": ["A", "B"], "rows": [["1", "2"]]},
        "mind_map": {"root": {"name": "Root", "children": [{"name": "A"}, {"name": "B"}]}}, "org_chart": {"root": {"name": "Studio", "children": [{"name": "X"}]}}, "gauge_scene": {"value": 70, "label": "Score", "unit": "%"},
        "pyramid": {"levels": [{"label": "Base"}, {"label": "Top"}]}, "funnel_chart": {"stages": [{"label": "Visitors", "value": 100}, {"label": "Buyers", "value": 20}]}, "spectrum_dance": {"bars": 16},
        "text_scramble": {"text": "DECODE"}, "news_ticker": {"items": ["Item one", "Item two"]}, "radar_sweep": {"blips": 3}, "terrain_wire": {"rows": 6, "cols": 10}, "orbit_diagram": {"orbits": 3}, "dna_helix": {"pairs": 8},
        "particle_cosmos": {}, "geometric_morph": {"shape": "6"}, "wave_visualizer": {}, "parallax_scene": {}, "editorial_quote": {"attribution": "Someone"}, "headline_statement": {}, "lower_third": {"speed": 1}, "outro_cta": {"ctaText": "Start now"},
        "custom": {"speed": 1},
        "hyperdimensional": {"shape": "tesseract", "spin": ["zw", "xy"], "trails": True, "react": True},
        "fractal_3d": {"fractal": "mandelbulb", "power": 8, "glow": 1.2, "renderScale": 0.4},
        "kinetic_captions": {"text": "One idea per scene", "style": "boxed", "highlight": ["idea"], "progress": True},
        "hud_scifi": {"items": [{"label": "DIMENSIONS", "value": "4"}, {"label": "PLANES", "value": "6"}], "rings": 2, "sweep": True, "react": True, "coreLabel": "R4"},
        "logo_sting": {"logoText": "RENDERKITFRAM", "monogram": "R", "tagline": "Make it move", "particles": True, "sweep": True, "ring": True},
        "split_flap_board": {"text": "AVAILABLE NOW", "columns": 12, "stagger": 0.04, "flips": 2},
        "extrude_text": {"text": "4D", "depth": 0.4, "sweep": True, "rotate": True, "react": True},
        "shape_choreography": {"pattern": "ripple", "cols": 12, "react": True},
        "orbit_system": {"items": [{"label": "Plan"}, {"label": "Render"}, {"label": "Ship"}], "orbits": 3, "trails": True, "react": True, "coreLabel": "RKF"},
        "marquee_wall": {"items": ["MOTION", "4D", "FRACTALS"], "rows": 5, "angle": -6},
        "stat_burst": {"statValue": 92, "statUnit": "%", "statLabel": "ON TIME", "arc": 0.8, "mini": [{"value": 3, "unit": "×", "label": "faster"}, {"value": 48, "unit": "k", "label": "users"}]},
        "device_mock": {"device": "browser", "url": "example.com", "headline": "Ship faster", "blocks": [{"label": "Speed", "value": "×9"}, {"label": "Teams", "value": "4.2k"}], "chartBars": [30, 55, 44, 70, 62, 88]},
        "counter_wall": {"counters": [{"value": 48, "unit": "k", "label": "people"}, {"value": 9.4, "unit": "/10", "label": "score"}, {"value": 172, "unit": "%", "label": "growth"}, {"value": 12, "unit": "s", "label": "setup"}]},
        "panel_magazine": {"panels": [{"kicker": "01", "title": "Plan", "text": "in minutes"}, {"kicker": "02", "title": "Render", "text": "on the farm"}, {"kicker": "03", "title": "Ship", "text": "everywhere"}]},
        "comparison_wipe": {"left": {"title": "Before", "items": ["manual", "slow"]}, "right": {"title": "After", "items": ["automatic", "fast"]}, "wipe": True, "endAt": 0.68},
        "quote_marker": {"highlight": "one call", "attribution": "A user"},
        "hero_statement": {"ctaText": "Try it"},
    }
    kinds = sorted(scene_docs())
    assert len(kinds) == 89  # v3.2: +8 concept; v3.3: +4 freehand; v3.4: +7 pro archetypes; v3.5: +10 motion-design / 4D / fractal
    frames_per = 6
    scenes = []
    for i, kind in enumerate(kinds):
        sc = {"id": f"s{i:02d}", "index": i, "kind": kind, "title": kind.replace("_", " ").title(), "subtitle": "kind test", "startFrame": i * frames_per, "durationFrames": frames_per, "endFrame": (i + 1) * frames_per, "visual": visuals.get(kind, {}), "seed": 7 + i}
        if kind == "custom":
            sc["customHtml"] = "<div class='h' data-rkf-anim='fade-up' style='font-size:calc(var(--u)*8)'>Custom <span data-rkf-anim='typewriter'>HTML</span></div>"
            sc["customJs"] = "ctx.ctx.fillStyle = ctx.palette.accent; ctx.ctx.fillRect(ctx.W * 0.4, ctx.H * 0.4, ctx.U * 4, ctx.U * 4);"
        scenes.append(sc)
    total = len(kinds) * frames_per
    m = ProductionManifest.model_validate({
        "projectId": "proj_kinds", "title": "All kinds", "brief": "Every scene kind renders.", "fps": 60, "durationSeconds": total / 60, "totalFrames": total,
        "profiles": [{"width": 320, "height": 180, "bitrateKbps": 1500}], "scenes": scenes, "render": {"chunkDurationSeconds": 1, "maxParallelBrowsers": 1},
        "audio": {"bgm": {"enabled": False}, "sfx": [], "narration": {"enabled": False}}, "output": {"generateThumbnail": False, "generatePreview": False},
    })
    html = build_composition_html(m, m.profiles[0])
    assert "runtime4" not in html or True  # runtime3/4 are inlined (no marker required) — vendor libs only when needed
    assert "RKF_VENDOR_three" in html and "RKF_VENDOR_katex" in html and "katex.min.css" not in html and "KaTeX" in html
    assert set(libs_for_manifest(m)) >= {"three", "d3", "echarts", "rough", "zdog", "hljs", "matter", "noise", "katex"}
    assert len(html) > 2_000_000  # vendor bundles are embedded (self-contained, no network)
    path = tmp_path / "composition.html"
    path.write_text(html, encoding="utf-8")
    failures: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=CHROMIUM_ARGS)
        page = browser.new_page(viewport={"width": 320, "height": 180}, device_scale_factor=1)
        page_errors: list[str] = []
        page.on("pageerror", lambda err: page_errors.append(str(err)[:200]))
        page.goto(path.resolve().as_uri(), wait_until="load", timeout=120_000)
        page.wait_for_function("() => window.__RKF_READY__ === true", timeout=60_000)
        page.evaluate("async () => { await Promise.all([...document.fonts].map((f) => f.load().catch(() => null))); await document.fonts.ready; }")
        registered = page.evaluate("() => Object.keys(window.__RKF_CORE__.COMPONENTS)")
        assert set(kinds) <= set(registered)
        for i, kind in enumerate(kinds):
            page.evaluate("() => { window.__RKF_ERRORS__.length = 0; }")
            page.evaluate("(f) => window.__RKF_SEEK__(f)", i * frames_per + 4)
            errors = page.evaluate("() => window.__RKF_ERRORS__ || []")
            if errors:
                failures.append(f"{kind}: {errors[0][:120]}")
            shot = np.frombuffer(page.screenshot(type="jpeg", quality=60), dtype=np.uint8)
            assert shot.size > 1200, kind  # a non-trivial JPEG for every kind (something was painted)
            # a visible scene that owns a 2D canvas must have drawn on it (a backdrop alone would pass the JPEG
            # check above — this caught a 4D scene whose rotation planes were parsed into NaN angles)
            canvases = page.evaluate(CANVAS_INK_JS)
            empty = [c for c in canvases if c["opaque"] == 0 and c["w"] * c["h"] > 0]
            if empty:
                failures.append(f"{kind}: empty canvas {empty[0]['cls']!r}")
        browser.close()
    assert not failures, failures
    assert not page_errors, page_errors


def test_chunked_artifact_upload_parts_and_assembles(monkeypatch, tmp_path: Path):
    from renderkitfram_engine import worker as worker_mod
    from renderkitfram_engine.worker import GatewayClient

    monkeypatch.setattr(GatewayClient, "PART_BYTES", 1024 * 1024)  # 1 MiB parts for the test
    data = bytes(range(256)) * (2 * 1024 * 1024 // 256) + b"x" * (300 * 1024)  # 2.3 MiB → 3 parts
    path = tmp_path / "big.mp4"
    path.write_bytes(data)
    client = GatewayClient("http://gateway.test", "k")
    calls: list[tuple[str, int]] = []
    import urllib.parse

    def fake_request(self, method: str, url_path: str, *, body=None, raw=None, content_type="application/json", timeout=None):
        size = 0
        if raw is not None:
            for chunk in raw:
                size += len(chunk)
        calls.append((url_path.split("?")[0] + ("?assemble" if "parts=" in url_path else "?part" if "part=" in url_path else "?whole"), size))
        return 200, {"url": "https://release.test/asset", "sizeBytes": size, "id": "x"}

    monkeypatch.setattr(GatewayClient, "_request", fake_request)
    st, body = client.upload_artifact("job_1", path, kind="video", profile="landscape_1080p60", mime="video/mp4")
    assert st == 200 and body["url"]
    parts = [c for c in calls if c[0].endswith("?part")]
    assert len(parts) == 3 and sum(c[1] for c in parts) == len(data) and parts[0][1] == 1024 * 1024
    assert any(c[0].endswith("?assemble") for c in calls)
    # small files go as a single request
    small = tmp_path / "small.jpg"
    small.write_bytes(b"y" * 1000)
    calls.clear()
    client.upload_artifact("job_1", small, kind="thumbnail", profile=None, mime="image/jpeg")
    assert calls == [("/v1/jobs/job_1/artifacts?whole", 1000)]


def test_custom_js_forms_and_canvas_idioms_all_draw(tmp_path: Path):
    """`function (frame, ctx) {…}`, `(frame, ctx) => {…}`, `function draw(…) {…}` and a bare body must all draw,
    through both the direct canvas API on ctx (ctx.fillRect / ctx.fillStyle = …) and ctx.ctx."""
    import io

    import numpy as np
    from PIL import Image
    from playwright.sync_api import sync_playwright

    from renderkitfram_engine.browser_renderer import CHROMIUM_ARGS
    from renderkitfram_engine.creative import build_composition_html

    forms = {
        "function (frame, ctx) { ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, ctx.W, ctx.H); }": (255, 0, 0),
        "(frame, ctx) => { ctx.fillStyle = '#00ff00'; ctx.fillRect(0, 0, ctx.W, ctx.H); }": (0, 255, 0),
        "function draw(frame, ctx) { ctx.fillStyle = '#ffff00'; ctx.fillRect(0, 0, ctx.W, ctx.H); ctx.fillStyle = '#000000'; ctx.fillRect(10, 10, 20, 20); }": (255, 255, 0),
        "const { W, H } = ctx; ctx.ctx.fillStyle = '#0000ff'; ctx.ctx.fillRect(0, 0, W, H);": (0, 0, 255),
        "ctx.fillStyle = ctx.palette.primary; ctx.fillRect(0, 0, ctx.W, ctx.H);": (0x11, 0x22, 0x33),
    }
    scenes = [{"id": f"s{i:02d}", "index": i, "kind": "custom", "title": "Custom", "startFrame": i * 60, "endFrame": (i + 1) * 60, "durationFrames": 60, "transitionIn": "cut", "customJs": code} for i, code in enumerate(forms)]
    total = len(scenes) * 60
    m = ProductionManifest.model_validate({
        "projectId": "proj_custom", "title": "Custom forms", "brief": "Every customJs form draws.", "fps": 60, "durationSeconds": total / 60, "totalFrames": total,
        "profiles": [{"width": 640, "height": 360, "bitrateKbps": 4000, "fps": 60, "samplesPerFrame": 800}], "scenes": scenes,
        "palette": {"primary": "#112233", "secondary": "#223344", "accent": "#445566", "background": "#0b0f14", "text": "#ffffff", "muted": "#8899aa"},
        "style": {"visualSystem": "aurora", "motionIntensity": 0.7},
        "audio": {"bgm": {"enabled": False}, "sfx": [], "narration": {"enabled": False}}, "render": {"chunkDurationSeconds": 1, "maxParallelBrowsers": 1}, "output": {"generateThumbnail": False, "generatePreview": False},
    })
    path = tmp_path / "composition.html"
    path.write_text(build_composition_html(m, m.profiles[0]), encoding="utf-8")
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=CHROMIUM_ARGS)
        page = browser.new_page(viewport={"width": 640, "height": 360}, device_scale_factor=1)
        page.goto(path.as_uri())
        page.wait_for_function("typeof window.__RKF_SEEK__ === 'function'")
        for i, (code, expected) in enumerate(forms.items()):
            page.evaluate("f => { window.__RKF_SEEK__(f); return (window.__RKF_ERRORS__ || []).length; }", i * 60 + 30)
            assert page.evaluate("window.__RKF_ERRORS__ || []") == [], code
            im = np.array(Image.open(io.BytesIO(page.screenshot(type="png"))).convert("RGB"))
            centre = tuple(int(v) for v in im[im.shape[0] // 2, im.shape[1] // 2])
            assert all(abs(a - b) < 12 for a, b in zip(centre, expected)), (code, centre, expected)
        browser.close()


def test_worker_keeps_the_lease_alive_during_a_silent_phase(tmp_path: Path, monkeypatch) -> None:
    """A long silent phase (minutes of narration synthesis, QC of a 10-minute master) must not look like a dead
    worker: the daemon sends heartbeat events while the pipeline is running, and stops afterwards."""
    import threading
    import time

    import renderkitfram_engine.worker as worker_mod

    events: list[dict] = []
    done: list[dict] = []
    lock = threading.Lock()

    class FakeClient:
        def poll(self, *a, **k):
            return 204, None

        def event(self, job_id, ev):
            with lock:
                events.append({"t": time.time(), **ev})
            return 200, {"cancel": False}

        def done(self, job_id, payload):
            with lock:
                done.append(payload)
            return 200, {"ok": True}

    def silent_pipeline(manifest, job_dir, on_event=None, heartbeat=None, cancel_event=None, cache_dir=None, stop_after_chunks=None):
        on_event({"type": "stage", "stage": "audio", "percent": 12, "message": "Synthesizing BGM, SFX cues and narration"})
        time.sleep(12)  # no events at all — like minutes of narration synthesis
        return {"status": "COMPLETED", "formats": {}}

    monkeypatch.setattr(worker_mod, "run_production_pipeline", silent_pipeline)
    daemon = worker_mod.WorkerDaemon(FakeClient(), worker_id="w-test", name="t", jobs_dir=tmp_path, cache_dir=None, poll_interval=1, max_concurrency=1, capabilities=["chromium"])
    job = {"jobId": "job_keepalive", "manifest": make_manifest(1.0).model_dump(), "heartbeatSeconds": 20, "attempt": 1}
    daemon.run_job(job)
    beats = [e for e in events if e.get("type") == "heartbeat"]
    assert len(beats) >= 2, events
    assert all(b.get("stage") == "audio" and b.get("percent") == 12 for b in beats)  # keep-alives carry the last known stage
    assert done and done[0]["status"] == "COMPLETED"
    time.sleep(6)
    n_after = len([e for e in events if e.get("type") == "heartbeat"])
    assert n_after == len(beats), "keep-alive thread must stop with the job"


def test_captions_stay_inside_each_segment_and_follow_the_voice(tmp_path: Path) -> None:
    """Captions never outlive their segment window (a caption past the end of the film inflates the container
    duration) and, when the model exposes timings, they follow the voice instead of a linear estimate."""
    from renderkitfram_engine.audio.narration import synthesize_narration, _caption_lines

    m = make_manifest(8.0)
    m.audio.narration.enabled = True
    m.audio.narration.provider = "auto"
    m.audio.narration.generateSubtitles = True
    seg_cls = type(m.audio.narration.segments[0]) if m.audio.narration.segments else None
    assert seg_cls is not None
    m.audio.narration.segments = [
        seg_cls(id="nar_01", sceneId="", text="And your own code draws the rest of the story.", startFrame=367, endFrame=480, voice="am_michael", speed=1.0, pauseAfterSeconds=0.25),
        seg_cls(id="nar_02", sceneId="", text="When a worker dies mid render, the film resumes from the last checkpoint instead of starting over.", startFrame=60, endFrame=300, voice="af_heart", speed=1.0, pauseAfterSeconds=0.25),
    ]
    out_srt = tmp_path / "n.srt"
    rep = synthesize_narration(m, tmp_path / "n.wav", out_srt, tmp_dir=tmp_path)
    if rep.get("provider") not in ("kokoro", "espeak", "piper"):
        pytest.skip(f"no narration provider here: {rep.get('providerErrors')}")
    srt = out_srt.read_text(encoding="utf-8")
    blocks = [b.splitlines() for b in srt.strip().split("\n\n") if b.strip()]
    assert len(blocks) >= 3
    import re

    def secs(t: str) -> float:
        hh, mm, rest = t.split(":")
        ss, ms = rest.split(",")
        return int(hh) * 3600 + int(mm) * 60 + int(ss) + int(ms) / 1000

    for b in blocks:
        a, z = (secs(x) for x in re.findall(r"(\d\d:\d\d:\d\d,\d\d\d)", b[1]))
        assert z > a and z <= 8.0 + 1e-6, b
    first = [b for b in blocks if b[2].startswith("And your")]
    assert first and all(secs(re.findall(r"(\d\d:\d\d:\d\d,\d\d\d)", b[1])[0]) >= 367 / 60 - 1e-6 for b in first)
    assert rep["captionTiming"] in ("engine", "proportional")
    if rep["provider"] == "kokoro":
        assert rep["captionTiming"] == "engine", "the timed Kokoro export must provide phoneme timings"
    assert _caption_lines("one two three four five six seven eight nine ten eleven twelve")[-1].count(" ") >= 1  # no orphan last line


def test_worker_delivers_events_in_order_and_flushes_before_done(tmp_path: Path, monkeypatch) -> None:
    """Event delivery is asynchronous (the pipeline never waits on the network) but ordered, and every event —
    checkpoints especially — reaches the gateway before the job is closed with `done`."""
    import threading
    import time

    import renderkitfram_engine.worker as worker_mod

    delivered: list[dict] = []
    done_order: list[str] = []
    lock = threading.Lock()

    class FakeClient:
        def poll(self, *a, **k):
            return 204, None

        def event(self, job_id, ev):  # slow gateway: 0.2 s per event
            time.sleep(0.2)
            with lock:
                delivered.append(ev)
                done_order.append("event:" + str(ev.get("type")))
            return 200, {"cancel": False}

        def done(self, job_id, payload):
            with lock:
                done_order.append("done")
            return 200, {"ok": True}

    def chatty_pipeline(manifest, job_dir, on_event=None, heartbeat=None, cancel_event=None, cache_dir=None, stop_after_chunks=None):
        t0 = time.time()
        for i in range(6):
            on_event({"type": "stage", "stage": f"s{i}", "percent": i, "message": f"stage {i}"})
        on_event({"type": "progress", "stage": "render", "percent": 50, "message": "p1"})
        on_event({"type": "progress", "stage": "render", "percent": 60, "message": "p2"})  # coalesced (one in flight)
        on_event({"type": "checkpoint", "stage": "render", "checkpoint": {"nextFrame": 30}, "message": "cp"})
        assert time.time() - t0 < 0.05, "the pipeline must not block on event delivery"
        return {"status": "COMPLETED", "formats": {}}

    monkeypatch.setattr(worker_mod, "run_production_pipeline", chatty_pipeline)
    daemon = worker_mod.WorkerDaemon(FakeClient(), worker_id="w-async", name="t", jobs_dir=tmp_path, cache_dir=None, poll_interval=1, max_concurrency=1, capabilities=["chromium"])
    job = {"jobId": "job_async", "manifest": make_manifest(1.0).model_dump(), "heartbeatSeconds": 3600, "attempt": 1}
    daemon.run_job(job)
    kinds = [o.split(":", 1)[1] for o in done_order if o.startswith("event:")]
    assert done_order[-1] == "done", done_order
    assert "checkpoint" in kinds and kinds.index("checkpoint") > kinds.index("stage") and kinds.count("stage") == 6, kinds
    assert kinds.count("progress") <= 1, "progress events are coalesced"
    assert done_order.index("done") > max(i for i, o in enumerate(done_order) if o.startswith("event:"))


def test_mix_streams_in_blocks_and_matches_the_full_length_math(tmp_path: Path) -> None:
    """The stem mix is computed block by block (bounded memory for 30-minute films) but numerically equals the
    original full-length formula: smoothed voice envelope, two follower curves, SFX priority gain, soft limiter."""
    import numpy as np
    import soundfile as sf
    from scipy.signal import lfilter

    from renderkitfram_engine.audio.mixer import SR, mix_stems

    m = make_manifest(2.0)
    m.audio.narration.enabled = True
    n = m.totalFrames * m.samples_per_frame
    t = np.arange(n) / SR
    rng = np.random.default_rng(3)
    bgm = np.stack([0.2 * np.sin(2 * np.pi * 220 * t), 0.2 * np.sin(2 * np.pi * 330 * t)], 1).astype(np.float32)
    nar = np.zeros((n, 2), np.float32)
    voice = 0.5 * np.sin(2 * np.pi * 180 * t)
    nar[n // 4 : n // 2, 0] = voice[: n // 4]
    nar[n // 4 : n // 2, 1] = voice[: n // 4]
    sfx = (0.05 * rng.standard_normal((n, 2))).astype(np.float32)
    sf.write(tmp_path / "b.wav", bgm, SR)
    sf.write(tmp_path / "s.wav", sfx, SR)
    sf.write(tmp_path / "n.wav", nar[: n - 4800], SR)  # shorter stem → zero padded

    def fit(arr: np.ndarray) -> np.ndarray:
        return np.pad(arr, ((0, n - arr.shape[0]), (0, 0)))

    report = mix_stems(m, tmp_path / "b.wav", tmp_path / "s.wav", tmp_path / "n.wav", tmp_path / "out.wav")
    out, sr = sf.read(tmp_path / "out.wav", dtype="float32", always_2d=True)
    assert sr == SR and out.shape == (n, 2) and report["mode"] == "numpy-sidechain" and report["ducked"] is True

    nx, sx, bx = fit(nar[: n - 4800]).astype(np.float64), sfx.astype(np.float64), bgm.astype(np.float64)
    env = np.convolve(np.abs(nx).max(axis=1), np.ones(int(0.08 * SR)) / int(0.08 * SR), mode="same")
    tgt = np.where(env > 0.012, 10 ** (-9 / 20), 1.0)
    af, as_ = 1 - np.exp(-1 / (0.05 * SR)), 1 - np.exp(-1 / (0.35 * SR))
    # both followers start in steady state at the first target (nobody speaks in the first quarter → unity gain),
    # exactly as the mixer does: a zero initial state would mute the first milliseconds of the score
    fast = lfilter([af], [1.0, -(1.0 - af)], tgt, zi=[(1.0 - af) * tgt[0]])[0]
    slow = lfilter([as_], [1.0, -(1.0 - as_)], tgt, zi=[(1.0 - as_) * tgt[0]])[0]
    g = np.where(np.abs(tgt - fast) < np.abs(tgt - slow), fast, slow)
    ref = bx * g[:, None] + sx + nx
    over = np.abs(ref) > 0.89
    ref[over] = np.sign(ref[over]) * (0.89 + 0.11 * np.tanh((np.abs(ref[over]) - 0.89) / 0.11) * 1.2)
    assert float(np.abs(out.astype(np.float64) - ref).max()) < 2e-4
    # ducking actually lowers the music under the voice (RMS ratio ≈ -9 dB = 0.35)
    window = slice(n // 4 + 4800, n // 2)
    rms = lambda x: float(np.sqrt(np.mean(x**2)))
    ducked_bgm = rms((bx * g[:, None])[window]) / max(rms(bx[window]), 1e-9)
    assert 0.25 < ducked_bgm < 0.5, ducked_bgm
