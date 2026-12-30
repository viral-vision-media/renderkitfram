export const PROJECT_NAME = "renderkitfram" as const;
export const SCHEMA_VERSION = "1.0.0" as const;
export const LOCKED_FPS = 60 as const;
export const LOCKED_SAMPLE_RATE = 48000 as const;
export const SAMPLES_PER_FRAME = LOCKED_SAMPLE_RATE / LOCKED_FPS; // Exact integer: 800

export type AspectRatioFormat = "landscape" | "portrait" | "square" | "social_portrait" | "custom";

export interface AspectRatioProfile {
  id: string;
  format: AspectRatioFormat;
  aspectRatio: string;
  width: number;
  height: number;
  layoutMode: "wide" | "vertical" | "square" | "tall";
  safeMarginPct: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  };
  fps: typeof LOCKED_FPS;
  codec: "h264";
  pixelFormat: "yuv420p";
  audioCodec: "aac";
  sampleRate: typeof LOCKED_SAMPLE_RATE;
  bitrateKbps: number;
  description: string;
}

export type SceneVisualArchetype =
  | "kinetic_title"
  | "particle_cosmos"
  | "data_infographic"
  | "geometric_morph"
  | "process_diagram"
  | "split_comparison"
  | "editorial_quote"
  | "wave_visualizer"
  | "chapter_card"
  | "outro_cta";

export type TransitionType =
  | "fade"
  | "wipe_left"
  | "wipe_up"
  | "zoom_through"
  | "morph_glow"
  | "cut";

export interface ColorPalette {
  name: string;
  background: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  text: string;
  muted: string;
}

export interface TypographyConfig {
  displayFont: string;
  bodyFont: string;
  monoFont: string;
  scale: number;
}

export interface SceneMetricItem {
  label: string;
  value: number;
  unit?: string;
  color?: string;
}

export interface SceneSpec {
  id: string;
  index: number;
  title: string;
  subtitle?: string;
  body?: string;
  archetype: SceneVisualArchetype;
  startFrame: number;
  durationFrames: number;
  endFrame: number;
  transitionIn: TransitionType;
  transitionDurationFrames: number;
  energy: number; // 0.0 - 1.0 animation intensity
  seed: number;
  metrics?: SceneMetricItem[];
  highlights?: string[];
  customHtml?: string;
  customCss?: string;
  customJs?: string;
}

export type BgmMood =
  | "cinematic_ambient"
  | "electronic_pulse"
  | "corporate_clean"
  | "warm_inspirational"
  | "dark_tension"
  | "playful_tech";

export interface BgmSpec {
  enabled: boolean;
  mood: BgmMood;
  bpm: number;
  key: string;
  volumeDb: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  duckUnderVoiceDb: number;
  source: "procedural" | "supercollider" | "csound" | "faust" | "external_url";
  externalUrl?: string;
}

export type SfxKind =
  | "whoosh"
  | "impact"
  | "reveal_chime"
  | "ui_click"
  | "riser"
  | "sub_drop"
  | "sparkle"
  | "pop";

export interface SfxCue {
  id: string;
  kind: SfxKind;
  frame: number;
  timestampSeconds: number;
  durationSeconds: number;
  volumeDb: number;
  reason: string;
  sceneId?: string;
}

export interface NarrationSegment {
  id: string;
  sceneId: string;
  text: string;
  startFrame: number;
  endFrame: number;
  voice: string;
  speed: number;
  pauseAfterSeconds: number;
}

export interface AudioSpec {
  sampleRate: typeof LOCKED_SAMPLE_RATE;
  channels: 2;
  targetLufs: number;
  bgm: BgmSpec;
  sfx: SfxCue[];
  narration: {
    enabled: boolean;
    provider: "kokoro" | "espeak" | "external" | "none";
    voice: string;
    language: string;
    segments: NarrationSegment[];
    generateSubtitles: boolean;
  };
}

export interface ProductionManifest {
  schemaVersion: typeof SCHEMA_VERSION;
  projectId: string;
  title: string;
  brief: string;
  topic: string;
  style: string;
  durationSeconds: number;
  totalFrames: number;
  totalAudioSamples: number;
  fps: typeof LOCKED_FPS;
  chunkDurationSeconds: number;
  palette: ColorPalette;
  typography: TypographyConfig;
  profiles: AspectRatioProfile[];
  scenes: SceneSpec[];
  audio: AudioSpec;
  output: {
    format: "mp4";
    generateThumbnail: boolean;
    generatePreview: boolean;
    previewDurationSeconds: number;
    preserveStems: boolean;
    publishToGithubRelease: boolean;
    publishToGallery: boolean;
  };
  createdAt: string;
  contentHash?: string;
}

export type JobStatus =
  | "CREATED"
  | "VALIDATING"
  | "PLANNING"
  | "QUEUED"
  | "RUNNING"
  | "ASSEMBLING"
  | "QC"
  | "PUBLISHING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "PARTIALLY_COMPLETED";

export interface JobProgress {
  stage: string;
  percent: number;
  completedChunks: number;
  totalChunks: number;
  completedFormats: string[];
  message: string;
}

export interface ArtifactRecord {
  id: string;
  jobId: string;
  kind: "video" | "thumbnail" | "preview" | "audio_master" | "audio_stem" | "subtitles" | "manifest" | "qc_report" | "logs";
  formatProfile?: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  url?: string;
  storageBackend: "github_release" | "r2" | "instabox" | "local";
  createdAt: string;
}

export interface QcReport {
  passed: boolean;
  score: number;
  hardFailures: string[];
  warnings: string[];
  videoChecks: {
    codec?: string;
    width?: number;
    height?: number;
    fps?: number;
    rFrameRate?: string;
    avgFrameRate?: string;
    isCfr60?: boolean;
    durationSeconds?: number;
    frameCount?: number;
    pixelFormat?: string;
  };
  audioChecks: {
    present: boolean;
    sampleRate?: number;
    channels?: number;
    durationSeconds?: number;
    peakDb?: number;
    clippingDetected?: boolean;
    syncDeltaMs?: number;
  };
  checkedAt: string;
}

export interface JobRecord {
  jobId: string;
  projectId: string;
  tenantId: string;
  agentId: string;
  title: string;
  status: JobStatus;
  priority: "low" | "normal" | "high";
  progress: JobProgress;
  manifest: ProductionManifest;
  assignedWorkers: string[];
  artifacts: ArtifactRecord[];
  qcReport?: QcReport;
  errorDetails?: {
    code: string;
    message: string;
    retryable: boolean;
    stage?: string;
  };
  retryCount: number;
  maxRetries: number;
  publishingStatus: "pending" | "published" | "skipped" | "failed";
  releaseUrl?: string;
  galleryUrl?: string;
  idempotencyKey?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface VideoProject {
  projectId: string;
  tenantId: string;
  title: string;
  brief: string;
  style: string;
  durationSeconds: number;
  profiles: string[];
  manifest: ProductionManifest;
  createdAt: string;
  updatedAt: string;
}

export type WorkerState = "idle" | "busy" | "starting" | "suspended" | "unhealthy" | "offline";

export interface WorkerInfo {
  workerId: string;
  sandboxId?: string;
  name: string;
  role: "visual" | "audio" | "media" | "qc" | "general";
  state: WorkerState;
  vcpus: number;
  memMiB: number;
  diskGiB: number;
  capabilities: string[];
  currentJobId?: string;
  lastHeartbeatAt: string;
  provider: "instabox" | "local";
}
