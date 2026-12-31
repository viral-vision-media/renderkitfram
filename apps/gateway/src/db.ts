import type { AgentRecord, ArtifactRecord, AuditLogEntry, JobProgress, JobRecord, JobStatus, ProductionManifest, QcReport, VideoProject, WorkerInfo } from "@renderkitfram/core";
import type { DbAgentRow, DbArtifactRow, DbJobRow, DbProjectRow, DbWorkerRow } from "./types.ts";

export const parse = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};
export const iso = () => new Date().toISOString();

export const PRIORITY_ORDER = `CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END`;

/** jobs.idempotency_key is globally UNIQUE (v1 schema) but the contract is per tenant: the stored value carries the
 *  tenant prefix so two tenants may reuse the same key; the agent never sees the prefix. */
const IDEM_SCOPE_RE = /^@t:([A-Za-z0-9_-]+)::([\s\S]*)$/;
export const scopedIdempotencyKey = (tenantId: string, key: string | undefined): string | null => (key ? (IDEM_SCOPE_RE.test(key) ? key : `@t:${tenantId}::${key}`) : null);
export function scopedIdempotencyRead(v: string | null | undefined): string | undefined {
  if (!v) return undefined;
  const m = IDEM_SCOPE_RE.exec(v);
  return m ? m[2] : v;
}

// ---- row mappers -------------------------------------------------------------------
export function jobFromRow(r: DbJobRow): JobRecord {
  return {
    jobId: r.job_id, projectId: r.project_id, tenantId: r.tenant_id, agentId: r.agent_id, title: r.title, status: r.status,
    priority: r.priority as JobRecord["priority"], progress: parse<JobProgress>(r.progress_json, { stage: "created", percent: 0, completedChunks: 0, totalChunks: 0, completedFormats: [], message: "" }),
    manifest: parse<ProductionManifest>(r.manifest_json, {} as ProductionManifest),
    requiredCapabilities: parse<string[]>(r.required_capabilities_json, []), assignedWorkers: parse<string[]>(r.assigned_workers_json, []),
    assignedWorkerId: r.assigned_worker_id || undefined, executor: (r.executor as "instabox" | "external") || "external",
    artifacts: parse<ArtifactRecord[]>(r.artifacts_json, []), qcReports: parse<Record<string, QcReport>>(r.qc_reports_json, {}),
    errorDetails: parse<JobRecord["errorDetails"]>(r.error_details_json, undefined), retryCount: r.retry_count, maxRetries: r.max_retries, attempts: r.attempts ?? 0,
    publishingStatus: r.publishing_status as JobRecord["publishingStatus"], releaseUrl: r.release_url || undefined, releaseTag: r.release_tag || undefined,
    galleryUrl: r.gallery_url || undefined, galleryPublished: Boolean(r.gallery_published), idempotencyKey: scopedIdempotencyRead(r.idempotency_key),
    leaseUntil: r.lease_until || undefined, lastHeartbeatAt: r.last_heartbeat_at || undefined, cancelRequested: Boolean(r.cancel_requested),
    checkpoint: parse<Record<string, unknown> | undefined>(r.checkpoint_json, undefined), resourceUsage: parse<JobRecord["resourceUsage"]>(r.resource_usage_json, undefined),
    stageHistory: parse<JobRecord["stageHistory"]>(r.stage_history_json, []),
    createdAt: r.created_at, updatedAt: r.updated_at, startedAt: r.started_at || undefined, completedAt: r.completed_at || undefined
  };
}

export function workerFromRow(r: DbWorkerRow): WorkerInfo {
  return {
    workerId: r.worker_id, name: r.name, kind: r.kind as WorkerInfo["kind"], role: (r.role || "general") as WorkerInfo["role"], sandboxId: r.sandbox_id || undefined,
    machineName: r.machine_name || undefined, state: (r.revoked_at ? "offline" : r.state) as WorkerInfo["state"], capabilities: parse<string[]>(r.capabilities_json, []),
    maxConcurrency: r.max_concurrency, activeJobs: r.active_jobs, currentJobId: r.current_job_id || undefined, vcpus: r.vcpus, memMiB: r.mem_mib, diskGiB: r.disk_gib,
    lastHeartbeatAt: r.last_heartbeat_at, engine: parse<Record<string, unknown>>(r.engine_json, {}), createdAt: r.created_at, provider: r.kind === "instabox" ? "instabox" : "external"
  };
}

