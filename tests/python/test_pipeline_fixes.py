"""Regression tests for production-plane defects found in review (CHANGELOG 3.1.0): stale checkpoints,
incomplete cache keys, non-atomic cache writes, provisioning loop of the narration model."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from renderkitfram_engine import manifest as M
from renderkitfram_engine.audio import narration as nar
from renderkitfram_engine.browser_renderer import chunk_cache_key
from renderkitfram_engine.cache import ContentCache
from renderkitfram_engine.checkpoint import CheckpointStore
from test_engine import make_manifest


def _mp4(tmp: Path, name: str, *, complete: bool = True) -> Path:
    """A minimal file with an MP4 `ftyp` header that ends in `moov` (as FFmpeg writes it) — or a truncated one."""
    p = tmp / name
    body = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2" + b"\x00" * 2048
    p.write_bytes(body + (b"\x00\x00\x00\x06moov" if complete else b"\x00\x00\x00\x06mdat"))
    return p


# ---- content cache -------------------------------------------------------------------------------

def test_cache_never_serves_a_truncated_entry_and_deletes_it(tmp_path: Path):
    c = ContentCache(tmp_path / "cache")
    key = "k" * 40
    src = _mp4(tmp_path, "src.mp4", complete=True)
    stored = c.store("chunks", key, ".mp4", src)
    assert stored.exists() and not stored.with_name(stored.name + ".tmp").exists()
    assert c.lookup("chunks", key, ".mp4") == stored
    stored.write_bytes(stored.read_bytes()[:-4096])  # a copy that was interrupted: no `moov` at the end
    assert c.lookup("chunks", key, ".mp4") is None
    assert not stored.exists()  # poisoned entry removed instead of being served


def test_cache_store_copies_atomically(tmp_path: Path):
    c = ContentCache(tmp_path / "cache")
    src = _mp4(tmp_path, "chunk.mp4")
    before = c.path_for("chunks", "abc", ".mp4")
    assert not before.exists()
    c.store("chunks", "abc", ".mp4", src)
    assert before.read_bytes() == src.read_bytes()
    assert list((tmp_path / "cache" / "chunks").iterdir()) == [before]  # no temp file left behind


# ---- chunk cache key -----------------------------------------------------------------------------

def test_chunk_cache_key_covers_every_render_input():
    m = make_manifest(2.0, chunk_s=1.0)
    p = M.resolve_profile("16:9")
    chunk = {"startFrame": 0, "endFrame": 60}
    base = chunk_cache_key(m, p, chunk, 92)
    m2 = make_manifest(2.0, chunk_s=1.0)
    m2.audio.analysis = {"rms": [0.1, 0.2], "beats": [0.5]}
    assert chunk_cache_key(m2, p, chunk, 92) != base, "audio-reactive scenes read the score analysis"
    m3 = make_manifest(2.0, chunk_s=1.0)
    m3.audio.bgm.bpm = 96
    assert chunk_cache_key(m3, p, chunk, 92) != base, "a music change must not reuse old chunks"
    assert chunk_cache_key(m, p, chunk, 92, {"preset": "veryfast", "crf": 20}) != chunk_cache_key(m, p, chunk, 92, {"preset": "slow", "crf": 18})
    assert chunk_cache_key(m, p, chunk, 92) == base, "the key is stable for identical inputs"
    q = M.resolve_profile("9:16")
    assert chunk_cache_key(m, q, chunk, 92) != base
    # long-form editing: a scene outside the chunk cannot change its pixels, so the chunk stays cached
    m4 = make_manifest(2.0, chunk_s=1.0)
    for s in m4.scenes:
        if s.startFrame >= 60:
            s.title, s.body = "Edited later in the film", "New copy"
    assert chunk_cache_key(m4, p, chunk, 92) == base, "editing a scene outside the chunk must not re-render it"
    m5 = make_manifest(2.0, chunk_s=1.0)
    m5.scenes[0].title = "Edited inside the chunk"
    assert chunk_cache_key(m5, p, chunk, 92) != base
    m6 = make_manifest(2.0, chunk_s=1.0)
    m6.audio.narration.segments[0].text = "A different line inside the chunk"  # burned-in captions read it
    assert chunk_cache_key(m6, p, chunk, 92) != base
    m7 = make_manifest(2.0, chunk_s=1.0)
    m7.audio.narration.segments[0].startFrame, m7.audio.narration.segments[0].endFrame = 100, 118
    m8 = make_manifest(2.0, chunk_s=1.0)
    m8.audio.narration.segments[0].startFrame, m8.audio.narration.segments[0].endFrame = 100, 118
    m8.audio.narration.segments[0].text = "A different line, also outside the chunk"
    assert chunk_cache_key(m7, p, chunk, 92) == chunk_cache_key(m8, p, chunk, 92), "a caption outside the chunk does not reach it"


def test_engine_fingerprint_tracks_the_sources(tmp_path: Path):
    fp = M.engine_fingerprint()
    assert len(fp) == 24 and M.engine_fingerprint() == fp
    src = Path(M.__file__).resolve().parent / "creative.py"
    original = src.read_bytes()
    try:
        src.write_bytes(original + b"\n# fingerprint probe\n")
        M._FINGERPRINT = None
        assert M.engine_fingerprint() != fp
    finally:
        src.write_bytes(original)
        M._FINGERPRINT = None
    assert M.engine_fingerprint() == fp


# ---- checkpoint ----------------------------------------------------------------------------------

def test_checkpoint_binds_to_one_cut_of_the_manifest(tmp_path: Path):
    m = make_manifest(1.0, chunk_s=0.5)
    h1 = "a" * 32
    h2 = "b" * 32
    cp = CheckpointStore(tmp_path, manifest_hash=h1)
    chunk = tmp_path / "chunk_0000.mp4"
    chunk.write_bytes(b"x" * 64)
    cp.mark_chunk_done("landscape_1080p60", 0, chunk, "0" * 64, 30)
    cp.set_audio("master", tmp_path / "m.wav")
    (tmp_path / "m.wav").write_bytes(b"0")
    cp.mark_format_done("landscape_1080p60", {"videoPath": str(chunk)})
    assert cp.format_done("landscape_1080p60") is not None
    # same cut again: everything is reused
    cp2 = CheckpointStore(tmp_path, manifest_hash=h1)
    assert cp2.format_done("landscape_1080p60") is not None and cp2.get_chunk("landscape_1080p60", 0)
    # a different cut (an edited manifest rendered into the same directory): nothing stale survives
    cp3 = CheckpointStore(tmp_path, manifest_hash=h2)
    assert cp3.format_done("landscape_1080p60") is None
    assert cp3.get_chunk("landscape_1080p60", 0) is None
    assert cp3.get_audio("master") is None
    assert cp3.state["metadata"]["manifestHash"] == h2 and cp3.state["metadata"]["staleEntriesDiscarded"] == 3
    assert json.loads((tmp_path / "checkpoint.json").read_text())["metadata"]["manifestHash"] == h2
    assert m.compute_hash() == m.compute_hash() and m.compute_hash() != make_manifest(2.0).compute_hash()


def test_checkpoint_writers_merge_instead_of_clobbering(tmp_path: Path):
    """A parent that saved before its children finished must not erase their chunk records."""
    parent = CheckpointStore(tmp_path)
    parent.state["metadata"]["stage"] = "render"
    parent.save()
    child = CheckpointStore(tmp_path)  # the child process: its own view of the same file
    for i in range(3):
        c = tmp_path / f"c{i}.mp4"
        c.write_bytes(b"x")
        child.mark_chunk_done("landscape_1080p60", i, c, "0" * 64, 30)
    parent.mark_format_done("portrait_1080p60", {"videoPath": str(tmp_path / "p.mp4")})  # previously this overwrote the children's entries
    disk = json.loads((tmp_path / "checkpoint.json").read_text())
    assert sorted(disk["completedChunks"]["landscape_1080p60"]) == ["0", "1", "2"]
    assert disk["metadata"]["stage"] == "render" and "portrait_1080p60" in disk["completedFormats"]
    parent.refresh()
    assert parent.completed_chunk_count("landscape_1080p60") == 3


def test_regenerated_audio_invalidates_finished_masters(tmp_path: Path):
    """A master muxed with the previous soundtrack must not survive as 'done' when the audio is regenerated."""
    cp = CheckpointStore(tmp_path)
    for i in range(2):
        c = tmp_path / f"c{i}.mp4"
        c.write_bytes(b"x")
        cp.mark_chunk_done("landscape_1080p60", i, c, "0" * 64, 30)
    master = tmp_path / "old.mp4"
    master.write_bytes(b"m")
    cp.mark_format_done("landscape_1080p60", {"videoPath": str(master)})
    assert cp.format_done("landscape_1080p60") is not None
    assert cp.drop_formats() == 1 and cp.format_done("landscape_1080p60") is None
    other = CheckpointStore(tmp_path)  # a sibling process with the old state on disk
    other.mark_chunk_done("landscape_1080p60", 5, tmp_path / "c5.mp4", "0" * 64, 30)
    (tmp_path / "c5.mp4").write_bytes(b"x")
    other.save()
    cp.refresh()  # pick up what the sibling wrote
    assert cp.format_done("landscape_1080p60") is None, "the merge must not resurrect the dropped master"
    assert cp.completed_chunk_count("landscape_1080p60") == 3, "the picture chunks are untouched"


def test_cleanup_is_not_resurrected_by_the_merge(tmp_path: Path):
    cp = CheckpointStore(tmp_path)
    other = CheckpointStore(tmp_path)
    for i in range(2):
        c = tmp_path / f"c{i}.mp4"
        c.write_bytes(b"x")
        other.mark_chunk_done("landscape_1080p60", i, c, "0" * 64, 30)
    assert cp.cleanup_chunks("landscape_1080p60") == 2
    cp.save()
    disk = json.loads((tmp_path / "checkpoint.json").read_text())
    assert "landscape_1080p60" not in disk["completedChunks"]


# ---- manifest validation ---------------------------------------------------------------------------

@pytest.mark.parametrize("patch", [{"width": 1921}, {"height": 1079}, {"bitrateKbps": 0}, {"id": "bad id"}])
def test_profile_rejects_values_that_only_fail_inside_ffmpeg(patch):
    base = M.resolve_profile("16:9").model_dump()
    with pytest.raises(Exception):
        M.AspectRatioProfile.model_validate({**base, **patch})


# ---- narration model provisioning --------------------------------------------------------------------

def test_kokoro_provisioning_is_idempotent_and_never_deletes_a_good_model(tmp_path: Path, monkeypatch):
    model_dir = tmp_path / "kokoro"
    model_dir.mkdir()
    (tmp_path / "model.bin").write_bytes(b"M" * 4096)
    (tmp_path / "voices.bin").write_bytes(b"V" * 2048)
    monkeypatch.setattr(nar, "KOKORO_MODEL_URL", (tmp_path / "model.bin").as_uri())
    monkeypatch.setattr(nar, "KOKORO_VOICES_URL", (tmp_path / "voices.bin").as_uri())
    monkeypatch.setattr(nar, "_KOKORO_MIN_BYTES", {"kokoro-v1.0.onnx": 1024, "voices-v1.0.bin": 1024})
    d = nar.ensure_kokoro_model(model_dir)
    assert d == model_dir and (model_dir / ".model-tag").read_text().strip() == nar.KOKORO_MODEL_TAG
    first = (model_dir / "kokoro-v1.0.onnx").stat().st_mtime_ns
    assert nar.ensure_kokoro_model(model_dir) == model_dir
    assert (model_dir / "kokoro-v1.0.onnx").stat().st_mtime_ns == first, "a provisioned model is not downloaded again"
    (model_dir / ".model-tag").write_text("older-tag\n")
    nar.ensure_kokoro_model(model_dir)
    assert (model_dir / ".model-tag").read_text().strip() == nar.KOKORO_MODEL_TAG, "an older cache is upgraded once"
