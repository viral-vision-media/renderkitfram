import { RenderKitError } from "@renderkitfram/core";

export interface InstaboxConfig {
  apiKey: string;
  apiUrl?: string;
  timeoutMs?: number;
}

export interface InstaboxMachineSpec {
  vcpus: number;
  memMiB: number;
  persistentDiskGiB: number;
  rootDiskGiB?: number;
}

export interface InstaboxMachine {
  id: string;
  name: string;
  state: string;
  desiredState?: string;
  orgId?: string;
  template?: { id?: string; version?: string };
  spec?: InstaboxMachineSpec;
  metadata?: Record<string, string>;
  autoSuspendAfterSeconds?: number;
  operationId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  lastError?: string | null;
}

export interface InstaboxOperation {
  id: string;
  machineId?: string;
  type?: string;
  state: "pending" | "running" | "succeeded" | "failed" | string;
  phase?: string;
  error?: { code?: string; message?: string } | null;
  machine?: InstaboxMachine;
}

export interface InstaboxExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut?: boolean;
  truncated?: boolean;
  signal?: string | null;
  oomKilled?: boolean;
  diskWarning?: Record<string, unknown> | null;
}

export interface InstaboxCreateOptions {
  name?: string;
  templateId?: string;
  snapshotId?: string;
  autoSuspendAfterSeconds?: number;
  metadata?: Record<string, string>;
  env?: Record<string, string>;
  idempotencyKey?: string;
}

export interface InstaboxHealthReport {
  ok: boolean;
  apiUrl: string;
  authenticated: boolean;
  orgId?: string;
  orgTier?: string;
  cardRequired?: boolean;
  machineCount: number;
  runningCount: number;
  availableTemplates: string[];
  message: string;
}

function generateIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
    : Math.random().toString(36).slice(2, 18);
  return `rkf-${prefix}-${Date.now()}-${rand}`;
}

