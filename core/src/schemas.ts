import { z } from "zod";
import { BGM_MOODS, DRUM_STYLES, BASS_STYLES, VOICE_STYLES, VISUAL_SYSTEMS, INSTRUMENT_NAMES, SFX_KINDS, TRANSITION_TYPES } from "./catalogue.ts";
import { ALLOWED_FPS } from "./types.ts";

const fpsSchema = z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).default(60);
export const aspectFormatSchema = z.union([
  z.enum(["16:9", "9:16", "1:1", "4:5", "16:9@4k", "landscape", "portrait", "vertical", "square", "social_portrait", "uhd"]),
  z.object({ width: z.number().int().min(256).max(3840), height: z.number().int().min(256).max(3840), bitrateKbps: z.number().int().min(1000).max(50000).optional() }),
]);

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const metricItem = z.object({ label: z.string().max(60), value: z.number(), unit: z.string().max(12).optional(), color: hex.optional(), note: z.string().max(120).optional() });
const chartSpec = z.object({
  kind: z.enum(["bar", "line", "donut", "area"]).default("bar"), title: z.string().max(120).optional(),
  categories: z.array(z.string().max(40)).max(12).default([]), series: z.array(z.object({ name: z.string().max(40).default(""), values: z.array(z.number()).max(12).default([]) })).max(4).default([]),
  valueSuffix: z.string().max(10).optional(), yMax: z.number().positive().optional(),
});
/** Classic visual payloads are typed; every other key passes straight to the generative runtime (see list_scene_kinds). */
const iconItem = z.object({ icon: z.string().max(40).optional(), label: z.string().max(80), text: z.string().max(160).optional() });
// v3.5: HUD readouts (hud_scifi: label + value) and orbit nodes (orbit_system: label + color) travel in visual.items too
const readoutItem = z.object({ icon: z.string().max(40).optional(), label: z.string().max(80).optional(), text: z.string().max(160).optional(), value: z.union([z.string().max(48), z.number()]).optional(), color: z.string().max(40).optional() }).refine((x) => x.label !== undefined || x.icon !== undefined || x.text !== undefined || x.value !== undefined, { message: "item needs a label, an icon, a text or a value" });
const isoRow = z.object({ label: z.string().max(60), icon: z.string().max(40).optional(), count: z.number().int().min(1).max(40).optional(), filled: z.number().int().min(0).max(40).optional(), value: z.number().optional(), unit: z.string().max(12).optional() });
const raceSeries = z.object({ name: z.string().max(40).default(""), values: z.array(z.number()).min(1).max(24).default([50]) });
const sceneVisual = z.object({
  metrics: z.array(metricItem).max(6).optional(), items: z.array(z.union([z.string().max(400), readoutItem])).max(24).optional(),   // a zod union keeps the first match, so one item schema carries every key steps: z.array(z.union([z.string().max(80), z.object({ svg: z.string().max(60000).optional(), label: z.string().max(160).optional(), text: z.string().max(400).optional(), icon: z.string().max(40).optional(), opts: z.record(z.string(), z.unknown()).optional() }).passthrough()])).max(12).optional(),
  milestones: z.array(z.union([z.string().max(40), iconItem])).max(6).optional(), chart: chartSpec.optional(), attribution: z.string().max(80).optional(),
  pictoRows: z.array(isoRow).max(8).optional(), series: z.array(raceSeries).max(10).optional(), cards: z.array(z.union([z.string().max(80), iconItem])).max(8).optional(), icons: z.array(z.string().max(40)).max(24).optional(),
  left: z.object({ title: z.string().max(60).optional(), items: z.array(z.string().max(80)).max(5).optional() }).optional(),
  right: z.object({ title: z.string().max(60).optional(), items: z.array(z.string().max(80)).max(5).optional() }).optional(),
  statLabel: z.string().max(60).optional(), statValue: z.number().optional(), statUnit: z.string().max(12).optional(), statPrefix: z.string().max(4).optional(),
  keywords: z.array(z.string().max(40)).max(8).optional(), ctaText: z.string().max(60).optional(), particleCount: z.number().int().min(20).max(20000).optional(),
  shape: z.string().max(20).optional(), accentColor: hex.optional(),
}).passthrough();

const transitionSchema = z.object({
  type: z.string().min(2).max(40), durationFrames: z.number().int().min(1).max(240).optional(),
  direction: z.enum(["left", "right", "up", "down", "in", "out"]).optional(), color: hex.optional(), intensity: z.number().min(0).max(2).optional(),
  scale: z.number().min(-1).max(2).optional(), amount: z.number().min(0).max(20).optional(), axis: z.enum(["x", "y"]).optional(), softness: z.number().min(0).max(40).optional(),
});

