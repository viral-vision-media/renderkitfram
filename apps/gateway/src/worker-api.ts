import type { ArtifactRecord, JobRecord, JobStatus, QcReport, WorkerInfo } from "@renderkitfram/core";
import { RenderKitError } from "@renderkitfram/core";
import { authenticateWorker } from "./auth.ts";
import { ControlPlaneDb, iso } from "./db.ts";
import { releaseTagForJob, type GitHubClient } from "./github.ts";
import { Scheduler, gatewayBaseUrl, releaseBody } from "./scheduler.ts";
import type { Env, WorkerDoneBody, WorkerEventBody, WorkerPollBody } from "./types.ts";

export const LEASE_SECONDS = 90;
const allowedKinds = new Set(["video", "thumbnail", "preview", "audio_master", "audio_stem", "subtitles", "manifest", "qc_report", "logs", "qa_sheet"]);

const STAGE_STATUS: Record<string, JobStatus> = {
  validate: "VALIDATING", audio: "RUNNING", mix: "RUNNING", render: "RUNNING", assemble: "ASSEMBLING", qc: "QC", derive: "QC", publish: "PUBLISHING"
};

function safeName(s: string): string { return s.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, ""); }
function workerRole(r?: string): WorkerInfo["role"] { return (["visual", "audio", "media", "qc", "general"] as const).includes(r as never) ? (r as WorkerInfo["role"]) : "general"; }

/** Pull-based production worker protocol. Worker keys can only claim/report/upload — nothing else. */
export class WorkerApi {
  constructor(readonly env: Env, readonly db: ControlPlaneDb, readonly github: GitHubClient, readonly scheduler: Scheduler) {}

  private async auth(request: Request, claimed?: string | null): Promise<string> {
    const header = request.headers.get("Authorization") || "";
    const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null;
    return authenticateWorker(key, claimed ?? null, this.db, this.env);
  }

  private async requireAssigned(jobId: string, workerId: string): Promise<JobRecord> {
    const job = await this.db.getJob(jobId);
    if (!job) throw new RenderKitError("NOT_FOUND", `Unknown job ${jobId}`, { httpStatus: 404 });
    if (job.assignedWorkerId && job.assignedWorkerId !== workerId) throw new RenderKitError("FORBIDDEN", `Job ${jobId} is assigned to another worker.`, { httpStatus: 403 });
    return job;
  }

