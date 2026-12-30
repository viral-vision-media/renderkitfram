export interface QueueJobMessage {
  jobId: string;
  action: "execute" | "retry" | "publish";
  requestedAt: string;
}

export interface Env {
  PROJECT_NAME: string;
  ENVIRONMENT: string;
  INSTABOX_API_URL: string;
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
  GALLERY_URL: string;
  DEFAULT_POOL_SIZE: string;
  LOCKED_FPS: string;

  // Bindings
  DB: D1Database;
  JOB_QUEUE: Queue<QueueJobMessage>;

  // Worker secrets (set via `wrangler secret put` — never committed)
  INSTABOX_API_KEY?: string;
  GITHUB_TOKEN?: string;
  MCP_AUTH_TOKEN?: string;
  WORKER_CALLBACK_SECRET?: string;
}

export interface AuthContext {
  authenticated: boolean;
  agentId: string;
  tenantId: string;
  authMode: "token" | "open_readonly";
}
