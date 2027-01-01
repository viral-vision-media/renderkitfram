import type { InstaboxLimits } from "@renderkitfram/instabox";
import { InstaboxClient, InstaboxKeyRing, instaboxKeyPrefix, looksLikeInstaboxKey, outcomeFromError, type InstaboxHealthReport, type InstaboxKeyCandidate, type KeyRingOutcome, type InstaboxKeySource, type InstaboxKeyStatus, type InstaboxMachine } from "@renderkitfram/instabox";
import { RenderKitError } from "@renderkitfram/core";
import { sha256Hex } from "./auth.ts";
import { ControlPlaneDb, iso, parse } from "./db.ts";
import type { Env } from "./types.ts";

/** The Worker secret acts as an implicit key that needs no row. */
export const ENV_KEY_ID = "env";
const ENV_STATUS_SETTING = "instabox.envKeyStatus";
/** Durable statuses are refreshed at most this often unless forced. */
export const KEY_STATUS_TTL_MS = 10 * 60_000;
const HARD_STATUSES = new Set<InstaboxKeyStatus>(["invalid", "payment_blocked", "card_blocked", "ok"]);

export interface DbInstaboxKeyRow {
  key_id: string; label: string; org_id: string | null; secret_enc: string; key_hash: string; key_prefix: string; orgs_json: string;
  tier: string | null; card_required: number | null; max_machines: number | null; machine_count: number; running_count: number;
  status: InstaboxKeyStatus; status_message: string | null; enabled: number; priority: number; last_error: string | null; last_checked_at: string | null;
  last_used_at: string | null; fail_count: number; created_at: string; created_by: string; updated_at: string;
}

/** What an admin sees — never the secret. */
export interface InstaboxKeyPublicView {
  keyId: string; label: string; keyPrefix: string; orgId: string | null; orgs: Array<{ id: string; name: string; tier?: string | null; cardRequired: boolean | null; maxMachines: number | null }>;
  tier: string | null; cardRequired: boolean | null; maxMachines: number | null; machineCount: number; runningCount: number;
  status: InstaboxKeyStatus; statusMessage: string | null; enabled: boolean; priority: number; lastError: string | null;
  lastCheckedAt: string | null; lastUsedAt: string | null; failCount: number; createdAt: string; updatedAt: string; source: "gallery" | "worker-secret";
}

export interface EnvKeyStatusCache {
  status: InstaboxKeyStatus; message?: string | null; at: number; orgId?: string; tier?: string | null; cardRequired?: boolean | null;
  limits?: InstaboxLimits | null; machineCount?: number; runningCount?: number; orgs?: InstaboxKeyPublicView["orgs"];
  lastUsedAt?: string; lastError?: string | null; failCount?: number;
}

export interface InstaboxKeySummary {
  total: number; enabled: number; ok: number; cardBlocked: number; invalid: number; paymentBlocked: number; pending: number;
  /** Keys that can provision a sandbox right now. */
  canCreate: number; machineCount: number; runningCount: number; maxMachines: number | null; cardRequired: boolean | null; checkedAt: string | null;
}

// ---- encryption at rest ------------------------------------------------------------------

const aesCache = new Map<string, Promise<CryptoKey>>();

/** AES-256-GCM key derived (HKDF-SHA-256) from a gateway secret; `INSTABOX_KEY_ENC_SECRET` wins, else the Worker secret. */
async function encryptionKey(env: Env): Promise<CryptoKey | null> {
  const secret = env.INSTABOX_KEY_ENC_SECRET || env.WORKER_CALLBACK_SECRET || env.AGENT_TOKEN;
  if (!secret) return null;
  let pending = aesCache.get(secret);
  if (!pending) {
    pending = (async () => {
      const ikm = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("renderkitfram/instabox-keyring"), info: new TextEncoder().encode("aes-256-gcm/v1") },
        ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
      );
    })();
    aesCache.set(secret, pending);
    pending.catch(() => aesCache.delete(secret));
  }
  return pending;
}