  async poll(request: Request): Promise<Response> {
    const workerId = await this.auth(request);
    const body = (await request.json().catch(() => ({}))) as WorkerPollBody;
    const caps = Array.isArray(body.capabilities) ? body.capabilities.filter((c) => typeof c === "string") : [];
    const maxConc = Math.max(1, Math.min(8, Number(body.maxConcurrency) || 1));
    const existing = await this.db.getWorker(workerId, true);
    if (!existing) {
      // Shared-secret self-hosted workers self-register on first poll; key-authenticated workers must be registered first.
      const secret = this.env.WORKER_CALLBACK_SECRET;
      const header = request.headers.get("Authorization") || "";
      const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
      if (!secret || key !== secret) throw new RenderKitError("AUTH_REQUIRED", `Worker "${workerId}" is not registered.`, { httpStatus: 401 });
      await this.db.upsertWorker({ workerId, tenantId: "default", kind: "external", name: body.name || workerId, role: workerRole(body.role), state: "idle", capabilities: caps, maxConcurrency: maxConc, activeJobs: 0, vcpus: 0, memMiB: 0, diskGiB: 0, engine: body.engine || {}, lastHeartbeatAt: iso(), provider: "external" });
    } else {
      await this.db.db.prepare("UPDATE workers SET capabilities_json = ?, max_concurrency = ?, engine_json = ?, last_heartbeat_at = ?, kind = COALESCE(kind, 'external'), state = CASE WHEN state IN ('offline','unhealthy') THEN 'idle' ELSE state END WHERE worker_id = ?")
        .bind(JSON.stringify(caps.length ? caps : existing.capabilities), maxConc, JSON.stringify(body.engine || existing.engine || {}), iso(), workerId).run();
    }
    const active = await this.db.syncWorkerLoad(workerId);
    const worker = (await this.db.getWorker(workerId))!;
    const cancels = (await this.db.pendingCancellations()).filter((j) => j.assignedWorkerId === workerId).map((j) => j.jobId);
    const free = maxConc - active;
    if (free <= 0) return new Response(null, { status: 204, headers: { "X-RKF-Cancel": cancels.join(",") } });
    const leaseUntil = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString();
    for (const job of await this.db.claimableJobs(worker.capabilities, worker.tenantId, free + 2)) {
      if (await this.db.claimJob(job.jobId, workerId, leaseUntil, iso())) {
        await this.db.db.prepare("UPDATE workers SET active_jobs = active_jobs + 1, current_job_id = ?, state = 'busy' WHERE worker_id = ?").bind(job.jobId, workerId).run();
        await this.db.updateJob(job.jobId, { executor: worker.kind === "instabox" ? "instabox" : "external", assignedWorkerId: workerId });
        await this.db.db.prepare("INSERT INTO job_events (job_id, tenant_id, worker_id, event_type, stage, message, created_at) VALUES (?,?,?,?,?,?,?)")
          .bind(job.jobId, job.tenantId, workerId, "job.claimed", "queued", `Claimed by ${worker.name} (${worker.kind})`, iso()).run();
        await this.db.pushStage(job.jobId, "RUNNING", workerId);
        // keep an Instabox sandbox awake while it renders (renewed by events; released on done)
        if (worker.sandboxId && this.env.INSTABOX_API_KEY) {
          const { InstaboxClient } = await import("@renderkitfram/instabox");
          await new InstaboxClient({ apiKey: this.env.INSTABOX_API_KEY, apiUrl: this.env.INSTABOX_API_URL }).putActivityLease(worker.sandboxId, job.jobId, 900).catch(() => undefined);
        }
        // Daemon contract: 200 { job: { jobId, manifest, checkpoint, leaseSeconds } } or 204 when nothing is claimable.
        return Response.json({ job: { jobId: job.jobId, manifest: job.manifest, attempt: job.attempts, checkpoint: job.checkpoint, leaseSeconds: LEASE_SECONDS }, cancel: cancels.length > 0, heartbeatSeconds: LEASE_SECONDS / 2 });
      }
    }
    return new Response(null, { status: 204 });
  }

  async event(jobId: string, request: Request): Promise<Response> {
    const workerId = await this.auth(request);
    const job = await this.requireAssigned(jobId, workerId);
    const ev = (await request.json().catch(() => ({}))) as unknown as Record<string, unknown>;
    const type = typeof ev.eventType === "string" ? (ev.eventType as string) : typeof ev.type === "string" ? (ev.type as string) : "progress";
    const stage = (ev.stage as string | undefined) || job.progress.stage;
    const percent = typeof ev.percent === "number" ? Math.max(0, Math.min(100, ev.percent as number)) : job.progress.percent;
    const now = iso();
    const leaseUntil = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString();
    await this.db.renewLease(job.jobId, workerId, leaseUntil, now);
    await this.db.db.prepare("UPDATE workers SET last_heartbeat_at = ? WHERE worker_id = ?").bind(now, workerId).run();
    const progress = { stage: stage || job.progress.stage, percent, completedChunks: job.progress.completedChunks, totalChunks: job.progress.totalChunks, completedFormats: job.progress.completedFormats, message: String(ev.message || job.progress.message || "").slice(0, 500) };
    if (typeof ev.completedChunks === "number") progress.completedChunks = ev.completedChunks;
    if (typeof ev.totalChunks === "number") progress.totalChunks = ev.totalChunks;
    if (Array.isArray(ev.completedFormats)) progress.completedFormats = ev.completedFormats as string[];
    const patch: Partial<JobRecord> = { progress, lastHeartbeatAt: now };
    if (ev.checkpoint && typeof ev.checkpoint === "object") patch.checkpoint = ev.checkpoint as Record<string, unknown>;
    await this.db.updateJob(job.jobId, patch);
    const mapped = ((ev.stageStatus as string | undefined) || (type === "stage" && stage ? STAGE_STATUS[stage] : undefined)) as JobStatus | undefined;
    const current = job.status;
    if (mapped && mapped !== current && ["RUNNING", "ASSEMBLING", "QC"].includes(mapped) && ["RUNNING", "ASSEMBLING", "QC"].includes(current)) {
      await this.db.setJobStatus(job.jobId, mapped);
      await this.db.pushStage(job.jobId, mapped, workerId);
    }
    await this.db.appendEvent(job.jobId, job.tenantId, workerId, type, stage || null, String(ev.message || type), { percent, ...(ev.metadata ? { metadata: ev.metadata as Record<string, unknown> } : {}) });
    return Response.json({ cancel: job.cancelRequested });
  }

