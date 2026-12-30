export type PluginCategory =
  | "browser_renderer"
  | "visual_generation"
  | "asset_processing"
  | "tts"
  | "music_generation"
  | "sound_effects"
  | "subtitles"
  | "video_encoding"
  | "storage"
  | "quality_assurance";

export interface PluginDescriptor {
  id: string;
  name: string;
  version: string;
  category: PluginCategory;
  description: string;
  capabilities: string[];
  requiredBinaries?: string[];
  requiredEnv?: string[];
  optional: boolean;
  priority: number;
  resourceProfile: {
    cpuCores: number;
    memoryMiB: number;
    gpuRequired: boolean;
  };
  timeoutSeconds: number;
  status?: "available" | "unavailable" | "degraded" | "configured";
  statusReason?: string;
}

export const CORE_PLUGIN_CATALOGUE: PluginDescriptor[] = [
  {
    id: "browser.chromium-playwright",
    name: "Chromium + Playwright Renderer",
    version: "1.0.0",
    category: "browser_renderer",
    description: "Deterministic headless Chromium frame-by-frame visual renderer controlled by Playwright at 60 FPS CFR.",
    capabilities: ["html_css_js", "svg", "canvas_2d", "webgl", "deterministic_seek", "chunked_render", "multi_aspect_ratio"],
    requiredBinaries: ["chromium", "playwright"],
    optional: false,
    priority: 100,
    resourceProfile: { cpuCores: 2, memoryMiB: 2048, gpuRequired: false },
    timeoutSeconds: 600
  },
  {
    id: "visual.generative-html",
    name: "Pure-Generative HTML/CSS/SVG/Canvas Engine",
    version: "1.0.0",
    category: "visual_generation",
    description: "Dynamically synthesizes original multi-scene HTML/CSS/JS compositions with responsive aspect-ratio adaptation.",
    capabilities: ["kinetic_typography", "particle_cosmos", "data_infographic", "geometric_morph", "process_diagram", "split_comparison", "editorial_quote", "wave_visualizer", "chapter_card", "outro_cta"],
    optional: false,
    priority: 100,
    resourceProfile: { cpuCores: 1, memoryMiB: 256, gpuRequired: false },
    timeoutSeconds: 60
  },
  {
    id: "assets.pillow-imagemagick",
    name: "Pillow / ImageMagick Asset Processor",
    version: "1.0.0",
    category: "asset_processing",
    description: "Optional raster preprocessing, thumbnail optimization, and contact-sheet generation.",
    capabilities: ["thumbnail_resize", "format_conversion", "contact_sheet"],
    requiredBinaries: ["convert"],
    optional: true,
    priority: 70,
    resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false },
    timeoutSeconds: 120
  },
  {
    id: "tts.kokoro",
    name: "Kokoro Neural TTS",
    version: "1.0.0",
    category: "tts",
    description: "Locked narration foundation for natural voiceover synthesis inside prepared Instabox sandboxes.",
    capabilities: ["voiceover", "multi_segment", "sentence_timing"],
    optional: true,
    priority: 100,
    resourceProfile: { cpuCores: 2, memoryMiB: 2048, gpuRequired: false },
    timeoutSeconds: 300
  },
  {
    id: "tts.espeak-ng",
    name: "eSpeak-NG Offline Fallback TTS",
    version: "1.0.0",
    category: "tts",
    description: "Lightweight local speech synthesizer used as an automatic fallback when Kokoro weights are not provisioned.",
    capabilities: ["voiceover", "offline_synthesis"],
    requiredBinaries: ["espeak-ng"],
    optional: true,
    priority: 40,
    resourceProfile: { cpuCores: 1, memoryMiB: 128, gpuRequired: false },
    timeoutSeconds: 120
  },
  {
    id: "music.supercollider",
    name: "SuperCollider Algorithmic Music Engine",
    version: "1.0.0",
    category: "music_generation",
    description: "Locked procedural music and soundscape synthesis engine.",
    capabilities: ["algorithmic_music", "soundscapes", "realtime_dsp"],
    requiredBinaries: ["sclang"],
    optional: true,
    priority: 100,
    resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false },
    timeoutSeconds: 300
  },
  {
    id: "music.csound",
    name: "Csound Synthesis Engine",
    version: "1.0.0",
    category: "music_generation",
    description: "Locked instrument synthesis and complex audio rendering engine.",
    capabilities: ["instrument_synthesis", "orchestral_pads", "audio_transform"],
    requiredBinaries: ["csound"],
    optional: true,
    priority: 90,
    resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false },
    timeoutSeconds: 300
  },
  {
    id: "music.faust",
    name: "FAUST DSP Compiler",
    version: "1.0.0",
    category: "music_generation",
    description: "Locked custom DSP algorithms, filters, dynamics, and effect chains.",
    capabilities: ["dsp_filters", "custom_effects", "dynamics"],
    requiredBinaries: ["faust"],
    optional: true,
    priority: 85,
    resourceProfile: { cpuCores: 1, memoryMiB: 256, gpuRequired: false },
    timeoutSeconds: 180
  },
  {
    id: "music.procedural-dsp",
    name: "Procedural NumPy/SciPy Audio Synthesizer",
    version: "1.0.0",
    category: "music_generation",
    description: "Zero-external-dependency harmonic BGM composer producing rich stereo 48 kHz soundtracks matched to mood, BPM, and key.",
    capabilities: ["bgm_synthesis", "harmonic_pads", "basslines", "arpeggios", "beat_sync", "fade_envelope"],
    optional: false,
    priority: 75,
    resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false },
    timeoutSeconds: 180
  },
  {
    id: "sfx.procedural-foley",
    name: "Procedural Timeline SFX Engine",
    version: "1.0.0",
    category: "sound_effects",
    description: "Synthesizes intentional frame-synced SFX cues (whoosh, impact, reveal_chime, ui_click, riser, sub_drop, sparkle, pop).",
    capabilities: ["whoosh", "impact", "reveal_chime", "ui_click", "riser", "sub_drop", "sparkle", "pop"],
    optional: false,
    priority: 100,
    resourceProfile: { cpuCores: 1, memoryMiB: 256, gpuRequired: false },
    timeoutSeconds: 60
  },
  {
    id: "subtitles.srt-generator",
    name: "Frame-Synced SRT/VTT Caption Engine",
    version: "1.0.0",
    category: "subtitles",
    description: "Generates accurate SRT/VTT captions synchronized directly to the integer 60 FPS narration timeline.",
    capabilities: ["srt", "vtt", "burn_in"],
    optional: true,
    priority: 100,
    resourceProfile: { cpuCores: 1, memoryMiB: 64, gpuRequired: false },
    timeoutSeconds: 30
  },
  {
    id: "encoding.ffmpeg-native",
    name: "Native FFmpeg 60 FPS Mastering Engine",
    version: "1.0.0",
    category: "video_encoding",
    description: "Strict CFR 60 FPS H.264/yuv420p encoding, 48 kHz AAC audio mixing, ducking, loudnorm, chunk concatenation, thumbnail & preview export.",
    capabilities: ["h264_mp4", "cfr_60fps", "audio_mixing", "bgm_ducking", "loudnorm", "chunk_concat", "thumbnail", "preview"],
    requiredBinaries: ["ffmpeg"],
    optional: false,
    priority: 100,
    resourceProfile: { cpuCores: 2, memoryMiB: 1024, gpuRequired: false },
    timeoutSeconds: 600
  },
  {
    id: "storage.github-releases",
    name: "GitHub Releases Artifact Storage",
    version: "1.0.0",
    category: "storage",
    description: "Uploads final MP4 videos, previews, thumbnails, and QC reports to GitHub Releases so the Git repo stays lightweight.",
    capabilities: ["video_upload", "public_url", "asset_checksums", "gallery_linking"],
    requiredEnv: ["GITHUB_TOKEN"],
    optional: false,
    priority: 100,
    resourceProfile: { cpuCores: 1, memoryMiB: 128, gpuRequired: false },
    timeoutSeconds: 300
  },
  {
    id: "storage.cloudflare-r2",
    name: "Cloudflare R2 Object Storage",
    version: "1.0.0",
    category: "storage",
    description: "Optional S3-compatible object storage backend when R2 is enabled on the Cloudflare account.",
    capabilities: ["video_upload", "presigned_urls", "cdn_delivery"],
    requiredEnv: ["R2_BUCKET_NAME"],
    optional: true,
    priority: 90,
    resourceProfile: { cpuCores: 1, memoryMiB: 128, gpuRequired: false },
    timeoutSeconds: 300
  },
  {
    id: "qa.ffprobe-strict",
    name: "FFprobe Strict 60 FPS QC Engine",
    version: "1.0.0",
    category: "quality_assurance",
    description: "Validates exact CFR 60 FPS, resolution, aspect ratio, duration, audio stream, sample rate, clipping, sync drift, and hard-fail rules.",
    capabilities: ["cfr_60_verify", "audio_sync_check", "clipping_detect", "integrity_check", "quality_score"],
    requiredBinaries: ["ffprobe"],
    optional: false,
    priority: 100,
    resourceProfile: { cpuCores: 1, memoryMiB: 256, gpuRequired: false },
    timeoutSeconds: 120
  }
];

export class PluginRegistry {
  private readonly plugins = new Map<string, PluginDescriptor>();

  constructor(initial: PluginDescriptor[] = CORE_PLUGIN_CATALOGUE) {
    for (const p of initial) {
      this.plugins.set(p.id, { ...p });
    }
  }

  register(plugin: PluginDescriptor): void {
    this.plugins.set(plugin.id, { ...plugin });
  }

  get(id: string): PluginDescriptor | undefined {
    return this.plugins.get(id);
  }

  list(category?: PluginCategory): PluginDescriptor[] {
    const items = Array.from(this.plugins.values());
    return category ? items.filter((p) => p.category === category) : items;
  }

  listCategories(): Record<PluginCategory, PluginDescriptor[]> {
    const grouped = {} as Record<PluginCategory, PluginDescriptor[]>;
    for (const p of this.plugins.values()) {
      if (!grouped[p.category]) grouped[p.category] = [];
      grouped[p.category].push(p);
    }
    return grouped;
  }
}