const b64encode = (bytes: Uint8Array): string => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
function b64decode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
/** Workspaces as the public view types them (no undefined members). */
function normOrgs(orgs: InstaboxHealthReport["orgs"] | InstaboxKeyPublicView["orgs"] | undefined): InstaboxKeyPublicView["orgs"] {
  return (orgs || []).map((o) => ({ id: o.id, name: o.name, tier: o.tier ?? null, cardRequired: o.cardRequired ?? null, maxMachines: o.maxMachines ?? null }));
}

export async function sealSecret(plain: string, aad: string, key: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad), tagLength: 128 }, key, new TextEncoder().encode(plain)));
  return `${b64encode(iv)}.${b64encode(ct)}`;
}
export async function openSecret(sealed: string, aad: string, key: CryptoKey): Promise<string> {
  const [ivB64, ctB64] = sealed.split(".");
  if (!ivB64 || !ctB64) throw new RenderKitError("STORAGE_ERROR", "Stored Instabox key is malformed; remove and add it again.");
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64decode(ivB64), additionalData: new TextEncoder().encode(aad), tagLength: 128 }, key, b64decode(ctB64));
    return new TextDecoder().decode(plain);
  } catch {
    throw new RenderKitError("STORAGE_ERROR", "Stored Instabox key cannot be decrypted (the gateway secret it was sealed with was rotated). Remove and add it again.", { details: { actionUrl: "https://dashboard.instabox.sh/api-keys" } });
  }
}

// ---- helpers ------------------------------------------------------------------------------

export function statusFromReport(h: InstaboxHealthReport): { status: InstaboxKeyStatus; message: string } {
  if (!h.ok || !h.authenticated) {
    if (h.errorCode === "INSTABOX_KEY_INVALID") return { status: "invalid", message: h.message };
    if (h.errorCode === "INSTABOX_PAYMENT_REQUIRED") return { status: "payment_blocked", message: h.message };
    return { status: "error", message: h.message };
  }
  if (h.cardRequired) {
    return { status: "card_blocked", message: h.machineCount > 0
      ? `Workspace "${h.orgId}" must add a verification card before more sandboxes can be created; its ${h.machineCount} existing machine(s) keep working. Add a card (no charge): https://dashboard.instabox.sh/card`
      : `This Instabox workspace must add a verification card before any sandbox can be created (no charge): https://dashboard.instabox.sh/card` };
  }
  return { status: "ok", message: h.message };
}

function rowView(r: DbInstaboxKeyRow): InstaboxKeyPublicView {
  return {
    keyId: r.key_id, label: r.label, keyPrefix: r.key_prefix, orgId: r.org_id, orgs: parse<InstaboxKeyPublicView["orgs"]>(r.orgs_json, []), tier: r.tier, cardRequired: r.card_required === null || r.card_required === undefined ? null : Boolean(r.card_required),
    maxMachines: r.max_machines, machineCount: r.machine_count, runningCount: r.running_count, status: r.status, statusMessage: r.status_message, enabled: Boolean(r.enabled), priority: r.priority,
    lastError: r.last_error, lastCheckedAt: r.last_checked_at, lastUsedAt: r.last_used_at, failCount: r.fail_count, createdAt: r.created_at, updatedAt: r.updated_at, source: "gallery"
  };
}

const HARD_ONLY = (status: InstaboxKeyStatus): InstaboxKeyStatus | null => (HARD_STATUSES.has(status) ? status : null);

