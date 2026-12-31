export type RenderKitErrorCode =
  | "VALIDATION_ERROR"        // malformed tool input
  | "AUTH_REQUIRED"          // missing or invalid agent credential
  | "FORBIDDEN"               // authenticated but outside the agent's scopes / tenant
  | "NOT_FOUND"
  | "CONFLICT"                // state transition not allowed (idempotency conflict, terminal job)
  | "RATE_LIMITED"
  | "INSTABOX_CARD_REQUIRED"  // Instabox refuses to create sandboxes until a verification card is added
  | "INSTABOX_KEY_INVALID"    // the Instabox API key is revoked / expired / unknown (401) — never retried, the key is disabled
  | "INSTABOX_PAYMENT_REQUIRED" // Instabox 402: credits, spend limit, subscription or payment method — not retryable
  | "INSTABOX_UNAVAILABLE"    // 5xx / 429 / capacity / cooldown — retryable
  | "INSTABOX_API_ERROR"     // other 4xx from Instabox
  | "SANDBOX_TIMEOUT"
  | "NO_EXECUTOR"             // no sandbox could be obtained (plan limit, all busy)
  | "NO_CAPABLE_WORKER"       // no registered worker advertises the required capabilities
  | "QUEUE_TIMEOUT"          // job waited past its queue deadline
  | "JOB_INTERRUPTED"        // worker lost (heartbeat expired) mid-render
  | "CANCELLED"
  | "BROWSER_CRASH"
  | "SCENE_SCRIPT_ERROR"
  | "FFMPEG_FAILURE"
  | "AUDIO_ERROR"
  | "QC_FAILED"
  | "PUBLISHING_ERROR"
  | "STORAGE_ERROR"
  | "UPSTREAM_TIMEOUT"
  | "INTERNAL_ERROR";

const RETRYABLE_CODES = new Set<RenderKitErrorCode>([
  "INSTABOX_UNAVAILABLE", "SANDBOX_TIMEOUT", "NO_EXECUTOR", "NO_CAPABLE_WORKER", "QUEUE_TIMEOUT", "JOB_INTERRUPTED",
  "BROWSER_CRASH", "FFMPEG_FAILURE", "UPSTREAM_TIMEOUT", "RATE_LIMITED", "INTERNAL_ERROR", "STORAGE_ERROR"
]);
const HTTP_STATUS: Record<RenderKitErrorCode, number> = {
  VALIDATION_ERROR: 400, AUTH_REQUIRED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, RATE_LIMITED: 429,
  INSTABOX_CARD_REQUIRED: 403, INSTABOX_KEY_INVALID: 401, INSTABOX_PAYMENT_REQUIRED: 402, INSTABOX_UNAVAILABLE: 503, INSTABOX_API_ERROR: 502, SANDBOX_TIMEOUT: 504,
  NO_EXECUTOR: 503, NO_CAPABLE_WORKER: 503, QUEUE_TIMEOUT: 504, JOB_INTERRUPTED: 503, CANCELLED: 409,
  BROWSER_CRASH: 500, SCENE_SCRIPT_ERROR: 500, FFMPEG_FAILURE: 500, AUDIO_ERROR: 500, QC_FAILED: 422,
  PUBLISHING_ERROR: 502, STORAGE_ERROR: 502, UPSTREAM_TIMEOUT: 504, INTERNAL_ERROR: 500
};

export class RenderKitError extends Error {
  readonly code: RenderKitErrorCode;
  readonly retryable: boolean;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: RenderKitErrorCode,
    message: string,
    options?: { retryable?: boolean; httpStatus?: number; details?: Record<string, unknown>; cause?: unknown }
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "RenderKitError";
    this.code = code;
    this.retryable = options?.retryable ?? RETRYABLE_CODES.has(code);
    this.httpStatus = options?.httpStatus ?? HTTP_STATUS[code] ?? 500;
    this.details = options?.details;
  }

  toJSON() {
    return { code: this.code, message: this.message, retryable: this.retryable, httpStatus: this.httpStatus, ...(this.details ? { details: this.details } : {}) };
  }

  toErrorDetails(stage?: string) {
    return {
      code: this.code, message: this.message, retryable: this.retryable, ...(stage ? { stage } : {}),
      ...(typeof this.details?.docsUrl === "string" ? { docsUrl: this.details.docsUrl } : {}),
      ...(this.details ? { details: this.details } : {})
    };
  }
}

/** HTTP status + retry policy the gateway uses for each error code. */
export const ERROR_RESPONSES: Record<RenderKitErrorCode, { status: number; retry: boolean; retryAfterSeconds?: number }> = Object.fromEntries(
  (Object.keys(HTTP_STATUS) as RenderKitErrorCode[]).map((code) => [code, { status: HTTP_STATUS[code], retry: RETRYABLE_CODES.has(code) }])
) as Record<RenderKitErrorCode, { status: number; retry: boolean; retryAfterSeconds?: number }>;

export function retryPolicyFor(code: RenderKitErrorCode): { retryable: boolean; maxRetries: number; backoffSeconds: number[] } {
  if (code === "INSTABOX_CARD_REQUIRED" || code === "INSTABOX_KEY_INVALID" || code === "INSTABOX_PAYMENT_REQUIRED" || code === "NO_CAPABLE_WORKER") return { retryable: false, maxRetries: 0, backoffSeconds: [] };
  if (code === "JOB_INTERRUPTED" || code === "BROWSER_CRASH" || code === "SANDBOX_TIMEOUT") return { retryable: true, maxRetries: 3, backoffSeconds: [5, 20, 60] };
  if (RETRYABLE_CODES.has(code)) return { retryable: true, maxRetries: 2, backoffSeconds: [15, 60] };
  return { retryable: false, maxRetries: 0, backoffSeconds: [] };
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof RenderKitError) return err.retryable;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return msg.includes("timeout") || msg.includes("429") || msg.includes("503") || msg.includes("econnreset");
  }
  return false;
}

const SECRET_PATTERNS: RegExp[] = [
  /ibk_[A-Za-z0-9_\-]{8,}/g, /github_pat_[A-Za-z0-9_]{10,}/g, /gh[pousr]_[A-Za-z0-9]{10,}/g, /cfut_[A-Za-z0-9_\-]{8,}/g,
  /rkf_(?:agent|worker|admin)_[A-Za-z0-9_\-]{8,}/g, /sk-[A-Za-z0-9\-]{16,}/g, /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g
];

/** Scrub credential-looking strings from anything that may reach a log, a job record or a model. */
export function redactSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    let out: string = value;
    for (const re of SECRET_PATTERNS) out = out.replace(re, "[REDACTED]");
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactSecrets(v);
    return out;
  }
  return value;
}
