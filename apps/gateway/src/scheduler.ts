import type { ArtifactRecord, JobRecord, QcReport, WorkerInfo } from "@renderkitfram/core";
import { RenderKitError } from "@renderkitfram/core";
import { ENGINE_VERSION } from "./version.ts";
import type { InstaboxLimits, InstaboxMachine, InstaboxKeyCandidate } from "@renderkitfram/instabox";
import { InstaboxSandboxPool, WORKER_HOME, outcomeFromError } from "@renderkitfram/instabox";
import { newKey, sha256Hex, workerKeyHash } from "./auth.ts";
import { ControlPlaneDb, iso, jobFromRow, parse } from "./db.ts";
import { InstaboxKeyStore, summarizeKeys, type InstaboxKeyPublicView, type InstaboxKeySummary } from "./instabox-keys.ts";
import type { DbJobRow } from "./types.ts";
import { BOOTSTRAP_SCRIPT } from "./bootstrap-script.ts";
/** Engine version a sandbox must be bootstrapped with: the catalogue's version (see version.ts). Bumping the engine
 * version — nothing else — rolls new engine code out to existing sandboxes: a sandbox stamped with an older version
 * is re-bootstrapped from main before it receives another job. */
export { ENGINE_VERSION };
import { GitHubClient, releaseTagForJob, type ReleaseInfo } from "./github.ts";
import type { Env, QueueMessage } from "./types.ts";

export interface InstaboxStatus {
  configured: boolean; blocked: boolean; cardRequired: boolean | null; message: string; actionUrl?: string; docsUrl?: string;
  machineCount?: number; runningCount?: number; limits?: InstaboxLimits | null; checkedAt?: string | null;
  /** Per-key state (never a secret) and the aggregate, for health_check / the gallery admin panel. */
  keys?: InstaboxKeyPublicView[]; summary?: InstaboxKeySummary;
}

const CARD_URL = "https://dashboard.instabox.sh/card";
const CARD_DOC = "https://instabox.sh/docs/errors#card-required";
const KEYS_URL = "https://dashboard.instabox.sh/api-keys";

