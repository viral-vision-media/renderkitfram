from pathlib import Path

from renderkitfram_engine import LOCKED_FPS, LOCKED_SAMPLE_RATE, SAMPLES_PER_FRAME
from renderkitfram_engine.audio_engine import (
    mix_master_audio,
    synthesize_bgm_stem,
    synthesize_sfx_stem,
    synthesize_narration_and_srt,
)
from renderkitfram_engine.checkpoint import CheckpointStore
from renderkitfram_engine.creative import build_composition_html
from renderkitfram_engine.manifest import (
    AudioSpec,
    BgmSpec,
    NarrationConfig,
    NarrationSegment,
    ProductionManifest,
    STANDARD_PROFILES,
    SceneSpec,
    SfxCue,
    build_timeline_chunks,
    format_srt_timestamp,
)
from renderkitfram_engine.plugins import discover_runtime_plugins


def _sample_manifest(duration_s: float = 2.0, voiceover: bool = False) -> ProductionManifest:
    total_frames = int(duration_s * LOCKED_FPS)
    return ProductionManifest(
        projectId="proj_py_test",
        title="Unit Test Film",
        brief="Testing deterministic 60 FPS rendering and 48 kHz mastering.",
        durationSeconds=duration_s,
        totalFrames=total_frames,
        totalAudioSamples=total_frames * SAMPLES_PER_FRAME,
        profiles=[STANDARD_PROFILES["16:9"], STANDARD_PROFILES["9:16"]],
        scenes=[
            SceneSpec(
                id="scene_01",
                index=0,
                title="Opening",
                subtitle="TEST",
                body="First scene copy.",
                archetype="kinetic_title",
                startFrame=0,
                durationFrames=total_frames // 2,
                endFrame=total_frames // 2,
            ),
            SceneSpec(
                id="scene_02",
                index=1,
                title="Closing",
                subtitle="DONE",
                body="Second scene copy.",
                archetype="outro_cta",
                startFrame=total_frames // 2,
                durationFrames=total_frames - total_frames // 2,
                endFrame=total_frames,
            ),
        ],
        audio=AudioSpec(
            bgm=BgmSpec(enabled=True, mood="electronic_pulse", bpm=120, key="Dmin"),
            sfx=[
                SfxCue(id="s1", kind="impact", frame=0, timestampSeconds=0.0, durationSeconds=0.4),
                SfxCue(id="s2", kind="whoosh", frame=40, timestampSeconds=40 / 60, durationSeconds=0.35),
                SfxCue(id="s3", kind="reveal_chime", frame=80, timestampSeconds=80 / 60, durationSeconds=0.4),
            ],
            narration=NarrationConfig(
                enabled=voiceover,
                provider="espeak-ng" if voiceover else "none",
                segments=[
                    NarrationSegment(id="n1", sceneId="scene_01", text="Hello renderkitfram.", startFrame=4, endFrame=total_frames - 4)
                ] if voiceover else [],
                generateSubtitles=voiceover,
            ),
        ),
    )


def test_timeline_chunks_integer_samples():
    chunks = build_timeline_chunks(600, chunk_duration_seconds=3.0)
    assert len(chunks) == 4
    assert chunks[0]["frameCount"] == 180
    assert chunks[-1]["endSample"] == 600 * SAMPLES_PER_FRAME


def test_srt_timestamp_format():
    assert format_srt_timestamp(0.0) == "00:00:00,000"
    assert format_srt_timestamp(65.25) == "00:01:05,250"


def test_responsive_html_generation():
    m = _sample_manifest()
    wide_html = build_composition_html(m, STANDARD_PROFILES["16:9"])
    vert_html = build_composition_html(m, STANDARD_PROFILES["9:16"])
    assert 'data-layout="wide"' in wide_html
    assert 'data-layout="vertical"' in vert_html
    assert "window.__RKF_SEEK__" in wide_html
    assert "1080×1920" in vert_html


def test_audio_engine_produces_exact_48khz_stereo_without_clipping(tmp_path: Path):
    m = _sample_manifest(duration_s=2.0, voiceover=True)
    bgm = synthesize_bgm_stem(m, tmp_path / "bgm.wav")
    sfx = synthesize_sfx_stem(m, tmp_path / "sfx.wav")
    nar, srt, provider = synthesize_narration_and_srt(m, tmp_path / "nar.wav", tmp_path / "captions.srt")
    stats = mix_master_audio(m, bgm, sfx, nar, tmp_path / "master.wav")

    assert stats["sampleRate"] == LOCKED_SAMPLE_RATE
    assert stats["channels"] == 2
    assert stats["samples"] == 120 * SAMPLES_PER_FRAME
    assert stats["clippingDetected"] is False
    assert stats["sfxCuesCount"] == 3
    assert srt is not None and srt.exists()
    assert provider in ("kokoro", "espeak-ng")


def test_checkpoint_store_roundtrip(tmp_path: Path):
    cp = CheckpointStore(tmp_path)
    fake = tmp_path / "chunk_0000.mp4"
    fake.write_bytes(b"mp4data")
    cp.mark_chunk_done("landscape_1080p60", 0, fake, "abc123", 120)

    cp2 = CheckpointStore(tmp_path)
    got = cp2.get_chunk("landscape_1080p60", 0)
    assert got is not None
    assert got["frameCount"] == 120
    assert cp2.completed_chunk_count("landscape_1080p60") == 1


def test_runtime_plugin_discovery():
    res = discover_runtime_plugins()
    assert res["total"] >= 12
    by_id = {p["id"]: p for p in res["plugins"]}
    assert by_id["encoding.ffmpeg-native"]["status"] == "available"
    assert by_id["qa.ffprobe-strict"]["status"] == "available"
    assert by_id["browser.chromium-playwright"]["status"] == "available"