/**
 * Real Instabox REST API v1 client verified against https://api.instabox.sh/v1/openapi.json.
 * Compatible with both Cloudflare Workers and Node.js 20+.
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

  private async request<T>(
    method: string,
    path: string,
    options?: {
      body?: unknown;
      rawBody?: string | Uint8Array;
      contentType?: string;
      idempotencyKey?: string;
      timeoutMs?: number;
    }
  ): Promise<T> {
    const headers: Record<string, string> = {
      "X-API-Key": this.apiKey,
      "User-Agent": "renderkitfram/1.0"
    };
    if (options?.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }
    let body: string | Uint8Array | undefined;
    if (options?.rawBody !== undefined) {
      body = options.rawBody;
      if (options.contentType) headers["Content-Type"] = options.contentType;
    } else if (options?.body !== undefined) {
      body = JSON.stringify(options.body);
      headers["Content-Type"] = "application/json";
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? this.timeoutMs);

    try {
      const res = await fetch(`${this.apiUrl}${path}`, {
        method,
        headers,
        body: body as unknown as undefined,
        signal: controller.signal
      });
      const text = await res.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }

      if (!res.ok) {
        const errObj = (parsed as { error?: { code?: string; message?: string; retryable?: boolean } })?.error;
        const code = errObj?.code || `http_${res.status}`;
        const message = errObj?.message || `Instabox API ${method} ${path} failed with HTTP ${res.status}`;
        if (code === "card_required") {
          throw new RenderKitError("INSTABOX_CARD_REQUIRED", message, {
            retryable: false,
            httpStatus: 403,
            details: { provider: "instabox", actionUrl: "https://dashboard.instabox.sh/card", apiCode: code }
          });
        }
        throw new RenderKitError(
          res.status >= 500 || res.status === 429 ? "INSTABOX_UNAVAILABLE" : "INSTABOX_API_ERROR",
          message,
          {
            retryable: Boolean(errObj?.retryable) || res.status >= 500 || res.status === 429,
            httpStatus: res.status,
            details: { provider: "instabox", apiCode: code, path }
          }
        );
      }

      return parsed as T;
    } catch (err) {
      if (err instanceof RenderKitError) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new RenderKitError("SANDBOX_TIMEOUT", `Instabox request timed out: ${method} ${path}`, {
          retryable: true,
          httpStatus: 504
        });
      }
      throw new RenderKitError(
        "INSTABOX_UNAVAILABLE",
        err instanceof Error ? err.message : "Network error calling Instabox API",
        { retryable: true, httpStatus: 502 }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async getMe(): Promise<Record<string, unknown>> {
    return this.request("GET", "/v1/me");
  }

  async listOrgs(): Promise<{ orgs: Array<{ id: string; name: string; tier: string; cardRequired?: boolean; allowedSpecs?: InstaboxMachineSpec[] }> }> {
    return this.request("GET", "/v1/orgs");
  }

  async listTemplates(): Promise<{ templates: Array<{ id: string; version: string; os?: string; creatable?: boolean; description?: string; defaultSpec?: InstaboxMachineSpec }> }> {
    return this.request("GET", "/v1/templates");
  }

  async listMachines(): Promise<{ machines: InstaboxMachine[]; nextCursor: string | null }> {
    return this.request("GET", "/v1/machines");
  }

  async getMachine(id: string): Promise<InstaboxMachine> {
    return this.request("GET", `/v1/machines/${encodeURIComponent(id)}`);
  }

  async createMachine(opts: InstaboxCreateOptions = {}): Promise<InstaboxOperation> {
    const idempotencyKey = opts.idempotencyKey || generateIdempotencyKey("create");
    return this.request("POST", "/v1/machines", {
      idempotencyKey,
      body: {
        ...(opts.name ? { name: opts.name } : {}),
        ...(opts.snapshotId ? { snapshotId: opts.snapshotId } : { templateId: opts.templateId || "agent-browser" }),
        autoSuspendAfterSeconds: opts.autoSuspendAfterSeconds ?? 1800,
        ...(opts.metadata ? { metadata: opts.metadata } : {}),
        ...(opts.env ? { env: opts.env } : {})
      }
    });
  }

  async startMachine(id: string, idempotencyKey?: string): Promise<InstaboxOperation> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/start`, {
      idempotencyKey: idempotencyKey || generateIdempotencyKey("start"),
      body: {}
    });
  }

  async wakeMachine(id: string): Promise<InstaboxMachine> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/wake`, { body: {} });
  }

  async suspendMachine(id: string, idempotencyKey?: string): Promise<InstaboxOperation> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/suspend`, {
      idempotencyKey: idempotencyKey || generateIdempotencyKey("suspend"),
      body: {}
    });
  }

  async resumeMachine(id: string, idempotencyKey?: string): Promise<InstaboxOperation> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/resume`, {
      idempotencyKey: idempotencyKey || generateIdempotencyKey("resume"),
      body: {}
    });
  }

  async stopMachine(id: string, idempotencyKey?: string): Promise<InstaboxOperation> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(id)}/stop`, {
      idempotencyKey: idempotencyKey || generateIdempotencyKey("stop"),
      body: {}
    });
  }

  async deleteMachine(id: string, idempotencyKey?: string): Promise<InstaboxOperation> {
    return this.request("DELETE", `/v1/machines/${encodeURIComponent(id)}`, {
      idempotencyKey: idempotencyKey || generateIdempotencyKey("delete")
    });
  }

  async getOperation(operationId: string, waitSeconds?: number): Promise<InstaboxOperation> {
    const q = waitSeconds ? `?wait=${Math.min(60, Math.max(1, Math.round(waitSeconds)))}` : "";
    return this.request("GET", `/v1/operations/${encodeURIComponent(operationId)}${q}`);
  }

  async waitForOperation(operationId: string, maxWaitMs = 120_000): Promise<InstaboxOperation> {
    const deadline = Date.now() + maxWaitMs;
    let op = await this.getOperation(operationId);
    while (op.state !== "succeeded" && op.state !== "failed") {
      if (Date.now() >= deadline) {
        throw new RenderKitError("SANDBOX_TIMEOUT", `Instabox operation ${operationId} timed out in state ${op.state}`, {
          retryable: true,
          httpStatus: 504
        });
      }
      await new Promise((r) => setTimeout(r, 2000));
      op = await this.getOperation(operationId);
    }
    if (op.state === "failed") {
      throw new RenderKitError("INSTABOX_API_ERROR", op.error?.message || `Operation ${operationId} failed`, {
        retryable: false,
        httpStatus: 500,
        details: { operationId, apiCode: op.error?.code }
      });
    }
    return op;
  }

  async exec(
    machineId: string,
    payload: { cmd?: string; argv?: string[]; cwd?: string; envs?: Record<string, string>; timeoutSeconds?: number }
  ): Promise<InstaboxExecResult> {
    const timeoutSeconds = Math.min(600, Math.max(1, payload.timeoutSeconds ?? 120));
    return this.request("POST", `/v1/machines/${encodeURIComponent(machineId)}/exec`, {
      body: { ...payload, timeoutSeconds },
      timeoutMs: (timeoutSeconds + 15) * 1000
    });
  }

  async uploadFile(
    machineId: string,
    remotePath: string,
    content: Uint8Array | string,
    options?: { mode?: string; parents?: boolean }
  ): Promise<{ path: string; size: number; sha256: string; created: boolean }> {
    const params = new URLSearchParams({
      path: remotePath,
      parents: String(options?.parents ?? true)
    });
    if (options?.mode) params.set("mode", options.mode);
    const rawBody = typeof content === "string" ? new TextEncoder().encode(content) : content;
    return this.request("PUT", `/v1/machines/${encodeURIComponent(machineId)}/files?${params.toString()}`, {
      rawBody,
      contentType: "application/octet-stream",
      timeoutMs: 120_000
    });
  }

  async readFile(machineId: string, remotePath: string): Promise<{ path: string; content?: string; size: number; type: string; binary?: boolean }> {
    const params = new URLSearchParams({ path: remotePath });
    return this.request("GET", `/v1/machines/${encodeURIComponent(machineId)}/files?${params.toString()}`);
  }

  async downloadFileBytes(machineId: string, remotePath: string): Promise<ArrayBuffer> {
    const params = new URLSearchParams({ path: remotePath });
    const res = await fetch(`${this.apiUrl}/v1/machines/${encodeURIComponent(machineId)}/files/content?${params.toString()}`, {
      headers: { "X-API-Key": this.apiKey, "User-Agent": "renderkitfram/1.0" }
    });
    if (!res.ok) {
      throw new RenderKitError("INSTABOX_API_ERROR", `Failed to download ${remotePath}: HTTP ${res.status}`, {
        retryable: res.status >= 500,
        httpStatus: res.status
      });
    }
    return res.arrayBuffer();
  }

  async createUploadUrl(machineId: string, remotePath: string, expiresInSeconds = 900): Promise<{ url: string; expiresAt: string; maxBytes: number }> {
    return this.request("POST", `/v1/machines/${encodeURIComponent(machineId)}/files/upload-url`, {
      body: { path: remotePath, parents: true, expiresInSeconds }
    });
  }

  async listSnapshots(): Promise<{ snapshots: Array<{ id: string; name?: string; state?: string }> }> {
    return this.request("GET", "/v1/snapshots");
  }

  async healthCheck(): Promise<InstaboxHealthReport> {
    try {
      const [orgsRes, machinesRes, templatesRes] = await Promise.all([
        this.listOrgs(),
        this.listMachines(),
        this.listTemplates()
      ]);
      const org = orgsRes.orgs[0];
      const machines = machinesRes.machines || [];
      const runningCount = machines.filter((m) => m.state === "running").length;
      const creatableTemplates = Array.from(
        new Set(
          (templatesRes.templates || [])
            .filter((t) => t.creatable && t.os === "linux")
            .map((t) => t.id)
        )
      ).sort();

      return {
        ok: true,
        apiUrl: this.apiUrl,
        authenticated: true,
        orgId: org?.id,
        orgTier: org?.tier,
        cardRequired: org?.cardRequired,
        machineCount: machines.length,
        runningCount,
        availableTemplates: creatableTemplates,
        message: org?.cardRequired && machines.length === 0
          ? "Instabox API connected and authenticated. Free plan requires adding a verification card at https://dashboard.instabox.sh/card before creating sandboxes."
          : `Instabox API healthy (${runningCount}/${machines.length} machines running).`
      };
    } catch (err) {
      return {
        ok: false,
        apiUrl: this.apiUrl,
        authenticated: false,
        machineCount: 0,
        runningCount: 0,
        availableTemplates: [],
        message: err instanceof Error ? err.message : "Failed to reach Instabox API"
      };
    }
  }
}
