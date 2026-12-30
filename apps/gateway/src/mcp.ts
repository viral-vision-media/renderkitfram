import {
  CORE_PLUGIN_CATALOGUE,
  createVideoProjectSchema,
  exportFormatsSchema,
  generateStoryboardSchema,
  jobIdSchema,
  listJobsSchema,
  LOCKED_FPS,
  LOCKED_SAMPLE_RATE,
  PROJECT_NAME,
  publishVideoSchema,
  RenderKitError,
  renderPreviewSchema,
  resolveRenderProfile,
  STANDARD_RENDER_PROFILES,
  submitVideoJobSchema,
  createProductionManifest
} from "@renderkitfram/core";
import { requireAuth } from "./auth.ts";
import { checkGitHubHealth, listGitHubReleases } from "./github-storage.ts";
import { JobOrchestrator } from "./orchestrator.ts";
import type { AuthContext, Env } from "./types.ts";

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const ASPECT_ENUM = ["16:9", "9:16", "1:1", "4:5", "landscape", "portrait", "square", "social_portrait"];

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: "health_check",
    description: "Check real system health across Cloudflare Worker, D1 database, Instabox API, and GitHub Releases storage.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "list_capabilities",
    description: "Describe all renderkitfram video, audio, multi-aspect-ratio, 60 FPS CFR, and cloud orchestration capabilities.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "list_video_capabilities",
    description: "List supported visual archetypes, Chromium/Playwright deterministic rendering features, and strict 60 FPS standards.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "list_audio_capabilities",
    description: "List supported BGM moods, SFX cue library (>=3 cues per video), Kokoro/espeak-ng narration, and 48 kHz mastering specs.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "list_plugins",
    description: "List all registered plugins across all 10 plugin categories (browser, visual, assets, TTS, music, SFX, subtitles, encoding, storage, QA).",
    inputSchema: {
      type: "object",
      properties: { category: { type: "string", description: "Optional plugin category filter." } }
    }
  },
  {
    name: "get_render_profiles",
    description: "Return standard 60 FPS CFR aspect-ratio profiles (16:9 1920x1080, 9:16 1080x1920, 1:1 1080x1080, 4:5 1080x1350).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "create_video_project",
    description: "Create a persistent pure-generative 60 FPS video project and full ProductionManifest stored in D1.",
    inputSchema: {
      type: "object",
      required: ["title", "brief"],
      properties: {
        title: { type: "string" },
        brief: { type: "string" },
        topic: { type: "string" },
        style: { type: "string" },
        durationSeconds: { type: "number", minimum: 2, maximum: 1800, default: 15 },
        aspectRatios: { type: "array", items: { type: "string", enum: ASPECT_ENUM }, default: ["16:9"] },
        script: { type: "string" },
        bgmEnabled: { type: "boolean", default: true },
        bgmMood: { type: "string" },
        sfxEnabled: { type: "boolean", default: true },
        voiceoverEnabled: { type: "boolean", default: false },
        voice: { type: "string", default: "af_heart" },
        language: { type: "string", default: "en" }
      }
    }
  },
  {
    name: "generate_storyboard",
    description: "Generate a complete frame-accurate 60 FPS multi-scene storyboard, transitions, BGM plan, and >=3 SFX cues from a creative brief.",
    inputSchema: {
      type: "object",
      required: ["brief"],
      properties: {
        title: { type: "string" },
        brief: { type: "string" },
        topic: { type: "string" },
        style: { type: "string" },
        durationSeconds: { type: "number", default: 15 },
        aspectRatios: { type: "array", items: { type: "string", enum: ASPECT_ENUM }, default: ["16:9"] },
        script: { type: "string" },
        voiceoverEnabled: { type: "boolean", default: false }
      }
    }
  },
  {
    name: "submit_video_job",
    description: "Submit a new 60 FPS video production job, persist it in D1, and enqueue it for Instabox sandbox execution.",
    inputSchema: {
      type: "object",
      required: ["title", "brief"],
      properties: {
        projectId: { type: "string" },
        title: { type: "string" },
        brief: { type: "string" },
        topic: { type: "string" },
        style: { type: "string" },
        durationSeconds: { type: "number", default: 15 },
        aspectRatios: { type: "array", items: { type: "string", enum: ASPECT_ENUM }, default: ["16:9"] },
        script: { type: "string" },
        bgmEnabled: { type: "boolean", default: true },
        sfxEnabled: { type: "boolean", default: true },
        voiceoverEnabled: { type: "boolean", default: false },
        priority: { type: "string", enum: ["low", "normal", "high"], default: "normal" },
        idempotencyKey: { type: "string" }
      }
    }
  },
  {
    name: "render_video",
    description: "Alias for submit_video_job: plan and dispatch a complete 60 FPS video production job.",
    inputSchema: {
      type: "object",
      required: ["title", "brief"],
      properties: {
        projectId: { type: "string" },
        title: { type: "string" },
        brief: { type: "string" },
        durationSeconds: { type: "number", default: 15 },
        aspectRatios: { type: "array", items: { type: "string", enum: ASPECT_ENUM }, default: ["16:9"] },
        bgmEnabled: { type: "boolean", default: true },
        sfxEnabled: { type: "boolean", default: true },
        voiceoverEnabled: { type: "boolean", default: false },
        priority: { type: "string", enum: ["low", "normal", "high"], default: "normal" }
      }
    }
  },
  {
    name: "render_preview",
    description: "Submit a fast 5-second 60 FPS preview render job for rapid creative validation.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        title: { type: "string" },
        brief: { type: "string" },
        durationSeconds: { type: "number", default: 5 },
        aspectRatio: { type: "string", enum: ASPECT_ENUM, default: "16:9" }
      }
    }
  },
  {
    name: "export_video_formats",
    description: "Export an existing video project into additional responsive aspect ratios (16:9, 9:16, 1:1, 4:5) at locked 60 FPS CFR.",
    inputSchema: {
      type: "object",
      required: ["projectId", "aspectRatios"],
      properties: {
        projectId: { type: "string" },
        aspectRatios: { type: "array", items: { type: "string", enum: ASPECT_ENUM } },
        priority: { type: "string", enum: ["low", "normal", "high"], default: "normal" }
      }
    }
  },
  {
    name: "get_job_status",
    description: "Inspect live status, chunk progress, assigned Instabox workers, and error details of a production job.",
    inputSchema: { type: "object", required: ["jobId"], properties: { jobId: { type: "string" } } }
  },
  {
    name: "get_video_job_status",
    description: "Alias for get_job_status: inspect live video production job progress.",
    inputSchema: { type: "object", required: ["jobId"], properties: { jobId: { type: "string" } } }
  },
  {
    name: "get_job_result",
    description: "Retrieve final verified video artifacts, GitHub Release download URLs, thumbnails, and FFprobe QC report.",
    inputSchema: { type: "object", required: ["jobId"], properties: { jobId: { type: "string" } } }
  },
  {
    name: "get_video_result",
    description: "Alias for get_job_result: retrieve finished video output metadata and download URLs.",
    inputSchema: { type: "object", required: ["jobId"], properties: { jobId: { type: "string" } } }
  },
  {
    name: "cancel_job",
    description: "Cancel a queued or running video production job.",
    inputSchema: { type: "object", required: ["jobId"], properties: { jobId: { type: "string" } } }
  },
  {
    name: "cancel_video_job",
    description: "Alias for cancel_job: cancel an active video production job.",
    inputSchema: { type: "object", required: ["jobId"], properties: { jobId: { type: "string" } } }
  },
  {
    name: "retry_job",
    description: "Retry a failed eligible job with bounded retry count.",
    inputSchema: { type: "object", required: ["jobId"], properties: { jobId: { type: "string" } } }
  },
  {
    name: "list_jobs",
    description: "List recent renderkitfram jobs stored in D1 with optional status filtering.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        status: { type: "string" }
      }
    }
  },
  {
    name: "list_workers",
    description: "Discover live Instabox execution pool sandboxes and their capabilities.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "publish_video",
    description: "Inspect or mark GitHub Release publishing status for a completed job and return gallery/release URLs.",
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string" },
        tagName: { type: "string" },
        updateGallery: { type: "boolean", default: true }
      }
    }
  },
  {
    name: "get_render_logs",
    description: "Retrieve structured audit and execution diagnostic logs for a job or the gateway.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 }
      }
    }
  }
];

