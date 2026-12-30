import { RenderKitError } from "@renderkitfram/core";

export interface InstaboxConfig { apiKey: string; apiUrl?: string; timeoutMs?: number }

export interface InstaboxMachineSpec { vcpus: number; memMiB: number; persistentDiskGiB: number; rootDiskGiB?: number }

export interface InstaboxMachine {
  id: string; name: string; state: string; desiredState?: string; operationId?: string | null;
  template?: { id?: string; version?: string };
  spec?: InstaboxMachineSpec; metadata?: Record<string, string>; autoSuspendAfterSeconds?: number; guestUser?: string;
  runtime?: { ready?: boolean }; storage?: { sizeGiB?: number; mountPath?: string; synced?: boolean };
  createdAt?: string; updatedAt?: string; lastError?: string | null; oomKills?: number; autoSuspendedAt?: string | null; cooldownUntil?: string | null;
}

export interface InstaboxOperation { id: string; machineId?: string; type?: string; state: "queued" | "running" | "succeeded" | "failed" | string; phase?: string; error?: { code?: string; message?: string } | null; machine?: InstaboxMachine }

export interface InstaboxExecResult { stdout: string; stderr: string; exitCode: number; timedOut?: boolean; truncated?: boolean; oomKilled?: boolean }

export interface InstaboxCreateOptions {
  name?: string; templateId?: string; snapshotId?: string; metadata?: Record<string, string>; idempotencyKey?: string;
  /** Safety valve (60-86400 s): Instabox deletes the machine after this long regardless of state. */
  deleteAfterSeconds?: number;
}

export interface InstaboxLimits {
  maxMachines: number; maxSnapshots: number; maxStoredGiB: number; machineSpec?: InstaboxMachineSpec; allowedSpecs?: InstaboxMachineSpec[];
  startsPerMinute?: number; startsPerHour?: number; startsPerDay?: number; tier?: string;
}

export interface InstaboxHealthReport {
  ok: boolean; apiUrl: string; authenticated: boolean; orgId?: string; orgTier?: string; cardRequired?: boolean;
  machineCount: number; runningCount: number; limits: InstaboxLimits | null; availableTemplates: string[]; message: string; checkedAt: string;
}

export function generateIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "").slice(0, 16) : Math.random().toString(36).slice(2, 18);
  return `rkf-${prefix}-${Date.now()}-${rand}`;
}

const CARD_DOC = "https://instabox.sh/docs/errors#card-required";

/**
 * Real Instabox REST API v1 client (verified against https://api.instabox.sh/v1/openapi.json and the
 * published docs). Idempotency-Key on lifecycle calls, X-Confirm-Delete on deletes, `wait=` long-poll
 * on operations, streaming file download. Works in Cloudflare Workers and Node 20+.
 */
export class InstaboxClient {
  private readonly apiKey: string;
  private readonly apiUrl: string;
  private readonly timeoutMs: number;

  constructor(config: InstaboxConfig) {
    this.apiKey = config.apiKey;
    this.apiUrl = (config.apiUrl || "https://api.instabox.sh").replace(/\/+$/, "");
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return { "X-API-Key": this.apiKey, "User-Agent": "renderkitfram/2.0", Accept: "application/json", ...(extra || {}) };
  }

  private classify(status: number, code: string, message: string, method: string, path: string, retryable: boolean, extras: Record<string, unknown> = {}): RenderKitError {
    if (code === "card_required") {
      return new RenderKitError("INSTABOX_CARD_REQUIRED", message || "Instabox requires a verification card before sandboxes can be created on the free plan.", {
        retryable: false, httpStatus: 403, details: { provider: "instabox", apiCode: code, docsUrl: CARD_DOC, actionUrl: "https://dashboard.instabox.sh/card", ...extras }
      });
    }
    const unavailable = status >= 500 || status === 429 || code === "no_capacity" || code === "host_unavailable" || code === "machine_not_running" || code === "operation_conflict" || code === "machine_cooldown";
    return new RenderKitError(unavailable ? "INSTABOX_UNAVAILABLE" : "INSTABOX_API_ERROR", message, {
      retryable: retryable || unavailable, httpStatus: status, details: { provider: "instabox", apiCode: code, path, docsUrl: undefined, ...extras }
    });
  }

