import type { ArtifactRecord, JobRecord, ProductionManifest, QcReport, VideoProject, WorkerInfo } from "@renderkitfram/core";

export interface AuditLogEntry {
  id: number;
  jobId: string | null;
  eventType: string;
  actor: string;
  message: string;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

function rowToJob(row: Record<string, unknown>): JobRecord {
  return {
    jobId: String(row.job_id),
    projectId: String(row.project_id),
    tenantId: String(row.tenant_id),
    agentId: String(row.agent_id),
    title: String(row.title),
    status: row.status as JobRecord["status"],
    priority: row.priority as JobRecord["priority"],
    progress: JSON.parse(String(row.progress_json)),
    manifest: JSON.parse(String(row.manifest_json)) as ProductionManifest,
    assignedWorkers: JSON.parse(String(row.assigned_workers_json || "[]")),
    artifacts: JSON.parse(String(row.artifacts_json || "[]")) as ArtifactRecord[],
    qcReport: row.qc_report_json ? (JSON.parse(String(row.qc_report_json)) as QcReport) : undefined,
    errorDetails: row.error_details_json ? JSON.parse(String(row.error_details_json)) : undefined,
    retryCount: Number(row.retry_count ?? 0),
    maxRetries: Number(row.max_retries ?? 3),
    publishingStatus: row.publishing_status as JobRecord["publishingStatus"],
    releaseUrl: row.release_url ? String(row.release_url) : undefined,
    galleryUrl: row.gallery_url ? String(row.gallery_url) : undefined,
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    startedAt: row.started_at ? String(row.started_at) : undefined,
    completedAt: row.completed_at ? String(row.completed_at) : undefined
  };
}

export class GatewayDb {
  constructor(private readonly db: D1Database) {}

  async saveProject(project: VideoProject): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO projects
         (project_id, tenant_id, title, brief, style, duration_seconds, profiles_json, manifest_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        project.projectId,
        project.tenantId,
        project.title,
        project.brief,
        project.style,
        project.durationSeconds,
        JSON.stringify(project.profiles),
        JSON.stringify(project.manifest),
        project.createdAt,
        project.updatedAt
      )
      .run();
  }

