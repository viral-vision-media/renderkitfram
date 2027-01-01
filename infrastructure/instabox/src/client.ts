import { RenderKitError } from "@renderkitfram/core";

export interface InstaboxConfig {
  apiKey: string;
  apiUrl?: string;
  timeoutMs?: number;
  /** Identity of this key inside a key ring (never sent to Instabox). */
  keyId?: string;
  label?: string;
  /** Org this key should act in (a personal key may reach several workspaces). */
  orgId?: string;
}

export interface InstaboxMachineSpec { vcpus: number; memMiB: number; persistentDiskGiB: number; rootDiskGiB?: number }

export interface InstaboxMachine {
  id: string; name: string; state: string; desiredState?: string; operationId?: string | null;
  template?: { id?: string; version?: string };
  spec?: InstaboxMachineSpec; metadata?: Record<string, string>; autoSuspendAfterSeconds?: number; guestUser?: string;
  runtime?: { ready?: boolean }; storage?: { sizeGiB?: number; mountPath?: string; synced?: boolean };
  createdAt?: string; updatedAt?: string; lastError?: string | null; oomKills?: number; autoSuspendedAt?: string | null; cooldownUntil?: string | null;
  orgId?: string; free?: boolean; readyAt?: string; maxRunMinutes?: number; deleteAt?: string | null;
}

export interface InstaboxOperation { id: string; machineId?: string; type?: string; state: "queued" | "running" | "succeeded" | "failed" | string; phase?: string; error?: { code?: string; message?: string } | null; machine?: InstaboxMachine }

export interface InstaboxExecResult { stdout: string; stderr: string; exitCode: number; timedOut?: boolean; truncated?: boolean; oomKilled?: boolean }

export interface InstaboxCreateOptions {
  name?: string; templateId?: string; snapshotId?: string; metadata?: Record<string, string>; idempotencyKey?: string;
  /** Safety valve (60-86400 s): Instabox deletes the machine after this long regardless of state. */
  deleteAfterSeconds?: number;
  /** Org the sandbox counts against (absent: the key's own org, or the snapshot's org). */
  orgId?: string;
  /** Refuse at once with a retryable 503 no_capacity instead of parking the create in a pending operation (default true). */
  failFast?: boolean;
}

export interface InstaboxLimits {
  maxMachines: number; maxSnapshots: number; maxStoredGiB: number; machineSpec?: InstaboxMachineSpec; allowedSpecs?: InstaboxMachineSpec[];
  startsPerMinute?: number; startsPerHour?: number; startsPerDay?: number; tier?: string; maxMembers?: number;
}

export interface InstaboxHealthReport {
  ok: boolean; apiUrl: string; authenticated: boolean; keyId?: string; label?: string; orgId?: string; orgTier?: string; cardRequired?: boolean | null;
  machineCount: number; runningCount: number; limits: InstaboxLimits | null; availableTemplates: string[]; message: string; checkedAt: string;
  /** Workspaces this key can act in (personal + shared), each with its own plan and card gate. */
  orgs?: Array<{ id: string; name: string; tier?: string; cardRequired?: boolean | null; maxMachines?: number | null }>;
  /** Partial failures of the probe (e.g. a route the key's scopes do not cover); the report stays usable. */
  errors?: Record<string, string>;
  /** RenderKit code of the failure that made `ok` false (e.g. INSTABOX_KEY_INVALID, INSTABOX_PAYMENT_REQUIRED). */
  errorCode?: string;
  /** Instabox's own error code for it (e.g. revoked_key, credit_exhausted). */
  errorApiCode?: string;
}

export function generateIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "").slice(0, 16) : Math.random().toString(36).slice(2, 18);
  return `rkf-${prefix}-${Date.now()}-${rand}`;
}

const CARD_DOC = "https://instabox.sh/docs/errors#card-required";
const CARD_URL = "https://dashboard.instabox.sh/card";
const KEYS_URL = "https://dashboard.instabox.sh/api-keys";

