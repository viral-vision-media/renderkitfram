import type { AgentRecord } from "@renderkitfram/core";
import { RenderKitError } from "@renderkitfram/core";
import { ControlPlaneDb } from "./db.ts";
import type { AuthContext, Env } from "./types.ts";

export const KEY_PREFIX_AGENT = "rkf_agent_";
export const KEY_PREFIX_WORKER = "rkf_worker_";

/** Every scope an agent can be granted. `admin` implies everything. */
export const SCOPES = [
  "projects:write", "projects:read", "jobs:write", "jobs:read", "jobs:cancel", "jobs:retry", "publish:write", "releases:write", "workers:read", "workers:write", "admin"
] as const;
export type Scope = (typeof SCOPES)[number];

const TOKEN_RE = /^rkf_(agent|worker)_[a-z0-9]+_[A-Za-z0-9_-]{16,}$/;

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomId(prefix: string, bytes = 6): string {
  const raw = Array.from(crypto.getRandomValues(new Uint8Array(bytes))).map((b) => b.toString(36).padStart(2, "0")).join("");
  return `${prefix}_${raw}`;
}

export function newKey(kind: "agent" | "worker", id: string): string {
  const secret = Array.from(crypto.getRandomValues(new Uint8Array(24))).map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 40);
  return `rkf_${kind}_${id.replace(/[^a-z0-9]/gi, "").slice(0, 14)}_${secret}`;
}

export function keyPrefix(key: string): string {
  const parts = key.split("_");
  return `${parts.slice(0, 3).join("_")}…${key.slice(-4)}`;
}

export async function newAgentRecord(input: { name: string; tenantId: string; scopes: string[]; isAdmin?: boolean; createdBy: string; maxConcurrentJobs?: number; ratePerMinute?: number }): Promise<{ agent: AgentRecord; key: string }> {
  const agentId = randomId("ag");
  const key = newKey("agent", agentId);
  const agent: AgentRecord = {
    agentId, tenantId: input.tenantId, name: input.name, keyHash: await sha256Hex(key), keyPrefix: keyPrefix(key),
    scopes: input.isAdmin ? [...SCOPES] : Array.from(new Set(input.scopes)), isAdmin: Boolean(input.isAdmin),
    maxConcurrentJobs: input.maxConcurrentJobs ?? 2, ratePerMinute: input.ratePerMinute ?? 60, createdAt: new Date().toISOString(), createdBy: input.createdBy
  };
  return { agent, key };
}