  async getProject(projectId: string): Promise<VideoProject | null> {
    const row = await this.db
      .prepare("SELECT * FROM projects WHERE project_id = ?")
      .bind(projectId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      projectId: String(row.project_id),
      tenantId: String(row.tenant_id),
      title: String(row.title),
      brief: String(row.brief),
      style: String(row.style),
      durationSeconds: Number(row.duration_seconds),
      profiles: JSON.parse(String(row.profiles_json)),
      manifest: JSON.parse(String(row.manifest_json)),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at)
    };
  }

  async getJobByIdempotencyKey(key: string): Promise<JobRecord | null> {
    const row = await this.db
      .prepare("SELECT * FROM jobs WHERE idempotency_key = ?")
      .bind(key)
      .first<Record<string, unknown>>();
    return row ? rowToJob(row) : null;
  }

  async createJob(job: JobRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO jobs (
          job_id, project_id, tenant_id, agent_id, title, status, priority,
          progress_json, manifest_json, assigned_workers_json, artifacts_json,
          qc_report_json, error_details_json, retry_count, max_retries,
          publishing_status, release_url, gallery_url, idempotency_key,
          created_at, updated_at, started_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        job.jobId,
        job.projectId,
        job.tenantId,
        job.agentId,
        job.title,
        job.status,
        job.priority,
        JSON.stringify(job.progress),
        JSON.stringify(job.manifest),
        JSON.stringify(job.assignedWorkers),
        JSON.stringify(job.artifacts),
        job.qcReport ? JSON.stringify(job.qcReport) : null,
        job.errorDetails ? JSON.stringify(job.errorDetails) : null,
        job.retryCount,
        job.maxRetries,
        job.publishingStatus,
        job.releaseUrl ?? null,
        job.galleryUrl ?? null,
        job.idempotencyKey ?? null,
        job.createdAt,
        job.updatedAt,
        job.startedAt ?? null,
        job.completedAt ?? null
      )
      .run();
  }

  async updateJob(job: JobRecord): Promise<void> {
    job.updatedAt = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE jobs SET
          status = ?,
          progress_json = ?,
          assigned_workers_json = ?,
          artifacts_json = ?,
          qc_report_json = ?,
          error_details_json = ?,
          retry_count = ?,
          publishing_status = ?,
          release_url = ?,
          gallery_url = ?,
          updated_at = ?,
          started_at = ?,
          completed_at = ?
         WHERE job_id = ?`
      )
      .bind(
        job.status,
        JSON.stringify(job.progress),
        JSON.stringify(job.assignedWorkers),
        JSON.stringify(job.artifacts),
        job.qcReport ? JSON.stringify(job.qcReport) : null,
        job.errorDetails ? JSON.stringify(job.errorDetails) : null,
        job.retryCount,
        job.publishingStatus,
        job.releaseUrl ?? null,
        job.galleryUrl ?? null,
        job.updatedAt,
        job.startedAt ?? null,
        job.completedAt ?? null,
        job.jobId
      )
      .run();
  }

  async getJob(jobId: string): Promise<JobRecord | null> {
    const row = await this.db
      .prepare("SELECT * FROM jobs WHERE job_id = ?")
      .bind(jobId)
      .first<Record<string, unknown>>();
    return row ? rowToJob(row) : null;
  }

  async listJobs(limit = 20, status?: string): Promise<JobRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, limit));
    const res = status
      ? await this.db
          .prepare("SELECT * FROM jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?")
          .bind(status.toUpperCase(), safeLimit)
          .all<Record<string, unknown>>()
      : await this.db
          .prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?")
          .bind(safeLimit)
          .all<Record<string, unknown>>();
    return (res.results || []).map(rowToJob);
  }

  async upsertWorkers(workers: WorkerInfo[]): Promise<void> {
    for (const w of workers) {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO workers
           (worker_id, sandbox_id, name, role, state, vcpus, mem_mib, disk_gib, capabilities_json, current_job_id, last_heartbeat_at, provider)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          w.workerId,
          w.sandboxId ?? null,
          w.name,
          w.role,
          w.state,
          w.vcpus,
          w.memMiB,
          w.diskGiB,
          JSON.stringify(w.capabilities),
          w.currentJobId ?? null,
          w.lastHeartbeatAt,
          w.provider
        )
        .run();
    }
  }

  async listWorkers(): Promise<WorkerInfo[]> {
    const res = await this.db.prepare("SELECT * FROM workers ORDER BY worker_id ASC").all<Record<string, unknown>>();
    return (res.results || []).map((row) => ({
      workerId: String(row.worker_id),
      sandboxId: row.sandbox_id ? String(row.sandbox_id) : undefined,
      name: String(row.name),
      role: row.role as WorkerInfo["role"],
      state: row.state as WorkerInfo["state"],
      vcpus: Number(row.vcpus),
      memMiB: Number(row.mem_mib),
      diskGiB: Number(row.disk_gib),
      capabilities: JSON.parse(String(row.capabilities_json || "[]")),
      currentJobId: row.current_job_id ? String(row.current_job_id) : undefined,
      lastHeartbeatAt: String(row.last_heartbeat_at),
      provider: row.provider as WorkerInfo["provider"]
    }));
  }

  async appendLog(
    jobId: string | null,
    eventType: string,
    actor: string,
    message: string,
    metadata?: Record<string, unknown>
  ): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO audit_logs (job_id, event_type, actor, message, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .bind(jobId, eventType, actor, message, metadata ? JSON.stringify(metadata) : null, new Date().toISOString())
      .run();
  }

  async getLogs(jobId?: string, limit = 50): Promise<AuditLogEntry[]> {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const res = jobId
      ? await this.db
          .prepare("SELECT * FROM audit_logs WHERE job_id = ? ORDER BY id DESC LIMIT ?")
          .bind(jobId, safeLimit)
          .all<Record<string, unknown>>()
      : await this.db
          .prepare("SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?")
          .bind(safeLimit)
          .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      id: Number(r.id),
      jobId: r.job_id ? String(r.job_id) : null,
      eventType: String(r.event_type),
      actor: String(r.actor),
      message: String(r.message),
      metadata: r.metadata_json ? JSON.parse(String(r.metadata_json)) : null,
      createdAt: String(r.created_at)
    }));
  }

  async healthCheck(): Promise<{ ok: boolean; jobCount: number; message: string }> {
    try {
      const row = await this.db.prepare("SELECT COUNT(*) AS cnt FROM jobs").first<{ cnt: number }>();
      return { ok: true, jobCount: Number(row?.cnt ?? 0), message: "D1 database healthy." };
    } catch (err) {
      return { ok: false, jobCount: 0, message: err instanceof Error ? err.message : "D1 unavailable" };
    }
  }
}
