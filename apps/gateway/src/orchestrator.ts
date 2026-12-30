import {
  buildTimelineChunks,
  computeContentHash,
  createProductionManifest,
  RenderKitError,
  verifyTimelineIntegrity,
  type CreateVideoProjectInput,
  type JobRecord,
  type ProductionManifest,
  type SubmitVideoJobInput,
  type VideoProject
} from "@renderkitfram/core";
import { InstaboxClient, InstaboxSandboxPool } from "@renderkitfram/instabox";
import { GatewayDb } from "./db.ts";
import type { AuthContext, Env } from "./types.ts";

function makeId(prefix: string): string {
  const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  return `${prefix}_${rand}`;
}

export class JobOrchestrator {
  readonly db: GatewayDb;
  readonly instabox: InstaboxClient | null;
  readonly pool: InstaboxSandboxPool | null;

  constructor(private readonly env: Env) {
    this.db = new GatewayDb(env.DB);
    if (env.INSTABOX_API_KEY) {
      this.instabox = new InstaboxClient({
        apiKey: env.INSTABOX_API_KEY,
        apiUrl: env.INSTABOX_API_URL || "https://api.instabox.sh"
      });
      this.pool = new InstaboxSandboxPool(this.instabox, Number(env.DEFAULT_POOL_SIZE || 5));
    } else {
      this.instabox = null;
      this.pool = null;
    }
  }

  async createProject(input: CreateVideoProjectInput, auth: AuthContext): Promise<VideoProject> {
    const projectId = makeId("proj");
    const manifest = createProductionManifest(input, projectId);
    const integrity = verifyTimelineIntegrity(manifest.totalFrames, manifest.scenes);
    if (!integrity.valid) {
      throw new RenderKitError("VALIDATION_ERROR", `Invalid generated timeline: ${integrity.errors.join("; ")}`, {
        httpStatus: 400
      });
    }
    manifest.contentHash = await computeContentHash(manifest);
    const now = new Date().toISOString();
    const project: VideoProject = {
      projectId,
      tenantId: auth.tenantId,
      title: input.title,
      brief: input.brief,
      style: manifest.style,
      durationSeconds: manifest.durationSeconds,
      profiles: manifest.profiles.map((p) => p.aspectRatio),
      manifest,
      createdAt: now,
      updatedAt: now
    };
    await this.db.saveProject(project);
    await this.db.appendLog(null, "PROJECT_CREATED", auth.agentId, `Created project ${projectId}: ${project.title}`, {
      durationSeconds: project.durationSeconds,
      totalFrames: manifest.totalFrames,
      profiles: project.profiles
    });
    return project;
  }

  async submitJob(input: SubmitVideoJobInput, auth: AuthContext): Promise<JobRecord> {
    if (input.idempotencyKey) {
      const existing = await this.db.getJobByIdempotencyKey(input.idempotencyKey);
      if (existing) return existing;
    }

    let manifest: ProductionManifest;
    let projectId = input.projectId;

    if (projectId) {
      const project = await this.db.getProject(projectId);
      if (!project) {
        throw new RenderKitError("NOT_FOUND", `Project not found: ${projectId}`, { httpStatus: 404 });
      }
      manifest = project.manifest;
    } else {
      const project = await this.createProject(input, auth);
      projectId = project.projectId;
      manifest = project.manifest;
    }

    const chunks = buildTimelineChunks(manifest.totalFrames, manifest.chunkDurationSeconds);
    const jobId = makeId("job");
    const now = new Date().toISOString();
    const job: JobRecord = {
      jobId,
      projectId,
      tenantId: auth.tenantId,
      agentId: auth.agentId,
      title: manifest.title,
      status: input.autoExecute ? "QUEUED" : "PLANNING",
      priority: input.priority,
      progress: {
        stage: input.autoExecute ? "queued_for_instabox" : "manifest_ready",
        percent: input.autoExecute ? 5 : 10,
        completedChunks: 0,
        totalChunks: chunks.length * manifest.profiles.length,
        completedFormats: [],
        message: input.autoExecute
          ? "Job persisted in D1 and enqueued for Instabox sandbox execution."
          : "Production manifest created. Call render_video to dispatch execution."
      },
      manifest,
      assignedWorkers: [],
      artifacts: [],
      retryCount: 0,
      maxRetries: 3,
      publishingStatus: "pending",
      galleryUrl: this.env.GALLERY_URL,
      idempotencyKey: input.idempotencyKey,
      createdAt: now,
      updatedAt: now
    };

    await this.db.createJob(job);
    await this.db.appendLog(jobId, "JOB_CREATED", auth.agentId, `Submitted 60 FPS job ${jobId} (${manifest.durationSeconds}s, ${manifest.totalFrames} frames)`, {
      profiles: manifest.profiles.map((p) => p.aspectRatio),
      sfxCues: manifest.audio.sfx.length
    });

    if (input.autoExecute) {
      await this.env.JOB_QUEUE.send({
        jobId,
        action: "execute",
        requestedAt: now
      });
    }

    return job;
  }

