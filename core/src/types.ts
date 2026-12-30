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

export type SceneKind =
  | "kinetic_title" | "headline_statement" | "typewriter" | "lower_third" | "bullet_list" | "chapter_card"
  | "data_infographic" | "big_stat" | "animated_chart" | "process_diagram" | "timeline_flow" | "split_comparison"
  | "editorial_quote" | "particle_cosmos" | "geometric_morph" | "wave_visualizer" | "parallax_scene" | "outro_cta" | "custom";
export const SCENE_KINDS: SceneKind[] = [
  "kinetic_title", "headline_statement", "typewriter", "lower_third", "bullet_list", "chapter_card", "data_infographic", "big_stat",
  "animated_chart", "process_diagram", "timeline_flow", "split_comparison", "editorial_quote", "particle_cosmos", "geometric_morph",
  "wave_visualizer", "parallax_scene", "outro_cta", "custom",
];
export type VisualSystem = "aurora" | "paper" | "blueprint" | "cinema" | "neon" | "minimal" | "organic" | "mono" | "gradient_mesh";
export const VISUAL_SYSTEMS: VisualSystem[] = ["aurora", "paper", "blueprint", "cinema", "neon", "minimal", "organic", "mono", "gradient_mesh"];
export type TransitionType = "fade" | "wipe_left" | "wipe_right" | "wipe_up" | "zoom_through" | "morph_glow" | "cut" | "slide_push" | "iris";

export interface ColorPalette {
  name: string; background: string; surface: string; primary: string; secondary: string; accent: string; text: string; muted: string;
}

export interface TypographyConfig {
  /** Bundled OFL families: inter | jetbrains-mono | playfair | bebas */
  display: string; body: string; mono: string; displayWeight: number; bodyWeight: number; scale: number; letterSpacingEm: number;
}

export interface StyleSpec { visualSystem: VisualSystem; motionIntensity: number; grain: boolean; vignette: boolean; letterbox: boolean; }

export interface UiSpec { showHud: boolean; showProgress: boolean; timecode: boolean; brandText?: string; watermark?: string; }

export interface SceneMetricItem { label: string; value: number; unit?: string; color?: string; note?: string; }
export interface ChartSeries { name: string; values: number[]; color?: string; }
export interface ChartSpec { kind: "bar" | "line" | "donut" | "area"; title?: string; categories: string[]; series: ChartSeries[]; valueSuffix?: string; yMax?: number; }

export interface SceneVisual {
  metrics?: SceneMetricItem[]; items?: string[]; steps?: string[]; milestones?: string[]; chart?: ChartSpec;
  attribution?: string; left?: Record<string, unknown>; right?: Record<string, unknown>;
  statLabel?: string; statValue?: number; statUnit?: string; statPrefix?: string;
  keywords?: string[]; ctaText?: string; particleCount?: number; shape?: string; accentColor?: string; image?: string; speed?: number;
}

export interface SceneLayoutHints { align?: "center" | "left" | "right" | "top" | "bottom"; density?: "compact" | "normal" | "airy"; emphasis?: "title" | "body" | "visual"; }

export interface SceneSpec {
  id: string; index: number; kind: SceneKind; title: string; subtitle?: string; body?: string;
  startFrame: number; durationFrames: number; endFrame: number;
  transitionIn: TransitionType; transitionDurationFrames: number; energy: number; seed: number;
  visual?: SceneVisual; narration?: string; layout?: SceneLayoutHints; brandText?: string;
  customHtml?: string; customCss?: string; customJs?: string;
}

export type BgmMood =
  | "cinematic_ambient" | "electronic_pulse" | "corporate_clean" | "warm_inspirational" | "dark_tension"
  | "playful_tech" | "lofi_study" | "epic_trailer";
export const BGM_MOODS: BgmMood[] = ["cinematic_ambient", "electronic_pulse", "corporate_clean", "warm_inspirational", "dark_tension", "playful_tech", "lofi_study", "epic_trailer"];

export interface BgmSpec {
  enabled: boolean; mood: BgmMood; bpm: number; key: string; volumeDb: number; fadeInSeconds: number; fadeOutSeconds: number;
  duckUnderVoiceDb: number; source: "auto" | "procedural" | "supercollider" | "csound" | "faust" | "external_url"; externalUrl?: string;
  introSeconds: number; outroSeconds: number; intensityCurve?: number[];
}

export type SfxKind =
  | "impact" | "cinematic_hit" | "sub_drop" | "whoosh" | "swipe" | "riser" | "transition_sweep" | "reveal_chime" | "success_chime"
  | "sparkle" | "ui_click" | "pop" | "typewriter_key" | "ambient_pad" | "heartbeat" | "glitch" | "riser_reverse" | "boom_soft";
export const SFX_KINDS: SfxKind[] = [
  "impact", "cinematic_hit", "sub_drop", "whoosh", "swipe", "riser", "transition_sweep", "reveal_chime", "success_chime", "sparkle",
  "ui_click", "pop", "typewriter_key", "ambient_pad", "heartbeat", "glitch", "riser_reverse", "boom_soft",
];

export interface SfxCue { id: string; kind: SfxKind; frame: number; timestampSeconds: number; durationSeconds: number; volumeDb: number; reason: string; sceneId?: string; pan?: number; }

export interface NarrationSegment { id: string; sceneId: string; text: string; startFrame: number; endFrame: number; voice: string; speed: number; pauseAfterSeconds: number; }

export interface NarrationConfig { enabled: boolean; provider: "auto" | "kokoro" | "espeak" | "piper" | "none"; voice: string; language: string; segments: NarrationSegment[]; generateSubtitles: boolean; burnIn: boolean; }

export interface MasterSpec { targetLufs: number; truePeakDb: number; normalize: boolean; sfxPriorityDb: number; }

export interface AudioSpec { sampleRate: typeof LOCKED_SAMPLE_RATE; channels: 2; bgm: BgmSpec; sfx: SfxCue[]; narration: NarrationConfig; master: MasterSpec; }

export interface OutputConfig {
  format: "mp4"; generateThumbnail: boolean; generatePreview: boolean; previewDurationSeconds: number; preserveStems: boolean;
  publishToGithubRelease: boolean; publishToGallery: boolean; generateQaFrames: boolean; subtitlesFormat: string[]; thumbnailSeconds?: number;
}

export interface RenderConfig { chunkDurationSeconds: number; maxParallelBrowsers: number; jpegQuality: number; deviceScaleFactor: number; maxMemoryMiB: number; }

export interface ProductionManifest {
  schemaVersion: string; projectId: string; title: string; brief: string; topic: string; genre: string;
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
  storageBackend: "github_release" | "r2" | "instabox" | "local"; createdAt: string;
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
