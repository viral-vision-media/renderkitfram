import { RenderKitError, type WorkerInfo } from "@renderkitfram/core";
import { InstaboxClient, shellQuote, type InstaboxLimits, type InstaboxMachine } from "./client.ts";

export const DEFAULT_POOL_SIZE = 5;
export const WORKER_HOME = "/data/home/renderkitfram";
export const BOOTSTRAP_MARKER = `${WORKER_HOME}/.bootstrap-ok`;
const WORKER_ROLES: Array<WorkerInfo["role"]> = ["visual", "visual", "audio", "visual", "media"];

export interface SandboxPoolStatus {
  targetSize: number; planLimit: number | null; discovered: number; running: number; suspended: number; stopped: number;
  bootstrapped: number; cardRequired: boolean | null; workers: WorkerInfo[]; snapshots: string[];
}

export interface BootstrapOptions { gatewayUrl: string; workerKey: string; engineVersion: string; repoUrl?: string; installKokoro?: boolean }

export interface PoolOptions { targetSize?: number; templateId?: string; repoUrl?: string; /** Instabox-side auto-delete safety valve in seconds (60-86400). */ deleteAfterSeconds?: number }

export function machineToWorkerInfo(m: InstaboxMachine, index: number): WorkerInfo {
  const role = (m.metadata?.role as WorkerInfo["role"]) || WORKER_ROLES[index % WORKER_ROLES.length] || "general";
  const state: WorkerInfo["state"] =
    m.state === "running" ? "idle" : m.state === "suspended" || m.state === "paused" ? "suspended" : m.state === "starting" || m.state === "resuming" ? "starting" : m.state === "stopped" ? "offline" : "unhealthy";
  return {
    workerId: m.name || m.id, name: m.name || `rkf-worker-${index + 1}`, kind: "instabox", sandboxId: m.id, machineName: m.name, role, state,
    vcpus: m.spec?.vcpus ?? 4, memMiB: m.spec?.memMiB ?? 8192, diskGiB: m.spec?.persistentDiskGiB ?? 20,
    capabilities: role === "audio" ? ["chromium", "ffmpeg", "audio", "narration", "qc"] : role === "media" ? ["chromium", "ffmpeg", "qc"] : ["chromium", "ffmpeg", "audio", "narration", "qc"],
    maxConcurrency: 1, activeJobs: 0, lastHeartbeatAt: m.updatedAt || new Date().toISOString(), provider: "instabox",
    engine: { template: m.template?.id, state: m.state }
  };
}

/**
 * Dynamic Instabox worker pool. Reuses existing machines before provisioning; sizes itself from the
 * workspace's real plan limits (the free plan allows 1 machine, so "five sandboxes" is a plan
 * property, not a hard-coded number); bootstraps and snapshots pre-optimized workers.
 */
export class InstaboxSandboxPool {
  private limitsCache: { at: number; limits: InstaboxLimits | null } | null = null;
  readonly targetSize: number;
  readonly templateId: string;
  readonly repoUrl: string;
  readonly deleteAfterSeconds?: number;

  constructor(private readonly client: InstaboxClient, targetSize = DEFAULT_POOL_SIZE, opts: PoolOptions = {}) {
    this.targetSize = Math.max(1, targetSize);
    this.templateId = opts.templateId || "agent-browser";
    this.repoUrl = opts.repoUrl || "https://github.com/viral-vision-media/renderkitfram.git";
    this.deleteAfterSeconds = opts.deleteAfterSeconds;
  }

  async limits(): Promise<InstaboxLimits | null> {
    if (this.limitsCache && Date.now() - this.limitsCache.at < 60_000) return this.limitsCache.limits;
    try {
      const usage = await this.client.getUsage();
      this.limitsCache = { at: Date.now(), limits: usage.limits || null };
    } catch {
      this.limitsCache = { at: Date.now(), limits: null };
    }
    return this.limitsCache.limits;
  }

