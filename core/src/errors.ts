export type RenderKitErrorCode =
  | "VALIDATION_ERROR"
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INSTABOX_CARD_REQUIRED"
  | "INSTABOX_UNAVAILABLE"
  | "INSTABOX_API_ERROR"
  | "SANDBOX_TIMEOUT"
  | "BROWSER_CRASH"
  | "FFMPEG_FAILURE"
  | "QC_FAILED"
  | "AUDIO_ERROR"
  | "PUBLISHING_ERROR"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

export class RenderKitError extends Error {
  readonly code: RenderKitErrorCode;
  readonly retryable: boolean;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: RenderKitErrorCode,
    message: string,
    options?: {
      retryable?: boolean;
      httpStatus?: number;
      details?: Record<string, unknown>;
      cause?: unknown;
    }
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "RenderKitError";
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.httpStatus = options?.httpStatus ?? 500;
    this.details = options?.details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      httpStatus: this.httpStatus,
      ...(this.details ? { details: this.details } : {})
    };
  }
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof RenderKitError) return err.retryable;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return msg.includes("timeout") || msg.includes("429") || msg.includes("503") || msg.includes("econnreset");
  }
  return false;
}