  /**
   * Executed asynchronously by the Cloudflare Queue consumer.
   * NEVER renders video inside the Worker — dispatches strictly to Instabox sandboxes.
   */
  async dispatchToInstabox(jobId: string): Promise<void> {
    const job = await this.db.getJob(jobId);
    if (!job || job.status === "CANCELLED" || job.status === "COMPLETED") {
      return;
    }

    job.startedAt = job.startedAt || new Date().toISOString();
    job.status = "RUNNING";
    job.progress = {
      ...job.progress,
      stage: "allocating_sandbox",
      percent: 12,
      message: "Discovering or provisioning an Instabox execution sandbox."
    };
    await this.db.updateJob(job);

    if (!this.instabox || !this.pool) {
      job.status = "FAILED";
      job.errorDetails = {
        code: "INSTABOX_UNAVAILABLE",
        message: "INSTABOX_API_KEY secret is not configured on the Cloudflare Worker.",
        retryable: false,
        stage: "allocating_sandbox"
      };
      await this.db.updateJob(job);
      await this.db.appendLog(jobId, "JOB_FAILED", "queue-consumer", job.errorDetails.message);
      return;
    }

    try {
      const machine = await this.pool.ensureAvailableSandbox("visual");
      job.assignedWorkers = [machine.name || machine.id];
      job.progress = {
        ...job.progress,
        stage: "uploading_manifest",
        percent: 25,
        message: `Uploading production manifest to Instabox sandbox ${machine.name || machine.id}.`
      };
      await this.db.updateJob(job);

      const jobDir = `/data/home/renderkitfram/jobs/${jobId}`;
      await this.instabox.uploadFile(
        machine.id,
        `${jobDir}/manifest.json`,
        JSON.stringify(job.manifest, null, 2)
      );

      // Launch production CLI detached inside Instabox (supports >10m long-form renders!)
      const execCmd = [
        `mkdir -p ${jobDir}/out`,
        `if [ -d /data/home/renderkitfram/repo ]; then`,
        `  cd /data/home/renderkitfram/repo`,
        `  PYTHONPATH=engines python3 -m renderkitfram_engine.cli render --manifest ${jobDir}/manifest.json --out ${jobDir}/out > ${jobDir}/render.log 2>&1 &`,
        `  echo "PID=$!"`,
        `else`,
        `  echo "NEEDS_BOOTSTRAP" && exit 12`,
        `fi`
      ].join("\n");

      const res = await this.instabox.exec(machine.id, { cmd: execCmd, timeoutSeconds: 60 });
      if (res.exitCode !== 0) {
        throw new RenderKitError(
          "INSTABOX_API_ERROR",
          `Sandbox worker execution failed (exit ${res.exitCode}): ${(res.stderr || res.stdout).slice(0, 400)}`,
          { retryable: res.exitCode !== 12 }
        );
      }

      job.progress = {
        ...job.progress,
        stage: "rendering_in_instabox",
        percent: 35,
        message: `Rendering 60 FPS video in Instabox sandbox ${machine.name || machine.id}.`
      };
      await this.db.updateJob(job);
      await this.db.appendLog(jobId, "DISPATCHED", "queue-consumer", `Dispatched to Instabox sandbox ${machine.id}`, {
        stdout: res.stdout.slice(0, 300)
      });
    } catch (err) {
      const rkfErr = err instanceof RenderKitError
        ? err
        : new RenderKitError("INSTABOX_API_ERROR", err instanceof Error ? err.message : "Dispatch failed", {
            retryable: true
          });
      job.status = "FAILED";
      job.errorDetails = {
        code: rkfErr.code,
        message: rkfErr.message,
        retryable: rkfErr.retryable,
        stage: job.progress.stage
      };
      job.progress = {
        ...job.progress,
        stage: "failed",
        message: rkfErr.message
      };
      await this.db.updateJob(job);
      await this.db.appendLog(jobId, "JOB_FAILED", "queue-consumer", rkfErr.message, { code: rkfErr.code });
    }
  }

  async cancelJob(jobId: string, auth: AuthContext): Promise<JobRecord> {
    const job = await this.db.getJob(jobId);
    if (!job) throw new RenderKitError("NOT_FOUND", `Job not found: ${jobId}`, { httpStatus: 404 });
    if (job.status === "COMPLETED" || job.status === "CANCELLED") {
      return job;
    }
    job.status = "CANCELLED";
    job.progress = {
      ...job.progress,
      stage: "cancelled",
      message: `Cancelled by ${auth.agentId}.`
    };
    job.completedAt = new Date().toISOString();
    await this.db.updateJob(job);
    await this.db.appendLog(jobId, "JOB_CANCELLED", auth.agentId, `Job ${jobId} cancelled.`);
    return job;
  }

  async retryJob(jobId: string, auth: AuthContext): Promise<JobRecord> {
    const job = await this.db.getJob(jobId);
    if (!job) throw new RenderKitError("NOT_FOUND", `Job not found: ${jobId}`, { httpStatus: 404 });
    if (job.retryCount >= job.maxRetries) {
      throw new RenderKitError("CONFLICT", `Job ${jobId} reached max retries (${job.maxRetries}).`, { httpStatus: 409 });
    }
    job.retryCount += 1;
    job.status = "QUEUED";
    job.errorDetails = undefined;
    job.progress = {
      ...job.progress,
      stage: "queued_retry",
      message: `Retry #${job.retryCount} enqueued by ${auth.agentId}.`
    };
    await this.db.updateJob(job);
    await this.db.appendLog(jobId, "JOB_RETRY", auth.agentId, `Retry #${job.retryCount} queued.`);
    await this.env.JOB_QUEUE.send({ jobId, action: "retry", requestedAt: new Date().toISOString() });
    return job;
  }
}