export function summarizeKeys(views: InstaboxKeyPublicView[]): InstaboxKeySummary {
  const enabled = views.filter((v) => v.enabled);
  const ok = enabled.filter((v) => v.status === "ok").length;
  const cardBlocked = enabled.filter((v) => v.status === "card_blocked").length;
  const invalid = enabled.filter((v) => v.status === "invalid").length;
  const paymentBlocked = enabled.filter((v) => v.status === "payment_blocked").length;
  const pending = enabled.filter((v) => v.status === "pending" || v.status === "error" || v.status === "unavailable").length;
  const canCreate = ok + pending;
  const maxes = enabled.map((v) => v.maxMachines).filter((n): n is number => typeof n === "number");
  return {
    total: views.length, enabled: enabled.length, ok, cardBlocked, invalid, paymentBlocked, pending, canCreate,
    machineCount: enabled.reduce((n, v) => n + v.machineCount, 0), runningCount: enabled.reduce((n, v) => n + v.runningCount, 0),
    maxMachines: maxes.length ? maxes.reduce((a, b) => a + b, 0) : null,
    cardRequired: enabled.length > 0 && canCreate === 0 && cardBlocked > 0 ? true : null,
    checkedAt: enabled.map((v) => v.lastCheckedAt).filter((s): s is string => Boolean(s)).sort().at(-1) || null
  };
}

// ---- store -------------------------------------------------------------------------------

/**
 * Instabox key ring store: rows in D1 (encrypted secrets) plus the Worker secret as the implicit "env" key.
 * Every gateway component that talks to Instabox gets its client from here, so key choice, validation and
 * status are in one place.
 */
export class InstaboxKeyStore {
  private ringInstance: InstaboxKeyRing | null = null;

  constructor(readonly env: Env, readonly db: ControlPlaneDb) {}

  get apiUrl(): string { return this.env.INSTABOX_API_URL || "https://api.instabox.sh"; }
  get envConfigured(): boolean { return Boolean(this.env.INSTABOX_API_KEY && this.env.INSTABOX_API_KEY.trim()); }

  async count(): Promise<number> {
    const r = await this.db.db.prepare("SELECT COUNT(*) AS n FROM instabox_keys").first<{ n: number }>().catch(() => ({ n: 0 }));
    return r?.n ?? 0;
  }
  /** Anything configured at all (secret or rows)? */
  async configured(): Promise<boolean> { return this.envConfigured || (await this.count()) > 0; }

  async rows(): Promise<DbInstaboxKeyRow[]> {
    const { results } = await this.db.db.prepare("SELECT * FROM instabox_keys ORDER BY priority DESC, created_at ASC").all<DbInstaboxKeyRow>();
    return results || [];
  }
  async row(keyId: string): Promise<DbInstaboxKeyRow | null> {
    if (keyId === ENV_KEY_ID) return null;
    return this.db.db.prepare("SELECT * FROM instabox_keys WHERE key_id = ?").bind(keyId).first<DbInstaboxKeyRow>();
  }

  async envStatus(): Promise<EnvKeyStatusCache | null> {
    if (!this.envConfigured) return null;
    const s = await this.db.getSetting(ENV_STATUS_SETTING).catch(() => null);
    return s ? parse<EnvKeyStatusCache | null>(s, null) : null;
  }
  private async setEnvStatus(status: EnvKeyStatusCache): Promise<void> {
    await this.db.setSetting(ENV_STATUS_SETTING, JSON.stringify(status)).catch(() => undefined);
  }

  /** The implicit Worker-secret key as a ring source (status from the settings cache). */
  private async envSource(): Promise<InstaboxKeySource | null> {
    if (!this.envConfigured) return null;
    const cached = await this.envStatus();
    const fresh = cached && Date.now() - cached.at < KEY_STATUS_TTL_MS;
    return {
      keyId: ENV_KEY_ID, label: "Worker secret INSTABOX_API_KEY", apiKey: this.env.INSTABOX_API_KEY!.trim(), priority: 0, enabled: true,
      status: fresh && cached ? cached.status : "pending", statusMessage: cached?.message ?? null, orgId: cached?.orgId, tier: cached?.tier, cardRequired: cached?.cardRequired,
      limits: cached?.limits ?? null, machineCount: cached?.machineCount, runningCount: cached?.runningCount, lastCheckedAt: cached ? new Date(cached.at).toISOString() : null,
      machineIds: (await this.machineOwners()).get(ENV_KEY_ID) || []
    };
  }

