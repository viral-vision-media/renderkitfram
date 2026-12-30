import type { ArtifactRecord, JobRecord, QcReport, WorkerInfo } from "@renderkitfram/core";
import { RenderKitError } from "@renderkitfram/core";
import { InstaboxClient, type InstaboxLimits, type InstaboxMachine } from "@renderkitfram/instabox";
import { InstaboxSandboxPool, WORKER_HOME } from "@renderkitfram/instabox";
import { newKey, sha256Hex, workerKeyHash } from "./auth.ts";
import { ControlPlaneDb, iso, jobFromRow, parse } from "./db.ts";
import type { DbJobRow } from "./types.ts";
import { BOOTSTRAP_SCRIPT } from "./bootstrap-script.ts";
import { GitHubClient, releaseTagForJob, type ReleaseInfo } from "./github.ts";
import type { Env, QueueMessage } from "./types.ts";

export interface InstaboxStatus {
  configured: boolean; blocked: boolean; cardRequired: boolean | null; message: string; actionUrl?: string; docsUrl?: string;
  machineCount?: number; runningCount?: number; limits?: InstaboxLimits | null; checkedAt?: string;
}

const BLOCK_KEY = "instabox.blocked";
const BLOCK_TTL_MS = 10 * 60_000;

export function executorMode(env: Env, setting: string | null): "auto" | "instabox" | "external" {
  const v = (setting || env.EXECUTOR_MODE || "auto").toLowerCase();
  return v === "instabox" || v === "external" ? v : "auto";
}

export function gatewayBaseUrl(env: Env): string {
  return (env.BASE_URL || "https://renderkitfram-gateway.renderkitfram.workers.dev").replace(/\/+$/, "");
}

/** Deterministic per-machine worker key (HMAC of a gateway secret) so a daemon can be (re)started without storing keys. */
async function deriveInstaboxWorkerKey(env: Env, machineId: string): Promise<string> {
  const id = machineId.replace(/[^a-z0-9]/gi, "").slice(0, 14);
  if (!env.WORKER_CALLBACK_SECRET) return newKey("worker", id);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.WORKER_CALLBACK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`rkf-worker:${machineId}`)));
  const hex = Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `rkf_worker_${id}_${hex.slice(0, 40)}`;
}

/**
 * Scheduler: queue consumer → executor selection (Instabox pool or self-hosted workers) → reconciler
 * (stale heartbeats, queue deadlines, cancellations). All state lives in D1 so every isolate sees the same truth.
 */
export class Scheduler {
  constructor(readonly env: Env, readonly db: ControlPlaneDb, readonly github: GitHubClient, private readonly log: (msg: string) => void = () => undefined) {}

  async queueTimeoutSeconds(): Promise<number> { return Number((await this.db.getSetting("queue.timeoutSeconds")) || this.env.QUEUE_TIMEOUT_SECONDS || 1800); }
  async staleSeconds(): Promise<number> { return Number((await this.db.getSetting("job.staleHeartbeatSeconds")) || this.env.STALE_HEARTBEAT_SECONDS || 120); }

  /** Queue a job. `queueSeconds` overrides the base queue timeout (batch jobs get a deadline that grows with their position). */
  async enqueue(job: JobRecord, queueSeconds?: number): Promise<void> {
    const timeout = queueSeconds ?? (await this.queueTimeoutSeconds());
    await this.db.db.prepare("UPDATE jobs SET queue_deadline_at = ? WHERE job_id = ?").bind(new Date(Date.now() + timeout * 1000).toISOString(), job.jobId).run();
    await this.env.JOB_QUEUE.send({ type: "job.submitted", jobId: job.jobId, tenantId: job.tenantId, attempt: 0 } satisfies QueueMessage);
  }

  /** Queue many already-persisted jobs with one upstream call per 100 messages. */
  async enqueueBatch(messages: QueueMessage[]): Promise<number> {
    let sent = 0;
    for (let i = 0; i < messages.length; i += 100) {
      await this.env.JOB_QUEUE.sendBatch(messages.slice(i, i + 100).map((body) => ({ body })));
      sent += Math.min(100, messages.length - i);
    }
    return sent;
  }

