import type { PluginCategory } from "./types.ts";
import { SCENE_KINDS, SFX_KINDS, VISUAL_SYSTEMS, BGM_MOODS, INSTRUMENT_NAMES, DRUM_NAMES, VENDOR_LIBS } from "./catalogue.ts";

const NS = { scenes: SCENE_KINDS.length, sfx: SFX_KINDS.length, systems: VISUAL_SYSTEMS.length, moods: BGM_MOODS.length, instruments: INSTRUMENT_NAMES.length, drums: DRUM_NAMES.length, libs: Object.keys(VENDOR_LIBS).length };

/**
 * Control-plane plugin catalogue: what the *platform* can integrate. The production plane reports
 * what is *actually installed* on a given worker (`rkf health` → `list_plugins` merges both views).
 */
export { PLUGIN_CATEGORIES } from "./types.ts";

export interface PluginDescriptor {
  id: string; name: string; version: string; category: PluginCategory; description: string; capabilities: string[];
  requiredBinaries?: string[]; requiredEnv?: string[]; optional: boolean; priority: number;
  resourceProfile: { cpuCores: number; memoryMiB: number; gpuRequired: boolean }; timeoutSeconds: number;
  status?: "available" | "unavailable" | "degraded" | "configured"; statusReason?: string;
}

const SFX_CAPABILITIES = ["whoosh", "impact", "riser", "ui_click", "pop", "swipe", "chime", "sparkle", "sub_drop", "typewriter", "ambient", "heartbeat", "glitch"];

