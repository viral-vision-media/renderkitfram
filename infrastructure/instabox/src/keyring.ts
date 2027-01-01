import { RenderKitError } from "@renderkitfram/core";
import { InstaboxClient, isInstaboxCardError, isInstaboxCredentialError, isInstaboxPaymentError, type InstaboxLimits } from "./client.ts";

export type InstaboxKeyStatus = "pending" | "ok" | "card_blocked" | "invalid" | "payment_blocked" | "error" | "unavailable";

/**
 * One Instabox API key. `apiKey` is the secret itself — it exists only inside the gateway process and is
 * never serialised; everything that leaves the gateway is built from `publicView()`.
 */
export interface InstaboxKeySource {
  keyId: string;
  label: string;
  apiKey: string;
  /** Org the key acts in by default (a workspace key reaches exactly one; a personal key its own org). */
  orgId?: string;
  priority: number;
  enabled: boolean;
  /** Durable status from the last validation / use. */
  status: InstaboxKeyStatus;
  statusMessage?: string | null;
  cardRequired?: boolean | null;
  tier?: string | null;
  limits?: InstaboxLimits | null;
  maxMachines?: number | null;
  machineCount?: number;
  runningCount?: number;
  /** Jobs this key's sandboxes are rendering right now (set by the gateway from its worker table). */
  busyJobs?: number;
  lastCheckedAt?: string | null;
  lastUsedAt?: string | null;
  /** Sandbox ids that were provisioned through this key (an API key only reaches its own org's machines). */
  machineIds?: string[];
}

/** A selected key together with a client bound to it. */
export interface InstaboxKeyCandidate { source: InstaboxKeySource; client: InstaboxClient }

export type KeyRingOutcome =
  | { ok: true; orgId?: string; tier?: string | null; cardRequired?: boolean | null; limits?: InstaboxLimits | null; machineCount?: number; runningCount?: number }
  | { ok: false; status: Exclude<InstaboxKeyStatus, "ok" | "pending">; code: string; message: string };

export interface InstaboxKeyRingOptions {
  /** Keys whose durable status is older than this are treated as unknown (usable again). Default 10 min. */
  statusTtlMs?: number;
  /** A key that just failed transiently is skipped for this long. Default 60 s. */
  transientCooldownMs?: number;
  /** Instabox API base URL for every client the ring creates. */
  apiUrl?: string;
  now?: () => number;
}

export const KEYRING_STATUS_TTL_MS = 10 * 60_000;
const TRANSIENT_COOLDOWN_MS = 60_000;
const HARD_STATUSES = new Set<InstaboxKeyStatus>(["invalid", "payment_blocked", "card_blocked", "error"]);

export function instaboxKeyPrefix(key: string): string {
  const k = key.trim();
  if (k.length <= 12) return `${k.slice(0, 4)}…`;
  return `${k.slice(0, 8)}…${k.slice(-3)}`;
}

/** Shape check only — Instabox is the authority on whether a key is valid. */
export function looksLikeInstaboxKey(key: string): boolean {
  return /^ibk_[a-z0-9]{30,64}$/i.test(key.trim());
}

/** Durable status a key gets after an Instabox failure. */
export function statusFromError(err: unknown): { status: Exclude<InstaboxKeyStatus, "ok" | "pending">; code: string; message: string } {
  const code = err instanceof RenderKitError ? err.code : "INTERNAL_ERROR";
  const message = err instanceof Error ? err.message : String(err);
  if (isInstaboxCredentialError(err)) return { status: "invalid", code, message };
  if (isInstaboxPaymentError(err)) return { status: "payment_blocked", code, message };
  if (isInstaboxCardError(err)) return { status: "card_blocked", code, message };
  if (err instanceof RenderKitError && (err.code === "INSTABOX_UNAVAILABLE" || err.code === "SANDBOX_TIMEOUT")) return { status: "unavailable", code, message };
  return { status: "error", code, message };
}

export type KeyRingFailure = Extract<KeyRingOutcome, { ok: false }>;

export function outcomeFromError(err: unknown): KeyRingFailure {
  const { status, code, message } = statusFromError(err);
  return { ok: false, status, code, message };
}

/**
 * Multi-key selector for Instabox. The gateway holds a set of API keys (the Worker secret plus any number
 * added through the admin API / gallery). Each key belongs to one Instabox workspace with its own plan and
 * card gate, so "Instabox is blocked" is a per-key property: a revoked key is disabled, a card-blocked key is
 * skipped for provisioning, a healthy key is preferred, and a machine is always driven by the key of the
 * org it lives in. Results flow back through `onResult` so the durable status stays current.
 */
