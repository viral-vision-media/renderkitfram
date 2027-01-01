"""v3.2 additions: concept scenes, the 244-kind SFX library, 20 BGM moods and the daemon's storage hygiene."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engines"))

from renderkitfram_engine import SAMPLE_RATE as SR  # noqa: E402
from renderkitfram_engine.audio import EXTRA_KINDS, MOODS, NEW_KINDS, all_kinds, sfx_catalogue, sfx_groups  # noqa: E402
from renderkitfram_engine.audio import arrangement as A  # noqa: E402
from renderkitfram_engine.audio import sfxdesign as D  # noqa: E402
from renderkitfram_engine.creative import RUNTIME_FILES  # noqa: E402
from renderkitfram_engine.creative import scene_docs  # noqa: E402

NEW_SCENES = ("icon_story", "icon_grid", "isotype_chart", "bar_race", "journey_map", "blob_mascot", "kinetic_type_pro", "card_deck_3d")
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