  private async request<T>(method: string, path: string, options?: { body?: unknown; rawBody?: Uint8Array; contentType?: string; idempotencyKey?: string; confirmDelete?: string; timeoutMs?: number }): Promise<T> {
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
        const err = (parsed as { error?: { code?: string; message?: string; retryable?: boolean; retryAfterSeconds?: number; docs_url?: string } })?.error;
        throw this.classify(res.status, err?.code || `http_${res.status}`, err?.message || `Instabox API ${method} ${path} failed with HTTP ${res.status}`, method, path, Boolean(err?.retryable), {
          retryAfterSeconds: (err?.retryAfterSeconds ?? Number(res.headers.get("Retry-After") || 0)) || undefined, docsUrl: err?.docs_url
        });
      }
      return parsed as T;
    } catch (err) {
      if (err instanceof RenderKitError) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new RenderKitError("SANDBOX_TIMEOUT", `Instabox request timed out: ${method} ${path}`, { retryable: true, httpStatus: 504 });
      }
      throw new RenderKitError("INSTABOX_UNAVAILABLE", err instanceof Error ? err.message : "Network error calling Instabox API", { retryable: true, httpStatus: 502 });
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- account ---------------------------------------------------------
  /** Generic call to a documented endpoint (MCP `instabox_api` resolves it against endpoints.json). */
  async call<T = Record<string, unknown>>(method: string, path: string, options?: { body?: unknown; idempotencyKey?: string; confirmDelete?: string; timeoutMs?: number }): Promise<T> {
    return this.request<T>(method, path, options);
  }
  async getMe(): Promise<Record<string, unknown>> { return this.request("GET", "/v1/me"); }
  async listOrgs(): Promise<{ orgs: Array<{ id: string; name: string; tier: string; cardRequired?: boolean; allowedSpecs?: InstaboxMachineSpec[] }> }> { return this.request("GET", "/v1/orgs"); }
  async listTemplates(): Promise<{ templates: Array<{ id: string; version: string; os?: string; creatable?: boolean; description?: string; defaultSpec?: InstaboxMachineSpec }> }> { return this.request("GET", "/v1/templates"); }
  async getUsage(): Promise<{ machines: number; snapshots: number; limits: InstaboxLimits; org?: { id?: string; tier?: string } }> { return this.request("GET", "/v1/usage"); }

  // ---- machines --------------------------------------------------------
  async listMachines(): Promise<{ machines: InstaboxMachine[]; nextCursor: string | null }> { return this.request("GET", "/v1/machines"); }
  async getMachine(id: string): Promise<InstaboxMachine> { return this.request("GET", `/v1/machines/${encodeURIComponent(id)}`); }

  async createMachine(opts: InstaboxCreateOptions = {}): Promise<InstaboxOperation> {
    // Only documented body fields are sent: unknown fields are refused with 400 unknown_field.
    return this.request("POST", "/v1/machines", {
      idempotencyKey: opts.idempotencyKey || generateIdempotencyKey("create"),
      body: {
        ...(opts.name ? { name: opts.name } : {}),
        ...(opts.snapshotId ? { snapshotId: opts.snapshotId } : { templateId: opts.templateId || "agent-browser" }),
        ...(opts.metadata ? { metadata: opts.metadata } : {}),
        ...(opts.deleteAfterSeconds ? { deleteAfterSeconds: opts.deleteAfterSeconds } : {})
      }
    });
  }
  async patchMachine(id: string, body: Record<string, unknown>): Promise<InstaboxMachine> { return this.request("PATCH", `/v1/machines/${encodeURIComponent(id)}`, { body, idempotencyKey: generateIdempotencyKey("patch") }); }

  async startMachine(id: string, idempotencyKey?: string): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/start`, { idempotencyKey: idempotencyKey || generateIdempotencyKey("start"), body: {} }); }
  /**
   * Wake a paused machine. The documented HTTP lifecycle endpoint is `resume` (202 + Idempotency-Key),
   * which continues both idle-paused and manually paused machines; the dashboard-only `wake` route is not
   * part of the published API reference, so this client does not depend on it.
   */
  async wakeMachine(id: string, maxWaitMs = 180_000): Promise<InstaboxMachine> {
    const op = await this.resumeMachine(id);
    const done = await this.waitForOperation(op.id, maxWaitMs);
    if (done.machine) return done.machine;
    return this.getMachine(done.machineId || id);
  }
  async suspendMachine(id: string): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/suspend`, { idempotencyKey: generateIdempotencyKey("suspend"), body: {} }); }
  async resumeMachine(id: string): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/resume`, { idempotencyKey: generateIdempotencyKey("resume"), body: {} }); }
  async stopMachine(id: string, timeoutSeconds = 60): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/stop`, { idempotencyKey: generateIdempotencyKey("stop"), body: { timeoutSeconds } }); }
  async deleteMachine(id: string, name?: string): Promise<InstaboxOperation> {
    const confirm = name || id;
    return this.request("DELETE", `/v1/machines/${encodeURIComponent(id)}`, { idempotencyKey: generateIdempotencyKey("delete"), confirmDelete: confirm });
  }
  async forkMachine(id: string, opts: { name?: string; metadata?: Record<string, string> } = {}): Promise<InstaboxOperation> { return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/fork`, { idempotencyKey: generateIdempotencyKey("fork"), body: opts }); }
  async logs(id: string, tail = 100): Promise<Record<string, unknown>> { return this.request("GET", `/v1/machines/${encodeURIComponent(id)}/logs?tail=${tail}`); }

  // ---- operations (long-poll with wait=) ----------------------------------
  async getOperation(operationId: string, waitSeconds?: number): Promise<InstaboxOperation> {
    const q = waitSeconds ? `?wait=${Math.min(30, Math.max(1, Math.round(waitSeconds)))}s` : "";
    return this.request("GET", `/v1/operations/${encodeURIComponent(operationId)}${q}`, { timeoutMs: (waitSeconds || 0) * 1000 + 15_000 });
  }
  async waitForOperation(operationId: string, maxWaitMs = 180_000): Promise<InstaboxOperation> {
    const deadline = Date.now() + maxWaitMs;
    let op = await this.getOperation(operationId);
    while (op.state !== "succeeded" && op.state !== "failed") {
      if (Date.now() >= deadline) throw new RenderKitError("SANDBOX_TIMEOUT", `Instabox operation ${operationId} timed out in state ${op.state}`, { retryable: true, httpStatus: 504, details: { operationId } });
      const remaining = Math.max(1, Math.min(25, Math.floor((deadline - Date.now()) / 1000)));
      op = await this.getOperation(operationId, remaining);
    }
    if (op.state === "failed") {
      throw this.classify(500, op.error?.code || "operation_failed", op.error?.message || `Operation ${operationId} failed`, "GET", `/v1/operations/${operationId}`, false, { operationId });
    }
    return op;
  }

  // ---- commands & files ------------------------------------------------
  async exec(machineId: string, payload: { cmd?: string; argv?: string[]; cwd?: string; envs?: Record<string, string>; timeoutSeconds?: number }): Promise<InstaboxExecResult> {
    const timeoutSeconds = Math.min(600, Math.max(1, payload.timeoutSeconds ?? 60));
    return this.request("POST", `/v1/machines/${encodeURIComponent(machineId)}/exec`, { body: { ...payload, timeoutSeconds }, timeoutMs: (timeoutSeconds + 15) * 1000 });
  }
  /** Start a detached job (survives the exec 10-minute limit); redirect output to a log file. */
  async execBackground(machineId: string, command: string, logPath: string, cwd?: string, envs?: Record<string, string>): Promise<{ pid: string; stdout: string }> {
    const res = await this.exec(machineId, { cmd: `nohup bash -lc ${shellQuote(command)} > ${shellQuote(logPath)} 2>&1 < /dev/null & echo "PID=$!"`, cwd, envs, timeoutSeconds: 30 });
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
  async putActivityLease(machineId: string, taskId: string, ttlSeconds = 300): Promise<unknown> {
    return this.request("PUT", `/v1/machines/${encodeURIComponent(machineId)}/activity-leases/${encodeURIComponent(taskId)}`, { body: { ttlSeconds } });
  }
  async deleteActivityLease(machineId: string, taskId: string): Promise<void> {
    await this.request("DELETE", `/v1/machines/${encodeURIComponent(machineId)}/activity-leases/${encodeURIComponent(taskId)}`);
  }

  // ---- snapshots ("pre-optimized sandboxes") ----------------------------
  async listSnapshots(): Promise<{ snapshots: Array<{ id: string; name: string; status: string; sourceMachineId?: string; createdAt?: string }> }> { return this.request("GET", "/v1/snapshots"); }
  async saveSnapshot(machineId: string, name: string, description?: string): Promise<{ id: string; name: string; status: string }> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(machineId)}/snapshots`, { idempotencyKey: generateIdempotencyKey("snap"), body: { name, ...(description ? { description } : {}) }, timeoutMs: 600_000 });
  }
  async deleteSnapshot(id: string): Promise<void> { await this.request("DELETE", `/v1/snapshots/${encodeURIComponent(id)}`, { idempotencyKey: generateIdempotencyKey("delsnap"), confirmDelete: id }); }

  // ---- health -------------------------------------------------------------
  async healthCheck(): Promise<InstaboxHealthReport> {
    const checkedAt = new Date().toISOString();
    try {
      const [orgsRes, machinesRes, templatesRes, usageRes] = await Promise.all([this.listOrgs(), this.listMachines(), this.listTemplates(), this.getUsage()]);
      const org = orgsRes.orgs[0];
      const machines = machinesRes.machines || [];
      const running = machines.filter((m) => m.state === "running").length;
      const creatable = Array.from(new Set((templatesRes.templates || []).filter((t) => t.creatable && t.os === "linux").map((t) => t.id))).sort();
      return {
        ok: true, apiUrl: this.apiUrl, authenticated: true, orgId: org?.id, orgTier: org?.tier || usageRes.org?.tier, cardRequired: org?.cardRequired,
        machineCount: machines.length, runningCount: running, limits: usageRes.limits || null, availableTemplates: creatable,
        message: machines.length === 0 && org?.cardRequired
          ? "Instabox authenticated. This free-plan workspace must add a verification card before any sandbox can be created (no charge): https://dashboard.instabox.sh/card"
          : `Instabox healthy (${running}/${machines.length} machines running; plan limit ${usageRes.limits?.maxMachines ?? "?"}).`,
        checkedAt
      };
    } catch (err) {
      const e = err as RenderKitError;
      return { ok: false, apiUrl: this.apiUrl, authenticated: e.code !== "INSTABOX_UNAVAILABLE" && e.httpStatus !== 401, machineCount: 0, runningCount: 0, limits: null, availableTemplates: [], message: e.message, checkedAt };
    }
  }
}

export function shellQuote(s: string): string {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}