  /** Raw artifact upload streamed straight into the job's GitHub Release (never buffered). */
  async artifact(jobId: string, request: Request): Promise<Response> {
    const workerId = await this.auth(request, null);
    const job = await this.requireAssigned(jobId, workerId);
    const url = new URL(request.url);
    const kind = url.searchParams.get("kind") || "video";
    const profile = url.searchParams.get("profile") || undefined;
    const filename = safeName(url.searchParams.get("filename") || `${kind}.bin`);
    const mime = url.searchParams.get("mime") || "application/octet-stream";
    const size = Number(url.searchParams.get("size") || 0);
    const sha = url.searchParams.get("sha256") || undefined;
    const length = size || Number(request.headers.get("Content-Length") || 0);
    if (!request.body || !length) throw new RenderKitError("VALIDATION_ERROR", "Artifact upload requires a body and a known length (?size= or Content-Length).", { httpStatus: 411 });
    if (!allowedKinds.has(kind)) throw new RenderKitError("VALIDATION_ERROR", `Unsupported artifact kind "${kind}".`, { httpStatus: 400 });
    const tag = releaseTagForJob(job.jobId);
    const release = await this.scheduler.ensureJobRelease(job, true); // draft until the job is finalized; exactly one release per job
    const assetName = `${safeName(profile || "master")}__${filename}`;
    const asset = await this.github.uploadAsset(release, assetName, request.body, length, mime);
    const record: ArtifactRecord = {
      id: `${job.jobId}:${profile || "master"}:${kind}`, jobId: job.jobId, kind: kind as ArtifactRecord["kind"], profileId: profile, filename,
      mimeType: mime, sizeBytes: asset.size || size, sha256: sha || (asset.digest?.replace("sha256:", "") ?? ""), url: asset.downloadUrl, storageBackend: "github_release", createdAt: iso()
    };
    await this.db.replaceArtifacts(job.jobId, [...(await this.db.listArtifacts(job.jobId)).filter((a) => a.id !== record.id), record], job.tenantId);
    return Response.json({ ok: true, id: record.id, url: asset.downloadUrl, filename: asset.name, sizeBytes: asset.size, sha256: record.sha256, releaseTag: tag, storage: "github_release" });
  }