/** Scenes supplied by the agent: full creative control. Timing (durationSeconds) is optional; the planner allocates the rest. */
export const sceneInputSchema = z.object({
  id: z.string().min(2).max(60).optional(),
  kind: z.string().min(2).max(40).optional().describe("Scene kind — see list_scene_kinds / describe_scene"),
  title: z.string().max(300).optional(),
  subtitle: z.string().max(200).optional(),
  body: z.string().max(2000).optional(),
  narration: z.string().max(1200).optional(),
  visual: sceneVisual.optional().describe("Kind-specific parameters (free-form; validated by the engine)"),
  durationSeconds: z.number().min(0.25).max(600).optional(),
  energy: z.number().min(0).max(1).optional(),
  seed: z.number().int().min(0).max(4294967295).optional(),
  transitionIn: z.string().min(2).max(40).optional().describe("Shorthand transition name (fade, wipe_left, whoosh-style names… see list_transitions)"),
  transition: transitionSchema.optional().describe("Parametrized transition"),
  transitionDurationFrames: z.number().int().min(1).max(240).optional(),
  align: z.enum(["center", "left", "right", "top", "bottom"]).optional(),
  brandText: z.string().max(60).optional(),
  customHtml: z.string().max(40000).optional().describe("custom kind: your own HTML (data-rkf-anim attributes animate declaratively)"),
  customCss: z.string().max(30000).optional(),
  customJs: z.string().max(60000).optional().describe("custom kind: `function (frame, ctx) { … }`, `(frame, ctx) => { … }` or a bare body — ctx exposes W, H, FPS, progress, palette, a full-screen 2D canvas (ctx.ctx, ctx.canvas), seeded rng, state, audio (level/band/beat/bpm), ease, lerp, clamp, rgba and lib(name) for the scene's libs"),
  libs: z.array(z.string().min(2).max(20)).max(8).optional().describe("Vendor libraries to inline (three, d3, echarts, rough, zdog, chroma, noise, hljs, matter, katex)"),
});

const sfxDesignSchema = z.object({
  pitchSemitones: z.number().min(-24).max(24), brightnessDb: z.number().min(-18).max(18), drive: z.number().min(0).max(4), reverse: z.boolean(), reverb: z.number().min(0).max(1),
  intensity: z.number().min(0.3).max(2), keepDuration: z.boolean(), lowCutHz: z.number().min(20).max(8000), tailSeconds: z.number().min(0).max(4),
  width: z.number().min(0).max(2), punch: z.number().min(0.5).max(2.5), space: z.enum(["room", "plate", "chamber", "hall", "cathedral"]), distortion: z.enum(["soft", "hard", "tube", "bitcrush"]),
}).partial();

export const sfxCueInputSchema = z.object({
  kind: z.string().min(2).max(40).describe("SFX kind — see list_sfx_kinds"),
  atSeconds: z.number().min(0).max(7200).optional().describe("start time (s)"),
  frame: z.number().int().min(0).max(432000).optional().describe("exact start frame (wins over atSeconds)"),
  sceneId: z.string().max(60).optional().describe("start relative to this scene (adds its start time)"),
  durationSeconds: z.number().min(0.02).max(30).optional(),
  volumeDb: z.number().min(-60).max(6).optional(),
  pan: z.number().min(-1).max(1).optional(),
  design: sfxDesignSchema.optional().describe("Sound-design stage"),
  recipe: z.object({ layers: z.array(z.record(z.string(), z.unknown())).min(1).max(16), normalize: z.boolean().optional() }).optional()
    .describe('kind "custom": sound made on the fly from layers {type: tone|noise|fm|click|pluck|impulse, wave, freq|A4, endFreq, attack, hold, decay, start, gainDb, pan, detune, lowCutHz, highCutHz, q, noiseColor, fmRatio, fmIndex, vibratoHz, rate, repeats, repeatEvery, drive, tremoloHz}'),
  reason: z.string().max(200).optional(),
});
const motifSchema = z.array(z.union([z.object({ at: z.number().min(0).max(31), degree: z.number().min(0).max(15), len: z.number().min(1).max(16), vel: z.number().min(0.2).max(1).optional() }).passthrough(), z.tuple([z.number(), z.number()]).rest(z.number())])).min(2).max(48);

