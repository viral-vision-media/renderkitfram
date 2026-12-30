from __future__ import annotations

import hashlib
import json
from typing import Any, Literal

from pydantic import BaseModel, Field

from . import LOCKED_FPS, LOCKED_SAMPLE_RATE, SAMPLES_PER_FRAME


class SafeMarginPct(BaseModel):
    top: float = 6.0
    right: float = 6.0
    bottom: float = 8.0
    left: float = 6.0


class AspectRatioProfile(BaseModel):
    id: str = "landscape_1080p60"
    format: Literal["landscape", "portrait", "square", "social_portrait", "custom"] = "landscape"
    aspectRatio: str = "16:9"
    width: int = 1920
    height: int = 1080
    layoutMode: Literal["wide", "vertical", "square", "tall"] = "wide"
    safeMarginPct: SafeMarginPct = Field(default_factory=SafeMarginPct)
    fps: int = LOCKED_FPS
    codec: str = "h264"
    pixelFormat: str = "yuv420p"
    audioCodec: str = "aac"
    sampleRate: int = LOCKED_SAMPLE_RATE
    bitrateKbps: int = 10000
    description: str = ""


STANDARD_PROFILES: dict[str, AspectRatioProfile] = {
    "16:9": AspectRatioProfile(
        id="landscape_1080p60",
        format="landscape",
        aspectRatio="16:9",
        width=1920,
        height=1080,
        layoutMode="wide",
        safeMarginPct=SafeMarginPct(top=6, right=6, bottom=8, left=6),
        description="Landscape 16:9 1920x1080 @ 60 FPS CFR",
    ),
    "9:16": AspectRatioProfile(
        id="portrait_1080p60",
        format="portrait",
        aspectRatio="9:16",
        width=1080,
        height=1920,
        layoutMode="vertical",
        safeMarginPct=SafeMarginPct(top=10, right=7, bottom=14, left=7),
        description="Portrait 9:16 1080x1920 @ 60 FPS CFR",
    ),
    "1:1": AspectRatioProfile(
        id="square_1080p60",
        format="square",
        aspectRatio="1:1",
        width=1080,
        height=1080,
        layoutMode="square",
        safeMarginPct=SafeMarginPct(top=7, right=7, bottom=9, left=7),
        bitrateKbps=8000,
        description="Square 1:1 1080x1080 @ 60 FPS CFR",
    ),
    "4:5": AspectRatioProfile(
        id="social_portrait_1080x1350_60",
        format="social_portrait",
        aspectRatio="4:5",
        width=1080,
        height=1350,
        layoutMode="tall",
        safeMarginPct=SafeMarginPct(top=8, right=7, bottom=10, left=7),
        bitrateKbps=8500,
        description="Social Portrait 4:5 1080x1350 @ 60 FPS CFR",
    ),
}


class ColorPalette(BaseModel):
    name: str = "Obsidian Neon"
    background: str = "#07090F"
    surface: str = "#111625"
    primary: str = "#38BDF8"
    secondary: str = "#818CF8"
    accent: str = "#2DD4BF"
    text: str = "#F8FAFC"
    muted: str = "#94A3B8"


class TypographyConfig(BaseModel):
    displayFont: str = "Inter, system-ui, -apple-system, sans-serif"
    bodyFont: str = "Inter, system-ui, -apple-system, sans-serif"
    monoFont: str = "JetBrains Mono, ui-monospace, monospace"
    scale: float = 1.0


class SceneMetricItem(BaseModel):
    label: str
    value: float
    unit: str = ""
    color: str | None = None


class SceneSpec(BaseModel):
    id: str
    index: int
    title: str
    subtitle: str = ""
    body: str = ""
    archetype: str = "kinetic_title"
    startFrame: int
    durationFrames: int
    endFrame: int
    transitionIn: str = "fade"
    transitionDurationFrames: int = 18
    energy: float = 0.75
    seed: int = 42
    metrics: list[SceneMetricItem] | None = None
    highlights: list[str] | None = None
    customHtml: str | None = None
    customCss: str | None = None
    customJs: str | None = None


class BgmSpec(BaseModel):
    enabled: bool = True
    mood: str = "cinematic_ambient"
    bpm: int = 96
    key: str = "Emin"
    volumeDb: float = -10.0
    fadeInSeconds: float = 0.8
    fadeOutSeconds: float = 1.2
    duckUnderVoiceDb: float = -9.0
    source: str = "procedural"
    externalUrl: str | None = None