  /** Decrypted keys (enabled only unless told otherwise) + the Worker-secret key, ready for the ring. */
  async sources(opts: { includeDisabled?: boolean } = {}): Promise<InstaboxKeySource[]> {
    const owners = await this.machineOwners();
    const out: InstaboxKeySource[] = [];
    const rows = await this.rows().catch(() => [] as DbInstaboxKeyRow[]);
    if (rows.length) {
      const key = await encryptionKey(this.env);
      if (key) {
        for (const r of rows) {
          if (!r.enabled && !opts.includeDisabled) continue;
          try {
            const apiKey = await openSecret(r.secret_enc, r.key_id, key);
            out.push({
              keyId: r.key_id, label: r.label, apiKey, orgId: r.org_id || undefined, priority: r.priority, enabled: Boolean(r.enabled), status: r.status, statusMessage: r.status_message,
              cardRequired: r.card_required === null ? null : Boolean(r.card_required), tier: r.tier, limits: r.max_machines === null ? null : { maxMachines: r.max_machines, maxSnapshots: 0, maxStoredGiB: 0 },
              machineCount: r.machine_count, runningCount: r.running_count, lastCheckedAt: r.last_checked_at, lastUsedAt: r.last_used_at, machineIds: owners.get(r.key_id) || []
            });
          } catch {
            // undecryptable row: surface it as invalid rather than hiding it
            out.push({ keyId: r.key_id, label: r.label, apiKey: `undecryptable-${r.key_id}` /* never a valid key: the ring skips it via status */, orgId: r.org_id || undefined, priority: r.priority, enabled: false, status: "invalid", statusMessage: "Stored secret cannot be decrypted; remove and add it again.", lastCheckedAt: r.updated_at });
          }
        }
      }
    }
    const env = await this.envSource();
    if (env) out.push(env);
    // how busy each key's sandboxes are: the ring spreads a big order over keys with idle machines
    try {
      const { results } = await this.db.db.prepare("SELECT engine_json, active_jobs FROM workers WHERE kind = 'instabox' AND sandbox_id IS NOT NULL").all<{ engine_json: string | null; active_jobs: number }>();
      const busy = new Map<string, number>();
      for (const r of results || []) {
        const keyId = (parse<Record<string, unknown>>(r.engine_json, {})).instaboxKeyId;
        if (typeof keyId !== "string") continue;
        busy.set(keyId, (busy.get(keyId) || 0) + Number(r.active_jobs || 0));
      }
      for (const s of out) s.busyJobs = busy.get(s.keyId) || 0;
    } catch { /* busy weighting is optional */ }
    return out;
  }

  /** Every configured key with a live client, best first — for tools that report across all keys. */
  async allCandidates(): Promise<InstaboxKeyCandidate[]> {
    const sources = await this.sources({ includeDisabled: false });
    return sources.map((s) => ({ source: s, client: new InstaboxClient({ apiKey: s.apiKey, apiUrl: this.apiUrl, keyId: s.keyId, label: s.label, orgId: s.orgId }) }));
  }

  ring(): InstaboxKeyRing {
    if (!this.ringInstance) {
      this.ringInstance = new InstaboxKeyRing(
        async () => this.sources(),
        (source, outcome) => this.recordOutcome(source, outcome),
        { apiUrl: this.apiUrl }
      );
    }
    return this.ringInstance;
  }

  /** Client for the key that provisioned `machineId` (falling back to the best key for unknown machines). */
  async clientForMachine(machineId: string): Promise<InstaboxClient | null> {
    const list = await this.ring().candidatesForMachine(machineId, { purpose: "any" });
    return list[0]?.client ?? null;
  }

