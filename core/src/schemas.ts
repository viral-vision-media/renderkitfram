import { z } from "zod";
import { ALLOWED_FPS, BGM_MOODS, SCENE_KINDS, SFX_KINDS, VISUAL_SYSTEMS } from "./types.ts";

const fpsSchema = z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).default(60);
export const aspectFormatSchema = z.union([
  z.enum(["16:9", "9:16", "1:1", "4:5", "16:9@4k", "landscape", "portrait", "vertical", "square", "social_portrait", "uhd"]),
  z.object({ width: z.number().int().min(256).max(3840), height: z.number().int().min(256).max(3840), bitrateKbps: z.number().int().min(1000).max(50000).optional() }),
]);

const metricItem = z.object({ label: z.string().max(60), value: z.number(), unit: z.string().max(12).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), note: z.string().max(120).optional() });
const chartSpec = z.object({
  kind: z.enum(["bar", "line", "donut", "area"]).default("bar"), title: z.string().max(120).optional(),
  categories: z.array(z.string().max(40)).max(12).default([]), series: z.array(z.object({ name: z.string().max(40).default(""), values: z.array(z.number()).max(12).default([]) })).max(4).default([]),
  valueSuffix: z.string().max(10).optional(), yMax: z.number().positive().optional(),
});
const sceneVisual = z.object({
  metrics: z.array(metricItem).max(6).optional(), items: z.array(z.string().max(120)).max(6).optional(), steps: z.array(z.string().max(80)).max(5).optional(),
  milestones: z.array(z.string().max(40)).max(5).optional(), chart: chartSpec.optional(), attribution: z.string().max(80).optional(),
  left: z.object({ title: z.string().max(60).optional(), items: z.array(z.string().max(80)).max(5).optional() }).optional(),
  right: z.object({ title: z.string().max(60).optional(), items: z.array(z.string().max(80)).max(5).optional() }).optional(),
  statLabel: z.string().max(60).optional(), statValue: z.number().optional(), statUnit: z.string().max(12).optional(), statPrefix: z.string().max(4).optional(),
  keywords: z.array(z.string().max(40)).max(8).optional(), ctaText: z.string().max(60).optional(), particleCount: z.number().int().min(20).max(400).optional(),
  shape: z.string().max(20).optional(), accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

/** Scenes supplied by the agent: exact control over content. Timing (durationSeconds) is optional; the planner allocates the rest. */
export const sceneInputSchema = z.object({
  kind: z.enum(SCENE_KINDS as [string, ...string[]]).optional(),
  title: z.string().max(200).optional(),
  subtitle: z.string().max(120).optional(),
  body: z.string().max(600).optional(),
  narration: z.string().max(800).optional(),
  visual: sceneVisual.optional(),
  durationSeconds: z.number().min(0.25).max(600).optional(),
  energy: z.number().min(0).max(1).optional(),
  transitionIn: z.enum(["fade", "wipe_left", "wipe_right", "wipe_up", "zoom_through", "morph_glow", "cut", "slide_push", "iris"]).optional(),
  align: z.enum(["center", "left", "right", "top", "bottom"]).optional(),
  brandText: z.string().max(60).optional(),
});

export const createVideoProjectSchema = z.object({
  title: z.string().min(2).max(160),
  brief: z.string().min(5).max(4000),
  topic: z.string().min(2).max(200).optional(),
  genre: z.string().min(2).max(60).optional(),
  style: z.string().min(2).max(200).optional(),
  visualSystem: z.enum(VISUAL_SYSTEMS as [string, ...string[]]).optional(),
  palette: z.string().max(40).optional(),
  durationSeconds: z.number().min(1).max(1800).default(15),
  fps: fpsSchema,
  aspectRatios: z.array(aspectFormatSchema).min(1).max(4).default(["16:9"]),
  scenes: z.array(sceneInputSchema).max(200).optional(),
  script: z.string().max(20000).optional(),
  narrationScript: z.string().max(20000).optional(),
  bgmEnabled: z.boolean().default(true),
  bgmMood: z.enum(BGM_MOODS as [string, ...string[]]).optional(),
  bgmSource: z.enum(["auto", "procedural", "supercollider", "csound", "faust", "external_url"]).optional(),
  bgmUrl: z.string().url().max(500).optional(),
  sfxEnabled: z.boolean().default(true),
  voiceoverEnabled: z.boolean().default(false),
  voice: z.string().max(80).default("af_heart"),
  language: z.string().min(2).max(16).default("en"),
  burnInCaptions: z.boolean().default(false),
  targetLufs: z.number().min(-30).max(-5).optional(),
  chunkDurationSeconds: z.number().min(0.25).max(60).default(5),
  maxParallelBrowsers: z.number().int().min(1).max(4).default(1),
  generatePreview: z.boolean().default(true),
  generateThumbnail: z.boolean().default(true),
  preserveStems: z.boolean().default(false),
  publishToGithubRelease: z.boolean().default(true),
  publishToGallery: z.boolean().default(false),
  showHud: z.boolean().default(false),
  watermark: z.string().max(60).optional(),
  brandText: z.string().max(60).optional(),
});
export type CreateVideoProjectInput = z.infer<typeof createVideoProjectSchema>;

export const submitVideoJobSchema = createVideoProjectSchema.extend({
  projectId: z.string().min(3).max(120).optional(),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  idempotencyKey: z.string().min(1).max(200).optional(),
  autoExecute: z.boolean().default(true),
});
export type SubmitVideoJobInput = z.infer<typeof submitVideoJobSchema>;

export const generateStoryboardSchema = z.object({
  projectId: z.string().optional(), title: z.string().min(2).max(160).optional(), brief: z.string().min(5).max(4000),
  topic: z.string().max(200).optional(), genre: z.string().max(60).optional(), style: z.string().max(200).optional(),
  visualSystem: z.enum(VISUAL_SYSTEMS as [string, ...string[]]).optional(),
  durationSeconds: z.number().min(1).max(1800).default(15), fps: fpsSchema,
  aspectRatios: z.array(aspectFormatSchema).min(1).max(4).default(["16:9"]),
  scenes: z.array(sceneInputSchema).max(200).optional(), script: z.string().max(20000).optional(), narrationScript: z.string().max(20000).optional(),
  voiceoverEnabled: z.boolean().default(false), bgmMood: z.enum(BGM_MOODS as [string, ...string[]]).optional(),
});
export type GenerateStoryboardInput = z.infer<typeof generateStoryboardSchema>;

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
export const updateJobSchema = z.object({ jobId: z.string().min(3).max(120), priority: z.enum(["low", "normal", "high"]).optional() });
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