  // ---- Instabox status (cached) ------------------------------------------------------
  async instaboxStatus(): Promise<InstaboxStatus> {
    if (!this.env.INSTABOX_API_KEY) return { configured: false, blocked: false, cardRequired: null, message: "INSTABOX_API_KEY is not configured on the gateway." };
    const cached = await this.db.getSetting(BLOCK_KEY).then((s) => (s ? (JSON.parse(s) as InstaboxStatus & { at: number }) : null)).catch(() => null);
    if (cached && Date.now() - cached.at < BLOCK_TTL_MS) return cached;
    const client = new InstaboxClient({ apiKey: this.env.INSTABOX_API_KEY, apiUrl: this.env.INSTABOX_API_URL });
    const health = await client.healthCheck();
    const blocked = Boolean(health.cardRequired && health.machineCount === 0);
    const status: InstaboxStatus = {
      configured: true, blocked, cardRequired: health.cardRequired ?? null, message: health.message, limits: health.limits || undefined,
      machineCount: health.machineCount, runningCount: health.runningCount, checkedAt: health.checkedAt,
      ...(blocked ? { actionUrl: "https://dashboard.instabox.sh/card", docsUrl: "https://instabox.sh/docs/errors#card-required" } : {})
    };
    if (blocked) await this.db.setSetting(BLOCK_KEY, JSON.stringify({ ...status, at: Date.now() }));
    else if (cached) await this.db.setSetting(BLOCK_KEY, JSON.stringify({ ...status, at: Date.now() }));
    return status;
  }

  async markInstaboxBlocked(err: RenderKitError): Promise<void> {
    const status: InstaboxStatus = {
      configured: true, blocked: err.code === "INSTABOX_CARD_REQUIRED", cardRequired: err.code === "INSTABOX_CARD_REQUIRED" ? true : null, message: err.message, at: Date.now(),
      actionUrl: (err.details?.actionUrl as string) || undefined, docsUrl: (err.details?.docsUrl as string) || undefined
    } as InstaboxStatus & { at: number };
    await this.db.setSetting(BLOCK_KEY, JSON.stringify(status));
  }

  // ---- queue consumer ---------------------------------------------------------------
  async onQueueMessage(msg: QueueMessage): Promise<void> {
    if (msg.type === "reconcile" || !msg.jobId) { await this.reconcile(); return; }
    const job = await this.db.getJob(msg.jobId, msg.tenantId || undefined);
    if (!job) { this.log(`queue: unknown job ${msg.jobId}`); return; }
    if (job.status !== "QUEUED") return; // already claimed, cancelled, or finished — idempotent
    if (job.cancelRequested) {
      await this.db.setError(job.jobId, "CANCELLED", { code: "CANCELLED", message: "Cancelled before execution", retryable: false });
      await this.db.pushStage(job.jobId, "CANCELLED", "gateway");
      return;
    }
    const mode = executorMode(this.env, await this.db.getSetting("executor.mode"));
    const extAvailable = (await this.db.listWorkers(job.tenantId)).some((w) => w.kind === "external" && w.capabilities.includes("chromium") && Date.now() - Date.parse(w.lastHeartbeatAt) < 300_000);
    const instaboxWanted = mode !== "external" && Boolean(this.env.INSTABOX_API_KEY);
    if (instaboxWanted) {
      try {
        const worker = await this.ensureInstaboxWorker(job);
        this.log(`queue: job ${job.jobId} → instabox worker ${worker?.workerId}`);
        return;
      } catch (err) {
        const e = err instanceof RenderKitError ? err : new RenderKitError("INSTABOX_UNAVAILABLE", err instanceof Error ? err.message : String(err), { retryable: true });
        await this.markInstaboxBlocked(e);
        await this.db.audit(job.jobId, "executor.instabox_unavailable", "gateway", e.message, { code: e.code });
        if (!extAvailable) {
          // No executor can take this job now: shorten the deadline so the agent gets a precise error quickly.
          const seconds = e.code === "INSTABOX_CARD_REQUIRED" ? 90 : 180;
          await this.db.db.prepare("UPDATE jobs SET queue_deadline_at = ? WHERE job_id = ?").bind(new Date(Date.now() + seconds * 1000).toISOString(), job.jobId).run();
          await this.db.appendEvent(job.jobId, job.tenantId, null, "executor.waiting", "gateway", `No executor available yet (${e.code}); waiting ${seconds}s for a self-hosted worker before failing.`);
          return;
        }
      }
    }
    if (mode === "instabox" && !instaboxWanted) {
      await this.failNoExecutor(job, "NO_EXECUTOR", "Instabox executor is selected but INSTABOX_API_KEY is not configured on the gateway.");
      return;
    }
    if (extAvailable) {
      await this.db.appendEvent(job.jobId, job.tenantId, null, "executor.waiting", "gateway", "Waiting for a self-hosted production worker to claim the job.");
      return;
    }
    if (!instaboxWanted && mode !== "instabox") {
      await this.failNoExecutor(job, "NO_EXECUTOR", "No production worker is available: Instabox is not configured and no self-hosted worker is registered. Register one with register_worker or add INSTABOX_API_KEY.");
    }
  }