export class InstaboxKeyRing {
  private cache: { at: number; sources: InstaboxKeySource[] } | null = null;
  private lastUsed = new Map<string, number>();
  private transientUntil = new Map<string, number>();
  private readonly now: () => number;
  private readonly statusTtlMs: number;
  private readonly transientCooldownMs: number;

  constructor(
    private readonly loader: () => Promise<InstaboxKeySource[]>,
    private readonly onResult?: (source: InstaboxKeySource, outcome: KeyRingOutcome) => Promise<void> | void,
    private readonly opts: InstaboxKeyRingOptions = {}
  ) {
    this.now = opts.now || Date.now;
    this.statusTtlMs = opts.statusTtlMs ?? KEYRING_STATUS_TTL_MS;
    this.transientCooldownMs = opts.transientCooldownMs ?? TRANSIENT_COOLDOWN_MS;
  }

  /** All configured keys (cached briefly — one request usually asks several times). */
  async sources(opts: { force?: boolean } = {}): Promise<InstaboxKeySource[]> {
    if (!opts.force && this.cache && this.now() - this.cache.at < 15_000) return this.cache.sources;
    const sources = (await this.loader()).filter((s) => s && s.apiKey && s.keyId);
    this.cache = { at: this.now(), sources };
    return sources;
  }

  /** Durable statuses only count while fresh; afterwards the key is tried again (the admin may have fixed it). */
  isFreshStatus(s: InstaboxKeySource): boolean {
    if (!s.lastCheckedAt) return false;
    const t = Date.parse(s.lastCheckedAt);
    return Number.isFinite(t) && this.now() - t < this.statusTtlMs;
  }

  effectiveStatus(s: InstaboxKeySource): InstaboxKeyStatus {
    if (!s.enabled) return "error";
    const st = s.status;
    if (HARD_STATUSES.has(st) && !this.isFreshStatus(s)) return "pending";
    if (st === "unavailable" && this.now() >= (this.transientUntil.get(s.keyId) || 0)) return "pending";
    return st;
  }

  /**
   * Keys to try, best first. `purpose: "create"` prefers keys that can provision right now (healthy, not
   * card-blocked); `purpose: "any"` (lifecycle, exec, files) treats a card-blocked key like a healthy one
   * because a workspace's existing machines keep working. A card-blocked key is still returned (last) when
   * nothing else exists, so Instabox's own precise refusal reaches the caller instead of a synthetic error.
   */
  async candidates(opts: { purpose?: "create" | "any"; exclude?: Set<string>; force?: boolean } = {}): Promise<InstaboxKeyCandidate[]> {
    const purpose = opts.purpose || "any";
    const sources = await this.sources({ force: opts.force });
    const exclude = opts.exclude || new Set<string>();
    // Eligibility and order are separate: only a revoked or billing-blocked key is never tried; a
    // card-blocked key stays eligible (last for "create", fine for "any") so Instabox's own refusal is reported.
    const rank = (s: InstaboxKeySource): { eligible: boolean; score: number } => {
      const st = this.effectiveStatus(s);
      if (!s.enabled || st === "invalid" || st === "payment_blocked") return { eligible: false, score: 0 };
      let score = 0;
      if (st === "ok") score += 4;
      if (st === "pending") score += 3;
      if (st === "unavailable") score -= 2;
      if (st === "error") score -= 3;
      if (st === "card_blocked") score += purpose === "create" ? -4 : 3; // existing machines of a card-blocked workspace work like any other key
      // Capacity awareness: for provisioning, a workspace with free machine slots outranks a full one, so a
      // big order spreads over every key's machines instead of piling onto the first healthy key.
      const max = s.limits?.maxMachines ?? s.maxMachines;
      if (purpose === "create" && max && s.machineCount != null) score += 3 * Math.max(0, Math.min(1, 1 - s.machineCount / max)) - (s.machineCount >= max ? 6 : 0);
      if (s.busyJobs && s.busyJobs > 0 && purpose === "create") score -= 1.5 * Math.min(2, s.busyJobs); // a sandbox already rendering waits its turn
      return { eligible: true, score };
    };
    // For provisioning a card-blocked key goes last whatever its priority (it cannot create a sandbox, and
    // trying it first costs a 403 on every job); otherwise the admin's priority decides, then health, then
    // least-recently-used.
    const group = (s: InstaboxKeySource): number => (purpose === "create" && this.effectiveStatus(s) === "card_blocked" ? 1 : 0);
    return sources
      .filter((s) => !exclude.has(s.keyId))
      .map((s) => ({ s, r: rank(s), g: group(s) }))
      .filter((x) => x.r.eligible)
      // provisioning: health + free capacity decide first (the admin's priority breaks ties); other purposes: priority first
      .sort((a, b) => a.g - b.g || (purpose === "create" ? b.r.score - a.r.score || b.s.priority - a.s.priority : b.s.priority - a.s.priority || b.r.score - a.r.score) || (this.lastUsed.get(a.s.keyId) || 0) - (this.lastUsed.get(b.s.keyId) || 0) || a.s.label.localeCompare(b.s.label))
      .map(({ s }) => ({ source: s, client: this.clientFor(s) }));
  }

