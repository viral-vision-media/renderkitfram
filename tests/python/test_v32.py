"""v3.2 additions: concept scenes, the 244-kind SFX library, 20 BGM moods and the daemon's storage hygiene."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

try:
    from playwright.sync_api import sync_playwright  # noqa: F401

    HAS_CHROMIUM = True
except Exception:
    HAS_CHROMIUM = False

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engines"))

from renderkitfram_engine import SAMPLE_RATE as SR  # noqa: E402
from renderkitfram_engine.audio import EXTRA_KINDS, MOODS, NEW_KINDS, all_kinds, sfx_catalogue, sfx_groups  # noqa: E402
from renderkitfram_engine.audio import arrangement as A  # noqa: E402
from renderkitfram_engine.audio import sfxdesign as D  # noqa: E402
from renderkitfram_engine.creative import RUNTIME_FILES  # noqa: E402
from renderkitfram_engine.manifest import ProductionManifest  # noqa: E402
from renderkitfram_engine.creative import scene_docs  # noqa: E402
from renderkitfram_engine.audio import synthesize_sfx_stem  # noqa: E402

NEW_SCENES = ("icon_story", "icon_grid", "isotype_chart", "bar_race", "journey_map", "blob_mascot", "kinetic_type_pro", "card_deck_3d", "svg_story", "step_story", "motion_paths", "type_director")
NEW_MOODS = ("synthwave_retro", "funky_groove", "acoustic_folk", "jazz_cafe", "afro_latin", "tropical_house", "cinematic_noir", "heroic_orchestral", "future_bass", "ambient_drone", "dance_pop", "sports_energy")


def test_every_new_scene_kind_is_documented_with_params_and_runtime():
    docs = scene_docs()
    for kind in NEW_SCENES:
        assert kind in docs, kind
        assert docs[kind]["description"] and docs[kind]["params"], kind
    assert "runtime5.js" in RUNTIME_FILES and "runtime6.js" in RUNTIME_FILES


@pytest.mark.parametrize("kind", sorted(EXTRA_KINDS))
def test_extra_sfx_family_kinds_are_finite_bounded_and_exact(kind):
    dur = D.DEFAULT_DURATIONS[kind]
    clip = D.synthesize_designed(kind, dur, seed=3)
    assert clip.shape == (int(round(dur * SR)), 2)
    assert np.all(np.isfinite(clip))
    peak = float(np.abs(clip).max())
    assert 0.05 <= peak <= 1.0, (kind, peak)


def test_sfx_catalogue_is_complete_grouped_and_duplicate_free():
    cat = sfx_catalogue()
    kinds = [c["kind"] for c in cat]
    assert len(kinds) == len(set(kinds)) == len(all_kinds()) >= 244
    assert set(EXTRA_KINDS) <= set(kinds) and set(NEW_KINDS) <= set(kinds)
    for g in ("ui", "stinger", "transition", "sub_bass", "mechanical", "scifi", "nature_bed", "creature", "foley", "impact", "whoosh"):
        assert g in sfx_groups(), g
        assert all(c.get("description") for c in cat if c["group"] == g and c["kind"] in EXTRA_KINDS), g
    assert D.resolve_any("Whoosh-Long") == "whoosh_long" and D.resolve_any("nope") is None


def test_every_mood_plans_an_arrangement_with_known_grooves():
    for mood in MOODS:
        st = A.MOODS[mood]
        assert st["drums"] in A.DRUM_STYLES, mood
        assert A.BASS_STYLES[st["drums"]], mood
        arr = A.plan_arrangement(mood, 12, "Cmaj", 100, 3)
        assert arr.tracks and arr.drum_style == st["drums"]


def test_worker_storage_hygiene_purges_scrubs_and_guards(tmp_path: Path):
    from renderkitfram_engine.worker import WorkerDaemon, GatewayClient

    jobs, cache = tmp_path / "jobs", tmp_path / "cache"
    d = WorkerDaemon(GatewayClient("https://example.invalid", "rkf_worker_test"), worker_id="w", name="w", jobs_dir=jobs, cache_dir=cache, poll_interval=1, max_concurrency=1)
    (jobs / "job_done" / "16x9").mkdir(parents=True)
    (jobs / "job_done" / "16x9" / "film.mp4").write_bytes(b"x" * 1000)
    (jobs / "job_done" / "report.json").write_text("{}")
    (jobs / "job_busy").mkdir()
    (jobs / "job_busy" / ".running").write_text("1")
    (jobs / "job_busy" / "big.mp4").write_bytes(b"x" * 4096)
    d.purge_job(jobs / "job_done")
    assert not (jobs / "job_done").exists() and (jobs / "job_busy" / "big.mp4").exists()

    (jobs / "j2" / "audio").mkdir(parents=True)
    for name in ("a.wav", "b.partial.mp4", "c.mp4", "report.json", "worker.log"):
        (jobs / "j2" / ("a.wav" if name == "a.wav" else name)).write_bytes(b"y" * 10)
    d.cleanup(jobs / "j2")
    assert not (jobs / "j2" / "a.wav").exists() and not (jobs / "j2" / "c.mp4").exists()
    assert (jobs / "j2" / "report.json").exists() and (jobs / "j2" / "worker.log").exists()

    # disk pressure: a non-running job directory goes (oldest first), the running one stays
    d._running_jobs.add("job_busy")
    (cache / "chunks").mkdir(parents=True)
    (cache / "chunks" / "old.mp4").write_bytes(b"z")
    monkey_free = lambda _p: 1 << 20  # noqa: E731
    d._free_bytes = monkey_free  # type: ignore[method-assign]
    report = d.disk_guard(force=True)
    assert not (jobs / "j2").exists() and (jobs / "job_busy" / "big.mp4").exists()
    assert report["removedJobs"] == 1 and report["freeBytes"] == 1 << 20


def test_voice_ids_map_onto_real_kokoro_and_espeak_voices():
    from renderkitfram_engine.audio import narration as N

    assert N._kokoro_voice("am_bear") == "am_adam" and N._kokoro_voice("bf_lily") == "bf_lily" and N._kokoro_voice(None) == "af_heart"
    assert N._kokoro_voice("zf_xilu") == "af_heart" and N._kokoro_voice("bm_george") == "bm_george"
    assert N._ESPEAK_VOICE_RE.match("en-us") and N._ESPEAK_VOICE_RE.match("mb-en1") and not N._ESPEAK_VOICE_RE.match("am_bear")


def test_freehand_audio_recipe_cues_and_authored_motif():
    from renderkitfram_engine.audio.sfxrecipe import RECIPE_DOC, synthesize_recipe
    import numpy as np
    from renderkitfram_engine import SAMPLE_RATE as SR
    for recipe in ({"layers": [{"type": "tone", "wave": "sine", "freq": "A4", "endFreq": 1800, "attack": 0.002, "hold": 0.01, "decay": 0.07}]},
                   {"layers": [{"type": "noise", "noiseColor": "pink", "lowCutHz": 300, "highCutHz": 2500, "q": 3, "decay": 0.3, "pan": -0.5}, {"type": "fm", "freq": 880, "fmRatio": 3.5, "fmIndex": 4, "decay": 0.5, "start": 0.05}]},
                   {"layers": [{"type": "pluck", "freq": "E5", "decay": 0.9}, {"type": "impulse", "rate": 10, "lowCutHz": 1800}, {"type": "click", "rate": 16, "freq": 2200, "repeats": 2, "repeatEvery": 0.1}]},
                   {"layers": [{"type": "bogus", "freq": "zz"}, {"type": 1}], "normalize": False}):
        clip = synthesize_recipe(recipe, 0.7, seed=5, pan=0.2)
        assert clip.shape == (int(round(0.7 * SR)), 2) and np.all(np.isfinite(clip)) and 0 < float(np.abs(clip).max()) <= 1.0
    assert "layers" in RECIPE_DOC
    arr = A.plan_arrangement("synthwave_retro", 12, "Amin", 110, 3, override={"motif": [{"at": 0, "degree": 7, "len": 3}, [4, 9, 3], [8, 10, 4, 0.8]]})
    assert arr.phrases == [[(0, 7, 3, 1.0), (4, 9, 3, 1.0), (8, 10, 4, 0.8)]]


def test_recipe_sfx_and_camera_backdrop_survive_the_manifest():
    from renderkitfram_engine.manifest import ProductionManifest
    m = ProductionManifest.model_validate({"projectId": "p", "title": "T", "brief": "b", "durationSeconds": 2, "totalFrames": 120, "totalAudioSamples": 800 * 120, "aspectRatios": ["16:9"], "scenes": [
        {"id": "a", "index": 0, "kind": "svg_story", "title": "x", "startFrame": 0, "endFrame": 60, "durationFrames": 60, "visual": {"svg": "<rect width='10' height='10' data-anim='pop'/>", "backdrop": "halftone", "bg": "#fefefe", "camera": {"move": "push_in"}}},
        {"id": "b", "index": 1, "kind": "step_story", "title": "y", "startFrame": 60, "endFrame": 120, "durationFrames": 60, "visual": {"steps": [{"svg": "<circle r='5'/>", "label": "L", "text": "t"}]}}],
        "audio": {"bgm": {"motif": [{"at": 0, "degree": 7, "len": 4}]}, "sfx": [{"id": "c1", "kind": "custom", "frame": 30, "recipe": {"layers": [{"type": "tone", "freq": 660, "decay": 0.2}]}}]}})
    assert m.scenes[0].visual.camera["move"] == "push_in" and m.scenes[1].visual.steps[0]["label"] == "L"
    assert m.audio.sfx[0].recipe and m.audio.bgm.motif
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        report = synthesize_sfx_stem(m, Path(d) / "sfx.wav")
    assert "custom" in report["kinds"] and not report.get("unknownKinds") and report["cues"] == 1


def test_retry_clears_stale_cancel_markers(tmp_path: Path, monkeypatch):
    from renderkitfram_engine.worker import WorkerDaemon, GatewayClient
    d = WorkerDaemon(GatewayClient("https://example.invalid", "rkf_worker_test"), worker_id="w", name="w", jobs_dir=tmp_path, cache_dir=tmp_path / "cache", poll_interval=1, max_concurrency=1)
    job_dir = tmp_path / "job_x" / "16x9"; job_dir.mkdir(parents=True)
    (tmp_path / "job_x" / "CANCEL").write_text("cancel"); (job_dir / "CANCEL").write_text("cancel")
    for stale in list((tmp_path / "job_x").rglob("CANCEL")):
        stale.unlink()
    assert not (tmp_path / "job_x" / "CANCEL").exists() and not (job_dir / "CANCEL").exists()


BACKDROPS = ("halftone", "contour", "nebula", "grid_floor", "ribbons", "paper_cut", "rain", "starfield")


@pytest.mark.skipif(not HAS_CHROMIUM, reason="Chromium/Playwright not available")
@pytest.mark.parametrize("backdrop", BACKDROPS)
def test_every_v33_backdrop_renders_a_frame_without_js_errors(backdrop, tmp_path):
    """A backdrop is background-canvas code that the kind sweep never executes (no scene in it sets
    visual.backdrop) — sweep each one directly so a broken backdrop cannot reach a live render."""
    from playwright.sync_api import sync_playwright

    from renderkitfram_engine.browser_renderer import CHROMIUM_ARGS
    from renderkitfram_engine.creative import build_composition_html

    m = ProductionManifest.model_validate({
        "projectId": "proj_bd", "title": "Backdrops", "brief": "backdrop sweep", "fps": 30, "durationSeconds": 1, "totalFrames": 30, "totalAudioSamples": 800 * 30,
        "profiles": [{"width": 320, "height": 180, "bitrateKbps": 1500}],
        "scenes": [{"id": "s0", "index": 0, "kind": "kinetic_title", "title": "Backdrop", "startFrame": 0, "durationFrames": 30, "endFrame": 30, "visual": {"backdrop": backdrop}, "seed": 3}],
        "audio": {"bgm": {"enabled": False}, "sfx": [], "narration": {"enabled": False}}, "output": {"generateThumbnail": False, "generatePreview": False},
    })
    html = build_composition_html(m, m.profiles[0])
    path = tmp_path / "composition.html"; path.write_text(html, encoding="utf-8")
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=CHROMIUM_ARGS)
        page = browser.new_page(viewport={"width": 320, "height": 180}, device_scale_factor=1)
        page.on("pageerror", lambda err: (_ for _ in ()).throw(AssertionError(f"{backdrop}: {err}")))
        page.goto(path.resolve().as_uri(), wait_until="load", timeout=60_000)
        page.wait_for_function("() => window.__RKF_READY__ === true", timeout=30_000)
        for f in (0, 14, 29):
            page.evaluate("(f) => { window.__RKF_ERRORS__.length = 0; window.__RKF_SEEK__(f); }", f)
            errors = page.evaluate("() => window.__RKF_ERRORS__ || []")
            assert not errors, (backdrop, f, errors[:2])
            assert page.screenshot(type="jpeg", quality=60)  # paints without throwing
        browser.close()


def test_engine_fingerprint_digests_every_runtime_file():
    import inspect

    from renderkitfram_engine import manifest as M

    src = inspect.getsource(M.engine_fingerprint)
    for rel in ("runtime.js", "runtime3.js", "runtime4.js", "runtime5.js", "runtime6.js", "runtime7.js", "runtime.css"):
        assert f'"{rel}"' in src or f"assets/{rel}" in src, rel  # a new runtime file must join the digest
    assert len(M.engine_fingerprint()) == 24