  private async failNoExecutor(job: JobRecord, code: "NO_EXECUTOR" | "NO_CAPABLE_WORKER", message: string): Promise<void> {
    const instabox = await this.instaboxStatus().catch(() => null);
    await this.db.setError(job.jobId, "FAILED", {
      code, message, retryable: true,
      ...(instabox?.blocked ? { docsUrl: instabox.docsUrl } : {}),
      details: { executorMode: executorMode(this.env, await this.db.getSetting("executor.mode")), instabox, selfHosted: "register_worker → run `python -m renderkitfram_engine.cli worker --gateway <url> --key <worker key>`" }
    } as JobRecord["errorDetails"]);
    await this.db.pushStage(job.jobId, "FAILED", "gateway");
    await this.db.appendEvent(job.jobId, job.tenantId, null, "job.failed", "gateway", message);
    await this.db.audit(job.jobId, "job.failed", "gateway", `${code}: ${message}`);
  }

  // ---- Instabox executor provisioning ---------------------------------------------
  async ensureInstaboxWorker(job: JobRecord): Promise<WorkerInfo | null> {
    const client = new InstaboxClient({ apiKey: this.env.INSTABOX_API_KEY!, apiUrl: this.env.INSTABOX_API_URL });
    const pool = new InstaboxSandboxPool(client, Number(this.env.DEFAULT_POOL_SIZE || 5), { repoUrl: this.github.repoUrl() });
    const bootstrapTag = `v2`; // engine major version tag for snapshot reuse
    const machine: InstaboxMachine = await pool.ensureAvailableSandbox(undefined, bootstrapTag);
    if (machine.state !== "running") throw new RenderKitError("INSTABOX_UNAVAILABLE", `Sandbox ${machine.name} is ${machine.state}, not running`, { retryable: true });
    const workerId = `instabox-${(machine.name || machine.id).replace(/[^a-z0-9-]/gi, "").slice(0, 32)}`;
    const workerKey = await deriveInstaboxWorkerKey(this.env, machine.id);
    let worker = await this.db.getWorker(workerId);
    const isNew = !worker || !worker.keyHash;
    if (isNew) {
      await this.db.upsertWorker({
        workerId, tenantId: job.tenantId, kind: "instabox", name: machine.name || workerId, role: (machine.metadata?.role as WorkerInfo["role"]) || "general", state: "starting",
        capabilities: ["chromium", "ffmpeg", "audio", "narration", "qc"], maxConcurrency: 1, activeJobs: 0, sandboxId: machine.id, machineName: machine.name,
        vcpus: machine.spec?.vcpus ?? 4, memMiB: machine.spec?.memMiB ?? 8192, diskGiB: machine.spec?.persistentDiskGiB ?? 20, keyHash: await workerKeyHash(workerKey), keyPrefix: workerKey.slice(0, 14) + "…",
        engine: { template: machine.template?.id, machineState: machine.state }, lastHeartbeatAt: iso(), provider: "instabox"
      });
      worker = await this.db.getWorker(workerId);
    } else if (worker && worker.tenantId !== job.tenantId) {
      await this.db.db.prepare("UPDATE workers SET tenant_id = ? WHERE worker_id = ?").bind(job.tenantId, workerId).run();
    }
    // Keep the sandbox awake while a job is pending (renewed by heartbeats; best effort).
    await client.putActivityLease(machine.id, job.jobId, 900).catch(() => undefined);
    if (!(await pool.isBootstrapped(machine))) {
      await this.db.appendEvent(job.jobId, job.tenantId, null, "sandbox.bootstrap", "gateway", `Bootstrapping Instabox sandbox ${machine.name} (FFmpeg, Chromium, audio engines)…`);
      const script = await this.loadBootstrapScript();
      await pool.bootstrap(machine, { gatewayUrl: gatewayBaseUrl(this.env), workerKey, engineVersion: "3.0.0", repoUrl: this.github.repoUrl(), installKokoro: true }, script);
      const result = await pool.waitBootstrap(machine, 9 * 60_000);
      if (!result.ok) throw new RenderKitError("SANDBOX_TIMEOUT", `Sandbox ${machine.name} bootstrap did not complete: ${result.log.slice(-300)}`, { retryable: true });
      await pool.snapshotIfMissing(machine, bootstrapTag).catch(() => null);
    }
    await pool.ensureDaemon(machine, { gatewayUrl: gatewayBaseUrl(this.env), workerKey, engineVersion: "3.0.0", workerId, jobsDir: `${WORKER_HOME}/jobs`, cacheDir: `${WORKER_HOME}/cache` });
    await this.db.updateWorkerState(workerId, "idle", 0);
    return (await this.db.getWorker(workerId)) ?? null;
  }