/** Instabox status without key identities (what a job's error details may carry to any agent of the tenant). */
export function publicInstaboxStatus(status: InstaboxStatus): Omit<InstaboxStatus, "keys"> {
  const { keys: _keys, ...rest } = status;
  return rest;
}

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
  /** Instabox key ring: the Worker secret plus every key added through the admin API / gallery. */
  readonly keys: InstaboxKeyStore;

  constructor(readonly env: Env, readonly db: ControlPlaneDb, readonly github: GitHubClient, private readonly log: (msg: string) => void = () => undefined) {
    this.keys = new InstaboxKeyStore(env, db);
  }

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

  // ---- Instabox status (per key, cached in D1) ---------------------------------------
  /** Aggregate over every configured key. `blocked` = nothing can provision a sandbox and no machine is running. */
  async instaboxStatus(opts: { force?: boolean } = {}): Promise<InstaboxStatus> {
    if (!(await this.keys.configured())) {
      return { configured: false, blocked: false, cardRequired: null, message: "Instabox is not configured on the gateway: add an Instabox API key in the gallery admin panel (Instabox Keys) or set the INSTABOX_API_KEY Worker secret.", keys: [] };
    }
    await this.keys.refreshStale(opts).catch(() => 0);
    const keys = await this.keys.publicViews();
    const summary = summarizeKeys(keys);
    const enabled = keys.filter((k) => k.enabled);
    const provisioning = summary.ok + summary.pending;
    const allCard = summary.cardBlocked > 0 && provisioning === 0;
    const allRejected = enabled.length > 0 && provisioning === 0 && summary.cardBlocked === 0;
    const blocked = enabled.length === 0 || (summary.canCreate === 0 && summary.runningCount === 0);
    const rejected = enabled.find((k) => k.status === "invalid") || enabled.find((k) => k.status === "payment_blocked");
    const limits: InstaboxLimits | null = summary.maxMachines === null ? null : { maxMachines: summary.maxMachines, maxSnapshots: 0, maxStoredGiB: 0 };
    return {
      configured: true, blocked, cardRequired: allCard ? true : null,
      message: enabled.length === 0
        ? "Every Instabox key is disabled. Enable one in the gallery admin panel (Instabox Keys)."
        : allRejected && rejected
          ? `Every Instabox key was rejected: ${rejected.statusMessage || rejected.lastError || "unknown error"}. Create a fresh key at ${KEYS_URL} and add it in the gallery admin panel.`
          : blocked
            ? allCard
              ? `Every usable Instabox workspace must add a verification card before a sandbox can be created (no charge): ${CARD_URL}`
              : `No Instabox key can provision a sandbox right now (${summary.pending} key(s) still being checked).`
            : `Instabox ready: ${summary.ok} key(s) healthy, ${summary.runningCount} machine(s) running, plan limit ${summary.maxMachines ?? "?"}.`,
      actionUrl: allCard ? CARD_URL : allRejected ? KEYS_URL : undefined, docsUrl: allCard ? CARD_DOC : allRejected ? "https://instabox.sh/docs/errors" : undefined,
      limits, machineCount: summary.machineCount, runningCount: summary.runningCount, checkedAt: summary.checkedAt, keys, summary
    };
  }

  /** Record a provisioning failure against the key that produced it (the ring already noted DB keys). */
  async markInstaboxBlocked(err: RenderKitError): Promise<void> {
    const keyId = err.details?.keyId;
    if (typeof keyId === "string" && keyId !== "env") return; // a stored key: the ring already recorded it against that key
    await this.keys.recordEnvError(err).catch(() => undefined);
  }

  // ---- queue consumer ---------------------------------------------------------------
  async onQueueMessage(msg: QueueMessage): Promise<void> {
    if (msg.type === "reconcile" || !msg.jobId) { await this.reconcile(); return; }
    const message = msg as QueueMessage & { attempts?: number };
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
    const instaboxWanted = mode !== "external" && (await this.keys.configured());
    if (instaboxWanted) {
      try {
        // Batch fast path: a sandbox whose daemon heart-beated within the last 90 s is alive and polling —
        // the queue message only has to make sure that job can reach it. Without this, every message of a
        // 50-job batch costs 4–6 Instabox API calls (machines, exec, exec, lease) for a machine that is
        // already running, which is what trips Instabox rate limits on big orders.
        // The engine version the daemon reports in its poll must match the wanted one: a sandbox still running
        // the previous checkout (before an ENGINE_VERSION bump re-bootstrapped it) must not receive jobs, or
        // every retry hits the very bug the bump fixes. Version mismatch → fall through to provisioning, which
        // re-bootstraps the machine.
        const live = (await this.db.listWorkers(job.tenantId)).find((w) => w.kind === "instabox" && w.sandboxId && ["idle", "busy", "starting"].includes(w.state) && Date.now() - Date.parse(w.lastHeartbeatAt) < 90_000 && (w.engine as Record<string, unknown> | undefined)?.version === ENGINE_VERSION);
        if (live && live.sandboxId) {
          // keep the machine awake for the waiting job too (best effort); the daemon claims it when it polls
          const c = await this.keys.clientForMachine(live.sandboxId).catch(() => null);
          if (c) await c.putActivityLease(live.sandboxId, job.jobId, 900).catch(() => undefined);
          await this.db.appendEvent(job.jobId, job.tenantId, null, "executor.instabox", "gateway", `Queued for running Instabox sandbox ${live.machineName || live.name} (worker ${live.workerId}).`);
          return;
        }
        const worker = await this.ensureInstaboxWorker(job);
        this.log(`queue: job ${job.jobId} → instabox worker ${worker?.workerId}`);
        return;
      } catch (err) {
        const e = err instanceof RenderKitError ? err : new RenderKitError("INSTABOX_UNAVAILABLE", err instanceof Error ? err.message : String(err), { retryable: true });
        await this.markInstaboxBlocked(e);
        await this.db.audit(job.jobId, "executor.instabox_unavailable", "gateway", e.message, { code: e.code });
        if (!extAvailable && e.retryable && (message.attempts ?? 0) < 4) {
          await this.db.appendEvent(job.jobId, job.tenantId, null, "executor.waiting", "gateway", `Instabox dispatch attempt ${((message.attempts ?? 0) + 1)} failed (${e.code}): ${e.message.slice(0, 300)} — retrying with backoff.`).catch(() => undefined);
          // A transient Instabox problem (rate limit, no capacity, cooldown, bootstrap timeout): let the queue
          // redeliver with backoff instead of parking the job until its deadline.
          throw e;
        }
        if (!extAvailable) {
          // No executor can take this job now: shorten the deadline so the agent gets a precise error quickly.
          const seconds = e.code === "INSTABOX_CARD_REQUIRED" || e.code === "INSTABOX_KEY_INVALID" ? 90 : 180;
          await this.db.db.prepare("UPDATE jobs SET queue_deadline_at = ? WHERE job_id = ?").bind(new Date(Date.now() + seconds * 1000).toISOString(), job.jobId).run();
          await this.db.appendEvent(job.jobId, job.tenantId, null, "executor.waiting", "gateway", `No executor available yet (${e.code}); waiting ${seconds}s for a self-hosted worker before failing.`);
          return;
        }
      }
    }
    if (mode === "instabox" && !instaboxWanted) {
      await this.failNoExecutor(job, "NO_EXECUTOR", "Instabox executor is selected but no Instabox key is configured on the gateway. Add one in the gallery admin panel (Instabox Keys) or set INSTABOX_API_KEY.");
      return;
    }
    if (extAvailable) {
      await this.db.appendEvent(job.jobId, job.tenantId, null, "executor.waiting", "gateway", "Waiting for a self-hosted production worker to claim the job.");
      return;
    }
    if (!instaboxWanted && mode !== "instabox") {
      await this.failNoExecutor(job, "NO_EXECUTOR", "No production worker is available: Instabox is not configured and no self-hosted worker is registered. Register one with register_worker or add an Instabox key in the gallery admin panel.");
    }
  }

  private async failNoExecutor(job: JobRecord, code: "NO_EXECUTOR" | "NO_CAPABLE_WORKER", message: string): Promise<void> {
    const instabox = await this.instaboxStatus().catch(() => null);
    await this.db.setError(job.jobId, "FAILED", {
      code, message, retryable: true,
      ...(instabox?.blocked ? { docsUrl: instabox.docsUrl } : {}),
      details: { executorMode: executorMode(this.env, await this.db.getSetting("executor.mode")), instabox: instabox ? publicInstaboxStatus(instabox) : null, selfHosted: "register_worker → run `python -m renderkitfram_engine.cli worker --gateway <url> --key <worker key>`" }
    } as JobRecord["errorDetails"]);
    await this.db.pushStage(job.jobId, "FAILED", "gateway");
    await this.db.appendEvent(job.jobId, job.tenantId, null, "job.failed", "gateway", message);
    await this.db.audit(job.jobId, "job.failed", "gateway", `${code}: ${message}`);
  }

  // ---- Instabox executor provisioning ---------------------------------------------
  /** Provision through the key ring: keys are tried best-first and a revoked / card-blocked / exhausted key is skipped. */
  async ensureInstaboxWorker(job: JobRecord | { jobId: string; tenantId: string }): Promise<WorkerInfo | null> {
    const outcome = await this.keys.ring().withFallback({ purpose: "create" }, (cand) => this.provisionInstaboxWorker(cand, job));
    if ("error" in outcome) {
      const err = outcome.error;
      if (outcome.tried.length > 1) err.message = `${err.message} (tried ${outcome.tried.length} Instabox key(s))`;
      throw err;
    }
    return outcome.result;
  }

  async provisionInstaboxWorker(cand: InstaboxKeyCandidate, job: JobRecord | { jobId: string; tenantId: string }): Promise<WorkerInfo | null> {
    const { client, source } = cand;
    const keyId = source.keyId;
    const pool = new InstaboxSandboxPool(client, Number(this.env.DEFAULT_POOL_SIZE || 5), { repoUrl: this.github.repoUrl() });
    const bootstrapTag = `v2`; // engine major version tag for snapshot reuse
    const machine: InstaboxMachine = await pool.ensureAvailableSandbox(undefined, bootstrapTag);
    if (machine.state !== "running") throw new RenderKitError("INSTABOX_UNAVAILABLE", `Sandbox ${machine.name} is ${machine.state}, not running`, { retryable: true });
    const workerId = `instabox-${(machine.name || machine.id).replace(/[^a-z0-9-]/gi, "").slice(0, 32)}`;
    const workerKey = await deriveInstaboxWorkerKey(this.env, machine.id);
    let worker = await this.db.getWorker(workerId);
    const isNew = !worker || !worker.keyHash;
    if (worker && worker.sandboxId && worker.sandboxId !== machine.id) {
      // Same slot name, new machine (the old one was deleted or expired): the daemon key is per machine, so it
      // must be re-derived or every poll of the new daemon would be rejected.
      if (worker.activeJobs > 0 && worker.tenantId !== job.tenantId) throw new RenderKitError("NO_EXECUTOR", `Instabox worker ${worker.name} is busy with another job; retrying when a machine frees up.`, { retryable: true });
      await this.db.db.prepare("UPDATE workers SET sandbox_id = ?, machine_name = ?, key_hash = ?, key_prefix = ? WHERE worker_id = ?")
        .bind(machine.id, machine.name || null, await workerKeyHash(workerKey), workerKey.slice(0, 14) + "…", workerId).run();
    } else if (worker && worker.tenantId !== job.tenantId) {
      if (worker.activeJobs > 0) throw new RenderKitError("NO_EXECUTOR", `Instabox worker ${worker.name} is busy with a job of another tenant; retrying when it is idle.`, { retryable: true });
      await this.db.db.prepare("UPDATE workers SET tenant_id = ? WHERE worker_id = ?").bind(job.tenantId, workerId).run();
    }
    if (isNew) {
      await this.db.upsertWorker({
        workerId, tenantId: job.tenantId, kind: "instabox", name: machine.name || workerId, role: (machine.metadata?.role as WorkerInfo["role"]) || "general", state: "starting",
        capabilities: ["chromium", "ffmpeg", "audio", "narration", "qc"], maxConcurrency: 1, activeJobs: 0, sandboxId: machine.id, machineName: machine.name,
        vcpus: machine.spec?.vcpus ?? 4, memMiB: machine.spec?.memMiB ?? 8192, diskGiB: machine.spec?.persistentDiskGiB ?? 20, keyHash: await workerKeyHash(workerKey), keyPrefix: workerKey.slice(0, 14) + "…",
        engine: { template: machine.template?.id, machineState: machine.state, instaboxKeyId: keyId, version: ENGINE_VERSION }, lastHeartbeatAt: iso(), provider: "instabox"
      });
      worker = await this.db.getWorker(workerId);
    }
    await this.keys.noteMachine(workerId, keyId, machine);
    // Keep the sandbox awake while a job is pending (renewed by heartbeats; best effort).
    await client.putActivityLease(machine.id, job.jobId, 900).catch(() => undefined);
    if (!(await pool.isBootstrapped(machine, ENGINE_VERSION))) {
      await this.db.appendEvent(job.jobId, job.tenantId, null, "sandbox.bootstrap", "gateway", `Bootstrapping Instabox sandbox ${machine.name} (FFmpeg, Chromium, audio engines)…`);
      const script = await this.loadBootstrapScript();
      await pool.bootstrap(machine, { gatewayUrl: gatewayBaseUrl(this.env), workerKey, engineVersion: ENGINE_VERSION, repoUrl: this.github.repoUrl(), installKokoro: true }, script);
      const result = await pool.waitBootstrap(machine, 9 * 60_000, ENGINE_VERSION);
      if (!result.ok) throw new RenderKitError("SANDBOX_TIMEOUT", `Sandbox ${machine.name} bootstrap did not complete: ${result.log.slice(-300)}`, { retryable: true });
      await pool.snapshotIfMissing(machine, bootstrapTag).catch(() => null);
    }
    await pool.ensureDaemon(machine, { gatewayUrl: gatewayBaseUrl(this.env), workerKey, engineVersion: ENGINE_VERSION, workerId, jobsDir: `${WORKER_HOME}/jobs`, cacheDir: `${WORKER_HOME}/cache` });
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
      await this.db.rememberReleaseId(tag, found.id, job.tenantId, job.jobId);
      return found;
    }
    const created = await this.github.ensureRelease(tag, `renderkitfram video ${job.jobId}`, body, draft);
    await this.db.rememberReleaseId(tag, created.id, job.tenantId, job.jobId);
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
    const next = { project: "renderkitfram", updatedAt: iso(), videos: others.slice(0, 200) };
    // two jobs finishing at once race on this file: the second writer merges into the fresh content
    await this.github.putFileMerging<string>(path, JSON.stringify(next, null, 2), `gallery: publish video ${job.jobId}`, (freshText, mineText) => {
      const fresh = parse<{ videos?: Array<Record<string, unknown>> }>(freshText, { videos: [] });
      const mine = parse<{ videos?: Array<Record<string, unknown>> }>(mineText, { videos: [] });
      return JSON.stringify({ project: "renderkitfram", updatedAt: iso(), videos: [...(mine.videos || []), ...(fresh.videos || []).filter((v) => v.jobId !== job.jobId)].slice(0, 200) }, null, 2);
    }); // .github/workflows/pages.yml deploys the site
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
      if (worker?.sandboxId) {
        const client = await this.keys.clientForMachine(worker.sandboxId);
        if (client) await client.exec(worker.sandboxId, { cmd: `pkill -f 'renderkitfram_engine' || true`, timeoutSeconds: 20 }).catch(() => undefined);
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
      const attempts = job.attempts + 1;
      if (attempts <= job.maxRetries) {
        const moved = await this.db.requeueJob(job.jobId, `Worker ${job.assignedWorkerId || "?"} stopped reporting (stale heartbeat); requeued (attempt ${attempts}/${job.maxRetries}) from checkpoint`, new Date(Date.now() + (await this.queueTimeoutSeconds()) * 1000).toISOString(), true, staleBefore);
        if (!moved) continue; // a fresh heartbeat or another reconciler got there first
        await this.db.pushStage(job.jobId, "INTERRUPTED", "gateway");
        stats.interrupted++;
        await this.env.JOB_QUEUE.send({ type: "job.requeue", jobId: job.jobId, tenantId: job.tenantId, attempt: attempts }).catch(() => undefined);
        stats.requeued++;
      } else {
        const moved = await this.db.failStale(job.jobId, { code: "JOB_INTERRUPTED", message: `Render interrupted ${attempts} times; checkpoint retained. Call retry_job to resume from frame ${((job.checkpoint as Record<string, unknown>)?.nextFrame as number) ?? 0}.`, retryable: true }, staleBefore);
        if (!moved) continue;
        await this.db.pushStage(job.jobId, "INTERRUPTED", "gateway");
        await this.db.pushStage(job.jobId, "FAILED", "gateway");
        stats.interrupted++;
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
    await this.keepQueueAlive();
    return stats;
  }

  /** Queue liveness for long orders on small plans (a 50-video batch on the free tier's single sandbox):
   *  (a) while any executor is alive, waiting jobs never expire — their deadline is pushed ahead as it nears;
   *  (b) a job that took the batch fast path ("queued for a running sandbox") whose sandbox then died is
   *      re-dispatched so it provisions (wakes / creates) a sandbox instead of waiting for its deadline. */
  async keepQueueAlive(): Promise<{ extended: number; redispatched: number }> {
    const now = Date.now();
    const mode = executorMode(this.env, await this.db.getSetting("executor.mode"));
    const workers = await this.db.listWorkers();
    const instaboxAlive = mode !== "external" && workers.some((w) => w.kind === "instabox" && ["idle", "busy", "starting"].includes(w.state) && now - Date.parse(w.lastHeartbeatAt) < 180_000);
    const externalAlive = mode !== "instabox" && workers.some((w) => w.kind === "external" && w.capabilities.includes("chromium") && now - Date.parse(w.lastHeartbeatAt) < 300_000);
    const { results } = await this.db.db.prepare("SELECT job_id, tenant_id, queue_deadline_at, updated_at FROM jobs WHERE status = 'QUEUED'").all<{ job_id: string; tenant_id: string; queue_deadline_at: string | null; updated_at: string }>();
    let extended = 0, redispatched = 0;
    for (const row of results || []) {
      const jobId = row.job_id;
      const deadline = Date.parse(row.queue_deadline_at || "");
      if (Number.isFinite(deadline)) {
        const soon = deadline - now < 15 * 60_000;
        if (soon && (instaboxAlive || externalAlive)) {
          await this.db.db.prepare("UPDATE jobs SET queue_deadline_at = ? WHERE job_id = ? AND status = 'QUEUED'").bind(new Date(now + 45 * 60_000).toISOString(), jobId).run();
          await this.db.appendEvent(jobId, row.tenant_id, null, "executor.waiting", "gateway", "All executors are busy with earlier jobs; queue deadline extended by 45 min (job stays queued).").catch(() => undefined);
          extended++;
          continue;
        }
      }
      // orphaned by a dead sandbox: no live executor at all and untouched for 4 min → dispatch again
      if (!instaboxAlive && !externalAlive && mode !== "external" && (await this.keys.configured()) && now - Date.parse(row.updated_at || "") > 4 * 60_000) {
        await this.db.db.prepare("UPDATE jobs SET updated_at = ? WHERE job_id = ?").bind(iso(), jobId).run();
        await this.env.JOB_QUEUE.send({ type: "job.requeue", jobId, tenantId: row.tenant_id, attempt: 1 }).catch(() => undefined);
        await this.db.appendEvent(jobId, row.tenant_id, null, "executor.waiting", "gateway", "No live executor for a queued job (sandbox gone?); dispatching an Instabox sandbox again.").catch(() => undefined);
        redispatched++;
      }
    }
    return { extended, redispatched };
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