  async effectiveSize(): Promise<number> {
    const limits = await this.limits();
    const planMax = limits?.maxMachines ?? this.targetSize;
    return Math.max(1, Math.min(this.targetSize, planMax));
  }

  isPoolMachine(m: InstaboxMachine): boolean {
    return m.metadata?.project === "renderkitfram" || Boolean(m.name?.startsWith("rkf-"));
  }

  async discover(): Promise<SandboxPoolStatus> {
    const [{ machines }, limits, { snapshots }] = await Promise.all([this.client.listMachines(), this.limits(), this.client.listSnapshots().catch(() => ({ snapshots: [] }))]);
    const pool = machines.filter((m) => this.isPoolMachine(m));
    const workers = pool.map((m, i) => machineToWorkerInfo(m, i));
    return {
      targetSize: this.targetSize, planLimit: limits?.maxMachines ?? null, discovered: workers.length,
      running: workers.filter((w) => w.state === "idle" || w.state === "busy" || w.state === "starting").length,
      suspended: workers.filter((w) => w.state === "suspended").length, stopped: workers.filter((w) => w.state === "offline").length,
      bootstrapped: 0, cardRequired: null, workers, snapshots: snapshots.map((s) => s.name)
    };
  }

  /** Prefer a running idle pool machine → wake suspended → start stopped → create (or surface card_required). */
  async ensureAvailableSandbox(preferredRole?: WorkerInfo["role"], bootstrapTag?: string): Promise<InstaboxMachine> {
    const { machines } = await this.client.listMachines();
    // Every machine this key can see belongs to the workspace the key unlocks, so when none carries the
    // pool label (a sandbox created by hand or by an older gateway) the unlabelled ones are adopted — a
    // single-machine plan would otherwise refuse to create a second sandbox and strand every job.
    const labelled = machines.filter((m) => this.isPoolMachine(m));
    const pool = labelled.length ? labelled : machines;
    const running = pool.find((m) => m.state === "running" && (!preferredRole || m.metadata?.role === preferredRole)) || pool.find((m) => m.state === "running");
    if (running) return running;
    // Paused (idle or manual): the documented `resume` operation continues it with memory intact.
    const suspended = pool.find((m) => m.state === "suspended" || m.state === "suspending" || m.state === "paused");
    if (suspended) return this.client.wakeMachine(suspended.id).catch(() => this.client.getMachine(suspended.id));
    const stopped = pool.find((m) => m.state === "stopped" || m.state === "stopping");
    if (stopped) {
      await new Promise((r) => setTimeout(r, stopped.state === "stopping" ? 5_000 : 0));
      const op = await this.client.startMachine(stopped.id);
      const done = await this.client.waitForOperation(op.id);
      if (done.machine) return done.machine;
      return this.client.getMachine(done.machineId || stopped.id);
    }
    // Still booting? Wait for the in-flight create/start to finish instead of provisioning another machine.
    const transitional = pool.find((m) => ["creating", "starting", "resuming"].includes(m.state));
    if (transitional && transitional.operationId) {
      try {
        const done = await this.client.waitForOperation(transitional.operationId, 240_000);
        if (done.machine) return done.machine;
        if (done.machineId) return this.client.getMachine(done.machineId);
      } catch { /* fall through to provisioning */ }
    }
    // Provision: prefer the pre-optimized snapshot when one exists for the current engine version.
    const tag = bootstrapTag || "latest";
    const { snapshots } = await this.client.listSnapshots().catch(() => ({ snapshots: [] as Array<{ id: string; name: string; status: string }> }));
    const snap = snapshots.find((s) => s.name.startsWith("rkf-worker") && s.name.includes(tag) && s.status === "ready");
    const size = await this.effectiveSize();
    if (pool.length >= size && pool.length > 0) {
      throw new RenderKitError("NO_EXECUTOR", `All ${pool.length} Instabox machine(s) are unavailable (states: ${pool.map((m) => m.state).join(", ")}).`, { retryable: true, details: { planLimit: size } });
    }
    const slot = pool.length + 1;
    const role = preferredRole || WORKER_ROLES[(slot - 1) % WORKER_ROLES.length] || "general";
    // Names must be unique among the org's live sandboxes: a stale `rkf-worker-N` (deleted, stopped or paused)
    // would make the create fail with 409, so pick the first free slot number.
    const taken = new Set(pool.map((m) => m.name));
    let n = slot;
    while (taken.has(`rkf-worker-${n}`)) n++;
    const op = await this.client.createMachine({
      name: `rkf-worker-${n}`, snapshotId: snap?.id, templateId: snap ? undefined : this.templateId,
      metadata: { project: "renderkitfram", role, poolSlot: String(n), ...(snap ? { fromSnapshot: snap.name } : {}) },
      ...(this.deleteAfterSeconds ? { deleteAfterSeconds: this.deleteAfterSeconds } : {})
    });
    const done = await this.client.waitForOperation(op.id, 240_000);
    if (done.machine) return done.machine;
    if (!done.machineId) throw new RenderKitError("INSTABOX_API_ERROR", "Instabox create operation succeeded without a machine id");
    return this.client.getMachine(done.machineId);
  }

