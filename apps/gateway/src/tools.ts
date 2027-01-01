import type { JobRecord, JobStatus, ProductionManifest, VideoProject, WorkerInfo } from "@renderkitfram/core";
import { SERVER_VERSION } from "./version.ts";
import {
  ALLOWED_FPS, BGM_MOODS, CORE_PLUGIN_CATALOGUE, DRUM_NAMES, DRUM_STYLES, BASS_STYLES, ENGINE_CATALOGUE, GENRES, PLAYBOOK, INSTRUMENT_NAMES, KOKORO_VOICES, PALETTES, PALETTE_NAMES, PLUGIN_CATEGORIES, PluginRegistry,
  RenderKitError, SCENE_DOCS, SCENE_KINDS, SFX_DESIGN, SFX_KINDS, STANDARD_RENDER_PROFILES, TRANSITION_TYPES, VOICE_STYLES, VENDOR_LIBS, VISUAL_SYSTEMS,
  createAgentSchema, createProductionManifest, createVideoProjectSchema, deleteReleaseSchema, exportFormatsSchema, batchJobSchema,
  generateStoryboardSchema, jobIdSchema, listJobsSchema, listPluginsSchema, projectIdSchema, publishVideoSchema, registerWorkerSchema, renderPreviewSchema,
  requiredCapabilitiesFor, submitVideoJobSchema, updateJobSchema, updateProjectSchema, verifyTimelineIntegrity, validateManifestShape
} from "@renderkitfram/core";
import type { ZodTypeAny } from "zod";
import { z } from "zod";
import { adminOnly, newAgentRecord, newKey, requireScope, workerKeyHash } from "./auth.ts";
import { ControlPlaneDb, iso } from "./db.ts";
import { GitHubClient, releaseTagForJob } from "./github.ts";
import { Scheduler, gatewayBaseUrl, type InstaboxStatus } from "./scheduler.ts";
import { summarizeKeys } from "./instabox-keys.ts";
import { WORKER_HOME } from "@renderkitfram/instabox";
import type { InstaboxKeyCandidate } from "@renderkitfram/instabox";
import type { AuthContext, Env, QueueMessage } from "./types.ts";
import { zodToJsonSchema } from "./zod-json.ts";
import registryJson from "@renderkitfram/instabox/endpoints.json";
import { z as zod } from "zod";