// ---- error contract (https://api.instabox.sh/v1/openapi.json: Error.code, 79 codes) -------------
/** The key itself is unusable: every call with it will fail the same way until it is replaced. */
export const INSTABOX_CREDENTIAL_CODES = new Set(["missing_key", "malformed_key", "invalid_key", "expired_key", "revoked_key", "unauthenticated", "session_expired", "api_key_expired", "api_key_revoked", "account_disabled"]);
/** 402 family: the workspace cannot run sandboxes until billing is fixed; retrying is pointless. */
export const INSTABOX_PAYMENT_CODES = new Set(["payment_required", "credit_exhausted", "spend_limit_reached", "subscription_required", "payment_method_required", "early_allowance_ended", "payment_failed"]);
/** Transient: the same request may succeed later — back off and retry. */
export const INSTABOX_CAPACITY_CODES = new Set([
  "no_capacity", "host_unavailable", "machine_not_running", "operation_conflict", "machine_cooldown", "rate_limited", "quota_exceeded",
  "concurrency_limit", "queue_limit", "runtime_not_ready", "queue_expired", "kernel_unavailable", "template_unavailable", "host_oom", "vmm_crashed",
  "guest_reboot_loop", "disk_writes_lost", "metrics_unavailable", "logs_unavailable", "restore_unavailable", "read_timeout", "internal", "no_space"
]);
/** The key is valid but lacks the scope a route needs. */
const SCOPE_CODES = new Set(["missing_scope", "insufficient_scope"]);

export function instaboxErrorCodeOf(err: unknown): string | undefined {
  if (!(err instanceof RenderKitError)) return undefined;
  const d = err.details as Record<string, unknown> | undefined;
  return typeof d?.apiCode === "string" ? d.apiCode : undefined;
}
export function isInstaboxCredentialError(err: unknown): boolean {
  if (!(err instanceof RenderKitError)) return false;
  return err.code === "INSTABOX_KEY_INVALID" || instaboxErrorCodeOf(err) === "unauthenticated";
}
export function isInstaboxPaymentError(err: unknown): boolean { return err instanceof RenderKitError && err.code === "INSTABOX_PAYMENT_REQUIRED"; }
export function isInstaboxCardError(err: unknown): boolean { return err instanceof RenderKitError && err.code === "INSTABOX_CARD_REQUIRED"; }
export function isInstaboxTransient(err: unknown): boolean { return err instanceof RenderKitError && (err.code === "INSTABOX_UNAVAILABLE" || err.code === "SANDBOX_TIMEOUT"); }

/**
 * `wake` does not undo a manual stop/suspend, an archive or a delete deadline (operation_conflict) and older
 * deployments do not route it at all — in those cases the documented `resume` operation is the right call.
 * Credential, card, billing and capacity/quota refusals are real states to report, not reasons to retry by
 * other means.
 */
export function wakeShouldFallBackToResume(err: unknown): boolean {
  if (!(err instanceof RenderKitError)) return false;
  if (err.code === "INSTABOX_KEY_INVALID" || err.code === "INSTABOX_CARD_REQUIRED" || err.code === "INSTABOX_PAYMENT_REQUIRED") return false;
  if (["INSTABOX_API_ERROR", "INSTABOX_UNAVAILABLE", "SANDBOX_TIMEOUT"].includes(err.code) && [400, 404, 405, 501].includes(err.httpStatus)) return true;
  const code = instaboxErrorCodeOf(err);
  return Boolean(code && ["operation_conflict", "not_found", "feature_disabled", "unknown_field", "bad_request", "machine_cooldown"].includes(code));
}

/**
 * Map an Instabox error contract onto a RenderKitError. `card_required` → INSTABOX_CARD_REQUIRED, credential
 * codes → INSTABOX_KEY_INVALID (the key ring disables the key), 402 billing codes → INSTABOX_PAYMENT_REQUIRED,
 * capacity/rate codes → INSTABOX_UNAVAILABLE (retryable, with retryAfterSeconds/retryAt), everything else →
 * INSTABOX_API_ERROR. `hint`, `requiredScopes`, `requestId` and the docs URL travel in `details`.
 */