function toolJson(data: unknown, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    isError
  };
}

export async function executeMcpTool(
  name: string,
  rawArgs: Record<string, unknown>,
  env: Env,
  auth: AuthContext
) {
  const orch = new JobOrchestrator(env);

  switch (name) {
    case "health_check": {
      const [dbHealth, ghHealth, ibHealth] = await Promise.all([
        orch.db.healthCheck(),
        checkGitHubHealth(env),
        orch.instabox
          ? orch.instabox.healthCheck()
          : Promise.resolve({
              ok: false,
              apiUrl: env.INSTABOX_API_URL,
              authenticated: false,
              machineCount: 0,
              runningCount: 0,
              availableTemplates: [],
              message: "INSTABOX_API_KEY secret not configured."
            })
      ]);
      return toolJson({
        project: PROJECT_NAME,
        status: dbHealth.ok && ghHealth.ok && ibHealth.ok ? "healthy" : "degraded",
        lockedStandards: { fps: LOCKED_FPS, sampleRate: LOCKED_SAMPLE_RATE, samplesPerFrame: LOCKED_SAMPLE_RATE / LOCKED_FPS },
        gateway: { ok: true, environment: env.ENVIRONMENT, authMode: auth.authMode },
        d1: dbHealth,
        instabox: ibHealth,
        github: ghHealth,
        galleryUrl: env.GALLERY_URL,
        timestamp: new Date().toISOString()
      });
    }

    case "list_capabilities":
    case "list_video_capabilities": {
      return toolJson({
        project: PROJECT_NAME,
        philosophy: "zero-install, pure-generative, AI-agent-operated cloud video production studio",
        renderingEngine: {
          browser: "Chromium (headless)",
          controller: "Playwright (deterministic frame seek)",
          mediaEngine: "FFmpeg + FFprobe (native in Instabox)",
          lockedFps: LOCKED_FPS,
          frameRateMode: "CFR",
          audioSampleRate: LOCKED_SAMPLE_RATE,
          samplesPerFrame: LOCKED_SAMPLE_RATE / LOCKED_FPS
        },
        aspectRatioProfiles: Object.values(STANDARD_RENDER_PROFILES),
        visualArchetypes: [
          "kinetic_title", "particle_cosmos", "data_infographic", "geometric_morph",
          "process_diagram", "split_comparison", "editorial_quote", "wave_visualizer",
          "chapter_card", "outro_cta"
        ],
        storage: {
          videos: "GitHub Releases",
          gallery: env.GALLERY_URL,
          metadata: "Cloudflare D1",
          queue: "Cloudflare Queues"
        },
        targetPoolSize: Number(env.DEFAULT_POOL_SIZE || 5)
      });
    }

    case "list_audio_capabilities": {
      return toolJson({
        sampleRate: LOCKED_SAMPLE_RATE,
        channels: 2,
        targetLufs: -14,
        bgmMoods: ["cinematic_ambient", "electronic_pulse", "corporate_clean", "warm_inspirational", "dark_tension", "playful_tech"],
        sfxLibrary: ["whoosh", "impact", "reveal_chime", "ui_click", "riser", "sub_drop", "sparkle", "pop"],
        minimumSfxCuesPerVideo: 3,
        narrationEngines: ["kokoro (primary when provisioned)", "espeak-ng (offline fallback)", "external_adapter"],
        musicEngines: ["supercollider (adapter)", "csound (adapter)", "faust (adapter)", "procedural-dsp (built-in 48kHz stereo)"],
        mixingFeatures: ["sidechain_bgm_ducking", "fade_in_out", "soft_limiting", "clipping_detection", "srt_captions", "stem_preservation"]
      });
    }

    case "list_plugins": {
      const cat = typeof rawArgs.category === "string" ? rawArgs.category : undefined;
      const plugins = cat ? CORE_PLUGIN_CATALOGUE.filter((p) => p.category === cat) : CORE_PLUGIN_CATALOGUE;
      return toolJson({ total: plugins.length, plugins });
    }

    case "get_render_profiles": {
      return toolJson({
        lockedFps: LOCKED_FPS,
        profiles: Object.values(STANDARD_RENDER_PROFILES),
        supportsCustomResolution: true
      });
    }

    case "create_video_project": {
      requireAuth(auth);
      const input = createVideoProjectSchema.parse(rawArgs);
      const project = await orch.createProject(input, auth);
      return toolJson({ project });
    }

    case "generate_storyboard": {
      const input = generateStoryboardSchema.parse(rawArgs);
      const manifest = createProductionManifest(
        {
          title: input.title || input.brief.slice(0, 60),
          brief: input.brief,
          topic: input.topic,
          style: input.style,
          durationSeconds: input.durationSeconds,
          aspectRatios: input.aspectRatios,
          script: input.script,
          bgmEnabled: true,
          bgmMood: input.bgmMood,
          sfxEnabled: true,
          voiceoverEnabled: input.voiceoverEnabled,
          voice: "af_heart",
          language: "en",
          chunkDurationSeconds: 5,
          generatePreview: true,
          generateThumbnail: true,
          preserveStems: true,
          publishToGithubRelease: true,
          publishToGallery: true
        },
        input.projectId || `preview_${crypto.randomUUID().slice(0, 8)}`
      );
      return toolJson({ storyboard: manifest });
    }

    case "submit_video_job":
    case "render_video": {
      requireAuth(auth);
      const input = submitVideoJobSchema.parse(rawArgs);
      const job = await orch.submitJob(input, auth);
      return toolJson({
        jobId: job.jobId,
        projectId: job.projectId,
        status: job.status,
        progress: job.progress,
        manifestSummary: {
          title: job.manifest.title,
          durationSeconds: job.manifest.durationSeconds,
          totalFrames: job.manifest.totalFrames,
          fps: job.manifest.fps,
          profiles: job.manifest.profiles.map((p) => `${p.aspectRatio} (${p.width}x${p.height})`),
          scenes: job.manifest.scenes.length,
          sfxCues: job.manifest.audio.sfx.length
        }
      });
    }

    case "render_preview": {
      requireAuth(auth);
      const input = renderPreviewSchema.parse(rawArgs);
      const job = await orch.submitJob(
        {
          projectId: input.projectId,
          title: input.title || "Preview Render",
          brief: input.brief || "Quick 60 FPS visual preview generated by renderkitfram.",
          durationSeconds: input.durationSeconds,
          aspectRatios: [input.aspectRatio],
          bgmEnabled: true,
          sfxEnabled: true,
          voiceoverEnabled: false,
          voice: "af_heart",
          language: "en",
          chunkDurationSeconds: 5,
          generatePreview: false,
          generateThumbnail: true,
          preserveStems: false,
          publishToGithubRelease: false,
          publishToGallery: false,
          priority: "high",
          autoExecute: true
        },
        auth
      );
      return toolJson({ jobId: job.jobId, status: job.status, progress: job.progress });
    }

    case "export_video_formats": {
      requireAuth(auth);
      const input = exportFormatsSchema.parse(rawArgs);
      const project = await orch.db.getProject(input.projectId);
      if (!project) throw new RenderKitError("NOT_FOUND", `Project not found: ${input.projectId}`, { httpStatus: 404 });
      const newProfiles = input.aspectRatios.map((r) => resolveRenderProfile(r));
      const job = await orch.submitJob(
        {
          title: `${project.title} (Multi-Format Export)`,
          brief: project.brief,
          style: project.style,
          durationSeconds: project.durationSeconds,
          aspectRatios: input.aspectRatios,
          bgmEnabled: project.manifest.audio.bgm.enabled,
          sfxEnabled: project.manifest.audio.sfx.length > 0,
          voiceoverEnabled: project.manifest.audio.narration.enabled,
          voice: project.manifest.audio.narration.voice,
          language: project.manifest.audio.narration.language,
          chunkDurationSeconds: project.manifest.chunkDurationSeconds,
          generatePreview: true,
          generateThumbnail: true,
          preserveStems: true,
          publishToGithubRelease: true,
          publishToGallery: true,
          priority: input.priority,
          autoExecute: true
        },
        auth
      );
      return toolJson({ jobId: job.jobId, status: job.status, targetProfiles: newProfiles.map((p) => p.id) });
    }

    case "get_job_status":
    case "get_video_job_status": {
      const { jobId } = jobIdSchema.parse(rawArgs);
      const job = await orch.db.getJob(jobId);
      if (!job) return toolJson({ error: `Job not found: ${jobId}` }, true);
      return toolJson({
        jobId: job.jobId,
        projectId: job.projectId,
        title: job.title,
        status: job.status,
        progress: job.progress,
        assignedWorkers: job.assignedWorkers,
        retryCount: job.retryCount,
        errorDetails: job.errorDetails,
        publishingStatus: job.publishingStatus,
        updatedAt: job.updatedAt
      });
    }

    case "get_job_result":
    case "get_video_result": {
      const { jobId } = jobIdSchema.parse(rawArgs);
      const job = await orch.db.getJob(jobId);
      if (!job) return toolJson({ error: `Job not found: ${jobId}` }, true);
      return toolJson({
        jobId: job.jobId,
        projectId: job.projectId,
        status: job.status,
        artifacts: job.artifacts,
        qcReport: job.qcReport,
        releaseUrl: job.releaseUrl,
        galleryUrl: job.galleryUrl,
        errorDetails: job.errorDetails,
        completedAt: job.completedAt
      });
    }

    case "cancel_job":
    case "cancel_video_job": {
      requireAuth(auth);
      const { jobId } = jobIdSchema.parse(rawArgs);
      const job = await orch.cancelJob(jobId, auth);
      return toolJson({ jobId: job.jobId, status: job.status, progress: job.progress });
    }

    case "retry_job": {
      requireAuth(auth);
      const { jobId } = jobIdSchema.parse(rawArgs);
      const job = await orch.retryJob(jobId, auth);
      return toolJson({ jobId: job.jobId, status: job.status, retryCount: job.retryCount });
    }

    case "list_jobs": {
      const { limit, status } = listJobsSchema.parse(rawArgs);
      const jobs = await orch.db.listJobs(limit, status);
      return toolJson({
        total: jobs.length,
        jobs: jobs.map((j) => ({
          jobId: j.jobId,
          projectId: j.projectId,
          title: j.title,
          status: j.status,
          progress: j.progress,
          releaseUrl: j.releaseUrl,
          createdAt: j.createdAt
        }))
      });
    }

    case "list_workers": {
      const poolStatus = orch.pool ? await orch.pool.discover() : { targetSize: 5, discovered: 0, running: 0, suspended: 0, workers: [] };
      if (poolStatus.workers.length > 0) {
        await orch.db.upsertWorkers(poolStatus.workers);
      }
      return toolJson(poolStatus);
    }

    case "publish_video": {
      requireAuth(auth);
      const { jobId } = publishVideoSchema.parse(rawArgs);
      const job = await orch.db.getJob(jobId);
      if (!job) return toolJson({ error: `Job not found: ${jobId}` }, true);
      const releases = await listGitHubReleases(env, 10);
      return toolJson({
        jobId: job.jobId,
        publishingStatus: job.publishingStatus,
        releaseUrl: job.releaseUrl,
        galleryUrl: env.GALLERY_URL,
        availableReleases: releases.slice(0, 5)
      });
    }

    case "get_render_logs": {
      const jobId = typeof rawArgs.jobId === "string" ? rawArgs.jobId : undefined;
      const limit = typeof rawArgs.limit === "number" ? rawArgs.limit : 50;
      const logs = await orch.db.getLogs(jobId, limit);
      return toolJson({ total: logs.length, logs });
    }

    default:
      return toolJson({ error: `Unknown MCP tool: ${name}` }, true);
  }
}

export async function handleMcpJsonRpc(body: unknown, env: Env, auth: AuthContext): Promise<Record<string, unknown>> {
  const rpc = body as { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
  const id = rpc?.id ?? null;

  if (!rpc || rpc.jsonrpc !== "2.0" || !rpc.method) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." }
    };
  }

  try {
    switch (rpc.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: PROJECT_NAME, version: "1.0.0" }
          }
        };

      case "notifications/initialized":
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };

      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };

      case "tools/call": {
        const toolName = String(rpc.params?.name || "");
        const args = (rpc.params?.arguments as Record<string, unknown>) || {};
        const result = await executeMcpTool(toolName, args, env, auth);
        return { jsonrpc: "2.0", id, result };
      }

      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${rpc.method}` }
        };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Internal MCP tool error";
    const isValidation = err && typeof err === "object" && "issues" in err;
    if (err instanceof RenderKitError || isValidation) {
      return {
        jsonrpc: "2.0",
        id,
        result: toolJson(
          err instanceof RenderKitError ? err.toJSON() : { code: "VALIDATION_ERROR", message },
          true
        )
      };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message }
    };
  }
}