  /**
   * Keys that may drive `machineId`, best first. A machine lives in one org, so only the key that
   * provisioned it is returned when known; unknown machines (created outside this gateway) fall back to every key.
   */
  async candidatesForMachine(machineId: string, opts: { purpose?: "create" | "any"; exclude?: Set<string> } = {}): Promise<InstaboxKeyCandidate[]> {
    const sources = await this.sources();
    const owners = sources.filter((s) => (s.machineIds || []).includes(machineId));
    if (!owners.length) return this.candidates({ purpose: opts.purpose, exclude: opts.exclude });
    return owners.map((s) => ({ source: s, client: this.clientFor(s) }));
  }

  async byId(keyId: string): Promise<InstaboxKeyCandidate | null> {
    const s = (await this.sources()).find((x) => x.keyId === keyId);
    return s ? { source: s, client: this.clientFor(s) } : null;
  }

  clientFor(s: InstaboxKeySource): InstaboxClient {
    return new InstaboxClient({ apiKey: s.apiKey, apiUrl: this.opts.apiUrl, keyId: s.keyId, label: s.label, orgId: s.orgId });
  }

  /** A key worked: note the usage and the fresh account facts it revealed. */
  async noteOk(source: InstaboxKeySource, info: Omit<Extract<KeyRingOutcome, { ok: true }>, "ok"> = {}): Promise<void> {
    this.lastUsed.set(source.keyId, this.now());
    this.transientUntil.delete(source.keyId);
    await this.onResult?.(source, { ok: true, ...info });
  }

  /**
   * A key failed. Every failure is reported (the store records `last_error` for the admin); a transient one
   * additionally cools the key down inside this isolate, and the store leaves a healthy key's durable
   * status untouched so a blip never hides it from later requests.
   */
  async noteError(source: InstaboxKeySource, err: unknown): Promise<void> {
    const outcome = outcomeFromError(err);
    if (outcome.status === "unavailable") this.transientUntil.set(source.keyId, this.now() + this.transientCooldownMs);
    await this.onResult?.(source, outcome);
  }

  /**
   * Run an Instabox operation against the best keys until one succeeds. Credential, billing and card
   * refusals move on to the next key; the last error is returned when every key fails.
   */
  async withFallback<T>(opts: { purpose?: "create" | "any"; machineId?: string }, fn: (c: InstaboxKeyCandidate) => Promise<T>): Promise<{ result: T; candidate: InstaboxKeyCandidate } | { error: RenderKitError; tried: string[] }> {
    const list = opts.machineId ? await this.candidatesForMachine(opts.machineId, { purpose: opts.purpose }) : await this.candidates({ purpose: opts.purpose });
    if (!list.length) {
      return { error: new RenderKitError("NO_EXECUTOR", "No Instabox key is configured or usable.", { retryable: true, details: { hint: "Add a key in the gallery admin panel (Instabox Keys) or set the INSTABOX_API_KEY Worker secret." } }), tried: [] };
    }
    let last: RenderKitError | null = null;
    const tried: string[] = [];
    for (const c of list) {
      tried.push(c.source.keyId);
      try {
        const result = await fn(c);
        await this.noteOk(c.source);
        return { result, candidate: c };
      } catch (err) {
        last = err instanceof RenderKitError ? err : new RenderKitError("INSTABOX_UNAVAILABLE", err instanceof Error ? err.message : String(err), { retryable: true });
        await this.noteError(c.source, last);
      }
    }
    return { error: last!, tried };
  }
}