  /** True when the bootstrap marker exists AND names the engine version we want: a bumped version
   *  (new engine code) re-bootstraps an existing sandbox instead of silently running the old checkout. */
  async isBootstrapped(machine: InstaboxMachine, engineVersion?: string): Promise<boolean> {
    try {
      const res = await this.client.exec(machine.id, { cmd: `test -f ${BOOTSTRAP_MARKER} && cat ${BOOTSTRAP_MARKER} || echo missing`, timeoutSeconds: 20 });
      return res.exitCode === 0 && !res.stdout.includes("missing") && (!engineVersion || res.stdout.includes(`engine=${engineVersion}`));
    } catch {
      return false;
    }
  }

  /** Upload and start the bootstrap script. No secret is needed by it (the daemon is started later), so the
   *  command line carries none and the script runs detached with its output in bootstrap.log. */
  async bootstrap(machine: InstaboxMachine, opts: BootstrapOptions, script: string): Promise<{ pid: string; logPath: string }> {
    const logPath = `${WORKER_HOME}/bootstrap.log`;
    await this.client.uploadFile(machine.id, `${WORKER_HOME}/bootstrap.sh`, new TextEncoder().encode(script), { mode: "0755" });
    const started = await this.client.execBackground(machine.id, `bash ${WORKER_HOME}/bootstrap.sh`, logPath, WORKER_HOME, {
      RKF_GATEWAY_URL: opts.gatewayUrl, RKF_ENGINE_VERSION: opts.engineVersion, RKF_REPO_URL: this.repoUrl,
      RKF_KOKORO: opts.installKokoro === false ? "0" : "1", RKF_MARKER: BOOTSTRAP_MARKER
    });
    return { pid: started.pid, logPath };
  }

  /** Poll the bootstrap log until the marker appears (long installs run detached past the exec limit). */
  async waitBootstrap(machine: InstaboxMachine, maxWaitMs: number, engineVersion?: string): Promise<{ ok: boolean; log: string }> {
    const deadline = Date.now() + maxWaitMs;
    let last = "";
    while (Date.now() < deadline) {
      const ready = await this.isBootstrapped(machine, engineVersion);
      if (ready) return { ok: true, log: last.slice(-600) };
      try {
        const log = await this.client.readFile(machine.id, `${WORKER_HOME}/bootstrap.log`);
        last = log.content || "";
        if (/BOOTSTRAP FAILED/.test(last)) return { ok: false, log: last.slice(-800) };
      } catch { /* log may not exist yet */ }
      await new Promise((r) => setTimeout(r, 10_000));
    }
    return { ok: false, log: last.slice(-800) || "bootstrap timed out" };
  }

