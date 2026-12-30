-- renderkitfram D1 Schema v2.0.0
-- Control plane v2: agent registry (hashed keys, scopes, tenant isolation, rate limits), external
-- workers, job leases/heartbeats/checkpoints, event log, artifacts, GitHub Release registry, usage.

-- jobs: scheduling, execution and recovery columns
ALTER TABLE jobs ADD COLUMN required_capabilities_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE jobs ADD COLUMN qc_reports_json TEXT; -- per-profile QC reports (v1's qc_report_json stays for the single-report view)
ALTER TABLE jobs ADD COLUMN assigned_worker_id TEXT;
ALTER TABLE jobs ADD COLUMN executor TEXT NOT NULL DEFAULT 'instabox';
ALTER TABLE jobs ADD COLUMN sandbox_id TEXT;
ALTER TABLE jobs ADD COLUMN lease_until TEXT;
ALTER TABLE jobs ADD COLUMN last_heartbeat_at TEXT;
ALTER TABLE jobs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN checkpoint_json TEXT;
ALTER TABLE jobs ADD COLUMN stage_history_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN release_tag TEXT;
ALTER TABLE jobs ADD COLUMN gallery_published INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN resource_usage_json TEXT;
ALTER TABLE jobs ADD COLUMN queue_deadline_at TEXT;
CREATE INDEX IF NOT EXISTS idx_jobs_claim ON jobs(status, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_lease ON jobs(lease_until);

-- projects: creative inputs v2
ALTER TABLE projects ADD COLUMN genre TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN fps INTEGER NOT NULL DEFAULT 60;
ALTER TABLE projects ADD COLUMN scenes_json TEXT;
ALTER TABLE projects ADD COLUMN script_json TEXT;
ALTER TABLE projects ADD COLUMN visual_system TEXT;
ALTER TABLE projects ADD COLUMN palette_json TEXT;
ALTER TABLE projects ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_idem ON projects(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- agents: API credentials are stored only as SHA-256 hashes with a display prefix
CREATE TABLE IF NOT EXISTS agents (
  agent_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  max_concurrent_jobs INTEGER NOT NULL DEFAULT 2,
  rate_per_minute INTEGER NOT NULL DEFAULT 60,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  created_by TEXT NOT NULL DEFAULT 'system'
);
CREATE INDEX IF NOT EXISTS idx_agents_tenant ON agents(tenant_id);

-- workers: pull-based production workers (Instabox sandboxes or external self-hosted daemons)
DROP TABLE IF EXISTS workers;
CREATE TABLE workers (
  worker_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  kind TEXT NOT NULL DEFAULT 'external',
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'general',
  state TEXT NOT NULL DEFAULT 'starting',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  max_concurrency INTEGER NOT NULL DEFAULT 1,
  active_jobs INTEGER NOT NULL DEFAULT 0,
  current_job_id TEXT,
  sandbox_id TEXT,
  machine_name TEXT,
  vcpus INTEGER NOT NULL DEFAULT 0,
  mem_mib INTEGER NOT NULL DEFAULT 0,
  disk_gib INTEGER NOT NULL DEFAULT 0,
  key_hash TEXT,
  key_prefix TEXT,
  engine_json TEXT,
  last_heartbeat_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workers_heartbeat ON workers(last_heartbeat_at);

-- artifacts: finished outputs and where they live
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  profile_id TEXT,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT,
  url TEXT,
  storage_backend TEXT NOT NULL DEFAULT 'github_release',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_job ON artifacts(job_id, kind);

-- job_events: append-only progress / stage log returned by get_render_logs
CREATE TABLE IF NOT EXISTS job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  worker_id TEXT,
  event_type TEXT NOT NULL,
  stage TEXT,
  percent REAL,
  message TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id, id);

-- releases: GitHub Releases used as video storage (controlled through MCP)
CREATE TABLE IF NOT EXISTS releases (
  tag TEXT PRIMARY KEY,
  job_id TEXT,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT,
  asset_count INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  draft INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

-- settings: runtime switches the admin can flip (e.g. executor mode)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- usage: per-minute request counters for agent rate limits (rows expire logically)
CREATE TABLE IF NOT EXISTS usage (
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  minute TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, agent_id, minute)
);