  async done(jobId: string, request: Request): Promise<Response> {
    const workerId = await this.auth(request);
    const job = await this.requireAssigned(jobId, workerId);
    const body = (await request.json().catch(() => ({}))) as unknown as Record<string, unknown>;
    const status = String(body.status || "FAILED").toUpperCase();
    await this.db.db.prepare("UPDATE workers SET active_jobs = MAX(active_jobs - 1, 0), current_job_id = NULL, state = 'idle', last_heartbeat_at = ? WHERE worker_id = ?").bind(iso(), workerId).run();
    const worker = await this.db.getWorker(workerId, true);
    if (worker?.sandboxId && this.env.INSTABOX_API_KEY) {
      const { InstaboxClient } = await import("@renderkitfram/instabox");
      await new InstaboxClient({ apiKey: this.env.INSTABOX_API_KEY, apiUrl: this.env.INSTABOX_API_URL }).deleteActivityLease(worker.sandboxId, jobId).catch(() => undefined);
    }
    const report = body.report as Record<string, unknown> | undefined;
    const checkpoint = (body.checkpoint as Record<string, unknown> | undefined) || job.checkpoint;
    if (status === "COMPLETED") {
      await this.db.setJobStatus(job.jobId, "PUBLISHING");
      await this.db.pushStage(job.jobId, "PUBLISHING", workerId);
      await this.db.appendEvent(job.jobId, job.tenantId, workerId, "job.render_done", "publish", "Render + QC complete; publishing artifacts.");
      const uploaded = ((Array.isArray(body.artifacts) ? body.artifacts : []) as NonNullable<WorkerDoneBody["artifacts"]>) ?? [];
      const finalized = await this.scheduler.finalizeCompleted(job, uploaded, (body.qcReports as Record<string, QcReport>) || {});
      return Response.json({ ok: true, status: "COMPLETED", ...finalized });
    }
    if (status === "CANCELLED") {
      await this.db.setError(job.jobId, "CANCELLED", { code: "CANCELLED", message: "Cancelled by caller during render", retryable: false });
      await this.db.pushStage(job.jobId, "CANCELLED", workerId);
      return Response.json({ ok: true, status: "CANCELLED" });
    }
    if (status === "PARTIALLY_COMPLETED" || status === "PARTIAL_CHECKPOINT") {
      const attempts = job.attempts + 1;
      await this.db.db.prepare("UPDATE jobs SET status = 'INTERRUPTED', checkpoint_json = ?, attempts = ?, updated_at = ? WHERE job_id = ?").bind(JSON.stringify(checkpoint || {}), attempts, iso(), job.jobId).run();
      await this.db.pushStage(job.jobId, "INTERRUPTED", workerId);
      await this.db.appendEvent(job.jobId, job.tenantId, workerId, "job.checkpoint", "render", "Partial render checkpointed; resume with retry_job");
      // Resume automatically from the checkpoint when attempts remain (checkpoint/resume contract).
      if (attempts <= job.maxRetries) {
        await this.db.requeueJob(job.jobId, "resumed from checkpoint", new Date(Date.now() + (await this.scheduler.queueTimeoutSeconds()) * 1000).toISOString(), true);
        await this.env.JOB_QUEUE.send({ type: "job.requeue", jobId: job.jobId, tenantId: job.tenantId, attempt: attempts }).catch(() => undefined);
      }
      return Response.json({ ok: true, status: "INTERRUPTED", resumed: attempts <= job.maxRetries });
    }
    const err = body.errorDetails as { code?: string; message?: string; retryable?: boolean } | undefined;
    const code = err?.code || "ENGINE_ERROR";
    await this.db.setError(job.jobId, "FAILED", {
      code: normalizeCode(code), message: (err?.message || "Production worker reported failure").slice(0, 600), retryable: Boolean(err?.retryable),
      stage: job.progress.stage
    });
    await this.db.pushStage(job.jobId, "FAILED", workerId);
    await this.db.appendEvent(job.jobId, job.tenantId, workerId, "job.failed", job.progress.stage || null, (err?.message || "failed").slice(0, 500));
    await this.db.audit(job.jobId, "job.failed", workerId, `FAILED: ${err?.message || code}`);
    return Response.json({ ok: true, status: "FAILED" });
  }
}

function normalizeCode(code: string): string {
  const allowed = new Set(["VALIDATION_ERROR", "AUTH_REQUIRED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "RATE_LIMITED", "INSTABOX_CARD_REQUIRED", "INSTABOX_UNAVAILABLE", "INSTABOX_API_ERROR", "SANDBOX_TIMEOUT", "NO_EXECUTOR", "NO_CAPABLE_WORKER", "QUEUE_TIMEOUT", "JOB_INTERRUPTED", "CANCELLED", "BROWSER_CRASH", "SCENE_SCRIPT_ERROR", "FFMPEG_FAILURE", "AUDIO_ERROR", "QC_FAILED", "PUBLISHING_ERROR", "STORAGE_ERROR", "UPSTREAM_TIMEOUT", "INTERNAL_ERROR"]);
  return allowed.has(code) ? code : "INTERNAL_ERROR";
}


export { gatewayBaseUrl };