const bgmInputSchema = z.object({
  enabled: z.boolean(),
  mood: z.string().min(2).max(40).describe("BGM mood — see list_moods"),
  bpm: z.number().min(40).max(220), key: z.string().max(12),
  mode: z.string().min(2).max(20).describe("scale/mode: minor, major, dorian, phrygian, lydian, mixolydian, locrian…"),
  progression: z.array(z.union([z.number().int().min(-12).max(24), z.array(z.number().int().min(-12).max(24)).min(2).max(8)])).max(32)
    .describe("chord progression: scale-degree roots (0-based, e.g. [0, 5, 3, 4] = i–VI–iv–v) and/or explicit chords as semitone stacks relative to the tonic (0 = tonic), e.g. [[0, 3, 7, 10], [-4, 0, 3, 7]]"),
  instruments: z.record(z.string().max(40)).describe("role → instrument override (pad, keys, arp, bass, lead, counter, drums, perc, texture) — see list_instruments"),
  tracks: z.array(z.object({ instrument: z.string().min(2).max(40), gainDb: z.number().min(-40).max(6).optional(), pan: z.number().min(-1).max(1).optional(), octaves: z.number().int().min(-3).max(3).optional() })).max(32)
    .describe("extra layered tracks (multi-track BGM)"),
  drumStyle: z.string().min(2).max(40).describe("groove — see list_moods"),
  bassStyle: z.string().min(2).max(40),
  density: z.number().min(0).max(1), humanize: z.boolean(), leadRegister: z.number().int().min(48).max(96), seed: z.number().int().min(0).max(4294967295),
  volumeDb: z.number().min(-40).max(6), duckUnderVoiceDb: z.number().min(-30).max(0),
  motif: motifSchema.optional().describe("your own lead melody (2-bar 16th grid): [{at, degree, len, vel}] — 7 = the 5th above the tonic octave"), motifEvery: z.number().int().min(1).max(8).optional(),
}).partial();

const narrationSegmentInputSchema = z.object({
  sceneId: z.string().max(60).optional().describe("attach to this scene (its window)"),
  text: z.string().min(1).max(600),
  atSeconds: z.number().min(0).max(7200).optional(), durationSeconds: z.number().min(0.5).max(600).optional(),
  voice: z.string().max(40).optional(), speed: z.number().min(0.6).max(1.5).optional(), pitchSemitones: z.number().min(-12).max(12).optional(), gainDb: z.number().min(-24).max(12).optional(),
});

const narrationInputSchema = z.object({
  provider: z.enum(["auto", "kokoro", "espeak", "piper", "none"]), voice: z.string().max(40), language: z.string().min(2).max(16),
  style: z.string().min(2).max(20).describe("voice direction style — see list_voices"),
  pitchSemitones: z.number().min(-12).max(12), speed: z.number().min(0.6).max(1.5),
  lowCutHz: z.number().min(30).max(300).nullable(), presenceDb: z.number().min(-12).max(12).nullable(), airDb: z.number().min(-12).max(12).nullable(),
  compressDb: z.number().min(0).max(12).nullable(), deEssDb: z.number().min(0).max(12).nullable(), roomReverb: z.number().min(0).max(1).nullable(), stereoWidth: z.number().min(0).max(1.5).nullable(),
  generateSubtitles: z.boolean(), burnIn: z.boolean(),
  segments: z.array(narrationSegmentInputSchema).max(2000),
}).partial();

const masterInputSchema = z.object({
  targetLufs: z.number().min(-30).max(-5), truePeakDb: z.number().min(-12).max(0), normalize: z.boolean(), sfxPriorityDb: z.number().min(-24).max(12),
}).partial();

const paletteSchema = z.object({ name: z.string().max(40), background: hex, surface: hex, primary: hex, secondary: hex, accent: hex, text: hex, muted: hex });
const styleParamsSchema = z.object({
  visualSystem: z.string().min(2).max(40).describe("aurora | paper | blueprint | cinema | neon | minimal | organic | mono | gradient_mesh"),
  motionIntensity: z.number().min(0).max(1), grain: z.boolean(), vignette: z.boolean(), letterbox: z.boolean(),
  audioReactivity: z.number().min(0).max(1).describe("0..1 — backgrounds breathe with the produced score"),
}).passthrough();
const typographySchema = z.object({
  display: z.enum(["inter", "jetbrains-mono", "playfair", "bebas"]), body: z.enum(["inter", "jetbrains-mono", "playfair", "bebas"]), mono: z.enum(["inter", "jetbrains-mono", "playfair", "bebas"]),
  displayWeight: z.number().int().min(100).max(900), bodyWeight: z.number().int().min(100).max(900), scale: z.number().min(0.6).max(1.6), letterSpacingEm: z.number().min(-0.2).max(0.2),
}).partial();
const renderInputSchema = z.object({
  chunkDurationSeconds: z.number().min(0.25).max(60),
  maxParallelBrowsers: z.number().int().min(1).max(4),
  maxParallelPages: z.number().int().min(0).max(8).describe("pages rendering chunks concurrently (scales with cores; 0/1 = sequential)"),
  jpegQuality: z.number().int().min(60).max(98),
  encoderPreset: z.enum(["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow"]),
  encoderCrf: z.number().int().min(16).max(30),
  encoderThreads: z.number().int().min(0).max(64),
  screenshotMode: z.enum(["cdp", "playwright"]),
  audioReactive: z.boolean().describe("analyse the produced score for audio-reactive scenes"),
}).partial();

