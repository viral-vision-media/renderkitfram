"""renderkitfram production manifest — the single shared contract between the
Cloudflare control plane (TypeScript `@renderkitfram/core`) and the production
plane (this Python engine).

Schema v1.1 highlights
---------------------
* Frame-locked timeline measured in integer video frames. Audio is measured in
  integer samples. At 60 FPS / 48 kHz one frame is exactly 800 samples, so there
  is zero floating-point drift on arbitrarily long timelines.
* The platform default is a strict, constant 60 FPS. Other rates are accepted
  only when a request names them explicitly (24/25/30/50) and are still rendered
  as genuine CFR.
* Scenes carry a `visual` payload consumed by the scene component library and an
  optional per-scene `narration` line.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo  # noqa: F401  (kept for deterministic local-time helpers)

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from . import DEFAULT_FPS, ALLOWED_FPS, SAMPLE_RATE, ENGINE_VERSION

SCHEMA_VERSION = "1.1.0"

# ---------------------------------------------------------------- profiles


class SafeMarginPct(BaseModel):
    top: float = 6.0
    right: float = 6.0
    bottom: float = 8.0
    left: float = 6.0


class AspectRatioProfile(BaseModel):
    id: str = "landscape_1080p60"
    format: Literal["landscape", "portrait", "square", "social_portrait", "uhd", "custom"] = "landscape"
    aspectRatio: str = "16:9"
    width: int = 1920
    height: int = 1080
    layoutMode: Literal["wide", "vertical", "square", "tall"] = "wide"
    safeMarginPct: SafeMarginPct = Field(default_factory=SafeMarginPct)
    fps: int = DEFAULT_FPS
    codec: str = "h264"
    pixelFormat: str = "yuv420p"
    audioCodec: str = "aac"
    sampleRate: int = SAMPLE_RATE
    bitrateKbps: int = 10000
    description: str = ""

    @field_validator("id")
    @classmethod
    def _safe_id(cls, v: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9_-]+", v):
            raise ValueError("profile id may contain only letters, digits, '-' and '_' (it names files and release assets)")
        return v

    @field_validator("width", "height")
    @classmethod
    def _even_dimensions(cls, v: int, info) -> int:
        # yuv420p needs even dimensions; an odd value from a hand-written manifest would otherwise fail inside
        # FFmpeg on the first chunk and surface as a misleading "Chromium crashed"
        if v <= 0 or v % 2 != 0:
            raise ValueError(f"{info.field_name}={v}px is invalid: width and height must be positive even numbers (yuv420p)")
        return v

    @field_validator("bitrateKbps")
    @classmethod
    def _positive_bitrate(cls, v: int) -> int:
        if v <= 0:
            raise ValueError("bitrateKbps must be positive")
        return v

    @property
    def resolution(self) -> str:
        return f"{self.width}x{self.height}"


def _std_profiles() -> dict[str, AspectRatioProfile]:
    return {
        "16:9": AspectRatioProfile(id="landscape_1080p60", aspectRatio="16:9", width=1920, height=1080, layoutMode="wide",
                                   safeMarginPct=SafeMarginPct(top=6, right=6, bottom=8, left=6), description="Landscape 16:9 1920x1080"),
        "9:16": AspectRatioProfile(id="portrait_1080p60", format="portrait", aspectRatio="9:16", width=1080, height=1920,
                                  layoutMode="vertical", safeMarginPct=SafeMarginPct(top=10, right=7, bottom=14, left=7),
                                  description="Portrait 9:16 1080x1920 (Reels/Shorts/TikTok)"),
        "1:1": AspectRatioProfile(id="square_1080p60", format="square", aspectRatio="1:1", width=1080, height=1080,
                                  layoutMode="square", safeMarginPct=SafeMarginPct(top=7, right=7, bottom=9, left=7), bitrateKbps=8000,
                                  description="Square 1:1 1080x1080"),
        "4:5": AspectRatioProfile(id="social_portrait_1080x1350_60", format="social_portrait", aspectRatio="4:5",
                                  width=1080, height=1350, layoutMode="tall", safeMarginPct=SafeMarginPct(top=8, right=7, bottom=10, left=7),
                                  bitrateKbps=8500, description="Social portrait 4:5 1080x1350"),
        "16:9@4k": AspectRatioProfile(id="landscape_2160p60", format="uhd", aspectRatio="16:9", width=3840, height=2160,
                                      layoutMode="wide", safeMarginPct=SafeMarginPct(top=5, right=5, bottom=7, left=5), bitrateKbps=28000,
                                      description="UHD 16:9 3840x2160"),
    }


STANDARD_PROFILE_KEYS: tuple[str, ...] = ("16:9", "9:16", "1:1", "4:5", "16:9@4k")
STANDARD_PROFILES: dict[str, AspectRatioProfile] = _std_profiles()


def resolve_profile(ref: str | dict[str, Any], fps: int = DEFAULT_FPS) -> AspectRatioProfile:
    """Resolve a profile reference (`"16:9"`, `"9:16"`, `"1:1"`, `"4:5"`, `"16:9@4k"` or
    `{width, height, bitrateKbps?}`) into a concrete AspectRatioProfile."""
    if isinstance(ref, str):
        key = ref.strip().lower()
        aliases = {"landscape": "16:9", "portrait": "9:16", "vertical": "9:16", "square": "1:1",
                   "social_portrait": "4:5", "uhd": "16:9@4k", "4k": "16:9@4k"}
        key = aliases.get(key, key)
        if key not in STANDARD_PROFILES:
            raise ValueError(f"Unsupported render profile: {ref!r}. Use 16:9, 9:16, 1:1, 4:5, 16:9@4k or custom {{width,height}}.")
        prof = STANDARD_PROFILES[key].model_copy(deep=True)
        prof.fps = fps
        if fps != 60:
            prof.id = prof.id[:-2] + f"{fps}"
        return prof
    width = max(256, min(3840, int(ref["width"]) // 2 * 2))
    height = max(256, min(3840, int(ref["height"]) // 2 * 2))
    ratio = width / height
    layout = "wide" if ratio >= 1.3 else "vertical" if ratio <= 0.72 else "tall" if ratio < 0.9 else "square"
    a, b = width, height
    while b:
        a, b = b, a % b
    bitrate = int(ref.get("bitrateKbps") or min(30000, max(4000, round(width * height * fps / 12000))))
    return AspectRatioProfile(
        id=f"custom_{width}x{height}_{fps}", format="custom", aspectRatio=f"{width // a}:{height // a}",
        width=width, height=height, layoutMode=layout,  # type: ignore[arg-type]
        safeMarginPct=SafeMarginPct(top=10, right=7, bottom=14, left=7) if layout == "vertical" else SafeMarginPct(top=6, right=6, bottom=8, left=6),
        fps=fps, bitrateKbps=bitrate, description=f"Custom {width}x{height}",
    )


# ---------------------------------------------------------------- style / scenes

ColorPalette = dict[str, str]  # name, background, surface, primary, secondary, accent, text, muted

BUNDLED_FONTS: dict[str, str] = {
    "inter": "Inter", "jetbrains-mono": "JetBrains Mono", "playfair": "Playfair Display", "bebas": "Bebas Neue",
}
VISUAL_SYSTEMS: tuple[str, ...] = (
    "aurora", "paper", "blueprint", "cinema", "neon", "minimal", "organic", "mono", "gradient_mesh",
)
SCENE_KINDS: tuple[str, ...] = (
    "kinetic_title", "headline_statement", "typewriter", "lower_third", "bullet_list", "chapter_card",
    "data_infographic", "big_stat", "animated_chart", "process_diagram", "timeline_flow", "split_comparison",
    "editorial_quote", "particle_cosmos", "geometric_morph", "wave_visualizer", "parallax_scene",
    "outro_cta", "custom",
)
TRANSITIONS: tuple[str, ...] = ("fade", "wipe_left", "wipe_up", "wipe_right", "zoom_through", "morph_glow", "cut", "slide_push", "iris")


class TypographyConfig(BaseModel):
    """Font families are bundled OFL webfonts (see assets/fonts) for deterministic rendering."""
    display: str = "inter"
    body: str = "inter"
    mono: str = "jetbrains-mono"
    displayWeight: int = 800
    bodyWeight: int = 400
    scale: float = Field(1.0, ge=0.6, le=1.6)
    letterSpacingEm: float = -0.02

    @field_validator("display", "body", "mono")
    @classmethod
    def _known(cls, v: str) -> str:
        key = v.strip().lower()
        if key not in BUNDLED_FONTS:
            # Tolerate legacy CSS family strings by mapping common names.
            low = v.lower()
            for k in BUNDLED_FONTS:
                if k.split("-")[0] in low or k in low:
                    return k
            return "inter"
        return key


class StyleSpec(BaseModel):
    model_config = ConfigDict(extra="allow")
    visualSystem: str = "aurora"
    motionIntensity: float = Field(0.7, ge=0.0, le=1.0)
    grain: bool = True
    vignette: bool = True
    letterbox: bool = False  # cinematic bars (landscape only)


class UiSpec(BaseModel):
    model_config = ConfigDict(extra="allow")
    showHud: bool = False
    showProgress: bool = False
    timecode: bool = False
    brandText: str | None = None
    watermark: str | None = None


class SceneMetricItem(BaseModel):
    label: str = ""
    value: float = 0
    unit: str = ""
    color: str | None = None
    note: str | None = None


class ChartSeries(BaseModel):
    name: str = ""
    values: list[float] = Field(default_factory=list)
    color: str | None = None


class ChartSpec(BaseModel):
    kind: Literal["bar", "line", "donut", "area"] = "bar"
    title: str = ""
    categories: list[str] = Field(default_factory=list)
    series: list[ChartSeries] = Field(default_factory=list)
    valueSuffix: str = ""
    yMax: float | None = None


class SceneVisual(BaseModel):
    model_config = ConfigDict(extra="allow")
    """Kind-specific payload. Everything is optional; components fall back to title/body."""
    metrics: list[SceneMetricItem] | None = None
    steps: list[str | dict[str, Any]] | None = None  # process_diagram (strings) / step_story ({svg, label, text, icon, opts})
    items: list[str | dict[str, Any]] | None = None  # bullet_list (strings) / icon_grid & card_deck_3d ({icon, label, text})
    icons: list[str] | None = None          # icon_grid / card_deck_3d: pictogram names
    milestones: list[str | dict[str, Any]] | None = None  # timeline_flow (strings) / journey_map ({label, icon})
    pictoRows: list[dict[str, Any]] | None = None  # isotype_chart
    series: list[dict[str, Any]] | None = None    # bar_race
    cards: list[str | dict[str, Any]] | None = None  # card_deck_3d
    chart: ChartSpec | None = None
    attribution: str | None = None          # editorial_quote
    left: dict[str, Any] | None = None      # split_comparison
    right: dict[str, Any] | None = None
    statLabel: str | None = None            # big_stat
    statValue: float | None = None
    statUnit: str | None = None
    statPrefix: str | None = None
    keywords: list[str] | None = None       # kinetic_title emphasis words
    ctaText: str | None = None             # outro_cta
    particleCount: int | None = None
    shape: str | None = None                # geometric_morph polygon sides name
    accentColor: str | None = None
    image: str | None = None                # optional data-URI or bundled asset path (no remote fetches)
    speed: float = 1.0


class SceneLayoutHints(BaseModel):
    align: Literal["center", "left", "right", "top", "bottom"] | None = None
    density: Literal["compact", "normal", "airy"] = "normal"
    emphasis: Literal["title", "body", "visual"] = "title"


class SceneSpec(BaseModel):
    id: str
    index: int
    kind: str = "kinetic_title"
    title: str = ""
    subtitle: str = ""
    body: str = ""
    startFrame: int
    durationFrames: int = Field(gt=0)
    endFrame: int
    transitionIn: str = "fade"
    transitionDurationFrames: int = 18
    energy: float = Field(0.75, ge=0.0, le=1.0)
    seed: int = 42
    visual: SceneVisual = Field(default_factory=SceneVisual)
    narration: str | None = None
    layout: SceneLayoutHints = Field(default_factory=SceneLayoutHints)
    brandText: str | None = None
    customHtml: str | None = None
    customCss: str | None = None
    customJs: str | None = None

    @model_validator(mode="after")
    def _derive(self) -> "SceneSpec":
        if self.endFrame is None or self.endFrame == 0:  # legacy manifests without endFrame
            self.endFrame = self.startFrame + self.durationFrames
        if self.durationFrames <= 0:
            self.durationFrames = max(1, self.endFrame - self.startFrame)
        if self.kind == "outro" or self.kind == "particle_cosmos" and not self.title:
            self.kind = self.kind if self.kind != "outro" else "outro_cta"
        self.transitionDurationFrames = max(0, min(self.transitionDurationFrames, self.durationFrames // 2))
        return self

    # Archetype alias kept for compatibility with v1.0 manifests.
    @property
    def archetype(self) -> str:
        return self.kind

    def local_progress(self, frame: int) -> float:
        n = self.durationFrames
        return 1.0 if n <= 1 else (frame - self.startFrame) / (n - 1)


# ---------------------------------------------------------------- audio


class BgmTrackSpec(BaseModel):
    """An extra melodic voice: a named synthesised instrument arpeggiating the chord progression."""
    instrument: str
    gainDb: float = -12.0
    pan: float = 0.0
    octaves: int = 0


class BgmSpec(BaseModel):
    enabled: bool = True
    mood: str = "cinematic_ambient"
    bpm: int = Field(96, ge=50, le=200)
    key: str = "Emin"
    volumeDb: float = -10.0
    fadeInSeconds: float = 0.8
    fadeOutSeconds: float = 1.2
    duckUnderVoiceDb: float = -9.0
    source: Literal["auto", "procedural", "supercollider", "csound", "faust", "external_url"] = "auto"
    externalUrl: str | None = None
    introSeconds: float = 0.0
    outroSeconds: float = 0.0
    intensityCurve: list[float] | None = None  # per-scene gain multipliers (1.0 = neutral)
    # ---- creative steering for the procedural composer (every field optional; defaults are generated per brief)
    instruments: dict[str, str] | None = None  # role → instrument: pad, keys, arp, bass, lead, counter, texture
    tracks: list[BgmTrackSpec] = Field(default_factory=list)  # extra melodic voices on top of the roles
    mode: str | None = None  # major, minor, dorian, phrygian, lydian, mixolydian, harmonic_minor, pent_major, pent_minor
    progression: list[int | list[int]] | None = None  # chord roots as 0-based scale-degree indices (e.g. [0, 5, 3, 4]) and/or explicit chords as semitone stacks relative to the tonic (e.g. [0, 3, 7, 10])
    drumStyle: str | None = None  # four_on_floor, boom_bap, soft_kit, cinematic, epic, trap, jazz_brushes, latin, …
    bassStyle: str | None = None  # sustained, root_pulse, root_eighths, octave_bounce, walking, root_syncopated
    density: float | None = Field(default=None, ge=0.0, le=1.0)
    humanize: bool = True
    leadRegister: int | None = Field(default=None, ge=48, le=96)
    motif: list[dict | list[float]] | None = None  # authored lead melody: [{at (16th step), degree (7 = centre), len, vel}] (2-bar grid)
    motifEvery: int | None = None  # play the motif every n bars (default from the mood)


class SfxCue(BaseModel):
    id: str
    kind: str
    frame: int
    timestampSeconds: float = 0.0
    durationSeconds: float = 0.5
    volumeDb: float = -8.0
    reason: str = ""
    sceneId: str | None = None
    pan: float = 0.0  # -1 left .. +1 right
    # sound-design stage (optional): pitchSemitones, brightnessDb, drive, reverse, reverb, intensity, keepDuration, lowCutHz, tailSeconds, width, punch, space, distortion
    design: dict[str, float | bool | str] | None = None
    # on-the-fly sound (kind "custom"): a layer recipe synthesized by audio.sfxrecipe — no preset involved
    recipe: dict | None = None


class NarrationSegment(BaseModel):
    id: str
    sceneId: str
    text: str
    startFrame: int
    endFrame: int
    voice: str = "af_heart"
    speed: float = 1.0
    pauseAfterSeconds: float = 0.25
    pitchSemitones: float = 0.0  # optional per-line pitch shift (-12..12)
    gainDb: float = 0.0


NARRATION_STYLES: tuple[str, ...] = (
    "natural", "warm", "bright", "crisp", "intimate", "broadcast", "story", "energetic",
)


class NarrationConfig(BaseModel):
    enabled: bool = False
    provider: Literal["auto", "kokoro", "espeak", "piper", "none"] = "auto"
    voice: str = "af_heart"
    language: str = "en"
    segments: list[NarrationSegment] = Field(default_factory=list)
    generateSubtitles: bool = True
    burnIn: bool = False
    # --- voice direction (all optional; explicit values override the style defaults)
    style: str = "natural"  # natural | warm | bright | crisp | intimate | broadcast | story | energetic
    pitchSemitones: float = 0.0  # -12..12 voice pitch shift
    speed: float = 1.0  # 0.6..1.5 speaking rate (segments may override)
    lowCutHz: float | None = None  # 30..300
    presenceDb: float | None = None  # -12..12 around 3 kHz
    airDb: float | None = None  # -12..12 above 8 kHz
    compressDb: float | None = None  # 0..12 make-up gain of the voice compressor (ratio derived)
    deEssDb: float | None = None  # 0..12 reduction on sibilance
    roomReverb: float | None = None  # 0..1 short room send
    stereoWidth: float | None = None  # 0..1.5


class MasterSpec(BaseModel):
    targetLufs: float = -14.0
    truePeakDb: float = -1.5
    normalize: bool = True
    sfxPriorityDb: float = 0.0


class AudioSpec(BaseModel):
    sampleRate: Literal[48000] = SAMPLE_RATE  # type: ignore[assignment]
    channels: Literal[2] = 2
    bgm: BgmSpec = Field(default_factory=BgmSpec)
    sfx: list[SfxCue] = Field(default_factory=list)
    narration: NarrationConfig = Field(default_factory=NarrationConfig)
    master: MasterSpec = Field(default_factory=MasterSpec)
    # produced-score analysis (filled by the pipeline before rendering when render.audioReactive is on):
    # per-frame RMS envelope, low/mid/high bands, beat times and bpm — used by audio-reactive scenes
    analysis: dict[str, Any] | None = None


class OutputConfig(BaseModel):
    format: Literal["mp4"] = "mp4"
    generateThumbnail: bool = True
    generatePreview: bool = True
    previewDurationSeconds: float = 5.0
    preserveStems: bool = True
    publishToGithubRelease: bool = False
    publishToGallery: bool = False
    generateQaFrames: bool = True
    subtitlesFormat: list[str] = Field(default_factory=lambda: ["srt", "vtt"])
    thumbnailSeconds: float | None = None


ENCODER_PRESETS: tuple[str, ...] = ("ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow")
SCREENSHOT_MODES: tuple[str, ...] = ("cdp", "playwright")


class RenderConfig(BaseModel):
    model_config = ConfigDict(extra="allow")
    chunkDurationSeconds: float = Field(8.0, ge=0.25, le=60.0)
    # "auto" resolves at render time to one browser per spare core (2–4): a 4-vCPU sandbox tripled its
    # frame throughput with 3 browsers over the old fixed single browser.
    maxParallelBrowsers: int | str = Field("auto")
    maxParallelPages: int = Field(2, ge=0, le=8)  # pages rendering chunks of the same profile concurrently (0/1 = sequential)
    jpegQuality: int = Field(92, ge=60, le=98)
    deviceScaleFactor: int = Field(1)  # fixed: every frame is captured at exactly the profile resolution
    maxMemoryMiB: int = Field(2048, ge=256, le=16384)  # browser memory budget → V8 heap cap (half of it)

    def browser_workers(self) -> int:
        """Resolved parallel browser count (int configs pass through; "auto" scales with spare cores)."""
        if isinstance(self.maxParallelBrowsers, int) and self.maxParallelBrowsers >= 1:
            return min(4, self.maxParallelBrowsers)
        try:
            cpus = os.cpu_count() or 2
        except Exception:
            cpus = 2
        return max(2, min(4, cpus - 1))

    @field_validator("deviceScaleFactor")
    @classmethod
    def _dsf_is_fixed(cls, v: int) -> int:
        if int(v) != 1:
            raise ValueError("render.deviceScaleFactor must be 1 — frames are captured at exactly the profile resolution; use a larger profile instead")
        return 1
    encoderPreset: str = Field("veryfast", pattern="^(ultrafast|superfast|veryfast|faster|fast|medium|slow)$")
    encoderCrf: int = Field(20, ge=16, le=30)
    encoderThreads: int = Field(0, ge=0, le=64)  # 0 = auto
    screenshotMode: str = Field("cdp", pattern="^(cdp|playwright)$")  # cdp = direct CDP capture with optimizeForSpeed
    audioReactive: bool = True  # analyse the produced score so audio-reactive scenes follow the real music


class ProductionManifest(BaseModel):
    schemaVersion: str = SCHEMA_VERSION
    projectId: str
    title: str
    brief: str = ""
    topic: str = ""
    genre: str = ""
    style: StyleSpec = Field(default_factory=StyleSpec)
    durationSeconds: float
    totalFrames: int = Field(gt=0)
    totalAudioSamples: int | None = None
    fps: int = DEFAULT_FPS
    palette: dict[str, str] = Field(default_factory=lambda: {
        "name": "Obsidian Neon", "background": "#07090F", "surface": "#111625", "primary": "#38BDF8",
        "secondary": "#818CF8", "accent": "#2DD4BF", "text": "#F8FAFC", "muted": "#94A3B8"})
    typography: TypographyConfig = Field(default_factory=TypographyConfig)
    ui: UiSpec = Field(default_factory=UiSpec)
    profiles: list[AspectRatioProfile] = Field(default_factory=lambda: [STANDARD_PROFILES["16:9"]])
    scenes: list[SceneSpec]
    audio: AudioSpec = Field(default_factory=AudioSpec)
    output: OutputConfig = Field(default_factory=OutputConfig)
    render: RenderConfig = Field(default_factory=RenderConfig)
    createdAt: str = ""
    contentHash: str | None = None
    model_config = {"extra": "allow"}

    # -- validation -----------------------------------------------------
    @model_validator(mode="after")
    def _validate(self) -> "ProductionManifest":
        if self.fps not in ALLOWED_FPS:
            raise ValueError(f"Unsupported fps {self.fps}; allowed: {ALLOWED_FPS} (platform default {DEFAULT_FPS})")
        for p in self.profiles:
            p.fps = self.fps
        if not self.scenes:
            raise ValueError("Timeline must contain at least one scene.")
        verify_timeline(self.totalFrames, [s.model_dump() for s in self.scenes], self.fps)
        self.totalAudioSamples = self.totalFrames * self.samples_per_frame
        if not self.durationSeconds or abs(self.durationSeconds - self.totalFrames / self.fps) > 1.5:
            self.durationSeconds = self.totalFrames / self.fps
        return self

    @property
    def samples_per_frame(self) -> int:
        return SAMPLE_RATE // self.fps

    @property
    def seconds(self) -> float:
        return self.totalFrames / self.fps

    def frame_to_samples(self, frames: int) -> int:
        return frames * self.samples_per_frame

    def compute_hash(self) -> str:
        payload = self.model_dump(exclude={"contentHash", "createdAt"}, mode="json")
        raw = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def scene_at(self, frame: int) -> SceneSpec:
        f = max(0, min(self.totalFrames - 1, int(frame)))
        for s in self.scenes:
            if s.startFrame <= f < s.endFrame:
                return s
        return self.scenes[-1]


# ---------------------------------------------------------------- timeline helpers


def verify_timeline(total_frames: int, scenes: list[dict[str, Any]], fps: int = DEFAULT_FPS) -> None:
    """Raise ValueError unless scenes tile [0, totalFrames) exactly and fps divides the sample rate."""
    if fps not in ALLOWED_FPS or SAMPLE_RATE % fps != 0:
        raise ValueError(f"fps must divide {SAMPLE_RATE} exactly; got {fps}")
    if total_frames <= 0:
        raise ValueError("totalFrames must be positive")
    cursor = 0
    for i, s in enumerate(scenes):
        start, dur = int(s["startFrame"]), int(s["durationFrames"])
        if start != cursor:
            raise ValueError(f"Scene {i} starts at frame {start}, expected {cursor}")
        if dur <= 0 or int(s["endFrame"]) - start != dur:
            raise ValueError(f"Scene {i} durationFrames {dur} does not match end-start")
        cursor = int(s["endFrame"])
    if cursor != total_frames:
        raise ValueError(f"Scenes end at frame {cursor}, but totalFrames is {total_frames}")


def build_timeline_chunks(total_frames: int, chunk_duration_seconds: float = 5.0, fps: int = DEFAULT_FPS) -> list[dict[str, Any]]:
    """Divide the integer frame timeline into exact frame & audio-sample chunks."""
    spf = SAMPLE_RATE // fps
    chunk_frames = max(fps, round(chunk_duration_seconds * fps))
    chunks: list[dict[str, Any]] = []
    cursor = 0
    idx = 0
    while cursor < total_frames:
        end_frame = min(total_frames, cursor + chunk_frames)
        chunks.append({
            "index": idx, "startFrame": cursor, "endFrame": end_frame, "frameCount": end_frame - cursor,
            "startSeconds": cursor / fps, "endSeconds": end_frame / fps,
            "startSample": cursor * spf, "endSample": end_frame * spf,
        })
        cursor = end_frame
        idx += 1
    return chunks


def format_timestamp(seconds: float, *, comma: bool = True) -> str:
    ms = max(0, int(round(seconds * 1000)))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    sep = "," if comma else "."
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


def format_srt_timestamp(seconds: float) -> str:
    return format_timestamp(seconds, comma=True)


_FINGERPRINT: str | None = None


def engine_fingerprint() -> str:
    """Version identity of the production plane, used in content-cache keys and checkpoint binding: the
    schema version together with a digest of the sources that decide every frame (composition builder,
    renderer, runtime scripts, stylesheet). A hand-bumped string alone would serve stale cached chunks after a
    code change that does not bump it."""
    global _FINGERPRINT
    if _FINGERPRINT is None:
        import hashlib

        h = hashlib.sha256(f"{ENGINE_VERSION}+schema{SCHEMA_VERSION}".encode("utf-8"))
        here = Path(__file__).resolve().parent
        for rel in ("creative.py", "browser_renderer.py", "assets/runtime.js", "assets/runtime3.js", "assets/runtime4.js", "assets/runtime5.js", "assets/runtime6.js", "assets/runtime7.js", "assets/runtime.css"):
            p = here / rel
            if p.exists():
                h.update(p.read_bytes())
        _FINGERPRINT = h.hexdigest()[:24]
    return _FINGERPRINT