export function agentFromRow(r: DbAgentRow): AgentRecord {
  return {
    agentId: r.agent_id, tenantId: r.tenant_id, name: r.name, keyHash: r.key_hash, keyPrefix: r.key_prefix, scopes: parse<string[]>(r.scopes_json, []),
    isAdmin: Boolean(r.is_admin), maxConcurrentJobs: r.max_concurrent_jobs, ratePerMinute: r.rate_per_minute, revokedAt: r.revoked_at || undefined,
    createdAt: r.created_at, lastUsedAt: r.last_used_at || undefined, createdBy: r.created_by
  };
}

export function projectFromRow(r: DbProjectRow): VideoProject {
  return {
    projectId: r.project_id, tenantId: r.tenant_id, title: r.title, brief: r.brief, genre: r.genre || "", style: r.style, durationSeconds: r.duration_seconds,
    fps: r.fps || 60, profiles: parse<string[]>(r.profiles_json, []), manifest: parse<ProductionManifest>(r.manifest_json, {} as ProductionManifest), createdAt: r.created_at, updatedAt: r.updated_at
  };
}

export function artifactFromRow(r: DbArtifactRow): ArtifactRecord {
  return {
    id: r.id, jobId: r.job_id, kind: r.kind as ArtifactRecord["kind"], profileId: r.profile_id || undefined, filename: r.filename, mimeType: r.mime_type,
    sizeBytes: r.size_bytes, sha256: r.sha256 || "", url: r.url || undefined, storageBackend: r.storage_backend as ArtifactRecord["storageBackend"], createdAt: r.created_at,
    ...(r.meta_json ? { meta: parse<Record<string, unknown>>(r.meta_json, {}) } : {})
  };
}

// ---- repository --------------------------------------------------------------------
export class ControlPlaneDb {
  constructor(readonly db: D1Database) {}