/** Shared creative input of `create_video` / `submit_video_job` / `generate_storyboard` (full creative control). */
const creativeInputSchema = z.object({
  title: z.string().min(2).max(160),
  brief: z.string().min(5).max(4000),
  topic: z.string().min(2).max(200).optional(),
  genre: z.string().min(2).max(60).optional(),
  style: z.string().min(2).max(200).optional().describe("free-text look & feel (e.g. 'paper editorial', 'neon cyber')"),
  styleParams: styleParamsSchema.partial().optional().describe("explicit style parameters (win over inference)"),
  visualSystem: z.enum(VISUAL_SYSTEMS as [string, ...string[]]).optional(),
  palette: z.union([z.string().max(40), paletteSchema]).optional().describe("palette name, or full hex palette object; omit → generated from the brief"),
  typography: typographySchema.optional(),
  durationSeconds: z.number().min(1).max(1800).default(15).describe("exact film length in seconds (1–1800); the scene slate, chapters and audio scale with it"),
  pacing: z.enum(["cinematic", "standard", "snappy"]).optional().describe("editing rhythm — average scene length ≈10 s / 6.5 s / 4.5 s; films ≥ 2 min default to snappy"),
  fps: fpsSchema,
  aspectRatios: z.array(aspectFormatSchema).min(1).max(4).default(["16:9"]),
  scenes: z.array(sceneInputSchema).max(2000).optional().describe("explicit scenes (full creative control); omit → the planner stages a varied slate from the brief"),
  script: z.string().max(20000).optional().describe("on-screen script (sentences → scenes)"),
  narrationScript: z.string().max(40000).optional().describe("voice-over text, spread across the whole film (≈150 words per minute of film); for films longer than ~60 s a script is the way to get a full voice-over — without one each piece of scene copy is spoken once and other scenes stay visual"),
  bgmEnabled: z.boolean().default(true),
  bgmMood: z.enum(BGM_MOODS as [string, ...string[]]).optional(),
  bgm: bgmInputSchema.optional().describe("multi-track score controls (instruments, tracks, mode, progression, grooves, density…)"),
  bgmSource: z.enum(["auto", "procedural", "supercollider", "csound", "faust", "external_url"]).optional(),
  bgmUrl: z.string().url().max(500).optional(),
  sfxEnabled: z.boolean().default(true).describe("auto SFX derived from the scenes' animation events"),
  sfx: z.array(sfxCueInputSchema).max(1000).optional().describe("explicit sound-design cues (merged with the auto cues)"),
  voiceoverEnabled: z.boolean().default(false),
  voice: z.string().max(80).default("af_heart"),
  language: z.string().min(2).max(16).default("en"),
  narration: narrationInputSchema.optional().describe("voice direction + explicit narration segments"),
  master: masterInputSchema.optional(),
  burnInCaptions: z.boolean().default(false),
  targetLufs: z.number().min(-30).max(-5).optional(),
  chunkDurationSeconds: z.number().min(0.25).max(60).default(5),
  maxParallelBrowsers: z.number().int().min(1).max(4).default(1),
  render: renderInputSchema.optional(),
  generatePreview: z.boolean().default(true),
  generateThumbnail: z.boolean().default(true),
  preserveStems: z.boolean().default(false),
  publishToGithubRelease: z.boolean().default(true),
  publishToGallery: z.boolean().default(false),
  showHud: z.boolean().default(false),
  watermark: z.string().max(60).optional(),
  brandText: z.string().max(60).optional(),
  libs: z.array(z.string().min(2).max(20)).max(10).optional().describe("vendor libraries to inline for every profile"),
  manifestPatch: z.record(z.any()).optional().describe("Deep merge onto the generated ProductionManifest (final say; validated by the engine)"),
});
export type CreativeInput = z.infer<typeof creativeInputSchema>;

export const createVideoProjectSchema = creativeInputSchema;
export type CreateVideoProjectInput = z.infer<typeof createVideoProjectSchema>;