  async daemonRunning(machine: InstaboxMachine): Promise<boolean> {
    try {
      const res = await this.client.exec(machine.id, { cmd: "pgrep -f 'renderkitfram_engine.cli worker' >/dev/null && echo running || echo stopped", timeoutSeconds: 20 });
      return res.stdout.includes("running");
    } catch {
      return false;
    }
  }

  /** Start the daemon if it is not running. The worker key and the worker identity travel as exec
   *  environment variables (inherited by the detached process), never on a command line that Instabox
   *  records in the sandbox's command history. */
  async ensureDaemon(machine: InstaboxMachine, opts: BootstrapOptions & { workerId: string; jobsDir?: string; cacheDir?: string }): Promise<{ running: boolean; pid?: string }> {
    if (await this.daemonRunning(machine)) return { running: true };
    const jobs = opts.jobsDir || `${WORKER_HOME}/jobs`;
    const cache = opts.cacheDir || `${WORKER_HOME}/cache`;
    const cmd = [
      `python3 -m renderkitfram_engine.cli worker`,
      `--gateway ${shellQuote(opts.gatewayUrl)}`,
      `--jobs-dir ${shellQuote(jobs)} --cache-dir ${shellQuote(cache)} --poll-interval 3 --max-concurrency 1`
    ].join(" ");
    const started = await this.client.execBackground(machine.id, cmd, `${WORKER_HOME}/worker.log`, `${WORKER_HOME}/repo`, {
      RKF_WORKER_KEY: opts.workerKey, RKF_WORKER_ID: opts.workerId, RKF_WORKER_NAME: machine.name || machine.id,
      KOKORO_MODEL_DIR: `${WORKER_HOME}/models/kokoro`, PYTHONUNBUFFERED: "1", PYTHONPATH: `${WORKER_HOME}/repo/engines`
    });
    await new Promise((r) => setTimeout(r, 2_500));
    const running = await this.daemonRunning(machine);
    return { running, pid: started.pid };
  }

  /** Save a pre-optimized snapshot of a freshly bootstrapped machine so future workers start ready. */
  /** Save a pre-optimized snapshot of a freshly bootstrapped machine so future workers start ready. A live
   *  save of a running sandbox is queued server-side (202 pending) and is polled for a bounded time only: it
   *  must not hold a queue consumer for the full copy. */
  async snapshotIfMissing(machine: InstaboxMachine, tag: string, maxWaitMs = 120_000): Promise<{ id: string; name: string; status: string } | null> {
    const name = `rkf-worker-${tag}`;
    const { snapshots } = await this.client.listSnapshots();
    const existing = snapshots.find((s) => s.name === name && s.status === "ready");
    if (existing) return { id: existing.id, name: existing.name, status: "ready" };
    const pending = snapshots.find((s) => s.name === name && s.status !== "failed");
    if (pending) return null;
    const snap = await this.client.saveSnapshot(machine.id, name, `renderkitfram production worker ${tag} (Chromium, Playwright, FFmpeg, audio engines, Kokoro)`);
    if (snap.status !== "pending") return { id: snap.id, name: snap.name, status: snap.status };
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5_000));
      const cur = (await this.client.listSnapshots().catch(() => ({ snapshots: [] }))).snapshots.find((s) => s.id === snap.id);
      if (!cur) return null;
      if (cur.status === "ready" || cur.status === "failed") return cur.status === "ready" ? { id: cur.id, name: cur.name, status: cur.status } : null;
    }
    return null;
  }

  async cleanup(tag: string): Promise<{ deleted: string[] }> {
    const deleted: string[] = [];
    const { snapshots } = await this.client.listSnapshots().catch(() => ({ snapshots: [] as Array<{ id: string; name: string }> }));
    for (const s of snapshots) {
      if (s.name.startsWith("rkf-worker") && !s.name.includes(tag) && s.name !== `rkf-worker-${tag}`) {
        await this.client.deleteSnapshot(s.id);
        deleted.push(s.name);
      }
    }
    return { deleted };
  }
}