export const CORE_PLUGIN_CATALOGUE: PluginDescriptor[] = [
  { id: "browser.chromium-playwright", name: "Chromium + Playwright Renderer", version: "3.4.0", category: "browser_renderer", description: "Deterministic headless Chromium frame-by-frame renderer controlled by Playwright; pure-function seek(frame) at exact CFR.", capabilities: ["html_css_js", "svg", "canvas_2d", "deterministic_seek", "chunked_render", "multi_aspect_ratio", "crash_recovery"], requiredBinaries: ["chromium", "playwright"], optional: false, priority: 100, resourceProfile: { cpuCores: 2, memoryMiB: 2048, gpuRequired: false }, timeoutSeconds: 600 },
  { id: "visual.generative-html", name: "Pure-Generative Scene Component Library", version: "3.4.0", category: "visual_generation", description: `${NS.systems} visual systems × ${NS.scenes} generative scene kinds (typography, charts, 3D/WebGL, shaders, physics, sketches, data viz, particle systems…), bundled OFL fonts and ${NS.libs} vendored JS libraries.`, capabilities: ["kinetic_typography", "lower_third", "animated_charts", "big_stats", "process_diagrams", "parallax", "particles", "webgl_3d", "glsl_shaders", "physics", "data_viz", "captions", `${NS.systems}_visual_systems`], optional: false, priority: 100, resourceProfile: { cpuCores: 1, memoryMiB: 256, gpuRequired: false }, timeoutSeconds: 60 },
  { id: "assets.pillow-imagemagick", name: "Pillow / ImageMagick Asset Processor", version: "3.4.0", category: "asset_processing", description: "Optional raster preprocessing, thumbnails, contact sheets.", capabilities: ["thumbnail_resize", "format_conversion", "contact_sheet"], requiredBinaries: ["convert"], optional: true, priority: 70, resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false }, timeoutSeconds: 120 },
  { id: "tts.kokoro", name: "Kokoro-82M Neural TTS (ONNX/torch)", version: "3.4.0", category: "tts", description: "Narration foundation; 54 voices, 8 voice-direction styles (EQ, de-ess, compression, room, pitch), CPU inference, provisioned once per sandbox.", capabilities: ["voiceover", "multi_segment", "word_timing"], optional: true, priority: 100, resourceProfile: { cpuCores: 2, memoryMiB: 2048, gpuRequired: false }, timeoutSeconds: 300 },
  { id: "tts.espeak-ng", name: "eSpeak-NG Offline TTS", version: "3.4.0", category: "tts", description: "Always-on offline fallback synthesizer.", capabilities: ["voiceover", "offline_synthesis"], requiredBinaries: ["espeak-ng"], optional: true, priority: 40, resourceProfile: { cpuCores: 1, memoryMiB: 128, gpuRequired: false }, timeoutSeconds: 120 },
  { id: "tts.piper", name: "Piper Neural TTS", version: "3.4.0", category: "tts", description: "Optional local neural voices when a Piper model is configured.", capabilities: ["voiceover"], requiredBinaries: ["piper"], optional: true, priority: 60, resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false }, timeoutSeconds: 180 },
  { id: "music.supercollider", name: "SuperCollider NRT Synthesis Engine", version: "3.4.0", category: "music_generation", description: "SynthDef + Score.recordNRT renders of the generated score.", capabilities: ["algorithmic_music", "soundscapes"], requiredBinaries: ["scsynth", "sclang"], optional: true, priority: 100, resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false }, timeoutSeconds: 300 },
  { id: "music.csound", name: "Csound Synthesis Engine", version: "3.4.0", category: "music_generation", description: "Generated .csd orchestra + score rendered offline.", capabilities: ["instrument_synthesis", "score_render"], requiredBinaries: ["csound"], optional: true, priority: 90, resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false }, timeoutSeconds: 300 },
  { id: "music.faust", name: "FAUST DSP Compiler", version: "3.4.0", category: "music_generation", description: "Mastering chain expressed as block-diagram algebra, compiled to native code.", capabilities: ["dsp_filters", "custom_effects", "dynamics"], requiredBinaries: ["faust", "g++"], optional: true, priority: 85, resourceProfile: { cpuCores: 1, memoryMiB: 256, gpuRequired: false }, timeoutSeconds: 180 },
  { id: "music.procedural-dsp", name: "Procedural BGM Composer", version: "3.4.0", category: "music_generation", description: `Streaming arrangement engine: ${NS.moods} moods, modes/progressions, ${NS.instruments} instruments, ${NS.drums} drum voices, grooves, up to 32 layered tracks, beat-synced envelope.`, capabilities: ["bgm_synthesis", "beat_sync", "scene_intensity_automation", "long_form_streaming"], optional: false, priority: 75, resourceProfile: { cpuCores: 1, memoryMiB: 512, gpuRequired: false }, timeoutSeconds: 180 },
  { id: "sfx.procedural-foley", name: "Procedural SFX Library", version: "3.4.0", category: "sound_effects", description: `${NS.sfx} synthesized SFX kinds with a 13-parameter sound-design stage, placed on exact frame boundaries matching the runtime's animation events.`, capabilities: SFX_CAPABILITIES, optional: false, priority: 100, resourceProfile: { cpuCores: 1, memoryMiB: 256, gpuRequired: false }, timeoutSeconds: 60 },
  { id: "subtitles.srt-generator", name: "Caption Engine", version: "3.4.0", category: "subtitles", description: "SRT + VTT captions timed to narration; optional burned-in captions.", capabilities: ["srt", "vtt", "burn_in"], optional: true, priority: 100, resourceProfile: { cpuCores: 1, memoryMiB: 64, gpuRequired: false }, timeoutSeconds: 30 },
  { id: "encoding.ffmpeg-native", name: "FFmpeg Mastering Engine", version: "3.4.0", category: "video_encoding", description: "Strict CFR H.264 (limited-range BT.709), AAC 48 kHz, decoded frame-count verification, thumbnails and previews.", capabilities: ["h264_mp4", "exact_frame_count", "audio_mixing", "ducking", "loudnorm", "thumbnail", "preview"], requiredBinaries: ["ffmpeg"], optional: false, priority: 100, resourceProfile: { cpuCores: 2, memoryMiB: 1024, gpuRequired: false }, timeoutSeconds: 600 },
  { id: "storage.github-releases", name: "GitHub Releases Artifact Storage", version: "3.4.0", category: "storage", description: "Gateway streams finished artifacts into per-job GitHub Releases (public HTTPS download URLs) controlled through MCP.", capabilities: ["video_upload", "public_url", "asset_checksums", "release_management", "gallery_linking"], requiredEnv: ["GITHUB_TOKEN"], optional: false, priority: 100, resourceProfile: { cpuCores: 1, memoryMiB: 128, gpuRequired: false }, timeoutSeconds: 300 },
  { id: "storage.cloudflare-r2", name: "Cloudflare R2 Object Storage", version: "1.0.0", category: "storage", description: "Optional S3-compatible backend once R2 is enabled on the Cloudflare account.", capabilities: ["video_upload", "cdn_delivery"], requiredEnv: ["R2_BUCKET"], optional: true, priority: 90, resourceProfile: { cpuCores: 1, memoryMiB: 128, gpuRequired: false }, timeoutSeconds: 300 },
  { id: "qa.ffprobe-strict", name: "QC Engine v2", version: "3.4.0", category: "quality_assurance", description: "Full decode, exact decoded frame count, exact CFR rate, black/freeze detection, EBU R128, sync, weighted score with hard-fail rules.", capabilities: ["exact_cfr_verify", "decode_integrity", "loudness", "audio_sync_check", "quality_score", "qa_frames"], requiredBinaries: ["ffprobe"], optional: false, priority: 100, resourceProfile: { cpuCores: 1, memoryMiB: 256, gpuRequired: false }, timeoutSeconds: 180 },
];


export class PluginRegistry {
  private readonly plugins = new Map<string, PluginDescriptor>();
  constructor(initial: PluginDescriptor[] = CORE_PLUGIN_CATALOGUE) {
    for (const p of initial) this.plugins.set(p.id, { ...p });
  }
  register(plugin: PluginDescriptor): void { this.plugins.set(plugin.id, { ...plugin }); }
  get(id: string): PluginDescriptor | undefined { return this.plugins.get(id); }
  list(category?: PluginCategory): PluginDescriptor[] {
    const items = Array.from(this.plugins.values());
    return category ? items.filter((p) => p.category === category) : items;
  }
  listCategories(): Record<string, PluginDescriptor[]> {
    const grouped: Record<string, PluginDescriptor[]> = {};
    for (const p of this.plugins.values()) (grouped[p.category] ||= []).push(p);
    return grouped;
  }
  statusView(runtimePlugins?: Array<{ id: string; status: string; version?: string | null; reason?: string | null }>): Array<PluginDescriptor & { runtimeStatus?: string }> {
    const rt = new Map((runtimePlugins || []).map((p) => [p.id, p]));
    return this.list().map((p) => {
      const r = rt.get(p.id);
      return { ...p, runtimeStatus: r ? r.status : undefined, statusReason: r?.reason ?? p.statusReason, version: r?.version || p.version };
    });
  }
}