  /** sandbox id → key id, from the worker records created when a sandbox was provisioned. */
  async machineOwners(): Promise<Map<string, string[]>> {
    const { results } = await this.db.db.prepare("SELECT sandbox_id, engine_json FROM workers WHERE kind = 'instabox' AND sandbox_id IS NOT NULL").all<{ sandbox_id: string; engine_json: string | null }>();
    const map = new Map<string, string[]>();
    for (const r of results || []) {
      const keyId = (parse<Record<string, unknown>>(r.engine_json, {})).instaboxKeyId;
      if (typeof keyId !== "string") continue;
      map.set(keyId, [...(map.get(keyId) || []), r.sandbox_id]);
    }
    return map;
  }

  // ---- admin views ------------------------------------------------------------------------

  async publicViews(): Promise<InstaboxKeyPublicView[]> {
    const rows = await this.rows().catch(() => [] as DbInstaboxKeyRow[]);
    const views = rows.map(rowView);
    if (this.envConfigured) {
      const c = await this.envStatus();
      views.push({
        keyId: ENV_KEY_ID, label: "Worker secret INSTABOX_API_KEY", keyPrefix: instaboxKeyPrefix(this.env.INSTABOX_API_KEY!), orgId: c?.orgId ?? null, orgs: normOrgs(c?.orgs), tier: c?.tier ?? null,
        cardRequired: c?.cardRequired ?? null, maxMachines: c?.limits?.maxMachines ?? null, machineCount: c?.machineCount ?? 0, runningCount: c?.runningCount ?? 0,
        status: c ? (Date.now() - c.at < KEY_STATUS_TTL_MS || HARD_STATUSES.has(c.status) ? c.status : "pending") : "pending", statusMessage: c?.message ?? null, enabled: true, priority: 0,
        lastError: c && c.status !== "ok" ? c.message ?? null : null, lastCheckedAt: c ? new Date(c.at).toISOString() : null, lastUsedAt: c?.lastUsedAt ?? null, failCount: c?.failCount ?? 0,
        createdAt: "", updatedAt: c ? new Date(c.at).toISOString() : "", source: "worker-secret"
      });
    }
    return views;
  }
  async publicView(keyId: string): Promise<InstaboxKeyPublicView | null> {
    if (keyId === ENV_KEY_ID) return (await this.publicViews()).find((v) => v.keyId === ENV_KEY_ID) || null;
    const r = await this.row(keyId);
    return r ? rowView(r) : null;
  }

  // ---- write operations -------------------------------------------------------------------