export function classifyInstaboxError(
  status: number, code: string, message: string, method: string, path: string, retryable: boolean,
  extras: Record<string, unknown> = {}
): RenderKitError {
  const apiCode = code || `http_${status}`;
  const base = { provider: "instabox", apiCode, path, method };
  if (apiCode === "card_required") {
    return new RenderKitError("INSTABOX_CARD_REQUIRED", message || "Instabox requires a verification card before sandboxes can be created on the free plan.", {
      retryable: false, httpStatus: 403, details: { ...base, docsUrl: CARD_DOC, actionUrl: CARD_URL, ...extras }
    });
  }
  if (INSTABOX_CREDENTIAL_CODES.has(apiCode)) {
    return new RenderKitError("INSTABOX_KEY_INVALID", message || "Instabox rejected the API key.", {
      retryable: false, httpStatus: 401, details: { ...base, credential: true, docsUrl: `https://instabox.sh/docs/errors#${apiCode.replace(/_/g, "-")}`, actionUrl: KEYS_URL, ...extras }
    });
  }
  if (INSTABOX_PAYMENT_CODES.has(apiCode) || status === 402) {
    return new RenderKitError("INSTABOX_PAYMENT_REQUIRED", message || "Instabox billing blocked this request.", {
      retryable: false, httpStatus: 402, details: { ...base, billing: true, docsUrl: `https://instabox.sh/docs/errors#${apiCode.replace(/_/g, "-")}`, actionUrl: "https://dashboard.instabox.sh/billing", ...extras }
    });
  }
  const transient = INSTABOX_CAPACITY_CODES.has(apiCode) || status >= 500 || status === 429;
  if (SCOPE_CODES.has(apiCode) || status === 403 && /scope/i.test(message)) {
    return new RenderKitError("INSTABOX_API_ERROR", message || `This Instabox key lacks a scope needed for ${method} ${path}.`, {
      retryable: false, httpStatus: 403, details: { ...base, scope: true, docsUrl: "https://instabox.sh/docs/api#authentication-errors", ...extras }
    });
  }
  return new RenderKitError(transient ? "INSTABOX_UNAVAILABLE" : "INSTABOX_API_ERROR", message || `Instabox API ${method} ${path} failed with HTTP ${status}`, {
    retryable: transient || retryable, httpStatus: transient ? 503 : status, details: { ...base, docsUrl: undefined, ...extras }
  });
}

/**
 * Real Instabox REST API v1 client (verified against https://api.instabox.sh/v1/openapi.json). Idempotency-Key
 * on lifecycle calls, X-Confirm-Delete: <id|name> on deletes, `wait=` long-poll on operations, streaming file
 * download, `wake` for idle-paused machines. Works in Cloudflare Workers and Node 20+.
 */
export class InstaboxClient {
  private readonly apiKey: string;
  private readonly apiUrl: string;
  private readonly timeoutMs: number;
  readonly keyId: string;
  readonly label: string;
  /** Org this client acts in by default (usage/limits/snapshots queries are scoped to it). */
  readonly orgId?: string;

  constructor(config: InstaboxConfig) {
    this.apiKey = config.apiKey;
    this.apiUrl = (config.apiUrl || "https://api.instabox.sh").replace(/\/+$/, "");
    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.keyId = config.keyId || "env";
    this.label = config.label || "Instabox key";
    this.orgId = config.orgId;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return { "X-API-Key": this.apiKey, "User-Agent": "renderkitfram/3.3", Accept: "application/json", ...(extra || {}) };
  }

  private classify(status: number, code: string, message: string, method: string, path: string, retryable: boolean, extras: Record<string, unknown> = {}): RenderKitError {
    return classifyInstaboxError(status, code, message, method, path, retryable, { keyId: this.keyId, ...extras });
  }

