-- renderkitfram D1 Schema v1.0.0
-- Persistent control-plane state for projects, jobs, artifacts, workers, and audit logs.

CREATE TABLE IF NOT EXISTS projects (
  project_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  style TEXT NOT NULL,
  duration_seconds REAL NOT NULL,
  profiles_json TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  job_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  agent_id TEXT NOT NULL DEFAULT 'anonymous',
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  progress_json TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  assigned_workers_json TEXT NOT NULL DEFAULT '[]',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  qc_report_json TEXT,
  error_details_json TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  publishing_status TEXT NOT NULL DEFAULT 'pending',
  release_url TEXT,
  gallery_url TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs(project_id);
CREATE INDEX IF NOT EXISTS idx_jobs_tenant ON jobs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);

CREATE TABLE IF NOT EXISTS workers (
  worker_id TEXT PRIMARY KEY,
  sandbox_id TEXT,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  state TEXT NOT NULL,
  vcpus INTEGER NOT NULL DEFAULT 4,
  mem_mib INTEGER NOT NULL DEFAULT 8192,
  disk_gib INTEGER NOT NULL DEFAULT 20,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  current_job_id TEXT,
  last_heartbeat_at TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'instabox'
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_job ON audit_logs(job_id, created_at DESC);
