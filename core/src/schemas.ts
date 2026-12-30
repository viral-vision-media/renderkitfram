import { z } from "zod";
import { LOCKED_FPS, LOCKED_SAMPLE_RATE } from "./types.ts";

export const aspectFormatSchema = z.union([
  z.enum(["16:9", "9:16", "1:1", "4:5", "landscape", "portrait", "vertical", "square", "social_portrait"]),
  z.object({
    width: z.number().int().min(256).max(3840),
    height: z.number().int().min(256).max(3840),
    bitrateKbps: z.number().int().min(1000).max(50000).optional()
  })
]);

export const createVideoProjectSchema = z.object({
  title: z.string().min(2).max(160),
  brief: z.string().min(5).max(4000),
  topic: z.string().min(2).max(200).optional(),
  style: z.string().min(2).max(200).optional(),
  durationSeconds: z.number().min(2).max(1800).default(15),
  aspectRatios: z.array(aspectFormatSchema).min(1).max(4).default(["16:9"]),
  script: z.string().max(10000).optional(),
  bgmEnabled: z.boolean().default(true),
  bgmMood: z
    .enum(["cinematic_ambient", "electronic_pulse", "corporate_clean", "warm_inspirational", "dark_tension", "playful_tech"])
    .optional(),
  sfxEnabled: z.boolean().default(true),
  voiceoverEnabled: z.boolean().default(false),
  voice: z.string().max(80).default("af_heart"),
  language: z.string().max(16).default("en"),
  chunkDurationSeconds: z.number().min(1).max(60).default(5),
  generatePreview: z.boolean().default(true),
  generateThumbnail: z.boolean().default(true),
  preserveStems: z.boolean().default(true),
  publishToGithubRelease: z.boolean().default(true),
  publishToGallery: z.boolean().default(true)
});

export const submitVideoJobSchema = createVideoProjectSchema.extend({
  projectId: z.string().min(2).max(120).optional(),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  idempotencyKey: z.string().min(1).max(200).optional(),
  autoExecute: z.boolean().default(true)
});

export const generateStoryboardSchema = z.object({
  projectId: z.string().optional(),
  title: z.string().min(2).max(160).optional(),
  brief: z.string().min(5).max(4000),
  topic: z.string().max(200).optional(),
  style: z.string().max(200).optional(),
  durationSeconds: z.number().min(2).max(1800).default(15),
  aspectRatios: z.array(aspectFormatSchema).min(1).max(4).default(["16:9"]),
  script: z.string().max(10000).optional(),
  voiceoverEnabled: z.boolean().default(false),
  bgmMood: z
    .enum(["cinematic_ambient", "electronic_pulse", "corporate_clean", "warm_inspirational", "dark_tension", "playful_tech"])
    .optional()
});

export const jobIdSchema = z.object({
  jobId: z.string().min(3).max(120)
});

export const exportFormatsSchema = z.object({
  projectId: z.string().min(3).max(120),
  aspectRatios: z.array(aspectFormatSchema).min(1).max(4),
  priority: z.enum(["low", "normal", "high"]).default("normal")
});

export const renderPreviewSchema = z.object({
  projectId: z.string().optional(),
  title: z.string().min(2).max(160).optional(),
  brief: z.string().min(5).max(4000).optional(),
  durationSeconds: z.number().min(2).max(15).default(5),
  aspectRatio: aspectFormatSchema.default("16:9")
});

export const listJobsSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20),
  status: z.string().max(40).optional()
});

export const publishVideoSchema = z.object({
  jobId: z.string().min(3).max(120),
  tagName: z.string().max(100).optional(),
  updateGallery: z.boolean().default(true)
});

export const lockedVideoConstraintSchema = z.object({
  fps: z.literal(LOCKED_FPS),
  sampleRate: z.literal(LOCKED_SAMPLE_RATE)
});

export type CreateVideoProjectInput = z.infer<typeof createVideoProjectSchema>;
export type SubmitVideoJobInput = z.infer<typeof submitVideoJobSchema>;
export type GenerateStoryboardInput = z.infer<typeof generateStoryboardSchema>;
