-- renderkitfram D1 Schema v3.1 — Instabox key ring: several Instabox API keys may be configured at once (the
-- Worker secret INSTABOX_API_KEY stays as the implicit "env" key and needs no row). Each key belongs to one
-- Instabox workspace with its own plan and card gate, so status is tracked per key. The secret is stored
-- AES-256-GCM encrypted (key derived from WORKER_CALLBACK_SECRET through HKDF), never in plaintext; the
-- SHA-256 of the secret only serves to refuse adding the same key twice.
CREATE TABLE IF NOT EXISTS instabox_keys (
  key_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  org_id TEXT,
  secret_enc TEXT NOT NULL,                 -- base64(iv) "." base64(ciphertext+tag), AAD = key_id
  key_hash TEXT NOT NULL UNIQUE,            -- sha256(secret) — duplicate detection only
  key_prefix TEXT NOT NULL,                 -- "ibk_abcd…wxy" for display
  orgs_json TEXT NOT NULL DEFAULT '[]',     -- workspaces the key reaches [{id,name,tier,cardRequired,maxMachines}]
  tier TEXT,
  card_required INTEGER,                    -- null: unknown
  max_machines INTEGER,
  machine_count INTEGER NOT NULL DEFAULT 0,
  running_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | ok | card_blocked | invalid | payment_blocked | error | unavailable
  status_message TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,      -- higher = tried first
  last_error TEXT,
  last_checked_at TEXT,
  last_used_at TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'admin',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_instabox_keys_enabled ON instabox_keys(enabled, status, priority);