interface InstaboxEndpoint { id: string; method: string; path: string; purpose: string; adminOnly: boolean; idempotencyKey?: boolean; confirmDelete?: boolean; destructive?: boolean; contentType?: string; scopes?: string[]; body?: string[]; query?: string[] }
const INSTABOX_REGISTRY: { $doc: string; apiUrl: string; endpoints: InstaboxEndpoint[] } = registryJson as unknown as typeof registryJson;
/** Never return credential-shaped values to an MCP client. */
function redactForClient<T>(value: T): T {
  const seen = new WeakSet();
  const walk = (v: unknown): unknown => {
    if (v == null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(walk);
    if (seen.has(v as object)) return "[circular]"; seen.add(v as object);
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = /token|secret|password|api[-_]?key|authorization/i.test(k) && typeof val === "string" ? "[redacted]" : walk(val);
    return out;
  };
  return walk(value) as T;
}

export interface ToolContext { env: Env; db: ControlPlaneDb; github: GitHubClient; scheduler: Scheduler; auth: AuthContext; requestId: string }
export type ToolHandler = (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
export interface ToolDef { name: string; description: string; inputSchema: ZodTypeAny; handler: ToolHandler; readOnly?: boolean }

/** Define a tool; the zod schema is validated by the MCP server before the handler runs. */
export function defineTool(name: string, description: string, inputSchema: ZodTypeAny, handler: ToolHandler, readOnly = false): ToolDef {
  return { name, description, inputSchema, handler, readOnly };
}

// ---- shared helpers -----------------------------------------------------------------------
/** Measured throughput of finished jobs (frames/s of the slowest profile), defaulting to a 2-core sandbox measurement (~10 fps). */
export async function measuredFramesPerSecond(db: ControlPlaneDb, tenantId: string): Promise<{ fps: number; samples: number; source: "measured" | "default" }> {
  try {
    const { results } = await db.db.prepare("SELECT resource_usage_json FROM jobs WHERE tenant_id = ? AND status = 'COMPLETED' AND resource_usage_json IS NOT NULL ORDER BY completed_at DESC LIMIT 20").bind(tenantId).all<{ resource_usage_json: string }>();
    const rates = (results || []).map((r) => { try { const u = JSON.parse(r.resource_usage_json) as { framesPerSecond?: number; fps?: number }; return Number(u.framesPerSecond ?? u.fps ?? 0); } catch { return 0; } }).filter((r) => r > 0.5 && r < 2000);
    if (rates.length) { const median = [...rates].sort((a, b) => a - b)[Math.floor(rates.length / 2)]; return { fps: median, samples: rates.length, source: "measured" }; }
  } catch { /* no history yet */ }
  return { fps: 10, samples: 0, source: "default" };
}
export function estimateSeconds(m: ProductionManifest, renderFps = 10): number {
  const pixels = Math.max(...m.profiles.map((p) => p.width * p.height)) / (1920 * 1080); // throughput scales with pixel count
  const render = Math.ceil(m.totalFrames / Math.max(1, renderFps / Math.max(0.25, pixels))) * m.profiles.length;
  const audio = Math.ceil(m.durationSeconds * 0.08) + 10; // synthesis + mix + loudness + analysis
  const assemble = 5 + Math.ceil(m.durationSeconds / 60) * 2;
  const fixed = 25; // measured on a 2-vCPU worker: browser launch, validation, QC decode, finalize and upload round trips
  return Math.min(21600, render + audio + assemble + fixed);
}

export function jobSummary(job: JobRecord, opts: { includeManifest?: boolean; includeScenes?: boolean } = {}): Record<string, unknown> {
  const videos = job.artifacts.filter((a) => a.kind === "video");
  const out: Record<string, unknown> = {
    jobId: job.jobId, projectId: job.projectId, title: job.title, status: job.status, stage: job.progress.stage, percent: Math.round(job.progress.percent * 10) / 10,
    progress: { completedChunks: job.progress.completedChunks, totalChunks: job.progress.totalChunks, completedFormats: job.progress.completedFormats, message: job.progress.message },
    fps: job.manifest.fps, totalFrames: job.manifest.totalFrames, durationSeconds: job.manifest.durationSeconds,
    profiles: (job.manifest.profiles || []).map((p) => ({ id: p.id, width: p.width, height: p.height, aspectRatio: p.aspectRatio, bitrateKbps: p.bitrateKbps })),
    executor: job.executor, worker: job.assignedWorkerId, attempts: job.attempts, retryCount: job.retryCount, cancelRequested: job.cancelRequested,
    qc: Object.fromEntries(Object.entries(job.qcReports || {}).map(([k, v]) => [k, { passed: v.passed, score: v.score, hardFailures: v.hardFailures, warnings: v.warnings }])),
    artifacts: job.artifacts.map((a) => ({ kind: a.kind, profileId: a.profileId, filename: a.filename, sizeBytes: a.sizeBytes, sha256: a.sha256, url: a.url, ...(a.localPath ? { localPath: a.localPath, storageBackend: a.localPath ? "local" : undefined } : {}) })),
    videos: videos.map((v) => ({ profileId: v.profileId, url: v.url, sizeBytes: v.sizeBytes, sha256: v.sha256, thumbnail: job.artifacts.find((a) => a.kind === "thumbnail" && a.profileId === v.profileId)?.url })),
    publishingStatus: job.publishingStatus, releaseTag: job.releaseTag, releaseUrl: job.releaseUrl, galleryUrl: job.galleryUrl,
    errorDetails: job.errorDetails, stageHistory: job.stageHistory, createdAt: job.createdAt, startedAt: job.startedAt, completedAt: job.completedAt, lastHeartbeatAt: job.lastHeartbeatAt
  };
  if (job.status === "COMPLETED" && !job.galleryPublished && job.manifest.output?.publishToGallery) out.nextActions = ["publish_video {jobId} to add it to the public gallery"];
  if (job.status === "FAILED" && job.errorDetails?.retryable) out.nextActions = [`retry_job {jobId} (resumes from checkpoint frame ${((job.checkpoint as Record<string, unknown>)?.nextFrame as number) ?? 0})`];
  if (["QUEUED", "RUNNING", "ASSEMBLING", "QC"].includes(job.status)) out.nextActions = ["get_job_status / get_job to poll", "get_render_logs for the live progress log", "cancel_job to stop"];
  if (opts.includeManifest) out.manifest = job.manifest;
  else if (opts.includeScenes) out.scenes = job.manifest.scenes;
  return out;
}

async function loadJob(db: ControlPlaneDb, jobId: string, tenantId: string): Promise<JobRecord> {
  const job = await db.getJob(jobId, tenantId);
  if (!job) throw new RenderKitError("NOT_FOUND", `Job ${jobId} was not found in your tenant.`, { httpStatus: 404 });
  return job;
}

async function loadProject(db: ControlPlaneDb, projectId: string, tenantId: string): Promise<VideoProject> {
  const p = await db.getProject(projectId, tenantId);
  if (!p) throw new RenderKitError("NOT_FOUND", `Project ${projectId} was not found in your tenant.`, { httpStatus: 404 });
  return p;
}

function summaryOfManifest(m: ProductionManifest) {
  return {
    projectId: m.projectId, title: m.title, genre: m.genre, visualSystem: m.style.visualSystem, fps: m.fps, durationSeconds: m.durationSeconds, totalFrames: m.totalFrames, totalAudioSamples: m.totalAudioSamples,
    profiles: m.profiles.map((p) => ({ id: p.id, aspectRatio: p.aspectRatio, width: p.width, height: p.height, layoutMode: p.layoutMode, bitrateKbps: p.bitrateKbps })),
    sceneCount: m.scenes.length,
    scenes: m.scenes.map((s) => ({ index: s.index, kind: s.kind, title: s.title, startFrame: s.startFrame, durationFrames: s.durationFrames, seconds: Math.round((s.durationFrames / m.fps) * 100) / 100, narration: s.narration ? `${s.narration.slice(0, 80)}${s.narration.length > 80 ? "…" : ""}` : undefined })),
    audio: {
      bgm: { enabled: m.audio.bgm.enabled, mood: m.audio.bgm.mood, bpm: m.audio.bgm.bpm, source: m.audio.bgm.source }, sfxCues: m.audio.sfx.length, sfxKinds: Array.from(new Set(m.audio.sfx.map((s) => s.kind))),
      narration: { enabled: m.audio.narration.enabled, provider: m.audio.narration.provider, voice: m.audio.narration.voice, segments: m.audio.narration.segments.length, burnIn: m.audio.narration.burnIn },
      master: m.audio.master, sampleRate: m.audio.sampleRate
    },
    palette: m.palette.name, typography: { display: m.typography.display, body: m.typography.body, mono: m.typography.mono },
    timeline: verifyTimelineIntegrity(m.totalFrames, m.scenes, m.fps), estimatedRenderSeconds: estimateSeconds(m)
  };
}

function newProjectFromManifest(m: ProductionManifest, tenantId: string): VideoProject {
  const now = iso();
  return { projectId: m.projectId, tenantId, title: m.title, brief: m.brief, genre: m.genre, style: m.style.visualSystem, durationSeconds: m.durationSeconds, fps: m.fps, profiles: m.profiles.map((p) => p.id), manifest: m, createdAt: now, updatedAt: now };
}

const EPOCH = "1970-01-01T00:00:00.000Z"; // registered workers are offline until their first heartbeat

function randomId(prefix: string, bytes = 8): string {
  return `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(bytes))).map((b) => b.toString(36).padStart(2, "0")).join("")}`;
}

async function onlineExternalWorkers(db: ControlPlaneDb, tenantId: string): Promise<number> {
  return (await db.listWorkers(tenantId)).filter((w) => w.kind === "external" && Date.now() - Date.parse(w.lastHeartbeatAt) < 300_000).length;
}

async function runtimePlugins(db: ControlPlaneDb): Promise<Array<{ id: string; status: string; version: string | null; reason: string | null }>> {
  const latest = (await db.listWorkers()).filter((w) => Date.now() - Date.parse(w.lastHeartbeatAt) < 600_000).sort((a, b) => b.lastHeartbeatAt.localeCompare(a.lastHeartbeatAt))[0];
  const plugins = (latest?.engine?.plugins as Array<{ id: string; status: string; version?: string | null; reason?: string | null }> | undefined) || [];
  return plugins.map((p) => ({ id: p.id, status: p.status, version: p.version ?? null, reason: p.reason ?? null }));
}

/** Plan a manifest, surfacing planner errors as VALIDATION_ERROR with the planner's own message. */
function plan(input: unknown, projectId: string): ProductionManifest {
  try {
    return createProductionManifest(input as Parameters<typeof createProductionManifest>[0], projectId);
  } catch (err) {
    if (err instanceof RenderKitError) throw err;
    throw new RenderKitError("VALIDATION_ERROR", err instanceof Error ? err.message : String(err), { httpStatus: 400 });
  }
}

// ---- job creation -----------------------------------------------------------------------
type BatchInfo = {
  index: number; total: number;
  queueSeconds: number; // base queue timeout (read once per batch)
  fps: number; // measured throughput (read once per batch)
  shared: Promise<{ instabox: Awaited<ReturnType<Scheduler["instaboxStatus"]>> | null; selfHosted: number }>;
  collect?: (job: JobRecord) => void; // batch jobs are queued in bulk after the loop
};

async function createJobFromInput(rawArgs: Record<string, unknown>, ctx: ToolContext, batch?: BatchInfo): Promise<Record<string, unknown>> {
  const input = submitVideoJobSchema.parse(rawArgs);
  requireScope(ctx.auth, "jobs:write");
  if (input.idempotencyKey) {
    const existing = await ctx.db.getJobByIdempotency(ctx.auth.tenantId, input.idempotencyKey);
    if (existing) return { ...jobSummary(existing), idempotentReplay: true, message: "An identical request (same idempotencyKey) already created this job; nothing new was submitted." };
  }
  const active = await ctx.db.countActive(ctx.auth.tenantId, ctx.auth.agentId);
  if (!batch && active >= ctx.auth.maxConcurrentJobs) {
    throw new RenderKitError("RATE_LIMITED", `Concurrency limit reached: ${active} active job(s) (max ${ctx.auth.maxConcurrentJobs} for agent "${ctx.auth.name}"). Wait for completion or cancel a job.`, { httpStatus: 429, retryable: true, details: { activeJobs: active, maxConcurrentJobs: ctx.auth.maxConcurrentJobs } });
  }
  const now = iso();
  const jobId = randomId("job");
  let project: VideoProject | null = null;
  if (input.projectId) project = await loadProject(ctx.db, input.projectId, ctx.auth.tenantId);
  const plannerInput: Record<string, unknown> = {
    ...input,
    title: input.title || project?.title || input.brief.slice(0, 80),
    style: rawArgs.style !== undefined ? input.style : project?.style,
    durationSeconds: rawArgs.durationSeconds !== undefined ? input.durationSeconds : project?.durationSeconds ?? input.durationSeconds,
    aspectRatios: rawArgs.aspectRatios !== undefined ? input.aspectRatios : project?.profiles?.length ? project.profiles : input.aspectRatios
  };
  const projectId = project?.projectId || `prj_${jobId.slice(4)}`;
  const manifest = plan(plannerInput, projectId);
  const timeline = verifyTimelineIntegrity(manifest.totalFrames, manifest.scenes, manifest.fps);
  if (!timeline.valid) throw new RenderKitError("VALIDATION_ERROR", `Timeline integrity failed: ${timeline.errors.join("; ")}`, { httpStatus: 400 });
  const requiredCapabilities = requiredCapabilitiesFor({ voiceoverEnabled: Boolean(input.voiceoverEnabled), bgmSource: input.bgmSource });
  const newProject = !project;
  if (newProject) project = newProjectFromManifest(manifest, ctx.auth.tenantId);
  else if (project && (project.title !== manifest.title || project.durationSeconds !== manifest.durationSeconds)) {
    project.manifest = manifest; project.updatedAt = now;
    await ctx.db.updateProject(project);
  }
  const status: JobStatus = input.autoExecute ? "QUEUED" : "CREATED";
  const job: JobRecord = {
    jobId, projectId, tenantId: ctx.auth.tenantId, agentId: ctx.auth.agentId, title: manifest.title, status,
    priority: input.priority, progress: { stage: "planning", percent: 0, completedChunks: 0, totalChunks: 0, completedFormats: [], message: "Production manifest planned" },
    manifest, requiredCapabilities, assignedWorkers: [], artifacts: [], qcReports: {}, retryCount: 0, maxRetries: 3, attempts: 0,
    publishingStatus: manifest.output.publishToGithubRelease ? "pending" : "skipped", galleryPublished: false, idempotencyKey: input.idempotencyKey, cancelRequested: false,
    stageHistory: [{ status, at: now, by: ctx.auth.agentId }], createdAt: now, updatedAt: now
  };
  const auditLine = { eventType: "job.created", actor: ctx.auth.agentId, message: `${job.title} (${manifest.totalFrames} frames @ ${manifest.fps} fps, ${manifest.profiles.length} profile(s))`, metadata: { requiredCapabilities, ...(batch ? { batch: { index: batch.index, total: batch.total } } : {}) } };
  if (batch) {
    // One D1 round trip per job; the deadline grows with the batch position so a 100-video order never expires in the queue.
    await ctx.db.insertJobBatched(job, newProject ? project : null, batch.queueSeconds + batch.index * 900, auditLine);
  } else {
    if (newProject && project) await ctx.db.insertProject(project);
    await ctx.db.insertJob(job);
    await ctx.db.audit(jobId, "job.created", auditLine.actor, auditLine.message, auditLine.metadata);
  }
  if (input.autoExecute) { if (batch) batch.collect?.(job); else await ctx.scheduler.enqueue(job); }
  const outlook = batch ? await batch.shared : { instabox: await ctx.scheduler.instaboxStatus().catch(() => null), selfHosted: await onlineExternalWorkers(ctx.db, ctx.auth.tenantId) };
  const instabox = outlook.instabox;
  const selfHosted = outlook.selfHosted;
  const instaboxOutlook = instabox
    ? { configured: instabox.configured, blocked: instabox.blocked, cardRequired: instabox.cardRequired, actionUrl: instabox.actionUrl, message: instabox.message }
    : { configured: false };
  const note = instaboxOutlook.configured && !instaboxOutlook.blocked
    ? "Instabox sandboxes will execute this job."
    : selfHosted > 0
      ? "A self-hosted production worker is online and will claim this job."
      : "No executor is currently available: add an Instabox verification card (https://dashboard.instabox.sh/card) or attach a worker with register_worker.";
  return {
    ...jobSummary(job), accepted: true, autoExecute: input.autoExecute, estimatedSeconds: estimateSeconds(manifest, batch ? batch.fps : (await measuredFramesPerSecond(ctx.db, ctx.auth.tenantId)).fps), requiredCapabilities,
    executorOutlook: { instabox: instaboxOutlook, selfHostedWorkersOnline: selfHosted, note }, storyboard: summaryOfManifest(manifest),
    nextActions: input.autoExecute
      ? [`get_job_status {jobId:"${jobId}"} to poll`, "get_render_logs for progress", "get_artifacts / get_video once COMPLETED"]
      : ["call create_video with autoExecute:true (or update_job) to queue it", `cancel_job {jobId:"${jobId}"}`]
  };
}

async function publishToGallery(ctx: ToolContext, job: JobRecord, releaseUrl?: string): Promise<string | undefined> {
  return ctx.scheduler.publishToGallery(job, job.artifacts, job.qcReports, releaseUrl);
}

function releaseBody(job: JobRecord): string {
  return `# ${job.title}\n\n${job.manifest.brief}\n\nGenerated by renderkitfram at ${job.manifest.fps} FPS CFR, 48 kHz audio.\n\n- Job: \`${job.jobId}\`\n- Project: \`${job.projectId}\`\n- Profiles: ${job.manifest.profiles.map((p) => `${p.width}×${p.height} (${p.aspectRatio})`).join(", ")}\n- Executor: ${job.executor}`;
}

// ---- tool catalogue -----------------------------------------------------------------------
const noArgs = z.object({});
const jobViewSchema = jobIdSchema.extend({ includeManifest: z.boolean().default(false), includeScenes: z.boolean().default(false), includeLogs: z.boolean().default(false) });
const workerIdOnly = z.object({ workerId: z.string().min(3).max(80) });
const agentIdOnly = z.object({ agentId: z.string().min(3).max(80) });
const fpsOnly = z.object({ fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).default(60) });
const listPage = z.object({ limit: z.number().int().min(1).max(100).default(20), offset: z.number().int().min(0).default(0) });
const listReleasesSchema = z.object({ limit: z.number().int().min(1).max(50).default(20), live: z.boolean().default(false) });
const projectViewSchema = projectIdSchema.extend({ includeManifest: z.boolean().default(false) });

const listCapabilities: ToolHandler = async (_a, ctx) => ({
  scenes: SCENE_KINDS, sceneKindDocs: "list_scene_kinds / describe_scene", visualSystems: VISUAL_SYSTEMS, genres: GENRES, bgmMoods: BGM_MOODS, sfxKinds: SFX_KINDS,
  instruments: INSTRUMENT_NAMES.length, drumVoices: DRUM_NAMES.length, voiceStyles: VOICE_STYLES, voices: KOKORO_VOICES.length, transitions: TRANSITION_TYPES, vendorLibraries: VENDOR_LIBS,
  creative: { fullManifestControl: "manifestPatch (deep merge)", sceneParams: "scenes[].visual (free-form, see each kind's params)", customScenes: "scenes[].customHtml/customCss/customJs + libs", sfxDesign: "sfx[].design", voiceDirection: "narration.style + EQ/compression fields", multiTrackBgm: "bgm.tracks[] + bgm.instruments{}", audioReactiveScenes: "spectrum_dance etc. follow the produced score" },
  narration: { providers: ["kokoro", "espeak-ng", "piper"], defaultVoice: "af_heart", subtitles: ["srt", "vtt"], burnIn: true },
  aspectProfiles: Object.values(STANDARD_RENDER_PROFILES).map((p) => ({ id: p.id, width: p.width, height: p.height, aspectRatio: p.aspectRatio, layoutMode: p.layoutMode, bitrateKbps: p.bitrateKbps })),
  customAspect: { minWidth: 256, maxWidth: 3840, maxHeight: 3840 },
  fps: { platform: 60, allowed: [...ALLOWED_FPS], policy: "Strict CFR. 60 FPS unless a request explicitly names another allowed rate." },
  audio: { sampleRate: 48000, samplesPerFrame: 800, stems: ["bgm", "sfx", "narration"], ducking: true, loudnessTarget: -14, truePeakDb: -1.5 },
  plugins: await runtimePlugins(ctx.db), pluginCategories: PLUGIN_CATEGORIES, palettes: Object.keys(PALETTES), storage: { primary: "github_release", gallery: "github_pages" }
});

export const TOOLS: ToolDef[] = [
  // discovery
  defineTool("health_check", "Gateway health: service status, executor mode, Instabox availability (including the card-required block with its dashboard URL), online workers and platform standards (60 FPS CFR, 48 kHz).", noArgs, async (_a, ctx) => {
    const [instabox, workers, jobs] = await Promise.all([ctx.scheduler.instaboxStatus().catch((): InstaboxStatus => ({ configured: false, blocked: false, cardRequired: null, message: "unavailable" })), ctx.db.listWorkers(), ctx.db.listJobs(ctx.auth.tenantId, { limit: 200 })]);
    const online = workers.filter((w) => Date.now() - Date.parse(w.lastHeartbeatAt) < 300_000);
    return {
      ok: true, service: "renderkitfram-gateway", version: SERVER_VERSION, time: iso(), executorMode: (await ctx.db.getSetting("executor.mode")) || ctx.env.EXECUTOR_MODE || "auto",
      standards: { fps: 60, allowedFps: [...ALLOWED_FPS], constantFrameRate: true, sampleRate: 48000, samplesPerFrameAt60: 800, codec: "h264 yuv420p BT.709", audioCodec: "aac 48 kHz stereo" },
      instabox: {
        configured: Boolean(instabox.configured), blocked: Boolean(instabox.blocked), cardRequired: instabox.cardRequired ?? null, actionUrl: instabox.actionUrl, docsUrl: instabox.docsUrl, message: instabox.message, machineCount: instabox.machineCount, runningCount: instabox.runningCount, planLimit: instabox.limits?.maxMachines ?? null,
        summary: instabox.summary ? { total: instabox.summary.total, enabled: instabox.summary.enabled, ok: instabox.summary.ok, cardBlocked: instabox.summary.cardBlocked, invalid: instabox.summary.invalid, paymentBlocked: instabox.summary.paymentBlocked, pending: instabox.summary.pending, canCreate: instabox.summary.canCreate } : undefined,
        // key identities, workspace ids and key prefixes are admin-only information
        ...(ctx.auth.isAdmin ? { keys: (instabox.keys || []).map((k) => ({ keyId: k.keyId, label: k.label, keyPrefix: k.keyPrefix, source: k.source, status: k.status, enabled: k.enabled, cardRequired: k.cardRequired, tier: k.tier, orgId: k.orgId, machineCount: k.machineCount, lastError: k.lastError, lastCheckedAt: k.lastCheckedAt })), manage: "admin_list_instabox_keys / admin_add_instabox_key / admin_check_instabox_keys, or the gallery admin panel" } : {})
      },
      storage: { githubReleases: ctx.github.configured, githubRepo: `${ctx.env.GITHUB_OWNER}/${ctx.env.GITHUB_REPO}`, galleryUrl: ctx.env.GALLERY_URL || "https://viral-vision-media.github.io/renderkitfram/" },
      workers: { total: workers.length, online: online.length, instabox: workers.filter((w) => w.kind === "instabox").length, selfHosted: workers.filter((w) => w.kind === "external").length },
      jobs: { inTenant: jobs.length, byStatus: jobs.reduce<Record<string, number>>((acc, j) => { acc[j.status] = (acc[j.status] || 0) + 1; return acc; }, {}) },
      mcp: { transport: "streamable-http", endpoint: `${gatewayBaseUrl(ctx.env)}/mcp` }
    };
  }, true),
  defineTool("list_capabilities", "Everything the platform can do: scene components, visual systems, genres, BGM moods, SFX kinds, narration providers, aspect profiles, FPS policy and storage.", noArgs, listCapabilities, true),
  defineTool("get_capabilities", "Alias of list_capabilities.", noArgs, listCapabilities, true),
  defineTool("list_video_capabilities", "Video pipeline capabilities: deterministic Chromium frame rendering, strict CFR, aspect profiles, scene library, visual systems, transitions, QC checks.", noArgs, async (_a, ctx) => ({
    renderer: "Chromium + Playwright, frame-by-frame deterministic seek(frame), JPEG pipe → FFmpeg", codec: "h264 yuv420p limited-range BT.709, CRF 20 + bitrate cap, GOP 2 s",
    aspectProfiles: Object.values(STANDARD_RENDER_PROFILES).map((p) => ({ id: p.id, width: p.width, height: p.height, aspectRatio: p.aspectRatio })), fps: { platform: 60, allowed: [...ALLOWED_FPS] },
    scenes: SCENE_KINDS, visualSystems: VISUAL_SYSTEMS, transitions: ["fade", "wipe_left", "wipe_right", "wipe_up", "zoom_through", "morph_glow", "cut", "slide_push", "iris"],
    longForm: { chunkSeconds: 5, checkpointResume: true, contentAddressedChunkCache: true },
    qc: (CORE_PLUGIN_CATALOGUE.find((p) => p.id === "qa.ffprobe-strict")?.capabilities ?? []),
  }), true),
  defineTool("list_audio_capabilities", "Audio engine capabilities: BGM moods and sources (procedural, SuperCollider, Csound, FAUST), the full SFX library (see list_sfx_kinds), narration providers and mastering.", noArgs, async (_a, ctx) => ({
    sampleRate: 48000, channels: 2, bgmMoods: BGM_MOODS, bgmSources: ["procedural", "supercollider", "csound", "faust", "external_url"], sfxKinds: SFX_KINDS,
    narration: { providers: ["kokoro", "espeak-ng", "piper"], defaultVoice: "af_heart" }, mastering: { targetLufs: -14, truePeakDb: -1.5, duckingDb: -9, normalize: true, stems: ["bgm", "sfx", "narration"] },
    plugins: (await runtimePlugins(ctx.db)).map((p) => ({ id: p.id, status: p.status }))
  }), true),
  defineTool("list_plugins", "Plugin catalogue across the 10 categories with runtime status from the latest worker heartbeat.", listPluginsSchema, async (a, ctx) => {
    const { category } = listPluginsSchema.parse(a);
    return { plugins: new PluginRegistry().statusView(await runtimePlugins(ctx.db)).filter((p) => !category || p.category === category), categories: PLUGIN_CATEGORIES };
  }, true),
  defineTool("get_render_profiles", "Standard aspect-ratio render profiles (16:9, 9:16, 1:1, 4:5, 16:9 4K) with resolution, layout mode, bitrate and samples-per-frame math.", fpsOnly, async (a) => {
    const { fps } = fpsOnly.parse(a);
    return { profiles: Object.values(STANDARD_RENDER_PROFILES).map((p) => ({ ...p, fps, samplesPerFrame: 48000 / fps })), custom: { min: "256×256", max: "3840×3840" } };
  }, true),
  defineTool("list_visual_systems", "The nine visual systems with their palettes and the bundled OFL fonts.", noArgs, async () => ({
    visualSystems: VISUAL_SYSTEMS, palettes: Object.entries(PALETTES).map(([k, v]) => ({ key: k, name: v.name, background: v.background, primary: v.primary, accent: v.accent })), bundledFonts: ["Inter", "JetBrains Mono", "Playfair Display", "Bebas Neue"]
  }), true),

  // projects
  defineTool("create_video_project", "Create a video project and its ProductionManifest (scenes with exact frame timings on the 60 FPS grid, narration, SFX cues, BGM mood) without rendering. Render later with create_video.", createVideoProjectSchema, async (a, ctx) => {
    requireScope(ctx.auth, "projects:write");
    const input = createVideoProjectSchema.parse(a);
    const projectId = randomId("prj");
    const manifest = plan(input, projectId);
    const project = newProjectFromManifest(manifest, ctx.auth.tenantId);
    await ctx.db.insertProject(project);
    await ctx.db.audit(null, "project.created", ctx.auth.agentId, project.title);
    return { projectId, title: project.title, storyboard: summaryOfManifest(manifest), nextActions: [`create_video {projectId:"${projectId}", aspectRatios:[…], priority} to render`] };
  }),
  defineTool("get_project", "Get a project and its storyboard (optionally the full manifest).", projectViewSchema, async (a, ctx) => {
    const { projectId, includeManifest } = projectViewSchema.parse(a);
    const p = await loadProject(ctx.db, projectId, ctx.auth.tenantId);
    return { projectId: p.projectId, title: p.title, brief: p.brief, genre: p.genre, style: p.style, durationSeconds: p.durationSeconds, fps: p.fps, profiles: p.profiles, storyboard: summaryOfManifest(p.manifest), createdAt: p.createdAt, updatedAt: p.updatedAt, ...(includeManifest ? { manifest: p.manifest } : {}) };
  }, true),
  defineTool("update_project", "Update a project's title, brief or style (re-plans the manifest when brief/title/style change).", updateProjectSchema, async (a, ctx) => {
    requireScope(ctx.auth, "projects:write");
    const input = updateProjectSchema.parse(a);
    const p = await loadProject(ctx.db, input.projectId, ctx.auth.tenantId);
    p.title = input.title ?? p.title; p.brief = input.brief ?? p.brief;
    if (input.brief || input.title || input.style) {
      p.manifest = plan({ ...p.manifest, title: p.title, brief: p.brief, style: input.style ?? p.style, durationSeconds: p.durationSeconds, fps: p.fps as 60, aspectRatios: p.manifest.profiles.map(({ width, height, bitrateKbps }) => ({ width, height, bitrateKbps })) }, p.projectId);
      p.style = p.manifest.style.visualSystem; p.genre = p.manifest.genre;
    }
    p.updatedAt = iso();
    await ctx.db.updateProject(p);
    return { projectId: p.projectId, title: p.title, storyboard: summaryOfManifest(p.manifest) };
  }),
  defineTool("list_projects", "List video projects (newest first).", listPage, async (a, ctx) => {
    const { limit, offset } = listPage.parse(a);
    return { projects: (await ctx.db.listProjects(ctx.auth.tenantId, limit, offset)).map((p) => ({ projectId: p.projectId, title: p.title, genre: p.genre, durationSeconds: p.durationSeconds, fps: p.fps, profiles: p.profiles, updatedAt: p.updatedAt })) };
  }, true),
  defineTool("generate_storyboard", "Plan a storyboard (scenes, exact frame timings, narration, SFX cues, BGM mood) without persisting anything.", generateStoryboardSchema, async (a) => {
    const input = generateStoryboardSchema.parse(a);
    // A storyboard can be planned from a brief alone: the title is derived from it when omitted.
    return { storyboard: summaryOfManifest(plan({ ...input, title: input.title || input.brief.slice(0, 80) }, input.projectId || "prj_preview")) };
  }, true),

  // jobs
  defineTool("create_video", "Plan and submit a video job. Pure-generative scenes (HTML/CSS/SVG/Canvas) rendered frame-by-frame by Chromium, procedural BGM/SFX, optional neural narration. Strict CFR: 60 FPS unless fps names another allowed rate. Multi-format from one brief via aspectRatios (responsive re-layout, no stretching/cropping). Videos land in a GitHub Release; poll with get_job_status, fetch with get_video/get_artifacts.", submitVideoJobSchema, createJobFromInput),
  defineTool("submit_video_job", "Alias of create_video.", submitVideoJobSchema, createJobFromInput),
  defineTool("render_video", "Alias of create_video.", submitVideoJobSchema, createJobFromInput),
  defineTool("render_preview", "Submit a short (≤15 s) single-aspect preview render of a brief.", renderPreviewSchema, async (a, ctx) => {
    const input = renderPreviewSchema.parse(a);
    return createJobFromInput({ ...(input.projectId ? { projectId: input.projectId } : {}), title: input.title, brief: input.brief, durationSeconds: input.durationSeconds, aspectRatios: [input.aspectRatio], priority: "high", publishToGithubRelease: true, publishToGallery: false, generatePreview: false, voiceoverEnabled: false }, ctx);
  }),
  defineTool("export_video_formats", "Render additional aspect-ratio formats of an existing project from the same brief.", exportFormatsSchema, async (a, ctx) => {
    const input = exportFormatsSchema.parse(a);
    const p = await loadProject(ctx.db, input.projectId, ctx.auth.tenantId);
    return createJobFromInput({ projectId: p.projectId, title: p.title, brief: p.brief, style: p.style, durationSeconds: p.durationSeconds, aspectRatios: input.aspectRatios, priority: input.priority }, ctx);
  }),
  defineTool("get_job", "Full job record: status, progress, QC per profile, artifact URLs, error details, stage history; optionally manifest, scenes and logs.", jobViewSchema, async (a, ctx) => {
    const { jobId, includeManifest, includeScenes, includeLogs } = jobViewSchema.parse(a);
    const job = await loadJob(ctx.db, jobId, ctx.auth.tenantId);
    return { ...jobSummary(job, { includeManifest, includeScenes }), ...(includeLogs ? { logs: await ctx.db.listEvents(jobId, 100) } : {}) };
  }, true),
  defineTool("get_job_status", "Lightweight status and progress for polling, with suggested next actions.", jobIdSchema, async (a, ctx) => jobSummary(await loadJob(ctx.db, jobIdSchema.parse(a).jobId, ctx.auth.tenantId)), true),
  defineTool("get_job_result", "Completed job result: videos per profile with QC, thumbnails, release and gallery URLs. Returns ready:false until finished.", jobIdSchema, async (a, ctx) => {
    const job = await loadJob(ctx.db, jobIdSchema.parse(a).jobId, ctx.auth.tenantId);
    return ["COMPLETED", "PARTIALLY_COMPLETED"].includes(job.status) ? { ready: true, ...jobSummary(job) } : { jobId: job.jobId, status: job.status, ready: false, progress: job.progress, errorDetails: job.errorDetails };
  }, true),
  defineTool("get_video", "Alias of get_job_result.", jobIdSchema, async (a, ctx) => TOOLS.find((t) => t.name === "get_job_result")!.handler(a, ctx), true),
  defineTool("get_artifacts", "List artifacts (videos, thumbnails, previews, subtitles, audio master/stems, QC reports) with public download URLs and checksums.", jobIdSchema, async (a, ctx) => {
    const job = await loadJob(ctx.db, jobIdSchema.parse(a).jobId, ctx.auth.tenantId);
    return { jobId: job.jobId, status: job.status, artifacts: await ctx.db.listArtifacts(job.jobId), releaseUrl: job.releaseUrl };
  }, true),
  defineTool("get_render_logs", "Chronological render log (stage changes, progress, checkpoints, failures) from job_events.", jobViewSchema, async (a, ctx) => {
    const { jobId } = jobViewSchema.parse(a);
    await loadJob(ctx.db, jobId, ctx.auth.tenantId);
    return { jobId, logs: await ctx.db.listEvents(jobId, 300) };
  }, true),
  defineTool("list_jobs", "List jobs (newest first), optionally by status or project.", listJobsSchema, async (a, ctx) => {
    const { limit, status, projectId } = listJobsSchema.parse(a);
    return { jobs: (await ctx.db.listJobs(ctx.auth.tenantId, { limit, ...(status ? { status: status.toUpperCase() as JobStatus } : {}), projectId })).map((j) => jobSummary(j)) };
  }, true),
  defineTool("cancel_job", "Cancel a job. Queued jobs are cancelled immediately; running jobs get a cancel flag the worker honours (and the sandbox is stopped when needed).", jobIdSchema, async (a, ctx) => {
    requireScope(ctx.auth, "jobs:cancel");
    const job = await loadJob(ctx.db, jobIdSchema.parse(a).jobId, ctx.auth.tenantId);
    return jobSummary(await ctx.scheduler.requestCancel(job, ctx.auth.agentId));
  }),
  defineTool("retry_job", "Requeue a failed, interrupted or cancelled job, resuming from its checkpoint (completed chunks are not re-rendered).", jobIdSchema, async (a, ctx) => {
    requireScope(ctx.auth, "jobs:retry");
    const job = await loadJob(ctx.db, jobIdSchema.parse(a).jobId, ctx.auth.tenantId);
    if (!["FAILED", "INTERRUPTED", "PARTIALLY_COMPLETED", "CANCELLED", "EXPIRED"].includes(job.status)) {
      throw new RenderKitError("CONFLICT", `Job ${job.jobId} is ${job.status}; only failed/interrupted/cancelled jobs can be retried.`, { httpStatus: 409 });
    }
    const instabox = await ctx.scheduler.instaboxStatus();
    const selfHosted = await onlineExternalWorkers(ctx.db, ctx.auth.tenantId);
    if (job.errorDetails?.code === "NO_EXECUTOR" && instabox.blocked && selfHosted === 0) {
      // The retry would fail the same way: say precisely what unblocks it instead of burning a retry.
      const rejected = (instabox.keys || []).some((k) => k.enabled && (k.status === "invalid" || k.status === "payment_blocked"));
      throw new RenderKitError(rejected ? "INSTABOX_KEY_INVALID" : "INSTABOX_CARD_REQUIRED", rejected
        ? `No Instabox key is usable: ${instabox.message}. Create a fresh key at https://dashboard.instabox.sh/api-keys and add it in the gallery admin panel, or attach a self-hosted worker meanwhile.`
        : `Instabox still requires a verification card before sandboxes can be created: https://dashboard.instabox.sh/card (no charge). Attach a self-hosted worker meanwhile.`,
        { httpStatus: 403, details: { docsUrl: instabox.docsUrl, actionUrl: instabox.actionUrl } });
    }
    await ctx.db.db.prepare("UPDATE jobs SET status = 'QUEUED', error_details_json = NULL, cancel_requested = 0, lease_until = NULL, assigned_worker_id = NULL, retry_count = retry_count + 1, attempts = 0, queue_deadline_at = ?, updated_at = ? WHERE job_id = ?")
      .bind(new Date(Date.now() + (await ctx.scheduler.queueTimeoutSeconds()) * 1000).toISOString(), iso(), job.jobId).run();
    await ctx.db.pushStage(job.jobId, "QUEUED", ctx.auth.agentId);
    await ctx.db.appendEvent(job.jobId, job.tenantId, null, "job.retried", ctx.auth.agentId, `Retried by ${ctx.auth.name}; resumes from checkpoint when one exists`);
    await ctx.scheduler.enqueue(job);
    return { ...jobSummary((await ctx.db.getJob(job.jobId, ctx.auth.tenantId))!), resumedFromCheckpoint: Boolean(job.checkpoint) };
  }),
  defineTool("update_job", "Change a queued job's priority, and/or queue a job created with autoExecute:false.", updateJobSchema, async (a, ctx) => {
    requireScope(ctx.auth, "jobs:write");
    const { jobId, priority, queue } = updateJobSchema.parse(a);
    const job = await loadJob(ctx.db, jobId, ctx.auth.tenantId);
    if (job.status !== "QUEUED" && job.status !== "CREATED") throw new RenderKitError("CONFLICT", `Job ${jobId} is ${job.status}; only queued or created (autoExecute:false) jobs can be updated.`, { httpStatus: 409 });
    if (job.status === "CREATED" && queue) {
      const active = await ctx.db.countActive(ctx.auth.tenantId, ctx.auth.agentId);
      if (active > ctx.auth.maxConcurrentJobs) throw new RenderKitError("RATE_LIMITED", `Concurrency limit reached: ${active} active job(s) (max ${ctx.auth.maxConcurrentJobs}).`, { httpStatus: 429, retryable: true, details: { activeJobs: active, maxConcurrentJobs: ctx.auth.maxConcurrentJobs } });
      if (typeof priority === "string") await ctx.db.updateJob(jobId, { priority });
      await ctx.db.setJobStatus(jobId, "QUEUED");
      await ctx.db.pushStage(jobId, "QUEUED", ctx.auth.agentId);
      await ctx.scheduler.enqueue(await ctx.db.getJob(jobId, ctx.auth.tenantId) as JobRecord);
      return { ...jobSummary((await ctx.db.getJob(jobId, ctx.auth.tenantId))!), queued: true, nextActions: [`get_job_status {jobId:"${jobId}"} to poll`, "get_render_logs for progress"] };
    }
    if (job.status === "CREATED" && typeof priority === "string") await ctx.db.updateJob(jobId, { priority });
    else if (job.status === "QUEUED" && typeof priority === "string") await ctx.db.updateJob(jobId, { priority });
    return jobSummary((await ctx.db.getJob(jobId, ctx.auth.tenantId))!);
  }),

  // publishing
  defineTool("publish_video", "(Re)publish a completed job: publishes its GitHub Release (draft → public), refreshes the public download URLs and adds the video to the public gallery (apps/gallery/videos.json → GitHub Pages).", publishVideoSchema, async (a, ctx) => {
    requireScope(ctx.auth, "publish:write");
    const { jobId, updateGallery } = publishVideoSchema.parse(a);
    const job = await loadJob(ctx.db, jobId, ctx.auth.tenantId);
    if (job.status !== "COMPLETED") throw new RenderKitError("CONFLICT", `Job ${jobId} is ${job.status}; only completed videos can be published.`, { httpStatus: 409 });
    if (!(await ctx.db.listArtifacts(job.jobId)).some((x) => x.kind === "video")) throw new RenderKitError("CONFLICT", `Job ${jobId} has no video artifact to publish.`, { httpStatus: 409 });
    await ctx.db.db.prepare("UPDATE jobs SET status = 'PUBLISHING', updated_at = ? WHERE job_id = ?").bind(iso(), jobId).run();
    const result = await ctx.scheduler.finalizeCompleted(job, [], job.qcReports);
    const refreshed = await loadJob(ctx.db, jobId, ctx.auth.tenantId);
    let galleryUrl = result.galleryUrl ?? refreshed.galleryUrl;
    if (updateGallery && !result.galleryUrl) {
      galleryUrl = await publishToGallery(ctx, refreshed, refreshed.releaseUrl);
      await ctx.db.updateJob(jobId, { galleryUrl, galleryPublished: true });
    }
    await ctx.db.audit(jobId, "job.published", ctx.auth.agentId, `published → ${refreshed.releaseUrl}`);
    return { jobId, releaseTag: refreshed.releaseTag, releaseUrl: refreshed.releaseUrl, galleryUrl, artifacts: (await ctx.db.listArtifacts(jobId)).map((x) => ({ kind: x.kind, profileId: x.profileId, filename: x.filename, url: x.url, sizeBytes: x.sizeBytes, sha256: x.sha256 })) };
  }),
  defineTool("list_releases", "Video releases stored on GitHub (registry view; live:true queries GitHub directly).", listReleasesSchema, async (a, ctx) => {
    const { limit, live } = listReleasesSchema.parse(a);
    if (!live) return { releases: (await ctx.db.listReleases(ctx.auth.tenantId)).slice(0, limit) };
    return { releases: (await ctx.github.listReleases(1, limit)).map((r) => ({ tag: r.tag, name: r.name, url: r.htmlUrl, assetCount: r.assets.length, sizeBytes: r.assets.reduce((n, x) => n + x.size, 0), assets: r.assets.map((x) => ({ name: x.name, size: x.size, url: x.downloadUrl, digest: x.digest })), createdAt: r.createdAt, draft: r.draft })) };
  }, true),
  defineTool("delete_release", "Delete a video release from GitHub (its videos are no longer downloadable). Irreversible.", deleteReleaseSchema, async (a, ctx) => {
    requireScope(ctx.auth, "releases:write");
    const { tag } = deleteReleaseSchema.parse(a);
    // A video release belongs to one job: only that job's tenant (or an admin) may delete it; other tags are admin-only.
    if (!ctx.auth.isAdmin) {
      const jobId = tag.startsWith("video-") ? tag.slice("video-".length) : "";
      const own = jobId ? await ctx.db.getJob(jobId, ctx.auth.tenantId).catch(() => null) : null;
      const row = own ? null : (await ctx.db.listReleases(ctx.auth.tenantId, true).catch(() => [])).find((r) => r.tag === tag);
      if (!own && !row) throw new RenderKitError("FORBIDDEN", `Release ${tag} does not belong to your tenant; an administrator must delete it.`, { httpStatus: 403 });
    }
    if (!(await ctx.github.deleteRelease(tag))) throw new RenderKitError("NOT_FOUND", `Release ${tag} not found.`, { httpStatus: 404 });
    await ctx.db.markReleaseDeleted(tag);
    await ctx.db.audit(null, "release.deleted", ctx.auth.agentId, tag);
    return { deleted: true, tag };
  }),
  defineTool("get_gallery_url", "Public gallery (GitHub Pages) URL and how many videos are published.", noArgs, async (_a, ctx) => {
    const file = await ctx.github.getFile("apps/gallery/videos.json").catch(() => null);
    const videos = file ? ((JSON.parse(file.content) as { videos?: unknown[] }).videos?.length ?? 0) : 0;
    return { galleryUrl: ctx.env.GALLERY_URL || "https://viral-vision-media.github.io/renderkitfram/", repo: ctx.github.repoUrl(), publishedVideos: videos };
  }, true),

  // infrastructure / admin
  defineTool("list_workers", "Production workers (Instabox sandboxes and self-hosted daemons) with capabilities and heartbeat.", noArgs, async (_a, ctx) => {
    if (!ctx.auth.isAdmin && !ctx.auth.scopes.includes("workers:read")) throw new RenderKitError("FORBIDDEN", "workers:read scope required.", { httpStatus: 403 });
    const ws = await ctx.db.listWorkers(ctx.auth.isAdmin ? undefined : ctx.auth.tenantId);
    return { workers: ws.map((w) => ({ ...w, online: Date.now() - Date.parse(w.lastHeartbeatAt) < 300_000 })) };
  }, true),
  defineTool("register_worker", "Admin: register a self-hosted production worker. Returns its key ONCE plus the exact command to run the worker daemon.", registerWorkerSchema, async (a, ctx) => {
    adminOnly(ctx.auth);
    const input = registerWorkerSchema.parse(a);
    const workerId = input.workerId || `worker-${randomId("").slice(1, 7)}`;
    if (await ctx.db.getWorker(workerId, true)) throw new RenderKitError("CONFLICT", `Worker ${workerId} already exists.`, { httpStatus: 409 });
    const key = newKey("worker", workerId);
    const w: WorkerInfo & { tenantId: string; keyHash: string; keyPrefix: string } = {
      workerId, tenantId: ctx.auth.tenantId, name: input.name, kind: input.kind, role: "general", state: "offline", capabilities: input.capabilities, maxConcurrency: input.maxConcurrency, activeJobs: 0,
      vcpus: 0, memMiB: 0, diskGiB: 0, lastHeartbeatAt: EPOCH, provider: "external", keyHash: await workerKeyHash(key), keyPrefix: key.slice(0, 16) + "…"
    };
    await ctx.db.upsertWorker(w);
    await ctx.db.audit(null, "worker.registered", ctx.auth.agentId, `${workerId} (${input.kind})`);
    const base = gatewayBaseUrl(ctx.env);
    return { workerId, key, warning: "Store this key now; it is not retrievable again. It can only claim jobs, report progress and upload artifacts.", gatewayUrl: base, capabilities: input.capabilities,
      command: `RKF_WORKER_KEY=<key> PYTHONPATH=engines python3 -m renderkitfram_engine.cli worker --gateway ${base} --worker-id ${workerId} --jobs-dir ./jobs --cache-dir ./cache` };
  }),
  defineTool("revoke_worker", "Admin: revoke a worker key. Running jobs of that worker are requeued from their checkpoint.", workerIdOnly, async (a, ctx) => {
    adminOnly(ctx.auth);
    const { workerId } = workerIdOnly.parse(a);
    if (!(await ctx.db.getWorker(workerId, true))) throw new RenderKitError("NOT_FOUND", `Worker ${workerId} not found.`, { httpStatus: 404 });
    await ctx.db.revokeWorker(workerId);
    await ctx.db.audit(null, "worker.revoked", ctx.auth.agentId, workerId);
    return { revoked: true, workerId };
  }),
  defineTool("admin_create_agent", "Admin: create an API agent (key returned once). Scopes: projects:write/read, jobs:write/read/cancel/retry, publish:write, releases:write, workers:read/write, admin.", createAgentSchema, async (a, ctx) => {
    adminOnly(ctx.auth);
    const input = createAgentSchema.parse(a);
    const { agent, key } = await newAgentRecord({ name: input.name, tenantId: input.tenantId || ctx.auth.tenantId, scopes: input.scopes, isAdmin: input.isAdmin, createdBy: ctx.auth.agentId, maxConcurrentJobs: input.maxConcurrentJobs, ratePerMinute: input.ratePerMinute });
    await ctx.db.createAgent(agent);
    await ctx.db.audit(null, "agent.created", ctx.auth.agentId, `${agent.name} (${agent.scopes.join(",")})`);
    return { agentId: agent.agentId, name: agent.name, key, keyPrefix: agent.keyPrefix, scopes: agent.scopes, isAdmin: agent.isAdmin, tenantId: agent.tenantId, warning: "Store the key now; only its hash is kept.", usage: `Authorization: Bearer <key> → POST ${gatewayBaseUrl(ctx.env)}/mcp` };
  }),
  defineTool("admin_list_agents", "Admin: list agents (key prefixes only, no secrets).", noArgs, async (_a, ctx) => {
    adminOnly(ctx.auth);
    return { agents: (await ctx.db.listAgents(ctx.auth.tenantId)).map(({ keyHash: _h, ...a }) => a) };
  }, true),
  defineTool("admin_revoke_agent", "Admin: revoke an agent key immediately.", agentIdOnly, async (a, ctx) => {
    adminOnly(ctx.auth);
    const { agentId } = agentIdOnly.parse(a);
    if (!(await ctx.db.getAgent(agentId))) throw new RenderKitError("NOT_FOUND", `Agent ${agentId} not found.`, { httpStatus: 404 });
    await ctx.db.revokeAgent(agentId);
    await ctx.db.audit(null, "agent.revoked", ctx.auth.agentId, agentId);
    return { revoked: true, agentId };
  }),
  defineTool("get_usage", "Live Instabox usage and limits for every configured key plus control-plane usage (jobs by status, frames rendered, release storage).", noArgs, async (_a, ctx) => {
    if (!ctx.auth.isAdmin && !ctx.auth.scopes.includes("workers:read")) throw new RenderKitError("FORBIDDEN", "workers:read scope required.", { httpStatus: 403 });
    const candidates = await ctx.scheduler.keys.allCandidates();
    const perKey = await Promise.all(candidates.map(async (c) => {
      try { const usage = await c.client.getUsage(); return { keyId: c.source.keyId, label: c.source.label, usage }; }
      catch (e) { await ctx.scheduler.keys.ring().noteError(c.source, e); return { keyId: c.source.keyId, label: c.source.label, error: e instanceof RenderKitError ? e.message : String(e) }; }
    }));
    const instabox = perKey.length ? perKey.find((k) => !("error" in k))?.usage ?? { error: (perKey.find((k) => "error" in k) as { error: string }).error } : null;
    const jobs = await ctx.db.listJobs(ctx.auth.tenantId, { limit: 500 });
    const releases = await ctx.db.listReleases(ctx.auth.tenantId);
    return { instabox, ...(ctx.auth.isAdmin ? { instaboxKeys: perKey } : {}), instaboxStatus: await ctx.scheduler.instaboxStatus().catch(() => null),
      controlPlane: { jobs: jobs.length, jobsByStatus: jobs.reduce<Record<string, number>>((acc, j) => { acc[j.status] = (acc[j.status] || 0) + 1; return acc; }, {}), framesRendered: jobs.filter((j) => j.status === "COMPLETED").reduce((n, j) => n + j.manifest.totalFrames * j.manifest.profiles.length, 0), releases: releases.length, releaseBytes: releases.reduce((n, r) => n + r.sizeBytes, 0) },
      agent: { name: ctx.auth.name, ratePerMinute: ctx.auth.ratePerMinute, maxConcurrentJobs: ctx.auth.maxConcurrentJobs } };
  }, true),
  // ---- creative catalogue (generated from the engine; always matches what the worker can render)
  defineTool("list_scene_kinds", "All generative scene kinds with descriptions, parameters and the vendor libraries they need. Pass kind for one kind's full documentation.", z.object({ kind: z.string().min(2).max(40).optional() }), async (a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    if (typeof a.kind === "string") {
      const k = Object.keys(SCENE_DOCS).find((x) => x === a.kind) || Object.keys(SCENE_DOCS).find((x) => x.includes(String(a.kind)) || x.split("_")[0] === a.kind);
      if (!k) throw new RenderKitError("VALIDATION_ERROR", `Unknown scene kind "${a.kind}". Kinds: ${SCENE_KINDS.join(", ")}`, { httpStatus: 400 });
      return { ...SCENE_DOCS[k], kind: k, usage: "scenes[]: { kind, title, subtitle, body, visual: { …params }, transition?, durationSeconds? }", related: SCENE_KINDS.filter((x) => x.split("_")[0] === k.split("_")[0] && x !== k) };
    }
    return { count: SCENE_KINDS.length, vendorLibraries: VENDOR_LIBS, scenes: Object.entries(SCENE_DOCS).map(([kind, d]) => ({ kind, description: d.description, params: d.params, libs: d.libs || [] })) };
  }, true),
  defineTool("describe_scene", "Documentation for one scene kind (params under scene.visual) — fuzzy match on the name.", z.object({ kind: z.string().min(2).max(40) }), async (a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    const want = String(a.kind);
    const k = Object.keys(SCENE_DOCS).find((x) => x === want) || Object.keys(SCENE_DOCS).find((x) => x.includes(want) || x.split("_")[0] === want);
    if (!k) throw new RenderKitError("VALIDATION_ERROR", `Unknown scene kind "${a.kind}". Kinds: ${SCENE_KINDS.join(", ")}`, { httpStatus: 400 });
    return { ...SCENE_DOCS[k], kind: k, usage: "scenes[]: { kind, title, subtitle, body, visual: { …params }, transition?, durationSeconds?, energy?, seed?" };
  }, true),
  defineTool("list_instruments", "Every synthesized instrument and drum voice of the arrangement engine, the moods' instrument roles and the grooves (drum/bass styles) usable in bgm.instruments / bgm.tracks / bgm.drumStyle.", z.object({ family: z.string().max(24).optional(), search: z.string().max(40).optional() }).optional(), async (a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    const q = String(a?.search || "").toLowerCase();
    const inst = ENGINE_CATALOGUE.instruments.filter((i) => (!a?.family || i.family === a.family) && (!q || i.name.includes(q) || i.family.includes(q) || i.tags.some((t) => t.includes(q))));
    return { count: ENGINE_CATALOGUE.instruments.length, families: [...new Set(ENGINE_CATALOGUE.instruments.map((i) => i.family))], instruments: inst.map((i) => ({ name: i.name, family: i.family, range: i.range, tags: i.tags, description: i.description })), drums: ENGINE_CATALOGUE.drums.map((d) => d.name), drumStyles: DRUM_STYLES, bassStyles: BASS_STYLES,
      moodRoles: Object.fromEntries(Object.entries(ENGINE_CATALOGUE.moods).map(([m, d]) => [m, (d as { instruments?: Record<string, string[]> }).instruments])), usage: "bgm: { instruments: { lead: 'cello', arp: 'harp' }, tracks: [{ instrument: 'french_horn', gainDb: -14, pan: -0.3 }], drumStyle: 'epic', bassStyle: 'walking' }" };
  }, true),
  defineTool("list_sfx_kinds", "Every synthesized sound effect (v3.2: ~244 kinds in families — ui, stinger, transition, sub_bass, mechanical, scifi, nature_bed, creature, foley, impact, whoosh, classic, designed) plus the 13-parameter sound-design stage (pitch, drive, reverb, tail, reverse, filters, brightness, intensity, width, punch, space, distortion) that sculpts any cue. Filter by group or search by name/description.", z.object({ group: z.string().max(24).optional(), search: z.string().max(40).optional() }).optional(), async (a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    const q = String(a?.search || "").toLowerCase();
    const all = ENGINE_CATALOGUE.sfx.kinds;
    const groups = Array.from(new Set(all.map((k) => k.group)));
    const kinds = all.filter((k) => (!a?.group || k.group === a.group) && (!q || k.kind.includes(q) || (k.description || "").toLowerCase().includes(q)));
    return { count: all.length, groups, matched: kinds.length, kinds, design: SFX_DESIGN, customRecipe: ENGINE_CATALOGUE.sfx.customRecipe || undefined, usage: "sfx: [{ kind: 'whoosh', atSeconds: 3.2, durationSeconds: 0.5, volumeDb: -10, pan: 0.3, design: { pitchSemitones: -5, reverb: 0.4, reverse: true } }] · on the fly: { kind: 'custom', sceneId: 'scene_03', durationSeconds: 1.2, recipe: { layers: [{ type: 'noise', lowCutHz: 400, highCutHz: 5000, attack: 0.6, decay: 0.05 }, { type: 'tone', wave: 'saw', freq: 90, endFreq: 300, attack: 0.7, hold: 0.05, decay: 0.3 }] } } ·" };
  }, true),
  defineTool("list_voices", "Narration voices (Kokoro), languages, the 8 voice-direction styles and the raw voice parameters.", noArgs, async (_a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    return { voices: KOKORO_VOICES, languages: ENGINE_CATALOGUE.voices.languages, styles: ENGINE_CATALOGUE.voiceStyles, fallbacks: ["espeak-ng (always available offline)", "piper (when configured)"],
      parameters: { style: VOICE_STYLES, pitchSemitones: "-12..12", speed: "0.6..1.5", lowCutHz: "30..300", presenceDb: "-12..12 (around 3 kHz)", airDb: "-12..12 (above 8 kHz)", compressDb: "0..12", deEssDb: "0..12", roomReverb: "0..1", stereoWidth: "0..1.5" },
      usage: "narration: { enabled: true, provider: 'kokoro', voice: 'af_heart', style: 'warm', speed: 1.05, segments: [{ sceneId: 'scene_01', text: '…' }] }" };
  }, true),
  defineTool("get_playbook", "The creative playbook: craft principles, 8 proven video formats with scene-by-scene structure and the scene kinds to use, hook formulas, platform rules (length, aspect, captions, safe zones), pacing, sound-design rules and SFX by job, a kind guide by job, and the mistakes to avoid. Optional `section`: principles | formats | hooks | platforms | pacing | sound | kindGuide | mistakes.", z.object({ section: z.enum(["principles", "formats", "hooks", "platforms", "pacing", "sound", "kindGuide", "mistakes"]).optional() }), async (a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    const pb = PLAYBOOK as Record<string, unknown>;
    const key = a.section ? String(a.section) : "";
    return key ? { section: key, [key]: pb[key] } : pb;
  }, true),
  defineTool("list_moods", "BGM moods with their modes, chord progressions, BPM ranges, instrument roles and mix.", noArgs, async (_a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    return { moods: ENGINE_CATALOGUE.moods, drumStyles: DRUM_STYLES, bassStyles: BASS_STYLES, usage: "bgm: { mood: 'epic_trailer', bpm: 104, key: 'Cmin', mode: 'aeolian', progression: [[0,3,7,10],[-4,0,3,7]], drumStyle: 'epic', bassStyle: 'pumping_eighths', density: 0.8, humanize: true, motif: [{ at: 0, degree: 7, len: 3 }, { at: 4, degree: 9, len: 3 }, { at: 8, degree: 10, len: 6 }] } — motif = your own lead melody on a 2-bar 16th grid (degree 7 = the 5th above the tonic octave)" };
  }, true),
  defineTool("list_transitions", "Every scene transition: classic names plus the parametrized forms (direction, colour, intensity, scale, blur amount, axis).", noArgs, async (_a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    return { transitions: ENGINE_CATALOGUE.transitions, usage: "scenes[]: { transition: { type: 'wipe', direction: 'left', color: '#101828', durationFrames: 18 } } or transitionIn: 'morph_glow'" };
  }, true),
  defineTool("get_manifest_schema", "The ProductionManifest JSON Schema (what manifestPatch accepts) — the complete creative surface of the engine.", noArgs, async (_a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    const schema = (ENGINE_CATALOGUE as unknown as { manifestSchema?: Record<string, unknown> }).manifestSchema;
    return schema ? { schema } : { note: "schema not embedded in this build; see docs/mcp-tools.md", topLevel: ["title", "brief", "style", "palette", "typography", "durationSeconds", "totalFrames", "fps", "profiles", "scenes", "audio", "output", "render"] };
  }, true),
  defineTool("create_video_batch", "Create many videos in one call (hundreds allowed): each entry is a full create_video input. Jobs queue in order; poll with get_queue_stats / list_jobs.", batchJobSchema, async (a, ctx) => {
    const parsed = batchJobSchema.parse(a);
    // The batch counts against the agent's concurrency allowance: jobs beyond it are reported in `failed`, not silently queued.
    const activeNow = await ctx.db.countActive(ctx.auth.tenantId, ctx.auth.agentId);
    const room = Math.max(0, ctx.auth.maxConcurrentJobs - activeNow);
    if (parsed.jobs.length > room) throw new RenderKitError("RATE_LIMITED", `Batch of ${parsed.jobs.length} exceeds your concurrency allowance (${room} free of ${ctx.auth.maxConcurrentJobs}; ${activeNow} active). Split the batch, wait for completion, or cancel jobs.`, { httpStatus: 429, retryable: true, details: { activeJobs: activeNow, maxConcurrentJobs: ctx.auth.maxConcurrentJobs, room } });
    const created: Array<Record<string, unknown>> = []; const failed: Array<{ index: number; title?: string; error: string }> = [];
    // Settings, throughput and executor outlook are read once per batch; each job then costs one D1 round trip.
    const queueSeconds = await ctx.scheduler.queueTimeoutSeconds();
    const fps = (await measuredFramesPerSecond(ctx.db, ctx.auth.tenantId)).fps;
    const shared = (async () => ({ instabox: await ctx.scheduler.instaboxStatus().catch(() => null), selfHosted: await onlineExternalWorkers(ctx.db, ctx.auth.tenantId) }))();
    const messages: QueueMessage[] = [];
    let streak = 0; let resumeAtIndex: number | null = null; let warning: string | undefined;
    for (let i = 0; i < parsed.jobs.length; i++) {
      try {
        const r = await createJobFromInput(parsed.jobs[i] as unknown as Record<string, unknown>, ctx, { index: i, total: parsed.jobs.length, queueSeconds, fps, shared, collect: (job) => messages.push({ type: "job.submitted", jobId: job.jobId, tenantId: job.tenantId, attempt: 0 }) });
        created.push({ index: i, jobId: r.jobId, title: r.title, status: r.status, estimatedSeconds: r.estimatedSeconds, ...(r.idempotentReplay ? { idempotentReplay: true } : {}) });
        streak = 0;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failed.push({ index: i, title: (parsed.jobs[i] as { title?: string }).title, error: message });
        if (parsed.stopOnError) break;
        // The Worker's per-invocation upstream-request budget is exhausted: stop early and tell the caller where to resume.
        if (++streak >= 3 && /too many api requests|subrequest|simultaneous requests|limit/i.test(message)) { resumeAtIndex = i; break; }
      }
    }
    let queuedMessages = 0;
    if (messages.length) {
      try { queuedMessages = await ctx.scheduler.enqueueBatch(messages); }
      catch (err) { warning = `Jobs were created but the queue dispatch failed (${err instanceof Error ? err.message : String(err)}). Call retry_job on each job or re-send with create_video_batch (same idempotencyKey).`; }
    }
    try { await ctx.db.audit(null, "job.batch", ctx.auth.agentId, `${created.length}/${parsed.jobs.length} video job(s) created`, { failed: failed.length }); } catch { /* audit is best-effort */ }
    return {
      created: created.length, failed, jobs: created, queuedMessages,
      ...(resumeAtIndex !== null ? { resumeAtIndex, note: `Upstream-request budget of this Worker invocation reached after ${created.length} job(s); call create_video_batch again with jobs.slice(${resumeAtIndex}) to create the rest (jobs already created are safe to resend: use the same idempotencyKey).` } : {}),
      ...(warning ? { warning } : {}),
      queue: resumeAtIndex !== null ? "created jobs are queued in priority order" : "jobs are claimed in priority order; check get_queue_stats for ETA",
    };
  }),
  defineTool("get_queue_stats", "Live queue: jobs by status, online workers, measured throughput and an ETA for the queued backlog.", noArgs, async (_a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    const jobs = await ctx.db.listJobs(ctx.auth.tenantId, { limit: 500 });
    const workers = await ctx.db.listWorkers(ctx.auth.tenantId);
    const throughput = await measuredFramesPerSecond(ctx.db, ctx.auth.tenantId);
    const queued = jobs.filter((j) => j.status === "QUEUED" || j.status === "CREATED");
    const running = jobs.filter((j) => ["RUNNING", "ASSEMBLING", "QC", "PUBLISHING"].includes(j.status));
    const framesQueued = queued.reduce((n, j) => n + j.manifest.totalFrames * Math.max(1, j.manifest.profiles.length), 0);
    const online = workers.filter((w) => w.state !== "offline" && w.state !== "unhealthy");
    const capacity = Math.max(1, online.reduce((n, w) => n + w.maxConcurrency, 0));
    const instabox = await ctx.scheduler.instaboxStatus().catch(() => null);
    return { jobsByStatus: jobs.reduce<Record<string, number>>((acc, j) => { acc[j.status] = (acc[j.status] || 0) + 1; return acc; }, {}), total: jobs.length,
      queued: queued.length, running: running.map((j) => ({ jobId: j.jobId, title: j.title, stage: j.progress.stage, percent: Math.round(j.progress.percent) })),
      workers: { online: online.length, capacity, busy: online.filter((w) => w.state === "busy").length, list: online.map((w) => ({ workerId: w.workerId, kind: w.kind, state: w.state, activeJobs: w.activeJobs, maxConcurrency: w.maxConcurrency, engine: w.engine })) },
      throughput: { framesPerSecond: throughput.fps, samples: throughput.samples, source: throughput.source },
      eta: { queuedFrames: framesQueued, seconds: capacity ? Math.round(framesQueued / Math.max(0.1, throughput.fps * capacity) + queued.length * 30) : null, note: capacity ? "estimate at measured throughput" : "no worker online — start one with register_worker or add an Instabox card" },
      instabox: instabox ? { configured: instabox.configured, blocked: instabox.blocked, cardRequired: instabox.cardRequired, actionUrl: instabox.actionUrl } : null };
  }, true),
  defineTool("estimate_render", "Estimate wall time for a render from the measured throughput of this farm (frames, profiles, pixel count, audio).", z.object({ durationSeconds: z.number().min(1).max(1800), aspectRatios: z.array(z.union([z.string().max(12), z.object({ width: z.number().int(), height: z.number().int() })])).min(1).max(4).default(["16:9"]), fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).default(60) }), async (a, ctx) => {
    requireScope(ctx.auth, "jobs:read");
    const input = { durationSeconds: Number(a.durationSeconds), aspectRatios: (a.aspectRatios || ["16:9"]) as Array<string | { width: number; height: number }>, fps: Number(a.fps) || 60 };
    const t = await measuredFramesPerSecond(ctx.db, ctx.auth.tenantId);
    const profiles = input.aspectRatios.map((r) => (typeof r === "string" ? Object.values(STANDARD_RENDER_PROFILES).find((p) => p.id.includes(r.replace(":", "x")) || p.aspectRatio === r || p.id.startsWith(r)) || Object.values(STANDARD_RENDER_PROFILES)[0] : { ...Object.values(STANDARD_RENDER_PROFILES)[0], width: r.width, height: r.height }));
    const frames = Math.round(input.durationSeconds * input.fps);
    const totalPixels = profiles.reduce((n, p) => n + p.width * p.height * frames, 0);
    const renderSeconds = Math.ceil(totalPixels / (t.fps * 1920 * 1080));
    const audioSeconds = Math.ceil(input.durationSeconds * 0.08) + 10;
    const sizeBytes = profiles.reduce((n, p) => n + (p.bitrateKbps * 1000 / 8) * input.durationSeconds + 48000 * 2 * 2 * input.durationSeconds, 0);
    return { frames, profiles: profiles.map((p) => ({ id: p.id, width: p.width, height: p.height })), renderSeconds, audioSeconds, assembleSeconds: 5 + Math.ceil(input.durationSeconds / 60) * 2, totalSeconds: renderSeconds + audioSeconds + 5 + Math.ceil(input.durationSeconds / 60) * 2,
      throughput: t, outputBytesEstimate: Math.round(sizeBytes), needsChunkedUpload: sizeBytes > 90 * 1024 * 1024, realtimeFactor: Math.round((input.durationSeconds / (renderSeconds + audioSeconds + 5)) * 100) / 100 };
  }, true),
  defineTool("admin_update_agent", "Admin: change an agent's name, scopes, concurrency/rate limits or admin flag.", z.object({ agentId: z.string().min(3).max(80), name: z.string().min(2).max(80).optional(), scopes: z.array(z.string().max(40)).max(20).optional(), maxConcurrentJobs: z.number().int().min(1).max(200).optional(), ratePerMinute: z.number().int().min(1).max(1200).optional(), isAdmin: z.boolean().optional() }), async (a, ctx) => {
    adminOnly(ctx.auth);
    const agentId = String(a.agentId);
    const agent = await ctx.db.getAgent(agentId);
    if (!agent) throw new RenderKitError("NOT_FOUND", `Agent ${agentId} not found.`, { httpStatus: 404 });
    const patch: { name?: string; scopes?: string[]; maxConcurrentJobs?: number; ratePerMinute?: number; isAdmin?: boolean } = {};
    if (typeof a.name === "string") patch.name = a.name;
    if (Array.isArray(a.scopes)) patch.scopes = a.scopes.map(String);
    if (typeof a.maxConcurrentJobs === "number") patch.maxConcurrentJobs = a.maxConcurrentJobs;
    if (typeof a.ratePerMinute === "number") patch.ratePerMinute = a.ratePerMinute;
    if (typeof a.isAdmin === "boolean") patch.isAdmin = a.isAdmin;
    const updated = await ctx.db.updateAgent(String(a.agentId), patch);
    await ctx.db.audit(null, "agent.updated", ctx.auth.agentId, `${String(a.agentId)}: ${Object.keys(patch).join(", ")}`);
    return { agentId: a.agentId, updated: true, agent: updated };
  }),
  defineTool("set_executor_mode", "Admin: choose where jobs run — auto (Instabox when available, else self-hosted workers), instabox or external.", z.object({ mode: z.enum(["auto", "instabox", "external"]) }), async (a, ctx) => {
    adminOnly(ctx.auth);
    const mode = String(a.mode) as "auto" | "instabox" | "external";
    await ctx.db.setSetting("executor.mode", mode);
    await ctx.db.audit(null, "executor.mode", ctx.auth.agentId, `executor mode set to ${mode}`);
    return { mode: a.mode, effective: (await ctx.db.getSetting("executor.mode")) || ctx.env.EXECUTOR_MODE || "auto" };
  }),
  defineTool("instabox_list_endpoints", "The registry of Instabox REST v1 endpoints this integration knows (method, path, body fields). Add entries in infrastructure/instabox/endpoints.json; instabox_api can call any of them.", noArgs, async (_a, ctx) => {
    requireScope(ctx.auth, "workers:read");
    return { apiUrl: INSTABOX_REGISTRY.apiUrl, note: INSTABOX_REGISTRY.$doc, endpoints: INSTABOX_REGISTRY.endpoints };
  }, true),
  defineTool("instabox_api", "Admin: call a registered Instabox endpoint by id (path params + body, optional keyId to pick one of the configured Instabox keys). Only documented endpoints in the registry are reachable; secrets never leave the gateway. machines.delete / snapshots.delete need confirmDelete: \"true\" (the gateway sends the real X-Confirm-Delete header). machines.files.put takes the raw text as body (or bodyBase64); machines.exec takes cmd/argv/envs/cwd/timeoutSeconds.", z.object({ id: z.string().min(2).max(60), keyId: z.string().max(80).optional(), pathParams: z.record(z.string().max(200)).optional(), body: z.any().optional(), bodyBase64: z.string().max(4 * 1024 * 1024).optional(), query: z.record(z.union([z.string().max(200), z.number()])).optional(), confirmDelete: z.string().max(40).optional() }), async (a, ctx) => {
    adminOnly(ctx.auth);
    const ep = INSTABOX_REGISTRY.endpoints.find((e) => e.id === String(a.id));
    if (!ep) throw new RenderKitError("VALIDATION_ERROR", `Unknown endpoint id "${a.id}". Known: ${INSTABOX_REGISTRY.endpoints.map((e) => e.id).join(", ")}`, { httpStatus: 400 });
    const params = (a.pathParams || {}) as Record<string, string>;
    const filled: Record<string, string> = {};
    const path = ep.path.replace(/\{(\w+)\}/g, (_m, k: string) => { if (!params[k]) throw new RenderKitError("VALIDATION_ERROR", `Missing path parameter "${k}" for ${ep.id}.`, { httpStatus: 400 }); filled[k] = String(params[k]); return encodeURIComponent(String(params[k])); });
    if (ep.body && a.body !== undefined && a.bodyBase64 === undefined && typeof a.body === "object" && a.body && !Array.isArray(a.body)) {
      const allowed = new Set(ep.body as string[]); const unknown = Object.keys(a.body as Record<string, unknown>).filter((k) => !allowed.has(k));
      if (unknown.length) throw new RenderKitError("VALIDATION_ERROR", `Body field(s) not documented for ${ep.id}: ${unknown.join(", ")}. Allowed: ${[...allowed].join(", ")}.`, { httpStatus: 400 });
    }
    if (ep.confirmDelete && a.confirmDelete !== "true") throw new RenderKitError("VALIDATION_ERROR", `${ep.id} deletes a machine or snapshot: pass confirmDelete: "true".`, { httpStatus: 400 });
    // Which key? Explicit keyId, else the key that owns the machine this call targets, else the best healthy key.
    const machineId = filled.id;
    const ring = ctx.scheduler.keys.ring();
    let cand: InstaboxKeyCandidate | null = null;
    if (a.keyId) cand = await ring.byId(String(a.keyId));
    else if (machineId) cand = (await ring.candidatesForMachine(machineId))[0] || null;
    else cand = (await ring.candidates({ purpose: "any" }))[0] || null;
    if (cand && !cand.source.enabled) throw new RenderKitError("VALIDATION_ERROR", `Instabox key ${cand.source.keyId} is disabled; enable it first.`, { httpStatus: 409 });
    if (!cand) throw new RenderKitError("INSTABOX_UNAVAILABLE", "No Instabox key is configured or usable. Add one with admin_add_instabox_key.", { httpStatus: 503 });
    const qs = a.query ? `?${new URLSearchParams(Object.entries(a.query).map(([k, v]) => [k, String(v)])).toString()}` : "";
    let rawBody: Uint8Array | undefined;
    let contentType: string | undefined;
    if (a.bodyBase64 !== undefined) { rawBody = Uint8Array.from(atob(String(a.bodyBase64)), (c) => c.charCodeAt(0)); contentType = ep.contentType || "application/octet-stream"; }
    else if (ep.contentType === "application/octet-stream" && a.body !== undefined) { rawBody = new TextEncoder().encode(typeof a.body === "string" ? a.body : JSON.stringify(a.body)); contentType = "application/octet-stream"; }
    // The API demands the sandbox's own id (or name) in X-Confirm-Delete — "true" is refused with 409 delete_confirmation_required.
    const confirm = ep.confirmDelete ? filled.id || filled.keyId : undefined;
    let result: unknown;
    try {
      result = await cand.client.call(ep.method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE", `${path}${qs}`, { body: rawBody ? undefined : a.body, rawBody, contentType, idempotencyKey: ep.idempotencyKey ? `rkf-mcp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` : undefined, confirmDelete: confirm, timeoutMs: 70_000 });
      await ctx.scheduler.keys.ring().noteOk(cand.source);
    } catch (err) {
      await ctx.scheduler.keys.ring().noteError(cand.source, err);
      throw err;
    }
    await ctx.db.audit(null, "instabox.api", ctx.auth.agentId, `${ep.method} ${ep.path}`, { id: ep.id, keyId: cand.source.keyId });
    return { endpoint: ep.id, method: ep.method, path, keyId: cand.source.keyId, keyLabel: cand.source.label, result: redactForClient(result) };
  }),
  // ---- Instabox key ring (several API keys, each with its own workspace/plan/card gate) ----
  defineTool("admin_list_instabox_keys", "Admin: every configured Instabox key (the Worker secret plus keys added through the gallery) with masked prefix, workspace, plan, card gate and live status — never a secret.", noArgs, async (_a, ctx) => {
    adminOnly(ctx.auth);
    await ctx.scheduler.keys.refreshStale().catch(() => 0);
    const keys = await ctx.scheduler.keys.publicViews();
    return { keys, summary: summarizeKeys(keys), note: "Add keys with admin_add_instabox_key or the gallery admin panel; a revoked key is disabled automatically and never retried until re-added." };
  }, true),
  defineTool("admin_add_instabox_key", "Admin: add an Instabox API key (create it at https://dashboard.instabox.sh/api-keys with scopes machines:read, machines:write, machines:exec, machines:delete, images:read, images:write, images:delete). It is validated against Instabox, stored encrypted, and used alongside the other keys.", z.object({ apiKey: z.string().min(10).max(400), label: z.string().min(1).max(60), priority: z.number().int().min(-100).max(100).optional(), enabled: z.boolean().optional() }), async (a, ctx) => {
    adminOnly(ctx.auth);
    const { key, health, warning } = await ctx.scheduler.keys.add({ apiKey: String(a.apiKey), label: String(a.label), priority: typeof a.priority === "number" ? a.priority : undefined, enabled: typeof a.enabled === "boolean" ? a.enabled : undefined, createdBy: ctx.auth.agentId });
    return { added: true, key, instabox: { orgId: health.orgId, tier: health.orgTier, cardRequired: health.cardRequired ?? null, limits: health.limits, machines: health.machineCount, templates: health.availableTemplates }, ...(warning ? { warning } : {}) };
  }),
  defineTool("admin_update_instabox_key", "Admin: rename, enable/disable or re-prioritise a stored Instabox key (the Worker-secret key \"env\" cannot be edited here).", z.object({ keyId: z.string().min(3).max(80), label: z.string().min(1).max(60).optional(), enabled: z.boolean().optional(), priority: z.number().int().min(-100).max(100).optional() }), async (a, ctx) => {
    adminOnly(ctx.auth);
    const key = await ctx.scheduler.keys.update(String(a.keyId), { label: typeof a.label === "string" ? a.label : undefined, enabled: typeof a.enabled === "boolean" ? a.enabled : undefined, priority: typeof a.priority === "number" ? a.priority : undefined });
    await ctx.db.audit(null, "instabox.key_updated", ctx.auth.agentId, `Instabox key ${key.keyId} updated`, { keyId: key.keyId });
    return { updated: true, key };
  }),
  defineTool("admin_remove_instabox_key", "Admin: remove a stored Instabox key from the gateway (the sandbox it reached in Instabox is untouched).", z.object({ keyId: z.string().min(3).max(80) }), async (a, ctx) => {
    adminOnly(ctx.auth);
    await ctx.scheduler.keys.remove(String(a.keyId), ctx.auth.agentId);
    return { removed: true, keyId: a.keyId };
  }),
  defineTool("admin_sandbox_storage", "Admin: disk usage of every Instabox sandbox (free bytes, bytes used by finished jobs and by the chunk cache). `purge: true` removes finished-job leftovers and trims the cache on sandboxes that are idle right now — a sandbox's masters are already stored in GitHub Releases once a job completes.", z.object({ purge: z.boolean().optional() }), async (a, ctx) => {
    adminOnly(ctx.auth);
    const workers = (await ctx.db.listWorkers()).filter((w) => w.kind === "instabox" && w.sandboxId);
    const out: Array<Record<string, unknown>> = [];
    const kv = (text: string) => Object.fromEntries(text.trim().split(/\s+/).map((k) => k.split("=")).filter((k) => k.length === 2));
    // df (free / total bytes of the persistent disk) + du of the job and cache directories, one key=value per line
    const probe = `df -B1 /data | tail -1 | awk '{print "free_bytes="$4" total_bytes="$2}'; du -sb ${WORKER_HOME}/jobs ${WORKER_HOME}/cache 2>/dev/null | awk '{print $2"="$1}'`;
    for (const w of workers) {
      const client = await ctx.scheduler.keys.clientForMachine(w.sandboxId!).catch(() => null);
      if (!client) { out.push({ workerId: w.workerId, sandboxId: w.sandboxId, error: "no Instabox key can reach this sandbox" }); continue; }
      try {
        const r = await client.exec(w.sandboxId!, { cmd: probe, timeoutSeconds: 30 });
        const row: Record<string, unknown> = { workerId: w.workerId, name: w.machineName, sandboxId: w.sandboxId, state: w.state, activeJobs: w.activeJobs, usage: kv(r.stdout) };
        if (a.purge && w.activeJobs === 0) {
          // only finished work is removed: a directory with a `.running` marker belongs to a live render
          const clean = `cd ${WORKER_HOME} && for d in jobs/*/; do [ -f "$d/.running" ] || rm -rf "$d"; done; find cache -type f -atime +2 -delete 2>/dev/null; du -sb jobs cache 2>/dev/null | awk '{print $2"="$1}'`;
          const c = await client.exec(w.sandboxId!, { cmd: clean, timeoutSeconds: 60 });
          row.afterPurge = kv(c.stdout);
        }
        out.push(row);
      } catch (err) {
        out.push({ workerId: w.workerId, sandboxId: w.sandboxId, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { sandboxes: out, purged: Boolean(a.purge), note: a.purge ? "Idle sandboxes cleaned; busy ones were left untouched (their daemon purges every delivered job itself)." : "Pass purge: true to clean idle sandboxes." };
  }, true),
  defineTool("admin_check_instabox_keys", "Admin: re-validate every configured Instabox key against the live API right now (revoked, card-required, billing, plan limits) and report the aggregate.", noArgs, async (_a, ctx) => {
    adminOnly(ctx.auth);
    const n = await ctx.scheduler.keys.refreshStale({ force: true });
    const keys = await ctx.scheduler.keys.publicViews();
    return { checked: n, keys, summary: summarizeKeys(keys), instaboxStatus: await ctx.scheduler.instaboxStatus().catch(() => null) };
  }, true)
];

// Every tool that returns job data requires jobs:read (write/cancel/retry scopes imply it), so an agent whose
// scopes do not include jobs at all cannot read another flow's renders. Tenant isolation applies on top of this.
const READ_SCOPE: Record<string, "jobs:read"> = { get_job: "jobs:read", get_job_status: "jobs:read", get_job_result: "jobs:read", get_video: "jobs:read", get_artifacts: "jobs:read", get_render_logs: "jobs:read", list_jobs: "jobs:read", get_queue_stats: "jobs:read" };
for (const tool of TOOLS) {
  const scope = READ_SCOPE[tool.name];
  if (!scope) continue;
  const inner = tool.handler;
  tool.handler = async (args, ctx) => { requireScope(ctx.auth, scope); return inner(args, ctx); };
}

export { zodToJsonSchema };
