import type { AgentRecord, ArtifactRecord, AuditLogEntry, JobRecord, JobStatus, ProductionManifest, VideoProject, WorkerInfo } from "@renderkitfram/core";

/** Cloudflare bindings (wrangler.toml + secrets). Secrets never appear in [vars]. */
export interface Env {
  DB: D1Database;
  JOB_QUEUE: Queue<QueueMessage>;
  ASSETS?: Fetcher;
  // secrets (wrangler secret put) — all optional at the type level so tests can run with miniflare
  ADMIN_TOKEN?: string;          // legacy single-admin token; agents table is the primary auth
  MCP_AUTH_TOKEN?: string;       // legacy alias of ADMIN_TOKEN
  AGENT_TOKEN?: string;          // bootstrap agent token (migration) — hashed into agents table
  INSTABOX_API_KEY?: string;       // implicit key of the Instabox key ring (more keys live in D1: instabox_keys)
  INSTABOX_KEY_ENC_SECRET?: string; // optional: seals stored Instabox keys (default: derived from WORKER_CALLBACK_SECRET)
  ADMIN_ORIGINS?: string;           // optional comma-separated extra origins allowed to call the admin REST API from a browser
  GITHUB_TOKEN?: string;
  WORKER_CALLBACK_SECRET?: string; // legacy shared secret for worker endpoints (optional)
  // vars
  PROJECT_NAME?: string;
  ENVIRONMENT?: string;
  INSTABOX_API_URL?: string;
  GITHUB_OWNER?: string;
  GITHUB_REPO?: string;
  GALLERY_URL?: string;
  DEFAULT_POOL_SIZE?: string;
  LOCKED_FPS?: string;
  EXECUTOR_MODE?: string;         // "auto" | "instabox" | "external"
  BASE_URL?: string;              // public gateway URL, e.g. https://renderkitfram-gateway.renderkitfram.workers.dev
  MAX_MANIFEST_BYTES?: string;
  STALE_HEARTBEAT_SECONDS?: string;
  QUEUE_TIMEOUT_SECONDS?: string;
}

export interface QueueMessage {
  type?: "job.submitted" | "job.requeue" | "job.cancel" | "reconcile";
  jobId?: string;
  tenantId?: string;
  attempt?: number;
}

export interface AuthContext {
  agentId: string;
  tenantId: string;
  name: string;
  scopes: string[];
  isAdmin: boolean;
  via: "agent" | "admin" | "worker" | "none";
  maxConcurrentJobs: number;
  ratePerMinute: number;
}

export interface DbJobRow {
  job_id: string; project_id: string; tenant_id: string; agent_id: string; title: string; status: JobStatus; priority: string;
  progress_json: string; manifest_json: string; required_capabilities_json: string; assigned_workers_json: string; assigned_worker_id?: string | null;
  executor?: string | null; sandbox_id?: string | null; artifacts_json: string; qc_reports_json?: string | null; error_details_json?: string | null;
  retry_count: number; max_retries: number; attempts?: number | null; publishing_status: string; release_url?: string | null; release_tag?: string | null;
  gallery_url?: string | null; gallery_published?: number | null; idempotency_key?: string | null; lease_until?: string | null; last_heartbeat_at?: string | null;
  cancel_requested?: number | null; checkpoint_json?: string | null; stage_history_json?: string | null; resource_usage_json?: string | null; queue_deadline_at?: string | null;
  created_at: string; updated_at: string; started_at?: string | null; completed_at?: string | null;
}

export interface DbWorkerRow {
  worker_id: string; tenant_id: string; kind: string; name: string; role: string; state: string; capabilities_json: string; max_concurrency: number;
  active_jobs: number; current_job_id?: string | null; sandbox_id?: string | null; machine_name?: string | null; vcpus: number; mem_mib: number; disk_gib: number;
  key_hash?: string | null; key_prefix?: string | null; engine_json?: string | null; last_heartbeat_at: string; created_at: string; revoked_at?: string | null;
}

export interface DbAgentRow {
  agent_id: string; tenant_id: string; name: string; key_hash: string; key_prefix: string; scopes_json: string; is_admin: number;
  max_concurrent_jobs: number; rate_per_minute: number; revoked_at?: string | null; created_at: string; last_used_at?: string | null; created_by: string;
}

export interface DbProjectRow {
  project_id: string; tenant_id: string; title: string; brief: string; style: string; duration_seconds: number; profiles_json: string; manifest_json: string;
  created_at: string; updated_at: string; genre?: string | null; fps?: number | null; scenes_json?: string | null; script_json?: string | null;
  visual_system?: string | null; palette_json?: string | null; idempotency_key?: string | null;
}

export interface DbArtifactRow {
  id: string; job_id: string; tenant_id: string; profile_id?: string | null; kind: string; filename: string; mime_type: string; size_bytes: number;
  sha256?: string | null; url?: string | null; storage_backend: string; created_at: string; meta_json?: string | null;
}

export interface JobEventRow { id: number; job_id: string; worker_id?: string | null; event_type: string; stage?: string | null; percent?: number | null; message: string; metadata_json?: string | null; created_at: string }

export type { AgentRecord, ArtifactRecord, AuditLogEntry, JobRecord, JobStatus, ProductionManifest, VideoProject, WorkerInfo };

/** Poll request body from a production worker daemon. */
export interface WorkerPollBody { workerId: string; name?: string; capabilities: string[]; role?: string; maxConcurrency?: number; load?: number; engine?: Record<string, unknown>; metadata?: Record<string, unknown> }
export interface WorkerPollResponse { job?: { jobId: string; manifest: ProductionManifest; attempt: number; checkpoint?: Record<string, unknown>; leaseSeconds: number }; cancel: boolean; heartbeatSeconds: number }
export interface WorkerEventBody { workerId?: string; type?: string; stage?: string; percent?: number; message?: string; eventType?: string; checkpoint?: Record<string, unknown>; stageStatus?: JobStatus; metadata?: Record<string, unknown>; completedChunks?: number; totalChunks?: number; completedFormats?: string[] }
export interface WorkerDoneBody { workerId?: string; status: string; success?: boolean; report?: Record<string, unknown>; checkpoint?: Record<string, unknown>; qcReports?: Record<string, unknown>; errorDetails?: { code?: string; message?: string; stage?: string; retryable?: boolean }; resourceUsage?: Record<string, unknown>; artifacts?: Array<{ kind: string; profileId?: string; filename: string; url?: string; sha256?: string; sizeBytes?: number; qc?: Record<string, unknown>; localPath?: string }> }
