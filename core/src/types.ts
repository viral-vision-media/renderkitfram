export const PROJECT_NAME = "renderkitfram" as const;
export const SCHEMA_VERSION = "1.1.0" as const;
/** Platform standard: every video is rendered as genuine CFR at this rate unless a request names another allowed rate explicitly. */
export const LOCKED_FPS = 60 as const;
export const PLATFORM_FPS = 60 as const;
export const ALLOWED_FPS = [24, 25, 30, 50, 60] as const;
export const LOCKED_SAMPLE_RATE = 48000 as const;
export const SAMPLES_PER_FRAME = LOCKED_SAMPLE_RATE / PLATFORM_FPS; // Exact integer: 800

export type Fps = (typeof ALLOWED_FPS)[number];
export type AspectRatioFormat = "landscape" | "portrait" | "square" | "social_portrait" | "uhd" | "custom";

export interface AspectRatioProfile {
  id: string;
  format: AspectRatioFormat;
  aspectRatio: string;
  width: number;
  height: number;
  layoutMode: "wide" | "vertical" | "square" | "tall";
  safeMarginPct: { top: number; right: number; bottom: number; left: number };
  fps: number;
  codec: "h264";
  pixelFormat: "yuv420p";
  audioCodec: "aac";
  sampleRate: typeof LOCKED_SAMPLE_RATE;
  bitrateKbps: number;
  description: string;
}

/** Scene kinds come from the generated engine catalogue (59 generative kinds in this build; see list_scene_kinds). */
export type SceneKind = string;
export type VisualSystem = "aurora" | "paper" | "blueprint" | "cinema" | "neon" | "minimal" | "organic" | "mono" | "gradient_mesh";
export type TransitionType = string;
/** Parametrized transition: type + direction / colour / intensity / scale / blur amount / axis. */
export interface TransitionSpec { type: TransitionType; durationFrames?: number; direction?: "left" | "right" | "up" | "down" | "in" | "out"; color?: string; intensity?: number; scale?: number; amount?: number; axis?: "x" | "y"; softness?: number }

export interface ColorPalette {
  name: string; background: string; surface: string; primary: string; secondary: string; accent: string; text: string; muted: string;
}

export interface TypographyConfig {
  /** Bundled OFL families: inter | jetbrains-mono | playfair | bebas */
  display: string; body: string; mono: string; displayWeight: number; bodyWeight: number; scale: number; letterSpacingEm: number;
}

export interface StyleSpec { visualSystem: VisualSystem | string; motionIntensity: number; grain: boolean; vignette: boolean; letterbox: boolean; audioReactivity?: number; /** extra generative style parameters pass through to the runtime */ [key: string]: unknown; }

export interface UiSpec { showHud: boolean; showProgress: boolean; timecode: boolean; brandText?: string; watermark?: string; }

export interface SceneMetricItem { label: string; value: number; unit?: string; color?: string; note?: string; }
export interface ChartSeries { name: string; values: number[]; color?: string; }
export interface ChartSpec { kind: "bar" | "line" | "donut" | "area"; title?: string; categories: string[]; series: ChartSeries[]; valueSuffix?: string; yMax?: number; }

export interface SceneVisual {
  metrics?: SceneMetricItem[]; items?: Array<string | { icon?: string; label: string; text?: string }>; steps?: string[]; milestones?: Array<string | { icon?: string; label: string; text?: string }>; chart?: ChartSpec;
  pictoRows?: Array<{ label: string; icon?: string; count?: number; filled?: number; value?: number; unit?: string }>; series?: Array<{ name?: string; values: number[] }>; cards?: Array<string | { icon?: string; label: string; text?: string }>; icons?: string[];
  attribution?: string; left?: Record<string, unknown>; right?: Record<string, unknown>;
  statLabel?: string; statValue?: number; statUnit?: string; statPrefix?: string;
  keywords?: string[]; ctaText?: string; particleCount?: number; shape?: string; accentColor?: string; image?: string; speed?: number;
  /** every generative kind reads its own parameters from here (see the scene kind documentation) */
  [key: string]: unknown;
}

export interface SceneLayoutHints { align?: "center" | "left" | "right" | "top" | "bottom"; density?: "compact" | "normal" | "airy"; emphasis?: "title" | "body" | "visual"; }

export interface SceneSpec {
  id: string; index: number; kind: SceneKind; title: string; subtitle?: string; body?: string;
  startFrame: number; durationFrames: number; endFrame: number;
  transitionIn: TransitionType; transition?: TransitionSpec | string; transitionDurationFrames: number; energy: number; seed: number;
  visual?: SceneVisual; narration?: string; layout?: SceneLayoutHints; brandText?: string;
  customHtml?: string; customCss?: string; customJs?: string; libs?: string[];
}

