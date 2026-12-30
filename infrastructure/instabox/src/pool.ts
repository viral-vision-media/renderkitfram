import type { WorkerInfo } from "@renderkitfram/core";
import { InstaboxClient, type InstaboxMachine } from "./client.ts";

export const DEFAULT_POOL_SIZE = 5;

const WORKER_ROLES: Array<WorkerInfo["role"]> = ["visual", "visual", "audio", "visual", "media"];

export interface SandboxPoolStatus {
  targetSize: number;
  discovered: number;
  running: number;
  suspended: number;
  workers: WorkerInfo[];
}

function machineToWorkerInfo(m: InstaboxMachine, index: number): WorkerInfo {
  const role = (m.metadata?.role as WorkerInfo["role"]) || WORKER_ROLES[index % WORKER_ROLES.length] || "general";
  const state: WorkerInfo["state"] =
    m.state === "running" ? "idle" :
    m.state === "suspended" || m.state === "paused" ? "suspended" :
    m.state === "starting" ? "starting" :
    m.state === "stopped" ? "offline" :
    "unhealthy";

  return {
    workerId: m.name || m.id,
    sandboxId: m.id,
    name: m.name || `rkf-worker-${index + 1}`,
    role,
    state,
    vcpus: m.spec?.vcpus ?? 4,
    memMiB: m.spec?.memMiB ?? 8192,
    diskGiB: m.spec?.persistentDiskGiB ?? 20,
    capabilities:
      role === "audio"
        ? ["bgm", "sfx", "narration", "supercollider", "csound", "faust", "kokoro"]
        : role === "media"
          ? ["ffmpeg", "ffprobe", "qc", "muxing", "publishing"]
          : ["chromium", "playwright", "60fps_cfr", "html_css_js", "canvas", "svg", "ffmpeg"],
    lastHeartbeatAt: m.updatedAt || new Date().toISOString(),
    provider: "instabox"
  };
}

/**
 * Dynamic 5-sandbox Instabox worker pool coordinator.
 * Reuses existing pre-optimized sandboxes before provisioning new ones.
 */
export class InstaboxSandboxPool {
  constructor(
    private readonly client: InstaboxClient,
    private readonly targetSize = DEFAULT_POOL_SIZE
  ) {}

  async discover(): Promise<SandboxPoolStatus> {
    const { machines } = await this.client.listMachines();
    const rkfMachines = machines.filter(
      (m) => m.metadata?.project === "renderkitfram" || m.name?.startsWith("rkf-")
    );
    const poolMachines = rkfMachines.length > 0 ? rkfMachines : machines;
    const workers = poolMachines.map((m, i) => machineToWorkerInfo(m, i));
    return {
      targetSize: this.targetSize,
      discovered: workers.length,
      running: workers.filter((w) => w.state === "idle" || w.state === "busy").length,
      suspended: workers.filter((w) => w.state === "suspended").length,
      workers
    };
  }

  async ensureAvailableSandbox(preferredRole?: WorkerInfo["role"]): Promise<InstaboxMachine> {
    const { machines } = await this.client.listMachines();
    const candidates = machines.filter(
      (m) => m.metadata?.project === "renderkitfram" || m.name?.startsWith("rkf-")
    );
    const pool = candidates.length > 0 ? candidates : machines;

    // 1. Prefer an already running machine matching the role
    const runningExact = pool.find(
      (m) => m.state === "running" && (!preferredRole || m.metadata?.role === preferredRole)
    );
    if (runningExact) return runningExact;

    const runningAny = pool.find((m) => m.state === "running");
    if (runningAny) return runningAny;

    // 2. Wake a suspended / paused machine
    const suspended = pool.find((m) => m.state === "suspended" || m.state === "paused");
    if (suspended) {
      return this.client.wakeMachine(suspended.id);
    }

    // 3. Start a stopped machine
    const stopped = pool.find((m) => m.state === "stopped");
    if (stopped) {
      const op = await this.client.startMachine(stopped.id);
      const done = await this.client.waitForOperation(op.id);
      if (done.machine) return done.machine;
      return this.client.getMachine(stopped.id);
    }

    // 4. Provision a new pre-optimized agent-browser sandbox (has Chromium preinstalled!)
    const slot = pool.length + 1;
    const role = preferredRole || WORKER_ROLES[(slot - 1) % WORKER_ROLES.length] || "general";
    const op = await this.client.createMachine({
      name: `rkf-worker-${slot}`,
      templateId: "agent-browser",
      autoSuspendAfterSeconds: 1800,
      metadata: {
        project: "renderkitfram",
        role,
        poolSlot: String(slot)
      }
    });
    const done = await this.client.waitForOperation(op.id);
    if (done.machine) return done.machine;
    if (!done.machineId) {
      throw new Error("Instabox createMachine operation succeeded without machineId");
    }
    return this.client.getMachine(done.machineId);
  }
}