  /** Bootstrap script text, embedded from scripts/setup-instabox-worker.sh by scripts/sync-bootstrap-script.mjs. */
  private async loadBootstrapScript(): Promise<string> {
    return BOOTSTRAP_SCRIPT;
  }

  /** Exactly one GitHub release per job: D1-remembered id → tag lookup (incl. drafts) → create. */
  async ensureJobRelease(job: JobRecord, draft: boolean): Promise<ReleaseInfo> {
    const tag = releaseTagForJob(job.jobId);
    const body = releaseBody(job, job.qcReports);
    const remembered = await this.db.getReleaseId(tag);
    if (remembered) {
      const existing = await this.github.getReleaseById(remembered).catch(() => null);
      if (existing) return existing;
    }
    const found = await this.github.findReleaseIncludingDrafts(tag).catch(() => null);
    if (found) {
      await this.db.rememberReleaseId(tag, found.id);
      return found;
    }
    const created = await this.github.ensureRelease(tag, `renderkitfram video ${job.jobId}`, body, draft);
    await this.db.rememberReleaseId(tag, created.id);
    return created;
  }
  /** Delete race-created duplicate releases with the same tag (keep the one that carries the assets). */
  async dedupeReleases(tag: string, keep: ReleaseInfo): Promise<void> {
    const all = await this.github.findAllByTag(tag).catch(() => []);
    for (const r of all) {
      if (r.id === keep.id || r.assets.length > 0) continue;
      await this.github.deleteReleaseById(r.id).catch(() => undefined);
    }
  }