export type BgmMood = string; // see BGM_MOODS in the engine catalogue

/** Extra BGM voice: a named instrument at gain/pan, optionally octave-shifted (layered on top of the arrangement roles). */
export interface BgmTrackSpec { instrument: string; gainDb?: number; pan?: number; octaves?: number }

export interface BgmSpec {
  enabled: boolean; mood: BgmMood; bpm: number; key: string; volumeDb: number; fadeInSeconds: number; fadeOutSeconds: number;
  duckUnderVoiceDb: number; source: "auto" | "procedural" | "supercollider" | "csound" | "faust" | "external_url"; externalUrl?: string;
  introSeconds: number; outroSeconds: number; intensityCurve?: number[];
  /** multi-track arrangement controls (procedural composer): role → instrument override, extra layers, mode, chord progression, grooves, density, humanisation */
  instruments?: Record<string, string>; tracks?: BgmTrackSpec[]; mode?: string; progression?: Array<number | number[]>; drumStyle?: string; bassStyle?: string;
  density?: number; humanize?: boolean; leadRegister?: number; seed?: number;
  /** v3.3 authored lead melody: [{at (16th step), degree (7 = centre), len, vel}] on a 2-bar grid */
  motif?: Array<Record<string, unknown> | number[]>; motifEvery?: number;
}

export type SfxKind = string; // see SFX_KINDS / SFX_DESIGN in the engine catalogue
/** Sound-design stage: every cue can be sculpted (pitch, brightness, drive, reverse, reverb, intensity, low cut, tail). */
export interface SfxDesign { pitchSemitones?: number; brightnessDb?: number; drive?: number; reverse?: boolean; reverb?: number; intensity?: number; keepDuration?: boolean; lowCutHz?: number; tailSeconds?: number; width?: number; punch?: number; space?: 'room' | 'plate' | 'chamber' | 'hall' | 'cathedral'; distortion?: 'soft' | 'hard' | 'tube' | 'bitcrush' }

export interface SfxCue { id: string; kind: SfxKind; frame: number; timestampSeconds: number; durationSeconds: number; volumeDb: number; reason: string; sceneId?: string; pan?: number; design?: SfxDesign; recipe?: Record<string, unknown> }

export interface NarrationSegment { id: string; sceneId: string; text: string; startFrame: number; endFrame: number; voice: string; speed: number; pauseAfterSeconds: number; pitchSemitones?: number; gainDb?: number }

export interface NarrationConfig {
  enabled: boolean; provider: "auto" | "kokoro" | "espeak" | "piper" | "none"; voice: string; language: string; segments: NarrationSegment[]; generateSubtitles: boolean; burnIn: boolean;
  /** voice direction: a style name and/or explicit EQ / compression / room values (explicit values win) */
  style?: string; pitchSemitones?: number; speed?: number; lowCutHz?: number | null; presenceDb?: number | null; airDb?: number | null; compressDb?: number | null; deEssDb?: number | null; roomReverb?: number | null; stereoWidth?: number | null;
}

export interface MasterSpec { targetLufs: number; truePeakDb: number; normalize: boolean; sfxPriorityDb: number; }

export interface AudioSpec { sampleRate: typeof LOCKED_SAMPLE_RATE; channels: 2; bgm: BgmSpec; sfx: SfxCue[]; narration: NarrationConfig; master: MasterSpec; analysis?: Record<string, unknown> | null; }

export interface OutputConfig {
  format: "mp4"; generateThumbnail: boolean; generatePreview: boolean; previewDurationSeconds: number; preserveStems: boolean;
  publishToGithubRelease: boolean; publishToGallery: boolean; generateQaFrames: boolean; subtitlesFormat: string[]; thumbnailSeconds?: number;
}

export interface RenderConfig {
  chunkDurationSeconds: number; maxParallelBrowsers: number | "auto"; jpegQuality: number; deviceScaleFactor: number; maxMemoryMiB: number;
  maxParallelPages?: number; encoderPreset?: string; encoderCrf?: number; encoderThreads?: number; screenshotMode?: "cdp" | "playwright"; audioReactive?: boolean;
}

export interface ProductionManifest {
  schemaVersion: string; projectId: string; title: string; brief: string; topic: string; genre: string; libs?: string[];
  style: StyleSpec; durationSeconds: number; totalFrames: number; totalAudioSamples: number; fps: number;
  palette: ColorPalette; typography: TypographyConfig; ui: UiSpec;
  profiles: AspectRatioProfile[]; scenes: SceneSpec[]; audio: AudioSpec; output: OutputConfig; render: RenderConfig;
  createdAt: string; contentHash?: string;
}