  // projects
  async getProject(id: string, tenantId: string): Promise<VideoProject | null> {
    const r = await this.db.prepare("SELECT * FROM projects WHERE project_id = ? AND tenant_id = ?").bind(id, tenantId).first<DbProjectRow>();
    return r ? projectFromRow(r) : null;
  }
  async getProjectByIdempotency(tenantId: string, key: string): Promise<VideoProject | null> {
    const r = await this.db.prepare("SELECT * FROM projects WHERE tenant_id = ? AND idempotency_key = ?").bind(tenantId, key).first<DbProjectRow>();
    return r ? projectFromRow(r) : null;
  }
  projectInsertStmt(p: VideoProject, idempotencyKey?: string) {
    return this.db.prepare(
      "INSERT INTO projects (project_id, tenant_id, title, brief, style, genre, duration_seconds, fps, profiles_json, manifest_json, scenes_json, script_json, visual_system, palette_json, idempotency_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(p.projectId, p.tenantId, p.title, p.brief, p.style, p.genre, p.durationSeconds, p.fps, JSON.stringify(p.profiles), JSON.stringify(p.manifest), null, null, null, null, idempotencyKey ?? null, p.createdAt, p.updatedAt);
  }
  async insertProject(p: VideoProject, idempotencyKey?: string): Promise<void> {
    await this.projectInsertStmt(p, idempotencyKey).run();
  }
  async updateProject(p: VideoProject, extra?: { scenes?: unknown; script?: unknown; visualSystem?: string; palette?: unknown }): Promise<void> {
    await this.db.prepare(
      "UPDATE projects SET title=?, brief=?, style=?, genre=?, duration_seconds=?, fps=?, profiles_json=?, manifest_json=?, scenes_json=?, script_json=?, visual_system=?, palette_json=?, updated_at=? WHERE project_id=?"
    ).bind(p.title, p.brief, p.style, p.genre, p.durationSeconds, p.fps, JSON.stringify(p.profiles), JSON.stringify(p.manifest),
      extra?.scenes ? JSON.stringify(extra.scenes) : null, extra?.script ? JSON.stringify(extra.script) : null, extra?.visualSystem ?? null, extra?.palette ? JSON.stringify(extra.palette) : null, p.updatedAt, p.projectId).run();
  }
  async listProjects(tenantId: string, limit = 50, offset = 0): Promise<VideoProject[]> {
    const { results } = await this.db.prepare("SELECT * FROM projects WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?").bind(tenantId, limit, offset).all<DbProjectRow>();
    return (results || []).map(projectFromRow);
  }

  // jobs
  jobInsertStmt(j: JobRecord) {
    return this.db.prepare(
      `INSERT INTO jobs (job_id, project_id, tenant_id, agent_id, title, status, priority, progress_json, manifest_json, required_capabilities_json, assigned_workers_json, executor,
        publishing_status, idempotency_key, max_retries, stage_history_json, queue_deadline_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(j.jobId, j.projectId, j.tenantId, j.agentId, j.title, j.status, j.priority, JSON.stringify(j.progress), JSON.stringify(j.manifest), JSON.stringify(j.requiredCapabilities),
      JSON.stringify([]), j.executor || "external", j.publishingStatus, scopedIdempotencyKey(j.tenantId, j.idempotencyKey), j.maxRetries, JSON.stringify(j.stageHistory), null, j.createdAt, j.updatedAt);
  }
  async insertJob(j: JobRecord): Promise<void> {
    await this.jobInsertStmt(j).run();
  }
  /** Create a job (+ its new project), its queue deadline and the audit line in ONE D1 round trip, so that a large
   *  batch stays inside the per-invocation upstream-request budget of the Worker. */
  async insertJobBatched(j: JobRecord, project: VideoProject | null, queueSeconds: number, audit: { eventType: string; actor: string; message: string; metadata?: Record<string, unknown> }): Promise<void> {
    const stmts = project ? [this.projectInsertStmt(project), this.jobInsertStmt(j)] : [this.jobInsertStmt(j)];
    stmts.push(this.db.prepare("UPDATE jobs SET queue_deadline_at = ? WHERE job_id = ?").bind(new Date(Date.now() + queueSeconds * 1000).toISOString(), j.jobId));
    stmts.push(this.auditStmt(j.jobId, audit.eventType, audit.actor, audit.message, audit.metadata));
    await this.db.batch(stmts);
  }
  async getJob(id: string, tenantId?: string): Promise<JobRecord | null> {
    const r = tenantId
      ? await this.db.prepare("SELECT * FROM jobs WHERE job_id = ? AND tenant_id = ?").bind(id, tenantId).first<DbJobRow>()
      : await this.db.prepare("SELECT * FROM jobs WHERE job_id = ?").bind(id).first<DbJobRow>();
    return r ? jobFromRow(r) : null;
  }
  async getJobByIdempotency(tenantId: string, key: string): Promise<JobRecord | null> {
    const r = await this.db.prepare("SELECT * FROM jobs WHERE tenant_id = ? AND idempotency_key IN (?, ?) ORDER BY created_at DESC LIMIT 1").bind(tenantId, scopedIdempotencyKey(tenantId, key), key).first<DbJobRow>();
    return r ? jobFromRow(r) : null;
  }
  async listJobs(tenantId: string, opts: { status?: JobStatus | JobStatus[]; projectId?: string; limit?: number; offset?: number } = {}): Promise<JobRecord[]> {
    const where = ["tenant_id = ?"]; const params: unknown[] = [tenantId];
    if (opts.status) { const list = Array.isArray(opts.status) ? opts.status : [opts.status]; where.push(`status IN (${list.map(() => "?").join(",")})`); params.push(...list); }
    if (opts.projectId) { where.push("project_id = ?"); params.push(opts.projectId); }
    params.push(opts.limit ?? 50, opts.offset ?? 0);
    const { results } = await this.db.prepare(`SELECT * FROM jobs WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...params).all<DbJobRow>();
    return (results || []).map(jobFromRow);
  }
  async countActive(tenantId: string, agentId?: string): Promise<number> {
    const active = ["CREATED", "VALIDATING", "PLANNING", "QUEUED", "RUNNING", "ASSEMBLING", "QC", "PUBLISHING", "INTERRUPTED"];
    const q = agentId
      ? this.db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE tenant_id = ? AND agent_id = ? AND status IN (${active.map(() => "?").join(",")})`).bind(tenantId, agentId, ...active)
      : this.db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE tenant_id = ? AND status IN (${active.map(() => "?").join(",")})`).bind(tenantId, ...active);
    const r = await q.first<{ n: number }>();
    return r?.n ?? 0;
  }
  /** Authoritative load of a worker = number of jobs still assigned to it in an active state (self-heals counter drift). */
  async syncWorkerLoad(workerId: string): Promise<number> {
    const r = await this.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE assigned_worker_id = ? AND status IN ('RUNNING','ASSEMBLING','QC','PUBLISHING')").bind(workerId).first<{ n: number }>();
    const n = r?.n ?? 0;
    await this.db.prepare("UPDATE workers SET active_jobs = ? WHERE worker_id = ?").bind(n, workerId).run();
    return n;
  }
  /** Atomic claim: succeeds only when the job is still QUEUED and unleased (or lease expired). */
  async claimJob(jobId: string, workerId: string, leaseUntil: string, now: string): Promise<boolean> {
    const res = await this.db.prepare(
      "UPDATE jobs SET status = 'RUNNING', assigned_worker_id = ?, lease_until = ?, last_heartbeat_at = ?, started_at = COALESCE(started_at, ?), updated_at = ? WHERE job_id = ? AND status = 'QUEUED' AND (lease_until IS NULL OR lease_until < ?)"
    ).bind(workerId, leaseUntil, now, now, now, jobId, now).run();
    return (res.meta.changes ?? 0) > 0;
  }
  async renewLease(jobId: string, workerId: string, leaseUntil: string, now: string): Promise<boolean> {
    const res = await this.db.prepare("UPDATE jobs SET lease_until = ?, last_heartbeat_at = ?, updated_at = ? WHERE job_id = ? AND assigned_worker_id = ? AND status IN ('RUNNING','ASSEMBLING','QC','PUBLISHING')").bind(leaseUntil, now, now, jobId, workerId).run();
    return (res.meta.changes ?? 0) > 0;
  }
  /** Claim candidates. Capability filtering happens in JS, so a wide window is read: otherwise a few
   *  specialised jobs at the head of the queue would hide claimable work behind them. */
  async claimableJobs(capabilities: string[], tenantId: string, limit = 10): Promise<JobRecord[]> {
    const window = Math.min(200, Math.max(50, limit * 10));
    const { results } = await this.db.prepare(
      `SELECT * FROM jobs WHERE status = 'QUEUED' AND tenant_id = ? AND (lease_until IS NULL OR lease_until < ?) ORDER BY ${PRIORITY_ORDER}, created_at ASC LIMIT ?`
    ).bind(tenantId, iso(), window).all<DbJobRow>();
    const caps = new Set(capabilities);
    return (results || []).map(jobFromRow).filter((j) => j.requiredCapabilities.every((c) => caps.has(c)));
  }
  async setJobStatus(jobId: string, status: JobStatus, extra: Partial<{ startedAt: string; completedAt: string; errorDetails: JobRecord["errorDetails"]; attemptInc: boolean; clearLease: boolean }> = {}): Promise<void> {
    const now = iso();
    const sets = ["status = ?", "updated_at = ?"]; const params: unknown[] = [status, now];
    if (extra.startedAt) { sets.push("started_at = ?"); params.push(extra.startedAt); }
    if (extra.completedAt) { sets.push("completed_at = ?"); params.push(extra.completedAt); }
    if (extra.errorDetails) { sets.push("error_details_json = ?"); params.push(JSON.stringify(extra.errorDetails)); }
    if (extra.attemptInc) sets.push("attempts = attempts + 1");
    if (extra.clearLease) sets.push("lease_until = NULL, assigned_worker_id = NULL");
    params.push(jobId);
    await this.db.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE job_id = ?`).bind(...params).run();
  }
  async pushStage(jobId: string, status: JobStatus, by?: string): Promise<void> {
    const job = await this.getJob(jobId);
    if (!job) return;
    await this.db.prepare("UPDATE jobs SET stage_history_json = ? WHERE job_id = ?").bind(JSON.stringify([...job.stageHistory, { status, at: iso(), by }]), jobId).run();
  }
  async updateJob(jobId: string, patch: Partial<JobRecord>): Promise<void> {
    const sets: string[] = []; const params: unknown[] = [];
    const map: Record<string, [string, (v: unknown) => unknown]> = {
      progress: ["progress_json", JSON.stringify], qcReport: ["qc_reports_json", JSON.stringify], qcReports: ["qc_reports_json", JSON.stringify], publishingStatus: ["publishing_status", (v) => v],
      releaseUrl: ["release_url", (v) => v], releaseTag: ["release_tag", (v) => v], galleryUrl: ["gallery_url", (v) => v], galleryPublished: ["gallery_published", (v) => (v ? 1 : 0)],
      priority: ["priority", (v) => v], checkpoint: ["checkpoint_json", JSON.stringify], resourceUsage: ["resource_usage_json", JSON.stringify], cancelRequested: ["cancel_requested", (v) => (v ? 1 : 0)],
      lastHeartbeatAt: ["last_heartbeat_at", (v) => v], leaseUntil: ["lease_until", (v) => v], assignedWorkerId: ["assigned_worker_id", (v) => v], executor: ["executor", (v) => v]
    };
    for (const [k, v] of Object.entries(patch)) { const m = map[k]; if (m && v !== undefined) { sets.push(`${m[0]} = ?`); params.push(m[1](v)); } }
    if (!sets.length) return;
    sets.push("updated_at = ?"); params.push(iso()); params.push(jobId);
    await this.db.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE job_id = ?`).bind(...params).run();
  }
  async setError(jobId: string, status: "FAILED" | "INTERRUPTED" | "CANCELLED", errorDetails: JobRecord["errorDetails"], clearWorker = true): Promise<void> {
    const now = iso();
    await this.db.prepare("UPDATE jobs SET status = ?, error_details_json = ?, updated_at = ?, completed_at = ?, lease_until = NULL, assigned_worker_id = CASE WHEN ? THEN NULL ELSE assigned_worker_id END WHERE job_id = ?")
      .bind(status, errorDetails ? JSON.stringify(errorDetails) : null, now, status === "INTERRUPTED" ? null : now, clearWorker ? 1 : 0, jobId).run();
  }
  /** Requeue a job whose worker went stale. With `staleBefore` the write is compare-and-set: it only lands while
   *  the job is still in a running state with a stale heartbeat (a worker that reported meanwhile keeps its job, and
   *  two overlapping reconciler runs cannot burn two attempts). Returns whether the transition happened. */
  async requeueJob(jobId: string, reason: string, queueDeadline: string | null, retryable: boolean, staleBefore?: string): Promise<boolean> {
    if (!retryable) {
      await this.setError(jobId, "FAILED", { code: "JOB_INTERRUPTED", message: reason, retryable: false });
      return true;
    }
    if (!staleBefore) {
      await this.db.prepare("UPDATE jobs SET status = 'QUEUED', lease_until = NULL, assigned_worker_id = NULL, error_details_json = NULL, queue_deadline_at = ?, updated_at = ? WHERE job_id = ?").bind(queueDeadline, iso(), jobId).run();
      return true;
    }
    const res = await this.db.prepare(
      "UPDATE jobs SET status = 'QUEUED', lease_until = NULL, assigned_worker_id = NULL, error_details_json = NULL, queue_deadline_at = ?, attempts = attempts + 1, updated_at = ? WHERE job_id = ? AND status IN ('RUNNING','ASSEMBLING','QC') AND (last_heartbeat_at IS NULL OR last_heartbeat_at < ?)"
    ).bind(queueDeadline, iso(), jobId, staleBefore).run();
    return (res.meta.changes ?? 0) > 0;
  }
  /** Fail a job only if it is still stale (same guard as requeueJob). */
  async failStale(jobId: string, errorDetails: JobRecord["errorDetails"], staleBefore: string): Promise<boolean> {
    const now = iso();
    const res = await this.db.prepare(
      "UPDATE jobs SET status = 'FAILED', error_details_json = ?, updated_at = ?, completed_at = ?, lease_until = NULL, assigned_worker_id = NULL WHERE job_id = ? AND status IN ('RUNNING','ASSEMBLING','QC') AND (last_heartbeat_at IS NULL OR last_heartbeat_at < ?)"
    ).bind(JSON.stringify(errorDetails), now, now, jobId, staleBefore).run();
    return (res.meta.changes ?? 0) > 0;
  }
  async staleRunningJobs(staleBefore: string, limit = 50): Promise<JobRecord[]> {
    const { results } = await this.db.prepare("SELECT * FROM jobs WHERE status IN ('RUNNING','ASSEMBLING','QC','PUBLISHING') AND (last_heartbeat_at IS NULL OR last_heartbeat_at < ?) LIMIT ?").bind(staleBefore, limit).all<DbJobRow>();
    return (results || []).map(jobFromRow);
  }
  async expiredQueuedJobs(deadlineBefore: string, limit = 50): Promise<JobRecord[]> {
    const { results } = await this.db.prepare("SELECT * FROM jobs WHERE status = 'QUEUED' AND queue_deadline_at IS NOT NULL AND queue_deadline_at < ? LIMIT ?").bind(deadlineBefore, limit).all<DbJobRow>();
    return (results || []).map(jobFromRow);
  }
  async pendingCancellations(limit = 100): Promise<JobRecord[]> {
    const { results } = await this.db.prepare("SELECT * FROM jobs WHERE cancel_requested = 1 AND status IN ('CREATED','VALIDATING','PLANNING','QUEUED','RUNNING','ASSEMBLING','QC') LIMIT ?").bind(limit).all<DbJobRow>();
    return (results || []).map(jobFromRow);
  }

  // artifacts
  async replaceArtifacts(jobId: string, artifacts: ArtifactRecord[], tenantId = ""): Promise<void> {
    const stmts = [this.db.prepare("DELETE FROM artifacts WHERE job_id = ?").bind(jobId)];
    for (const a of artifacts) stmts.push(this.db.prepare(
      "INSERT INTO artifacts (id, job_id, tenant_id, profile_id, kind, filename, mime_type, size_bytes, sha256, url, storage_backend, created_at, meta_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(a.id, a.jobId, tenantId, a.profileId ?? null, a.kind, a.filename, a.mimeType, a.sizeBytes, a.sha256 ?? null, a.url ?? null, a.storageBackend, a.createdAt, a.meta ? JSON.stringify(a.meta) : null));
    await this.db.batch(stmts);
    await this.syncJobArtifacts(jobId);
  }
  async listArtifacts(jobId: string): Promise<ArtifactRecord[]> {
    const { results } = await this.db.prepare("SELECT * FROM artifacts WHERE job_id = ? ORDER BY created_at").bind(jobId).all<DbArtifactRow>();
    return (results || []).map(artifactFromRow);
  }
  async updateArtifactUrl(id: string, url: string, backend?: string): Promise<void> {
    const row = await this.db.prepare("UPDATE artifacts SET url = ?, storage_backend = COALESCE(?, storage_backend) WHERE id = ? RETURNING job_id").bind(url, backend ?? null, id).first<{ job_id: string }>();
    if (row?.job_id) await this.syncJobArtifacts(row.job_id);
  }
  /** Keep the job's denormalised artifact list in step with the artifacts table. */
  async syncJobArtifacts(jobId: string): Promise<void> {
    const { results } = await this.db.prepare("SELECT * FROM artifacts WHERE job_id = ? ORDER BY created_at").bind(jobId).all<DbArtifactRow>();
    const list = (results || []).map(artifactFromRow);
    await this.db.prepare("UPDATE jobs SET artifacts_json = ? WHERE job_id = ?").bind(JSON.stringify(list), jobId).run();
  }

  // events
  async appendEvent(jobId: string, tenantId: string, workerId: string | null, eventType: string, stage: string | null, message: string, metadata?: Record<string, unknown>): Promise<number> {
    const r = await this.db.prepare("INSERT INTO job_events (job_id, tenant_id, worker_id, event_type, stage, message, metadata_json, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(jobId, tenantId, workerId, eventType, stage, String(message).slice(0, 1000), metadata ? JSON.stringify(metadata) : null, iso()).run();
    return Number(r.meta.last_row_id ?? 0);
  }
  async listEvents(jobId: string, limit = 200): Promise<JobEventLike[]> {
    const { results } = await this.db.prepare("SELECT * FROM job_events WHERE job_id = ? ORDER BY id DESC LIMIT ?").bind(jobId, limit).all<JobEventLike>();
    return (results || []).reverse();
  }
  auditStmt(jobId: string | null, eventType: string, actor: string, message: string, metadata?: Record<string, unknown>) {
    return this.db.prepare("INSERT INTO audit_logs (job_id, event_type, actor, message, metadata_json, created_at) VALUES (?,?,?,?,?,?)").bind(jobId, eventType, actor, message, metadata ? JSON.stringify(metadata) : null, iso());
  }
  async audit(jobId: string | null, eventType: string, actor: string, message: string, metadata?: Record<string, unknown>): Promise<void> {
    await this.auditStmt(jobId, eventType, actor, message, metadata).run().catch(() => undefined);
  }

  // workers
  async upsertWorker(w: WorkerInfo & { tenantId?: string; keyHash?: string; keyPrefix?: string }): Promise<void> {
    const now = iso();
    await this.db.prepare(
      `INSERT INTO workers (worker_id, tenant_id, kind, name, role, state, capabilities_json, max_concurrency, active_jobs, sandbox_id, machine_name, vcpus, mem_mib, disk_gib, key_hash, key_prefix, engine_json, last_heartbeat_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(worker_id) DO UPDATE SET kind=excluded.kind, name=excluded.name, role=excluded.role, capabilities_json=excluded.capabilities_json, max_concurrency=excluded.max_concurrency,
         sandbox_id=COALESCE(excluded.sandbox_id, workers.sandbox_id), machine_name=COALESCE(excluded.machine_name, workers.machine_name), engine_json=json_patch(COALESCE(workers.engine_json, '{}'), COALESCE(excluded.engine_json, '{}')), last_heartbeat_at=excluded.last_heartbeat_at`
    ).bind(w.workerId, w.tenantId ?? "default", w.kind, w.name, w.role, w.state, JSON.stringify(w.capabilities), w.maxConcurrency, w.activeJobs, w.sandboxId ?? null, w.machineName ?? null,
      w.vcpus, w.memMiB, w.diskGiB, w.keyHash ?? null, w.keyPrefix ?? null, JSON.stringify(w.engine || {}), w.lastHeartbeatAt || now, now).run();
  }
  async getWorker(workerId: string, includeRevoked = false): Promise<(WorkerInfo & { tenantId: string; keyHash?: string }) | null> {
    const r = await this.db.prepare(`SELECT * FROM workers WHERE worker_id = ? ${includeRevoked ? "" : "AND revoked_at IS NULL"}`).bind(workerId).first<DbWorkerRow & { tenant_id: string }>();
    return r ? { ...workerFromRow(r), tenantId: r.tenant_id, keyHash: r.key_hash || undefined } : null;
  }
  async listWorkers(tenantId?: string): Promise<WorkerInfo[]> {
    const { results } = tenantId
      ? await this.db.prepare("SELECT * FROM workers WHERE tenant_id = ? AND revoked_at IS NULL ORDER BY created_at").bind(tenantId).all<DbWorkerRow>()
      : await this.db.prepare("SELECT * FROM workers WHERE revoked_at IS NULL ORDER BY created_at").all<DbWorkerRow>();
    return (results || []).map(workerFromRow);
  }
  async updateWorkerState(workerId: string, state: WorkerInfo["state"], activeJobs: number, currentJobId?: string): Promise<void> {
    await this.db.prepare("UPDATE workers SET state = ?, active_jobs = ?, current_job_id = ?, last_heartbeat_at = ? WHERE worker_id = ?").bind(state, activeJobs, currentJobId ?? null, iso(), workerId).run();
  }
  async revokeWorker(workerId: string): Promise<void> {
    await this.db.prepare("UPDATE workers SET revoked_at = ?, state = 'offline' WHERE worker_id = ?").bind(iso(), workerId).run();
  }
  /** Workers whose leases must be treated as lost: no heartbeat within the stale window while busy. */
  async staleWorkers(staleBefore: string): Promise<WorkerInfo[]> {
    const { results } = await this.db.prepare("SELECT * FROM workers WHERE revoked_at IS NULL AND last_heartbeat_at < ? AND state IN ('busy','idle','starting')").bind(staleBefore).all<DbWorkerRow>();
    return (results || []).map(workerFromRow);
  }

  // agents
  async createAgent(a: AgentRecord): Promise<void> {
    await this.db.prepare(
      "INSERT INTO agents (agent_id, tenant_id, name, key_hash, key_prefix, scopes_json, is_admin, max_concurrent_jobs, rate_per_minute, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(a.agentId, a.tenantId, a.name, a.keyHash, a.keyPrefix, JSON.stringify(a.scopes), a.isAdmin ? 1 : 0, a.maxConcurrentJobs, a.ratePerMinute, a.createdAt, a.createdBy).run();
  }
  async getAgentByKeyHash(hash: string): Promise<AgentRecord | null> {
    const r = await this.db.prepare("SELECT * FROM agents WHERE key_hash = ?").bind(hash).first<DbAgentRow>();
    return r ? agentFromRow(r) : null;
  }
  async getAgent(agentId: string): Promise<AgentRecord | null> {
    const r = await this.db.prepare("SELECT * FROM agents WHERE agent_id = ?").bind(agentId).first<DbAgentRow>();
    return r ? agentFromRow(r) : null;
  }
  async listAgents(tenantId: string): Promise<AgentRecord[]> {
    const { results } = await this.db.prepare("SELECT * FROM agents WHERE tenant_id = ? ORDER BY created_at").bind(tenantId).all<DbAgentRow>();
    return (results || []).map(agentFromRow);
  }
  async touchAgent(agentId: string): Promise<void> { await this.db.prepare("UPDATE agents SET last_used_at = ? WHERE agent_id = ?").bind(iso(), agentId).run(); }
  async revokeAgent(agentId: string): Promise<void> { await this.db.prepare("UPDATE agents SET revoked_at = ? WHERE agent_id = ?").bind(iso(), agentId).run(); }
  async updateAgent(agentId: string, patch: { name?: string; scopes?: string[]; maxConcurrentJobs?: number; ratePerMinute?: number; isAdmin?: boolean }): Promise<AgentRecord | null> {
    const sets: string[] = []; const params: unknown[] = [];
    if (patch.name !== undefined) { sets.push("name = ?"); params.push(patch.name); }
    if (patch.scopes !== undefined) { sets.push("scopes_json = ?"); params.push(JSON.stringify(patch.scopes)); }
    if (patch.maxConcurrentJobs !== undefined) { sets.push("max_concurrent_jobs = ?"); params.push(patch.maxConcurrentJobs); }
    if (patch.ratePerMinute !== undefined) { sets.push("rate_per_minute = ?"); params.push(patch.ratePerMinute); }
    if (patch.isAdmin !== undefined) { sets.push("is_admin = ?"); params.push(patch.isAdmin ? 1 : 0); }
    if (!sets.length) return this.getAgent(agentId);
    params.push(agentId);
    await this.db.prepare(`UPDATE agents SET ${sets.join(", ")} WHERE agent_id = ?`).bind(...params).run();
    return this.getAgent(agentId);
  }

  // releases
  async getReleaseId(tag: string): Promise<number | null> {
    const r = await this.db.prepare("SELECT release_id FROM releases WHERE tag = ? AND deleted_at IS NULL").bind(tag).first<{ release_id: number | null }>();
    return r?.release_id ?? null;
  }
  /** Remember a release id so later uploads reuse the release without listing. The UPDATE hits only when the
   *  finalisation already wrote the row; otherwise the row is created here (with its job/tenant). */
  async rememberReleaseId(tag: string, releaseId: number, tenantId = "default", jobId: string | null = null): Promise<void> {
    const upd = await this.db.prepare("UPDATE releases SET release_id = ?, job_id = COALESCE(?, job_id), tenant_id = CASE WHEN tenant_id = 'default' THEN ? ELSE tenant_id END WHERE tag = ?").bind(releaseId, jobId, tenantId, tag).run().catch(() => null);
    if (upd && (upd.meta.changes ?? 0) > 0) return;
    await this.db.prepare("INSERT INTO releases (tag, job_id, tenant_id, name, release_id, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(tag) DO UPDATE SET release_id=excluded.release_id, job_id=COALESCE(releases.job_id, excluded.job_id), tenant_id=CASE WHEN releases.tenant_id='default' THEN excluded.tenant_id ELSE releases.tenant_id END").bind(tag, jobId, tenantId, tag, releaseId, iso()).run().catch(() => undefined);
  }
  async upsertRelease(tag: string, jobId: string, tenantId: string, name: string, url: string, assetCount: number, sizeBytes: number, draft = false): Promise<void> {
    await this.db.prepare(
      `INSERT INTO releases (tag, job_id, tenant_id, name, url, asset_count, size_bytes, draft, created_at) VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(tag) DO UPDATE SET url=excluded.url, asset_count=excluded.asset_count, size_bytes=excluded.size_bytes, draft=excluded.draft, release_id=COALESCE(releases.release_id, excluded.release_id),
         tenant_id=CASE WHEN releases.tenant_id='default' THEN excluded.tenant_id ELSE releases.tenant_id END, job_id=COALESCE(excluded.job_id, releases.job_id)`
    ).bind(tag, jobId, tenantId, name, url, assetCount, sizeBytes, draft ? 1 : 0, iso()).run();
  }
  async listReleases(tenantId: string, includeDeleted = false): Promise<Array<{ tag: string; jobId: string | null; name: string; url: string | null; assetCount: number; sizeBytes: number; draft: boolean; createdAt: string; deletedAt: string | null }>> {
    const { results } = await this.db.prepare(`SELECT * FROM releases WHERE tenant_id = ? ${includeDeleted ? "" : "AND deleted_at IS NULL"} ORDER BY created_at DESC`).bind(tenantId).all<Record<string, unknown>>();
    return (results || []).map((r) => ({
      tag: r.tag as string, jobId: (r.job_id as string) ?? null, name: r.name as string, url: (r.url as string) ?? null, assetCount: Number(r.asset_count ?? 0), sizeBytes: Number(r.size_bytes ?? 0),
      draft: Boolean(r.draft), createdAt: r.created_at as string, deletedAt: (r.deleted_at as string) ?? null
    }));
  }
  async markReleaseDeleted(tag: string): Promise<void> { await this.db.prepare("UPDATE releases SET deleted_at = ? WHERE tag = ?").bind(iso(), tag).run(); }

  // settings + usage
  async getSetting(key: string): Promise<string | null> { const r = await this.db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>(); return r?.value ?? null; }
  async setSetting(key: string, value: string): Promise<void> {
    await this.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, value, iso()).run();
  }
  async countRequests(tenantId: string, agentId: string, minute: string): Promise<number> {
    const r = await this.db.prepare("SELECT requests FROM usage WHERE tenant_id = ? AND agent_id = ? AND minute = ?").bind(tenantId, agentId, minute).first<{ requests: number }>();
    return r?.requests ?? 0;
  }
  async incrementRequests(tenantId: string, agentId: string, minute: string): Promise<void> {
    await this.db.prepare("INSERT INTO usage (tenant_id, agent_id, minute, requests) VALUES (?,?,?,1) ON CONFLICT(tenant_id, agent_id, minute) DO UPDATE SET requests = requests + 1").bind(tenantId, agentId, minute).run();
  }
  async purgeUsage(olderThanMinute: string): Promise<void> { await this.db.prepare("DELETE FROM usage WHERE minute < ?").bind(olderThanMinute).run(); }
}

export interface JobEventLike { id: number; job_id: string; worker_id?: string | null; event_type: string; stage?: string | null; percent?: number | null; message: string; metadata_json?: string | null; created_at: string }