  private async request<T>(method: string, path: string, options?: { body?: unknown; rawBody?: Uint8Array; contentType?: string; idempotencyKey?: string; confirmDelete?: string; timeoutMs?: number; noHistory?: boolean }): Promise<T> {
    const headers = this.headers();
    if (options?.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    if (options?.confirmDelete) headers["X-Confirm-Delete"] = options.confirmDelete;
    let body: Uint8Array | undefined;
    if (options?.rawBody !== undefined) {
      body = options.rawBody;
      headers["Content-Type"] = options.contentType || "application/octet-stream";
    } else if (options?.body !== undefined) {
      body = new TextEncoder().encode(JSON.stringify(options.body));
      headers["Content-Type"] = "application/json";
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? this.timeoutMs);
    try {
      const res = await fetch(`${this.apiUrl}${path}`, { method, headers, body: body as unknown as undefined, signal: controller.signal });
      const text = await res.text();
      let parsed: unknown = null;
      if (text) {
        try { parsed = JSON.parse(text); } catch { parsed = text; }
      }
      if (!res.ok) {
        const err = (parsed as { error?: { code?: string; message?: string; retryable?: boolean; retryAfterSeconds?: number; retryAt?: string; docs_url?: string; hint?: string; requiredScopes?: string[]; requestId?: string; operationId?: string | null } })?.error;
        const retryAfter = (err?.retryAfterSeconds ?? Number(res.headers.get("Retry-After") || 0)) || undefined;
        throw this.classify(res.status, err?.code || `http_${res.status}`, err?.message || `Instabox API ${method} ${path} failed with HTTP ${res.status}`, method, path, Boolean(err?.retryable), {
          retryAfterSeconds: retryAfter, retryAt: err?.retryAt || undefined, hint: err?.hint || undefined, requiredScopes: err?.requiredScopes || undefined,
          requestId: err?.requestId || undefined, operationId: err?.operationId || undefined, docsUrl: err?.docs_url
        });
      }
      return parsed as T;
    } catch (err) {
      if (err instanceof RenderKitError) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new RenderKitError("SANDBOX_TIMEOUT", `Instabox request timed out: ${method} ${path}`, { retryable: true, httpStatus: 504, details: { provider: "instabox", path, keyId: this.keyId } });
      }
      throw new RenderKitError("INSTABOX_UNAVAILABLE", err instanceof Error ? err.message : "Network error calling Instabox API", { retryable: true, httpStatus: 502, details: { provider: "instabox", path, keyId: this.keyId } });
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- account ---------------------------------------------------------
  /** Generic call to a documented endpoint (MCP `instabox_api` resolves it against endpoints.json). */
  async call<T = Record<string, unknown>>(method: string, path: string, options?: { body?: unknown; rawBody?: Uint8Array; idempotencyKey?: string; confirmDelete?: string; timeoutMs?: number; contentType?: string }): Promise<T> {
    return this.request<T>(method, path, options);
  }
  async getMe(): Promise<Record<string, unknown>> { return this.request("GET", "/v1/me"); }
  async listOrgs(): Promise<{ orgs: Array<{ id: string; name: string; tier: string; cardRequired?: boolean; allowedSpecs?: InstaboxMachineSpec[]; limits?: InstaboxLimits }> }> { return this.request("GET", "/v1/orgs"); }
  async listTemplates(orgId?: string): Promise<{ templates: Array<{ id: string; version: string; os?: string; creatable?: boolean; description?: string; defaultSpec?: InstaboxMachineSpec }> }> {
    return this.request("GET", `/v1/templates${orgId ? `?orgId=${encodeURIComponent(orgId)}` : ""}`);
  }
  async getUsage(orgId?: string): Promise<{ machines: number; snapshots: number; limits: InstaboxLimits; org?: { id?: string; tier?: string }; allocatedDiskGiB?: number }> {
    return this.request("GET", `/v1/usage${orgId ? `?org=${encodeURIComponent(orgId)}` : ""}`);
  }

  // ---- machines --------------------------------------------------------
  async listMachines(opts: { limit?: number; cursor?: string | null; metadata?: string[] } = {}): Promise<{ machines: InstaboxMachine[]; nextCursor: string | null }> {
    const q = new URLSearchParams();
    if (opts.limit) q.set("limit", String(Math.min(100, opts.limit)));
    if (opts.cursor) q.set("cursor", opts.cursor);
    for (const m of opts.metadata || []) q.append("metadata", m);
    const qs = q.toString();
    return this.request("GET", `/v1/machines${qs ? `?${qs}` : ""}`);
  }
  async getMachine(id: string): Promise<InstaboxMachine> { return this.request("GET", `/v1/machines/${encodeURIComponent(id)}`); }

  async createMachine(opts: InstaboxCreateOptions = {}): Promise<InstaboxOperation> {
    // Only documented body fields are sent: unknown fields are refused with 400 unknown_field.
    const failFast = opts.failFast ?? true;
    return this.request("POST", "/v1/machines", {
      idempotencyKey: opts.idempotencyKey || generateIdempotencyKey("create"),
      timeoutMs: 60_000,
      body: {
        ...(opts.name ? { name: opts.name } : {}),
        ...(opts.snapshotId ? { snapshotId: opts.snapshotId } : { templateId: opts.templateId || "agent-browser" }),
        ...(opts.metadata ? { metadata: opts.metadata } : {}),
        ...(opts.deleteAfterSeconds ? { deleteAfterSeconds: opts.deleteAfterSeconds } : {}),
        ...(opts.orgId ? { orgId: opts.orgId } : {}),
        ...(failFast ? { failFast: true } : {})
      }
    });
  }
  async patchMachine(id: string, body: Record<string, unknown>, idempotencyKey?: string): Promise<InstaboxMachine> { return this.request("PATCH", `/v1/machines/${encodeURIComponent(id)}`, { body, idempotencyKey: idempotencyKey || generateIdempotencyKey("patch") }); }

  async startMachine(id: string, idempotencyKey?: string): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/start`, { idempotencyKey: idempotencyKey || generateIdempotencyKey("start"), body: {} }); }
  /**
   * Get a paused machine running again. `POST /v1/machines/{id}/wake` (published API) records activity on a
   * running machine and waits up to 45 s for an idle auto-suspend and its resume to finish, with concurrent
   * callers sharing the operation. It does not undo a manual stop/suspend, an archive or a delete, and older
   * deployments do not route it: in those cases fall back to the documented `resume` operation and wait for it.
   */
  async wakeMachine(id: string, maxWaitMs = 180_000): Promise<InstaboxMachine> {
    try {
      return await this.request("POST", `/v1/machines/${encodeURIComponent(id)}/wake`, { body: {}, timeoutMs: 70_000 });
    } catch (err) {
      if (!wakeShouldFallBackToResume(err)) throw err;
    }
    const op = await this.resumeMachine(id);
    const done = await this.waitForOperation(op.id, maxWaitMs);
    if (done.machine) return done.machine;
    return this.getMachine(done.machineId || id);
  }
  async suspendMachine(id: string): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/suspend`, { idempotencyKey: generateIdempotencyKey("suspend"), body: {} }); }
  async resumeMachine(id: string): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/resume`, { idempotencyKey: generateIdempotencyKey("resume"), body: {} }); }
  async stopMachine(id: string, timeoutSeconds = 60): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/stop`, { idempotencyKey: generateIdempotencyKey("stop"), body: { timeoutSeconds } }); }
  /** `X-Confirm-Delete` must carry the sandbox's id or name — keys created after the rollout refuse deletes without it. */
  async deleteMachine(id: string, name?: string): Promise<InstaboxOperation> {
    const confirm = name || id;
    return this.request("DELETE", `/v1/machines/${encodeURIComponent(id)}`, { idempotencyKey: generateIdempotencyKey("delete"), confirmDelete: confirm });
  }
  async forkMachine(id: string, opts: { name?: string; metadata?: Record<string, string> } = {}): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/fork`, { idempotencyKey: generateIdempotencyKey("fork"), body: opts }); }
  async logs(id: string, tail = 100): Promise<Record<string, unknown>> { return this.request("GET", `/v1/machines/${encodeURIComponent(id)}/logs?tail=${tail}`); }
  async metrics(id: string, sinceIso?: string): Promise<Record<string, unknown>> { return this.request("GET", `/v1/machines/${encodeURIComponent(id)}/metrics${sinceIso ? `?since=${encodeURIComponent(sinceIso)}` : ""}`); }
  async machineUsage(id: string): Promise<Record<string, unknown>> { return this.request("GET", `/v1/machines/${encodeURIComponent(id)}/usage`); }

  // ---- operations (long-poll with wait=) ----------------------------------
  async getOperation(operationId: string, waitSeconds?: number): Promise<InstaboxOperation> {
    const q = waitSeconds ? `?wait=${Math.min(30, Math.max(1, Math.round(waitSeconds)))}s` : "";
    return this.request("GET", `/v1/operations/${encodeURIComponent(operationId)}${q}`, { timeoutMs: (waitSeconds || 0) * 1000 + 15_000 });
  }
  async waitForOperation(operationId: string, maxWaitMs = 180_000): Promise<InstaboxOperation> {
    const deadline = Date.now() + maxWaitMs;
    const terminal = (o: InstaboxOperation) => o.state === "succeeded" || o.state === "failed" || o.state === "cancelled" || o.state === "canceled";
    let op = await this.getOperation(operationId);
    while (!terminal(op)) {
      if (Date.now() >= deadline) throw new RenderKitError("SANDBOX_TIMEOUT", `Instabox operation ${operationId} timed out in state ${op.state}`, { retryable: true, httpStatus: 504, details: { operationId } });
      const remaining = Math.max(1, Math.min(25, Math.floor((deadline - Date.now()) / 1000)));
      op = await this.getOperation(operationId, remaining);
    }
    if (op.state === "failed") {
      throw this.classify(op.error?.code === "card_required" ? 403 : op.error?.code && INSTABOX_CREDENTIAL_CODES.has(op.error.code) ? 401 : op.error?.code && INSTABOX_PAYMENT_CODES.has(op.error.code) ? 402 : 503,
        op.error?.code || "operation_failed", op.error?.message || `Operation ${operationId} failed`, "GET", `/v1/operations/${operationId}`, false, { operationId });
    }
    return op;
  }

  // ---- commands & files ------------------------------------------------
  async exec(machineId: string, payload: { cmd?: string; argv?: string[]; cwd?: string; envs?: Record<string, string>; timeoutSeconds?: number; noHistory?: boolean }): Promise<InstaboxExecResult> {
    const timeoutSeconds = Math.min(600, Math.max(1, payload.timeoutSeconds ?? 60));
    return this.request("POST", `/v1/machines/${encodeURIComponent(machineId)}/exec`, { body: { ...payload, timeoutSeconds }, timeoutMs: (timeoutSeconds + 15) * 1000 });
  }
  /**
   * Start a detached job (survives the exec 10-minute limit); redirect output to a log file. Secrets go in
   * `envs` (exported for the exec, inherited by the background process) and the command is kept out of the
   * sandbox's command history, so nothing sensitive lands in `GET …/history`.
   */
  async execBackground(machineId: string, command: string, logPath: string, cwd?: string, envs?: Record<string, string>): Promise<{ pid: string; stdout: string }> {
    const res = await this.exec(machineId, { cmd: `nohup bash -lc ${shellQuote(command)} > ${shellQuote(logPath)} 2>&1 < /dev/null & echo "PID=$!"`, cwd, envs, timeoutSeconds: 30, noHistory: true });
    const m = res.stdout.match(/PID=(\d+)/);
    return { pid: m ? m[1] : "unknown", stdout: res.stdout.slice(0, 300) };
  }
  async readFile(machineId: string, remotePath: string): Promise<{ path: string; content?: string; size: number; type: string }> {
    return this.request("GET", `/v1/machines/${encodeURIComponent(machineId)}/files?path=${encodeURIComponent(remotePath)}`);
  }
  async listDir(machineId: string, remotePath: string): Promise<{ path: string; type: string; entries?: Array<{ name: string; type: string; size: number }> }> {
    return this.request("GET", `/v1/machines/${encodeURIComponent(machineId)}/files?path=${encodeURIComponent(remotePath)}`);
  }
  async uploadFile(machineId: string, remotePath: string, content: Uint8Array | string, options?: { mode?: string; parents?: boolean }): Promise<{ path: string; size: number; sha256: string; created: boolean }> {
    const params = new URLSearchParams({ path: remotePath, parents: String(options?.parents ?? true) });
    if (options?.mode) params.set("mode", options.mode);
    const rawBody = typeof content === "string" ? new TextEncoder().encode(content) : content;
    return this.request("PUT", `/v1/machines/${encodeURIComponent(machineId)}/files?${params.toString()}`, { rawBody, contentType: "application/octet-stream", timeoutMs: 120_000 });
  }
  /** A short-lived signed upload URL (no API key needed by the uploader; default 15 min, max 1 h). */
  async uploadUrl(machineId: string, remotePath: string, options: { mode?: string; parents?: boolean; expiresInSeconds?: number } = {}): Promise<{ url?: string; expiresAt?: string }> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(machineId)}/files/upload-url`, { body: { path: remotePath, ...(options.mode ? { mode: options.mode } : {}), ...(options.expiresInSeconds ? { expiresInSeconds: options.expiresInSeconds } : {}), ...(options.parents !== undefined ? { parents: options.parents } : {}) } });
  }
  /** Streamed binary download (never buffered). `contentLength` comes from the API's exact Content-Length. */
  async downloadStream(machineId: string, remotePath: string): Promise<{ body: ReadableStream<Uint8Array>; contentLength: number | null; status: number }> {
    const res = await fetch(`${this.apiUrl}/v1/machines/${encodeURIComponent(machineId)}/files/content?path=${encodeURIComponent(remotePath)}`, { headers: this.headers() });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      let code = `http_${res.status}`;
      try { code = JSON.parse(text).error?.code || code; } catch { /* ignore */ }
      throw this.classify(res.status, code, `Failed to download ${remotePath}`, "GET", remotePath, res.status >= 500);
    }
    const len = res.headers.get("content-length");
    return { body: res.body, contentLength: len ? Number(len) : null, status: res.status };
  }
  async downloadFileBytes(machineId: string, remotePath: string, maxBytes = 50 * 1024 * 1024): Promise<ArrayBuffer> {
    const { body, contentLength } = await this.downloadStream(machineId, remotePath);
    if (contentLength && contentLength > maxBytes) throw new RenderKitError("INSTABOX_API_ERROR", `File ${remotePath} exceeds in-memory limit`, { details: { contentLength } });
    return new Response(body).arrayBuffer();
  }

  // ---- activity leases (keep a busy sandbox awake while jobs run) -------
  async putActivityLease(machineId: string, leaseId: string, ttlSeconds = 300): Promise<unknown> {
    return this.request("PUT", `/v1/machines/${encodeURIComponent(machineId)}/activity-leases/${encodeURIComponent(leaseId)}`, { body: { ttlSeconds: Math.min(3600, Math.max(30, Math.round(ttlSeconds))) } });
  }
  async deleteActivityLease(machineId: string, leaseId: string): Promise<void> {
    await this.request("DELETE", `/v1/machines/${encodeURIComponent(machineId)}/activity-leases/${encodeURIComponent(leaseId)}`);
  }

  // ---- snapshots ("pre-optimized sandboxes") ----------------------------
  async listSnapshots(): Promise<{ snapshots: Array<{ id: string; name: string; status: string; sourceMachineId?: string; createdAt?: string }> }> { return this.request("GET", "/v1/snapshots"); }
  /** 201 for a stopped sandbox (synchronous), 202 pending for a running one that is saved live. */
  async saveSnapshot(machineId: string, name: string, description?: string): Promise<{ id: string; name: string; status: string }> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(machineId)}/snapshots`, { idempotencyKey: generateIdempotencyKey("snap"), body: { name, ...(description ? { description } : {}) }, timeoutMs: 600_000 });
  }
  async deleteSnapshot(id: string): Promise<void> { await this.request("DELETE", `/v1/snapshots/${encodeURIComponent(id)}`, { idempotencyKey: generateIdempotencyKey("delsnap"), confirmDelete: id }); }

  // ---- health -------------------------------------------------------------
  /**
   * Probe the account: identity (`/v1/me`: cardRequired, org), workspaces, machines, templates and limits.
   * Each probe is independent — a route the key's scopes do not cover is reported in `errors` instead of
   * failing the whole report. A credential or billing failure is reported as `authenticated: false`.
   */
  async healthCheck(): Promise<InstaboxHealthReport> {
    const checkedAt = new Date().toISOString();
    const errors: Record<string, string> = {};
    const safe = async <T>(name: string, p: Promise<T>, fallback: T): Promise<T> => {
      try { return await p; } catch (err) {
        if (isInstaboxCredentialError(err) || isInstaboxPaymentError(err)) throw err;
        errors[name] = err instanceof RenderKitError ? `${instaboxErrorCodeOf(err) || err.code}: ${err.message}` : String(err);
        return fallback;
      }
    };
    try {
      const meRes = await this.getMe() as Record<string, unknown>;
      const meOrgId = typeof meRes.orgId === "string" ? meRes.orgId : undefined;
      const meCard = typeof meRes.cardRequired === "boolean" ? meRes.cardRequired : null;
      const orgsRes = await safe("orgs", this.listOrgs(), { orgs: [] });
      const machinesRes = await safe("machines", this.listMachines({ limit: 100 }), { machines: [] as InstaboxMachine[], nextCursor: null });
      const templatesRes = await safe("templates", this.listTemplates(this.orgId), { templates: [] });
      const usageRes = await safe("usage", this.getUsage(this.orgId), { machines: 0, snapshots: 0, limits: null as unknown as InstaboxLimits, org: undefined });
      const orgs = (orgsRes.orgs || []) as Array<{ id: string; name: string; tier?: string; cardRequired?: boolean | null; limits?: InstaboxLimits }>;
      const org = (this.orgId ? orgs.find((o) => o.id === this.orgId) : undefined) || orgs.find((o) => o.id === meOrgId) || orgs[0];
      const machines = machinesRes.machines || [];
      const running = machines.filter((m) => m.state === "running").length;
      const creatable = Array.from(new Set((templatesRes.templates || []).filter((t) => t.creatable && t.os === "linux").map((t) => t.id))).sort();
      const cardRequired: boolean | null = meCard ?? org?.cardRequired ?? null;
      const limits: InstaboxLimits | null = usageRes.limits || org?.limits || null;
      const blocked = Boolean(cardRequired) && machines.length === 0;
      return {
        ok: true, apiUrl: this.apiUrl, authenticated: true, keyId: this.keyId, label: this.label, orgId: org?.id || meOrgId, orgTier: org?.tier || usageRes.org?.tier,
        cardRequired, machineCount: machines.length, runningCount: running, limits, availableTemplates: creatable,
        orgs: orgs.map((o) => ({ id: o.id, name: o.name, tier: o.tier, cardRequired: o.cardRequired ?? null, maxMachines: o.limits?.maxMachines ?? null })),
        errors: Object.keys(errors).length ? errors : undefined,
        message: blocked
          ? `Instabox authenticated, but this workspace must add a verification card before any sandbox can be created (no charge): ${CARD_URL}`
          : `Instabox healthy (${running}/${machines.length} machines running; plan limit ${limits?.maxMachines ?? "?"}; key "${this.label}").`,
        checkedAt
      };
    } catch (err) {
      const e = err as RenderKitError;
      const credential = isInstaboxCredentialError(err) || isInstaboxPaymentError(err);
      return {
        ok: false, apiUrl: this.apiUrl, authenticated: !credential && e.code !== "INSTABOX_UNAVAILABLE" && e.httpStatus !== 401, keyId: this.keyId, label: this.label,
        machineCount: 0, runningCount: 0, limits: null, availableTemplates: [],
        cardRequired: isInstaboxCardError(err) ? true : null,
        message: e.message, errors: { me: `${e.code}: ${e.message}` }, errorCode: e.code, errorApiCode: instaboxErrorCodeOf(err), checkedAt
      };
    }
  }
}

export function shellQuote(s: string): string {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}