export type JobStatus =
  | "CREATED" | "VALIDATING" | "PLANNING" | "QUEUED" | "RUNNING" | "ASSEMBLING" | "QC" | "PUBLISHING"
  | "COMPLETED" | "FAILED" | "CANCELLED" | "EXPIRED" | "PARTIALLY_COMPLETED" | "INTERRUPTED";
export const ACTIVE_JOB_STATUSES: JobStatus[] = ["CREATED", "VALIDATING", "PLANNING", "QUEUED", "RUNNING", "ASSEMBLING", "QC", "PUBLISHING", "INTERRUPTED"];

export interface JobProgress {
  stage: string; percent: number; completedChunks: number; totalChunks: number; completedFormats: string[]; message: string;
}

export interface ArtifactRecord {
  id: string; jobId: string; kind: "video" | "thumbnail" | "preview" | "audio_master" | "audio_stem" | "subtitles" | "manifest" | "qc_report" | "logs" | "qa_sheet";
  profileId?: string; filename: string; mimeType: string; sizeBytes: number; sha256: string; url?: string;
  storageBackend: "github_release" | "github_release_parts" | "r2" | "instabox" | "local"; createdAt: string;
  /** Worker-side path of an unpublished artefact (`publishToGithubRelease:false`, storageBackend "local"). */
  localPath?: string;
  /** Structured details, e.g. the release parts of a film stored in parts (`{ parts: [{ id, name, size }], releaseTag, releaseId }`). */
  meta?: Record<string, unknown>;
}

export interface QcReport {
  passed: boolean; score: number; hardFailures: string[]; warnings: string[]; info?: string[];
  videoChecks: Record<string, unknown>; audioChecks: Record<string, unknown>; checkedAt: string;
}

export interface ErrorDetails { code: string; message: string; retryable: boolean; stage?: string; docsUrl?: string; }

export interface ResourceUsage { elapsedSeconds?: number; cpuSecondsSelf?: number; peakRssMiBChildren?: number; peakRssMiBSelf?: number; framesPerSecond?: number }

export interface JobRecord {
  jobId: string; projectId: string; tenantId: string; agentId: string; title: string; status: JobStatus; priority: "low" | "normal" | "high";
  progress: JobProgress; manifest: ProductionManifest; requiredCapabilities: string[];
  assignedWorkers: string[]; assignedWorkerId?: string; executor?: "instabox" | "external";
  artifacts: ArtifactRecord[]; qcReports: Record<string, QcReport>; qcReport?: QcReport;
  errorDetails?: ErrorDetails; retryCount: number; maxRetries: number; attempts: number;
  publishingStatus: "pending" | "published" | "skipped" | "failed"; releaseUrl?: string; releaseTag?: string; galleryUrl?: string; galleryPublished: boolean;
  idempotencyKey?: string; leaseUntil?: string; lastHeartbeatAt?: string; cancelRequested: boolean;
  checkpoint?: Record<string, unknown>; resourceUsage?: ResourceUsage; stageHistory: Array<{ status: JobStatus; at: string; by?: string }>;
  createdAt: string; updatedAt: string; startedAt?: string; completedAt?: string;
}

export interface VideoProject {
  projectId: string; tenantId: string; title: string; brief: string; genre: string; style: string; durationSeconds: number; fps: number;
  profiles: string[]; manifest: ProductionManifest; createdAt: string; updatedAt: string;
}

export type WorkerState = "idle" | "busy" | "starting" | "suspended" | "unhealthy" | "offline";
export interface WorkerInfo {
  workerId: string; name: string; kind: "instabox" | "external"; role: "visual" | "audio" | "media" | "qc" | "general";
  sandboxId?: string; machineName?: string; state: WorkerState; capabilities: string[]; maxConcurrency: number; activeJobs: number;
  currentJobId?: string; vcpus: number; memMiB: number; diskGiB: number; lastHeartbeatAt: string; engine?: Record<string, unknown>; createdAt?: string; provider: "instabox" | "external";
}

export interface AgentRecord {
  agentId: string; tenantId: string; name: string; keyHash: string; keyPrefix: string; scopes: string[]; isAdmin: boolean;
  maxConcurrentJobs: number; ratePerMinute: number; revokedAt?: string; createdAt: string; lastUsedAt?: string; createdBy: string;
}

export type PluginCategory =
  | "browser_renderer" | "visual_generation" | "asset_processing" | "tts" | "music_generation"
  | "sound_effects" | "subtitles" | "video_encoding" | "storage" | "quality_assurance";
export const PLUGIN_CATEGORIES: PluginCategory[] = ["browser_renderer", "visual_generation", "asset_processing", "tts", "music_generation", "sound_effects", "subtitles", "video_encoding", "storage", "quality_assurance"];

export interface AuditLogEntry { id: number; jobId: string | null; eventType: string; actor: string; message: string; metadata?: Record<string, unknown> | null; createdAt: string }