class SfxCue(BaseModel):
    id: str
    kind: str
    frame: int
    timestampSeconds: float
    durationSeconds: float = 0.5
    volumeDb: float = -8.0
    reason: str = ""
    sceneId: str | None = None


class NarrationSegment(BaseModel):
    id: str
    sceneId: str
    text: str
    startFrame: int
    endFrame: int
    voice: str = "af_heart"
    speed: float = 1.0
    pauseAfterSeconds: float = 0.25


class NarrationConfig(BaseModel):
    enabled: bool = False
    provider: str = "none"
    voice: str = "af_heart"
    language: str = "en"
    segments: list[NarrationSegment] = Field(default_factory=list)
    generateSubtitles: bool = False


class AudioSpec(BaseModel):
    sampleRate: int = LOCKED_SAMPLE_RATE
    channels: int = 2
    targetLufs: float = -14.0
    bgm: BgmSpec = Field(default_factory=BgmSpec)
    sfx: list[SfxCue] = Field(default_factory=list)
    narration: NarrationConfig = Field(default_factory=NarrationConfig)


class OutputConfig(BaseModel):
    format: str = "mp4"
    generateThumbnail: bool = True
    generatePreview: bool = True
    previewDurationSeconds: float = 5.0
    preserveStems: bool = True
    publishToGithubRelease: bool = False
    publishToGallery: bool = False


class ProductionManifest(BaseModel):
    schemaVersion: str = "1.0.0"
    projectId: str
    title: str
    brief: str
    topic: str = ""
    style: str = "cinematic generative motion graphics"
    durationSeconds: float
    totalFrames: int
    totalAudioSamples: int
    fps: int = LOCKED_FPS
    chunkDurationSeconds: float = 5.0
    palette: ColorPalette = Field(default_factory=ColorPalette)
    typography: TypographyConfig = Field(default_factory=TypographyConfig)
    profiles: list[AspectRatioProfile] = Field(default_factory=lambda: [STANDARD_PROFILES["16:9"]])
    scenes: list[SceneSpec]
    audio: AudioSpec = Field(default_factory=AudioSpec)
    output: OutputConfig = Field(default_factory=OutputConfig)
    createdAt: str = ""
    contentHash: str | None = None

    def validate_locked_60fps(self) -> None:
        if self.fps != LOCKED_FPS:
            raise ValueError(f"Platform standard requires locked {LOCKED_FPS} FPS CFR, got {self.fps}")
        if self.audio.sampleRate != LOCKED_SAMPLE_RATE:
            raise ValueError(f"Audio sample rate must be {LOCKED_SAMPLE_RATE} Hz, got {self.audio.sampleRate}")
        expected_samples = self.totalFrames * SAMPLES_PER_FRAME
        if self.totalAudioSamples != expected_samples:
            self.totalAudioSamples = expected_samples

    def compute_hash(self) -> str:
        payload = self.model_dump(exclude={"contentHash", "createdAt"})
        raw = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def build_timeline_chunks(total_frames: int, chunk_duration_seconds: float = 5.0) -> list[dict[str, Any]]:
    """Divide integer 60 FPS timeline into exact frame & audio-sample chunks."""
    chunk_frames = max(LOCKED_FPS, round(chunk_duration_seconds * LOCKED_FPS))
    chunks: list[dict[str, Any]] = []
    cursor = 0
    idx = 0
    while cursor < total_frames:
        end_frame = min(total_frames, cursor + chunk_frames)
        chunks.append(
            {
                "index": idx,
                "startFrame": cursor,
                "endFrame": end_frame,
                "frameCount": end_frame - cursor,
                "startSeconds": cursor / LOCKED_FPS,
                "endSeconds": end_frame / LOCKED_FPS,
                "startSample": cursor * SAMPLES_PER_FRAME,
                "endSample": end_frame * SAMPLES_PER_FRAME,
            }
        )
        cursor = end_frame
        idx += 1
    return chunks


def format_srt_timestamp(seconds: float) -> str:
    ms = max(0, int(round(seconds * 1000)))
    h = ms // 3_600_000
    ms %= 3_600_000
    m = ms // 60_000
    ms %= 60_000
    s = ms // 1000
    ms %= 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"