  // ---- finalization (idempotent; used by worker `done`, publish_video and the reconciler) ----
  async finalizeCompleted(job: JobRecord, uploaded: Array<{ kind: string; profileId?: string; filename: string; url?: string; qc?: Record<string, unknown>; sizeBytes?: number; sha256?: string; localPath?: string }> = [], qcReportsIn: Record<string, QcReport> = {}): Promise<{ releaseUrl?: string; galleryUrl?: string; artifacts: number }> {
    const qcReports: Record<string, QcReport> = { ...(job.qcReports || {}), ...qcReportsIn };
    for (const a of uploaded) {
      if (a.qc) qcReports[a.profileId || "master"] = a.qc as unknown as QcReport;
    }
    const artifacts = await this.db.listArtifacts(job.jobId);
    await this.db.updateJob(job.jobId, { qcReports, checkpoint: undefined });
    const tag = releaseTagForJob(job.jobId);
    let releaseUrl: string | undefined; let galleryUrl: string | undefined;
    if (job.manifest.output?.publishToGithubRelease === false) {
      // no release storage requested: record the worker-local masters and finish without publishing
      const now = iso();
      const local: ArtifactRecord[] = uploaded.map((a, i) => ({ id: `${job.jobId}:${a.profileId || "master"}:${a.kind}`, jobId: job.jobId, kind: a.kind as ArtifactRecord["kind"], profileId: a.profileId, filename: a.filename, mimeType: a.kind === "video" ? "video/mp4" : "application/octet-stream", sizeBytes: a.sizeBytes || 0, sha256: a.sha256 || "", storageBackend: "local", createdAt: now, ...(a.localPath ? { url: undefined, localPath: a.localPath } : {}) }));
      const kept = artifacts.filter((a) => a.storageBackend !== "local");
      await this.db.replaceArtifacts(job.jobId, [...kept, ...local], job.tenantId);
      await this.db.updateJob(job.jobId, { publishingStatus: "skipped" });
      await this.db.appendEvent(job.jobId, job.tenantId, null, "publish.skipped", "publish", "publishToGithubRelease=false — masters stay on the worker; nothing was uploaded.");
      await this.db.setJobStatus(job.jobId, "COMPLETED", { completedAt: now, clearLease: true });
      await this.db.pushStage(job.jobId, "COMPLETED", "gateway");
      await this.db.audit(job.jobId, "job.completed", "gateway", `COMPLETED (release publishing skipped) with ${local.length} local artifact(s)`);
      return { artifacts: local.length };
    }
    try {
      // Publish the draft first: asset download URLs only carry the real tag once the release is public.
      const release = await this.ensureJobRelease(job, false);
      await this.github.finalizeRelease(release.id, releaseBody(job, qcReports));
      await this.dedupeReleases(tag, release);
      const published = (await this.github.findReleaseIncludingDrafts(tag)) || release;
      for (const record of artifacts) {
        const asset = published.assets.find((x) => x.name === `${assetProfile(record.profileId)}__${record.filename}`) || published.assets.find((x) => x.name.endsWith(record.filename));
        if (asset) await this.db.updateArtifactUrl(record.id, asset.downloadUrl, "github_release");
      }
      const final = await this.db.listArtifacts(job.jobId);
      await this.db.upsertRelease(tag, job.jobId, job.tenantId, published.name, published.htmlUrl, published.assets.length, published.assets.reduce((n, a) => n + a.size, 0), false);
      releaseUrl = published.htmlUrl;
      if (job.manifest.output?.publishToGallery) galleryUrl = await this.publishToGallery(job, final, qcReports, published.htmlUrl);
      await this.db.updateJob(job.jobId, { publishingStatus: "published", releaseUrl, releaseTag: tag, ...(galleryUrl ? { galleryUrl, galleryPublished: true } : {}) });
    } catch (err) {
      await this.db.updateJob(job.jobId, { publishingStatus: "failed" });
      await this.db.audit(job.jobId, "publish.failed", "gateway", err instanceof Error ? err.message : String(err));
      await this.db.appendEvent(job.jobId, job.tenantId, null, "publish.failed", "publish", `Artifacts uploaded but release/gallery publishing failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    await this.db.setJobStatus(job.jobId, "COMPLETED", { completedAt: iso(), clearLease: true });
    await this.db.pushStage(job.jobId, "COMPLETED", "gateway");
    await this.db.audit(job.jobId, "job.completed", "gateway", `COMPLETED with ${artifacts.length} artifact(s)`);
    return { releaseUrl, galleryUrl, artifacts: artifacts.length };
  }

  /** Append the job to apps/gallery/videos.json through the Contents API; CI deploys GitHub Pages. */
  async publishToGallery(job: JobRecord, artifacts: ArtifactRecord[], qcReports: Record<string, QcReport>, releaseUrl?: string): Promise<string | undefined> {
    const path = "apps/gallery/videos.json";
    const current = await this.github.getFile(path).catch(() => null);
    const doc = current ? parse<{ videos: Array<Record<string, unknown>> }>(current.content, { videos: [] }) : { videos: [] };
    const others = (Array.isArray(doc.videos) ? doc.videos : []).filter((v) => v.jobId !== job.jobId);
    const thumbnails = artifacts.filter((a) => a.kind === "thumbnail");
    const videoRows = artifacts.filter((a) => a.kind === "video").map((v) => {
      const profile = job.manifest.profiles.find((p) => p.id === v.profileId);
      return { profileId: v.profileId, aspect: profile?.aspectRatio || v.profileId, width: profile?.width, height: profile?.height, url: v.url, sizeBytes: v.sizeBytes, sha256: v.sha256, qcScore: qcReports[v.profileId || "master"]?.score };
    });
    others.unshift({
      jobId: job.jobId, title: job.manifest.title, brief: job.manifest.brief, topic: job.manifest.topic, genre: job.manifest.genre, visualSystem: job.manifest.style?.visualSystem,
      durationSeconds: job.manifest.durationSeconds, fps: job.manifest.fps, executor: job.executor, createdAt: iso(), profiles: videoRows,
      thumbnail: thumbnails[0]?.url, releaseUrl, galleryPublishedAt: iso()
    });
    await this.github.putFile(path, JSON.stringify({ project: "renderkitfram", updatedAt: iso(), videos: others.slice(0, 200) }, null, 2), `gallery: publish video ${job.jobId}`); // .github/workflows/pages.yml deploys the site
    return this.env.GALLERY_URL || "https://viral-vision-media.github.io/renderkitfram/";
  }

  /** Jobs stuck in the gateway-side PUBLISHING step for longer than the grace window are finalized again. */
  async recoverPublishing(): Promise<number> {
    const { results } = await this.db.db.prepare("SELECT * FROM jobs WHERE status = 'PUBLISHING' AND updated_at < ? LIMIT 20").bind(new Date(Date.now() - 120_000).toISOString()).all<DbJobRow>();
    let n = 0;
    for (const row of results || []) {
      const job = jobFromRow(row);
      if ((await this.db.listArtifacts(job.jobId)).some((a) => a.kind === "video")) await this.finalizeCompleted(job, [], job.qcReports);
      else {
        await this.db.setError(job.jobId, "FAILED", { code: "PUBLISHING_ERROR", message: "Job reached publishing without any video artifact (worker upload failed).", retryable: true });
        await this.db.pushStage(job.jobId, "FAILED", "gateway");
      }
      n++;
    }
    return n;
  }

  // ---- cancellation -------------------------------------------------------------------
  async requestCancel(job: JobRecord, by: string): Promise<JobRecord> {
    const active = ["CREATED", "VALIDATING", "PLANNING", "QUEUED", "RUNNING", "ASSEMBLING", "QC", "PUBLISHING", "INTERRUPTED"].includes(job.status);
    if (!active) throw new RenderKitError("CONFLICT", `Job ${job.jobId} is already ${job.status} and cannot be cancelled.`, { httpStatus: 409 });
    await this.db.updateJob(job.jobId, { cancelRequested: true });
    if (["CREATED", "VALIDATING", "PLANNING", "QUEUED", "INTERRUPTED"].includes(job.status)) {
      await this.db.setError(job.jobId, "CANCELLED", { code: "CANCELLED", message: `Cancelled by ${by}`, retryable: false });
      await this.db.pushStage(job.jobId, "CANCELLED", by);
    } else if (job.executor === "instabox" && job.assignedWorkerId) {
      // Hard stop inside the sandbox: the engine also honours the cancel flag on its next event.
      const worker = await this.db.getWorker(job.assignedWorkerId, true);
      if (worker?.sandboxId && this.env.INSTABOX_API_KEY) {
        const client = new InstaboxClient({ apiKey: this.env.INSTABOX_API_KEY, apiUrl: this.env.INSTABOX_API_URL });
        await client.exec(worker.sandboxId, { cmd: `pkill -f 'renderkitfram_engine' || true`, timeoutSeconds: 20 }).catch(() => undefined);
      }
    }
    await this.db.appendEvent(job.jobId, job.tenantId, null, "job.cancel_requested", by, `Cancellation requested by ${by}`);
    await this.db.audit(job.jobId, "job.cancel_requested", by, "cancel requested");
    return (await this.db.getJob(job.jobId, job.tenantId))!;
  }

  // ---- reconciler --------------------------------------------------------------------
  async reconcile(): Promise<{ interrupted: number; requeued: number; failed: number; cancelled: number; workersOffline: number }> {
    const stats = { interrupted: 0, requeued: 0, failed: 0, cancelled: 0, workersOffline: 0 };
    const staleBefore = new Date(Date.now() - (await this.staleSeconds()) * 1000).toISOString();
    for (const job of await this.db.staleRunningJobs(staleBefore)) {
      if (job.status === "PUBLISHING") continue; // gateway-driven stage
      if (job.cancelRequested) {
        await this.db.setError(job.jobId, "CANCELLED", { code: "CANCELLED", message: "Cancelled during render", retryable: false });
        await this.db.pushStage(job.jobId, "CANCELLED", "gateway");
        stats.cancelled++;
        continue;
      }
      await this.db.pushStage(job.jobId, "INTERRUPTED", "gateway");
      stats.interrupted++;
      const attempts = job.attempts + 1;
      if (attempts <= job.maxRetries) {
        await this.db.requeueJob(job.jobId, `Worker ${job.assignedWorkerId || "?"} stopped reporting (stale heartbeat); requeued (attempt ${attempts}/${job.maxRetries}) from checkpoint`, new Date(Date.now() + (await this.queueTimeoutSeconds()) * 1000).toISOString(), true);
        await this.db.db.prepare("UPDATE jobs SET attempts = attempts + 1 WHERE job_id = ?").bind(job.jobId).run();
        await this.env.JOB_QUEUE.send({ type: "job.requeue", jobId: job.jobId, tenantId: job.tenantId, attempt: attempts }).catch(() => undefined);
        stats.requeued++;
      } else {
        await this.db.setError(job.jobId, "FAILED", { code: "JOB_INTERRUPTED", message: `Render interrupted ${attempts} times; checkpoint retained. Call retry_job to resume from frame ${((job.checkpoint as Record<string, unknown>)?.nextFrame as number) ?? 0}.`, retryable: true });
        await this.db.pushStage(job.jobId, "FAILED", "gateway");
        stats.failed++;
      }
      await this.db.appendEvent(job.jobId, job.tenantId, null, "job.interrupted", "gateway", "Worker heartbeat expired; job interrupted");
    }
    const nowIso = iso();
    for (const job of await this.db.expiredQueuedJobs(nowIso)) {
      await this.failNoExecutor(job, "NO_EXECUTOR", `No production worker claimed job ${job.jobId} before its queue deadline.`);
      stats.failed++;
    }
    for (const job of await this.db.pendingCancellations()) {
      if (["CREATED", "VALIDATING", "PLANNING", "QUEUED", "INTERRUPTED"].includes(job.status)) {
        await this.db.setError(job.jobId, "CANCELLED", { code: "CANCELLED", message: "Cancelled before execution", retryable: false });
        await this.db.pushStage(job.jobId, "CANCELLED", "gateway");
        stats.cancelled++;
      }
    }
    const staleWorkers = await this.db.staleWorkers(new Date(Date.now() - 300_000).toISOString());
    for (const w of staleWorkers) {
      await this.db.db.prepare("UPDATE workers SET state = ? WHERE worker_id = ?").bind(w.kind === "instabox" ? "suspended" : "offline", w.workerId).run();
      stats.workersOffline++;
    }
    await this.recoverPublishing();
    return stats;
  }
}

function assetProfile(id?: string): string { return (id || "master").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, ""); }
export function releaseBody(job: JobRecord, qcReports?: Record<string, QcReport>): string {
  const lines = [
    `# ${job.manifest.title}`, "", job.manifest.brief || "", "",
    `- Job: \`${job.jobId}\``, `- Project: \`${job.projectId}\``, `- Duration: ${job.manifest.durationSeconds} s · ${job.manifest.totalFrames} frames @ ${job.manifest.fps} FPS (strict CFR)`,
    `- Audio: 48 kHz AAC stereo`, `- Profiles: ${(job.manifest.profiles || []).map((p) => `${p.width}×${p.height} (${p.aspectRatio})`).join(", ")}`,
    `- Executor: ${job.executor}`, `- Generated by the renderkitfram MCP production system — no stock footage, no screen recording.`
  ];
  for (const [pid, q] of Object.entries(qcReports || {})) lines.push(`- QC ${pid}: score ${q.score}${q.passed ? " (passed)" : ` (FAILED: ${(q.hardFailures || []).join("; ")})`}`);
  return lines.join("\n");
}