  /** Validate a key against Instabox and store it. A revoked key is refused; card-blocked is stored with its status. */
  async add(input: { label: string; apiKey: string; priority?: number; enabled?: boolean; createdBy: string }): Promise<{ key: InstaboxKeyPublicView; health: InstaboxHealthReport; warning?: string }> {
    const apiKey = String(input.apiKey || "").trim();
    const label = String(input.label || "").trim();
    if (!encryptionReady(this.env)) throw new RenderKitError("STORAGE_ERROR", "The gateway has no secret to encrypt Instabox keys with (set INSTABOX_KEY_ENC_SECRET or WORKER_CALLBACK_SECRET).", { httpStatus: 503 });
    const aes = await encryptionKey(this.env);
    if (!aes) throw new RenderKitError("STORAGE_ERROR", "Key encryption is unavailable on this gateway.", { httpStatus: 503 });
    if (!looksLikeInstaboxKey(apiKey)) throw new RenderKitError("VALIDATION_ERROR", "That does not look like an Instabox API key (expected ibk_ followed by 30+ base32 characters). Create one at https://dashboard.instabox.sh/api-keys.", { httpStatus: 400 });
    if (label.length < 1 || label.length > 60) throw new RenderKitError("VALIDATION_ERROR", "Give the key a label of 1-60 characters (e.g. personal, studio-1).", { httpStatus: 400 });
    const hash = await sha256Hex(apiKey);
    const dup = await this.db.db.prepare("SELECT key_id FROM instabox_keys WHERE key_hash = ?").bind(hash).first<{ key_id: string }>();
    if (dup) throw new RenderKitError("CONFLICT", `This Instabox key is already configured as "${dup.key_id}".`, { httpStatus: 409 });
    if (this.envConfigured && (await sha256Hex(this.env.INSTABOX_API_KEY!.trim())) === hash) {
      throw new RenderKitError("CONFLICT", "This is the key the gateway already uses as its INSTABOX_API_KEY Worker secret; it is already active.", { httpStatus: 409 });
    }
    const health = await new InstaboxClient({ apiKey, apiUrl: this.apiUrl, label }).healthCheck();
    const verdict = statusFromReport(health);
    if (verdict.status === "invalid") throw new RenderKitError("INSTABOX_KEY_INVALID", `Instabox rejected this key: ${health.message}`, { httpStatus: 400, details: { actionUrl: "https://dashboard.instabox.sh/api-keys" } });
    // an internal id that never resembles a credential (so secret redaction leaves it alone)
    const keyId = `rkf_ik_${(await sha256Hex(hash + Date.now())).slice(0, 12)}`;
    const now = iso();
    await this.db.db.prepare(
      `INSERT INTO instabox_keys (key_id, label, org_id, secret_enc, key_hash, key_prefix, orgs_json, tier, card_required, max_machines, machine_count, running_count, status, status_message, enabled, priority, last_checked_at, created_at, created_by, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      keyId, label, health.authenticated ? health.orgId ?? null : null, await sealSecret(apiKey, keyId, aes), hash, instaboxKeyPrefix(apiKey), JSON.stringify(normOrgs(health.orgs)),
      health.orgTier ?? null, health.cardRequired ?? null, health.limits?.maxMachines ?? null, health.machineCount || 0, health.runningCount || 0,
      verdict.status, verdict.message, input.enabled === false ? 0 : 1, Number(input.priority) || 0, now, now, input.createdBy, now
    ).run();
    await this.db.audit(null, "instabox.key_added", input.createdBy, `Instabox key "${label}" added (${verdict.status})`, { keyId, status: verdict.status });
    const key = (await this.publicView(keyId))!;
    return { key, health, ...(verdict.status !== "ok" ? { warning: verdict.message } : {}) };
  }

  async update(keyId: string, patch: { label?: string; enabled?: boolean; priority?: number }): Promise<InstaboxKeyPublicView> {
    if (keyId === ENV_KEY_ID) throw new RenderKitError("VALIDATION_ERROR", "The Worker-secret key cannot be edited here; change the Worker secret instead.", { httpStatus: 400 });
    const row = await this.row(keyId);
    if (!row) throw new RenderKitError("NOT_FOUND", `Instabox key ${keyId} was not found.`, { httpStatus: 404 });
    const sets: string[] = []; const params: unknown[] = [];
    if (patch.label !== undefined) {
      const label = String(patch.label).trim();
      if (label.length < 1 || label.length > 60) throw new RenderKitError("VALIDATION_ERROR", "Label must be 1-60 characters.", { httpStatus: 400 });
      sets.push("label = ?"); params.push(label);
    }
    if (patch.enabled !== undefined) { sets.push("enabled = ?"); params.push(patch.enabled ? 1 : 0); }
    if (patch.priority !== undefined) { sets.push("priority = ?"); params.push(Math.max(-100, Math.min(100, Math.round(Number(patch.priority) || 0)))); }
    if (!sets.length) return rowView(row);
    sets.push("updated_at = ?"); params.push(iso()); params.push(keyId);
    await this.db.db.prepare(`UPDATE instabox_keys SET ${sets.join(", ")} WHERE key_id = ?`).bind(...params).run();
    return (await this.publicView(keyId))!;
  }

  async remove(keyId: string, by: string): Promise<void> {
    if (keyId === ENV_KEY_ID) throw new RenderKitError("VALIDATION_ERROR", "The Worker-secret key cannot be removed here; unset the Worker secret instead.", { httpStatus: 400 });
    const row = await this.row(keyId);
    if (!row) throw new RenderKitError("NOT_FOUND", `Instabox key ${keyId} was not found.`, { httpStatus: 404 });
    await this.db.db.prepare("DELETE FROM instabox_keys WHERE key_id = ?").bind(keyId).run();
    this.ringInstance = null; // drop the cached key list immediately
    await this.db.audit(null, "instabox.key_removed", by, `Instabox key "${row.label}" removed`, { keyId });
  }

  // ---- validation & status ----------------------------------------------------------------

  /** Probe one key against Instabox and persist what it said. */
  async validate(keyId: string): Promise<InstaboxKeyPublicView> {
    if (keyId === ENV_KEY_ID) {
      if (!this.envConfigured) throw new RenderKitError("NOT_FOUND", "INSTABOX_API_KEY is not set on the gateway.", { httpStatus: 404 });
      const cached = await this.envStatus();
      const health = await new InstaboxClient({ apiKey: this.env.INSTABOX_API_KEY!.trim(), apiUrl: this.apiUrl, keyId: ENV_KEY_ID, label: "Worker secret" }).healthCheck();
      const verdict = statusFromReport(health);
      await this.setEnvStatus({
        status: verdict.status, message: verdict.message, at: Date.now(), orgId: health.orgId, tier: health.orgTier ?? null, cardRequired: health.cardRequired ?? null,
        limits: health.limits ?? null, machineCount: health.machineCount || 0, runningCount: health.runningCount || 0, orgs: normOrgs(health.orgs), ...(cached ? { lastUsedAt: cached.lastUsedAt, failCount: cached.failCount } : {})
      });
      return (await this.publicViews()).find((v) => v.keyId === ENV_KEY_ID)!;
    }
    const row = await this.row(keyId);
    if (!row) throw new RenderKitError("NOT_FOUND", `Instabox key ${keyId} was not found.`, { httpStatus: 404 });
    const aes = await encryptionKey(this.env);
    if (!aes) throw new RenderKitError("STORAGE_ERROR", "Key encryption is unavailable on this gateway.", { httpStatus: 503 });
    let health: InstaboxHealthReport;
    try {
      const apiKey = await openSecret(row.secret_enc, row.key_id, aes);
      health = await new InstaboxClient({ apiKey, apiUrl: this.apiUrl, keyId: row.key_id, label: row.label, orgId: row.org_id || undefined }).healthCheck();
    } catch (err) {
      health = { ok: false, authenticated: false, apiUrl: this.apiUrl, machineCount: 0, runningCount: 0, limits: null, availableTemplates: [], message: err instanceof Error ? err.message : String(err), checkedAt: iso(), errorCode: err instanceof RenderKitError ? err.code : undefined };
    }
    const verdict = statusFromReport(health);
    const now = iso();
    await this.db.db.prepare(
      `UPDATE instabox_keys SET status = ?, status_message = ?, org_id = COALESCE(?, org_id), orgs_json = ?, tier = COALESCE(?, tier), card_required = ?, max_machines = COALESCE(?, max_machines),
         machine_count = ?, running_count = ?, last_error = ?, last_checked_at = ?, updated_at = ? WHERE key_id = ?`
    ).bind(
      verdict.status, verdict.message, health.authenticated ? health.orgId ?? null : null, JSON.stringify(normOrgs(health.orgs)), health.orgTier ?? null,
      health.authenticated ? health.cardRequired ?? null : null, health.limits?.maxMachines ?? null, health.machineCount || 0, health.runningCount || 0,
      verdict.status === "ok" ? null : verdict.message, now, now, keyId
    ).run();
    return (await this.publicView(keyId))!;
  }

  /** Validate keys whose durable status is unknown or older than the TTL (all of them when `force`). */
  async refreshStale(opts: { force?: boolean } = {}): Promise<number> {
    const rows = await this.rows().catch(() => [] as DbInstaboxKeyRow[]);
    let n = 0;
    for (const r of rows) {
      if (!r.enabled) continue;
      const stale = !r.last_checked_at || Date.now() - Date.parse(r.last_checked_at) >= KEY_STATUS_TTL_MS;
      if (!opts.force && !stale && r.status !== "pending") continue;
      await this.validate(r.key_id).catch(() => undefined);
      n++;
    }
    if (this.envConfigured) {
      const cached = await this.envStatus();
      const stale = !cached || Date.now() - cached.at >= KEY_STATUS_TTL_MS;
      if (opts.force || stale || cached?.status === "pending") { await this.validate(ENV_KEY_ID).catch(() => undefined); n++; }
    }
    return n;
  }

  async recordOutcome(source: InstaboxKeySource, outcome: KeyRingOutcome): Promise<void> {
    if (source.keyId === ENV_KEY_ID) {
      if (!this.envConfigured) return;
      const cached = (await this.envStatus()) || { status: "pending" as InstaboxKeyStatus, at: Date.now() };
      if (outcome.ok) {
        await this.setEnvStatus({ ...cached, ...(outcome.cardRequired !== undefined ? { cardRequired: outcome.cardRequired } : {}), ...(outcome.orgId ? { orgId: outcome.orgId } : {}), ...(outcome.tier !== undefined ? { tier: outcome.tier } : {}), ...(outcome.limits !== undefined ? { limits: outcome.limits } : {}), lastUsedAt: iso() });
        return;
      }
      const hard = HARD_ONLY(outcome.status);
      await this.setEnvStatus({ ...cached, ...(hard ? { status: hard, message: outcome.message } : {}), failCount: (cached.failCount || 0) + 1, lastError: outcome.message });
      return;
    }
    if (outcome.ok) {
      await this.db.db.prepare(
        `UPDATE instabox_keys SET last_used_at = ?, last_error = NULL, updated_at = ?, org_id = COALESCE(?, org_id),
           card_required = COALESCE(?, card_required), tier = COALESCE(?, tier), max_machines = COALESCE(?, max_machines) WHERE key_id = ?`
      ).bind(iso(), iso(), outcome.orgId ?? null, outcome.cardRequired ?? null, outcome.tier ?? null, outcome.limits?.maxMachines ?? null, source.keyId).run();
      return;
    }
    const hard = HARD_ONLY(outcome.status);
    await this.db.db.prepare(
      `UPDATE instabox_keys SET last_error = ?, fail_count = fail_count + 1, updated_at = ?, status = ?, status_message = ?, last_checked_at = CASE WHEN ? THEN ? ELSE last_checked_at END WHERE key_id = ?`
    ).bind(outcome.message.slice(0, 600), iso(), hard ?? source.status, hard ? outcome.message : source.statusMessage ?? null, hard ? 1 : 0, iso(), source.keyId).run();
  }

  /** A provisioning failure of the implicit Worker-secret key (the ring records D1 keys itself). */
  async recordEnvError(err: RenderKitError): Promise<void> {
    if (!this.envConfigured) return;
    const outcome = outcomeFromError(err);
    await this.recordOutcome({ keyId: ENV_KEY_ID, label: "Worker secret", apiKey: "", priority: 0, enabled: true, status: "pending" }, outcome);
  }

  /** Remember which key provisioned a machine so later lifecycle calls use the key of its org. */
  async noteMachine(workerId: string, keyId: string, machine: InstaboxMachine): Promise<void> {
    await this.db.db.prepare("UPDATE workers SET engine_json = json_set(COALESCE(engine_json, '{}'), '$.instaboxKeyId', ?) WHERE worker_id = ?").bind(keyId, workerId).run().catch(() => undefined);
    if (keyId !== ENV_KEY_ID && machine.orgId) {
      await this.db.db.prepare("UPDATE instabox_keys SET org_id = COALESCE(org_id, ?) WHERE key_id = ?").bind(machine.orgId, keyId).run().catch(() => undefined);
    }
  }
}

function encryptionReady(env: Env): boolean { return Boolean(env.INSTABOX_KEY_ENC_SECRET || env.WORKER_CALLBACK_SECRET || env.AGENT_TOKEN); }