export const submitVideoJobSchema = createVideoProjectSchema.extend({
  projectId: z.string().min(3).max(120).optional(),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  idempotencyKey: z.string().min(1).max(200).optional(),
  autoExecute: z.boolean().default(true),
});
export type SubmitVideoJobInput = z.infer<typeof submitVideoJobSchema>;

export const generateStoryboardSchema = creativeInputSchema.extend({
  projectId: z.string().optional(),
  title: z.string().min(1).max(300).optional().describe("omit → derived from the brief"),
});
export type GenerateStoryboardInput = z.infer<typeof generateStoryboardSchema>;

export const batchJobSchema = z.object({
  jobs: z.array(z.object({ projectId: z.string().min(3).max(120).optional(), priority: z.enum(["low", "normal", "high"]).default("normal"), idempotencyKey: z.string().min(1).max(200).optional(), autoExecute: z.boolean().default(true) }).and(submitVideoJobSchema)).min(1).max(100),
  stopOnError: z.boolean().default(false),
});

export const jobIdSchema = z.object({ jobId: z.string().min(3).max(120) });
export const exportFormatsSchema = z.object({
  projectId: z.string().min(3).max(120), aspectRatios: z.array(aspectFormatSchema).min(1).max(4), priority: z.enum(["low", "normal", "high"]).default("normal"),
});
export const renderPreviewSchema = z.object({
  projectId: z.string().optional(), title: z.string().min(2).max(160).optional(), brief: z.string().min(5).max(4000).optional(),
  durationSeconds: z.number().min(1).max(15).default(5), aspectRatio: aspectFormatSchema.default("16:9"),
});
export const listJobsSchema = z.object({ limit: z.number().int().min(1).max(100).default(20), status: z.string().max(40).optional(), projectId: z.string().max(120).optional() });
export const publishVideoSchema = z.object({ jobId: z.string().min(3).max(120), updateGallery: z.boolean().default(true) });
export const updateJobSchema = z.object({ jobId: z.string().min(3).max(120), priority: z.enum(["low", "normal", "high"]).optional(), queue: z.boolean().optional().describe("Queue a job created with autoExecute:false") });
export const listPluginsSchema = z.object({ category: z.string().max(40).optional() });
export const deleteReleaseSchema = z.object({ tag: z.string().min(3).max(120).regex(/^[a-zA-Z0-9_.-]+$/) });
export const createAgentSchema = z.object({
  name: z.string().min(2).max(80), tenantId: z.string().min(2).max(80).optional(), scopes: z.array(z.string().max(40)).default(["jobs:write", "jobs:read", "publish:write"]),
  maxConcurrentJobs: z.number().int().min(1).max(50).default(2), ratePerMinute: z.number().int().min(1).max(600).default(60), isAdmin: z.boolean().default(false),
});
export const registerWorkerSchema = z.object({
  name: z.string().min(2).max(80), kind: z.enum(["external", "instabox"]).default("external"), capabilities: z.array(z.string().max(40)).default(["chromium", "ffmpeg", "audio", "narration", "qc"]),
  maxConcurrency: z.number().int().min(1).max(16).default(1), workerId: z.string().min(3).max(80).optional(),
});
export const workerIdSchema = z.object({ workerId: z.string().min(3).max(80) });
export const agentIdSchema = z.object({ agentId: z.string().min(3).max(80) });
export const projectIdSchema = z.object({ projectId: z.string().min(3).max(120) });
export const updateProjectSchema = z.object({ projectId: z.string().min(3).max(120), title: z.string().min(2).max(160).optional(), brief: z.string().min(5).max(4000).optional(), style: z.string().max(200).optional() });

export const lockedVideoConstraintSchema = z.object({ fps: z.number().int(), sampleRate: z.literal(48000) });

/** Capabilities a job needs: Chromium+FFmpeg always; narration when a voiceover is requested. */
export function requiredCapabilitiesFor(input: { voiceoverEnabled: boolean; bgmSource?: string }): string[] {
  const caps = ["chromium", "ffmpeg", "audio"];
  if (input.voiceoverEnabled) caps.push("narration");
  if (input.bgmSource === "supercollider" || input.bgmSource === "csound" || input.bgmSource === "faust") caps.push(input.bgmSource);
  return caps;
}

export const ALLOWED_FPS_LIST = ALLOWED_FPS;
export const ALL_SFX_KINDS = SFX_KINDS;
export const ALL_INSTRUMENTS = INSTRUMENT_NAMES;
export const ALL_TRANSITIONS = TRANSITION_TYPES;