export function extractKey(request: Request): string | null {
  const header = request.headers.get("Authorization") || request.headers.get("X-API-Key") || "";
  if (header.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  return header.trim() || null;
}

/**
 * Resolve the caller. Order: exact-match legacy admin token (env secret, never stored in D1) → agents
 * table by SHA-256 hash → reject. A revoked agent, unknown key, or malformed key is 401.
 */
export async function authenticate(request: Request, db: ControlPlaneDb, env: Env): Promise<AuthContext> {
  const key = extractKey(request);
  if (!key) throw new RenderKitError("AUTH_REQUIRED", "Missing API key. Send `Authorization: Bearer <rkf_agent_…>` (create one with admin_create_agent).", { httpStatus: 401 });
  const adminToken = env.AGENT_TOKEN || env.ADMIN_TOKEN || env.MCP_AUTH_TOKEN;
  if (adminToken && timingSafeEqual(key, adminToken)) {
    return { agentId: "admin", tenantId: "default", name: "admin", scopes: [...SCOPES], isAdmin: true, via: "admin", maxConcurrentJobs: 50, ratePerMinute: 600 };
  }
  if (!TOKEN_RE.test(key)) throw new RenderKitError("AUTH_REQUIRED", "Malformed API key.", { httpStatus: 401 });
  const hash = await sha256Hex(key);
  const agent = await db.getAgentByKeyHash(hash);
  if (!agent) throw new RenderKitError("AUTH_REQUIRED", "Unknown API key.", { httpStatus: 401 });
  if (agent.revokedAt) throw new RenderKitError("AUTH_REQUIRED", `Agent "${agent.name}" was revoked at ${agent.revokedAt}.`, { httpStatus: 401 });
  const minute = new Date().toISOString().slice(0, 16);
  const used = await db.countRequests(agent.tenantId, agent.agentId, minute);
  if (used >= agent.ratePerMinute) {
    throw new RenderKitError("RATE_LIMITED", `Rate limit exceeded: ${agent.ratePerMinute} requests/minute for agent "${agent.name}".`, { httpStatus: 429, retryable: true, details: { retryAfterSeconds: 60 } });
  }
  await db.incrementRequests(agent.tenantId, agent.agentId, minute);
  await db.touchAgent(agent.agentId);
  return { agentId: agent.agentId, tenantId: agent.tenantId, name: agent.name, scopes: agent.scopes, isAdmin: agent.isAdmin, via: "agent", maxConcurrentJobs: agent.maxConcurrentJobs, ratePerMinute: agent.ratePerMinute };
}

/** A write/cancel/retry grant implies reading the same resource family. */
const IMPLIES_READ: Partial<Record<Scope, Scope[]>> = { "jobs:read": ["jobs:write", "jobs:cancel", "jobs:retry"], "projects:read": ["projects:write"], "workers:read": ["workers:write"] };

export function requireScope(ctx: AuthContext, scope: Scope): void {
  if (ctx.isAdmin || ctx.scopes.includes("admin") || ctx.scopes.includes(scope) || (IMPLIES_READ[scope] || []).some((s) => ctx.scopes.includes(s))) return;
  throw new RenderKitError("FORBIDDEN", `Agent "${ctx.name}" lacks the required scope "${scope}".`, { httpStatus: 403 });
}

export function adminOnly(ctx: AuthContext): void {
  if (!ctx.isAdmin) throw new RenderKitError("FORBIDDEN", "Administrator credentials are required for this operation.", { httpStatus: 403 });
}

/**
 * Worker endpoint auth. The daemon sends only `Authorization: Bearer <rkf_worker_…>`; the worker identity
 * is resolved from the key's SHA-256 (events do not carry a worker id). The legacy shared
 * WORKER_CALLBACK_SECRET still authenticates self-hosted test workers, which then state their id.
 */
export async function authenticateWorker(key: string | null, claimedWorkerId: string | null, db: ControlPlaneDb, env: Env): Promise<string> {
  if (!key) throw new RenderKitError("AUTH_REQUIRED", "Missing worker key (Authorization: Bearer rkf_worker_…).", { httpStatus: 401 });
  if (env.WORKER_CALLBACK_SECRET && timingSafeEqual(key, env.WORKER_CALLBACK_SECRET)) {
    if (!claimedWorkerId) throw new RenderKitError("AUTH_REQUIRED", "workerId is required with the shared worker secret.", { httpStatus: 401 });
    return claimedWorkerId;
  }
  if (!TOKEN_RE.test(key) && !key.startsWith("rkf_worker_")) throw new RenderKitError("AUTH_REQUIRED", "Malformed worker key.", { httpStatus: 401 });
  const hash = await sha256Hex(key);
  const row = await db.db.prepare("SELECT worker_id, revoked_at FROM workers WHERE key_hash = ? LIMIT 1").bind(hash).first<{ worker_id: string; revoked_at: string | null }>();
  if (!row) throw new RenderKitError("AUTH_REQUIRED", "Unknown worker key. Register the worker first (register_worker).", { httpStatus: 401 });
  if (row.revoked_at) throw new RenderKitError("AUTH_REQUIRED", `Worker "${row.worker_id}" was revoked.`, { httpStatus: 401 });
  if (claimedWorkerId && claimedWorkerId !== row.worker_id) throw new RenderKitError("AUTH_REQUIRED", "Worker key does not belong to the claimed worker id.", { httpStatus: 401 });
  return row.worker_id;
}

export async function workerKeyHash(key: string): Promise<string> { return sha256Hex(key); }

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

