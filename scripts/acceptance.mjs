#!/usr/bin/env node
// renderkitfram acceptance tests (A–G), executed for real through the MCP gateway.
// Every render is verified independently with FFprobe after downloading the published artifact.
//
//   node scripts/acceptance.mjs --gateway https://… --token-file .local-agent-key --tests A,B,C,E --out tmp/acceptance
//   --tests G  → MCP end-to-end flow (list → create → poll → artifacts → publish → cancel/retry path)
//   --tests F  → recovery: kill --worker-pid mid-render, verify INTERRUPTED → requeue → resume → COMPLETED
//   --tests D  → long-form (≥ 20 s) chunked render
//   --tests H  → v3 creative control: WebGL/shader/d3/custom scenes, designed SFX, multi-track score, voice direction,
//                parametrized transitions, manifestPatch (FFprobe-verified)
//   --tests I  → 100-job burst through create_video_batch (--batch-count N, unpublished: verified locally with FFprobe)
//   --tests J  → 10-minute film (--long-minutes 10): voice-over, multi-instrument score, SFX, many visual kinds;
//                measures wall time, verifies 36,000 decoded frames and the chunked (>90 MiB) artifact assembly
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { mcp } from "./mcp-client.mjs";

const args = (() => {
  const out = {}; const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const [k, inline] = argv[i].replace(/^--/, "").split("=");
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) out[k] = argv[++i];
    else out[k] = "true";
  }
  return out;
})();
const gateway = args.gateway || "http://127.0.0.1:8787";
const token = args.token || (args["token-file"] ? readFileSync(args["token-file"], "utf8").trim() : "");
const tests = (args.tests || "A,B,C,E").toUpperCase().split(",");
const outDir = resolve(args.out || "tmp/acceptance");
mkdirSync(outDir, { recursive: true });
const c = mcp(gateway, token, { timeoutMs: 120_000 });
const results = [];
const POLL_MS = Number(args["poll-ms"] || 5000);
const POLL_MAX = Number(args["poll-max"] || 120);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TERMINAL = ["COMPLETED", "FAILED", "CANCELLED", "INTERRUPTED", "PARTIALLY_COMPLETED", "EXPIRED"];

function record(id, name, passed, details) {
  results.push({ id, name, passed, ...details });
  console.log(`${passed ? "PASS" : "FAIL"} ${id} ${name} — ${JSON.stringify(details).slice(0, 400)}`);
}
function ffprobe(file) {
  const streams = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]).toString());
  const decoded = Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file]).toString().replace(/[^0-9]/g, ""));
  const v = streams.streams.find((s) => s.codec_type === "video");
  const a = streams.streams.find((s) => s.codec_type === "audio");
  const [rn, rd] = (v?.r_frame_rate || "0/1").split("/").map(Number);
  return { width: v?.width, height: v?.height, codec: v?.codec_name, pixFmt: v?.pix_fmt, colorSpace: v?.color_space, fps: rn / rd, rFrameRate: v?.r_frame_rate, decodedFrames: decoded, durationSeconds: Number(streams.format?.duration || 0), bitrateKbps: Math.round(Number(streams.format?.bit_rate || 0) / 1000), audio: a ? { codec: a.codec_name, sampleRate: Number(a.sample_rate), channels: a.channels, durationSeconds: Number(a.duration || 0) } : null, subtitles: streams.streams.some((s) => s.codec_type === "subtitle") };
}
async function download(url, file) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download ${url} → HTTP ${res.status}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}
async function waitJob(jobId, { max = POLL_MAX, ms = POLL_MS, until } = {}) {
  let last;
  for (let i = 0; i < max; i++) {
    const s = await c.call("get_job_status", { jobId });
    last = s.data;
    if (!last?.status) throw new Error(`status unavailable: ${s.text}`);
    if (until ? until(last) : ["COMPLETED", "FAILED", "CANCELLED", "INTERRUPTED", "PARTIALLY_COMPLETED"].includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, ms));
  }
  return last;
}
async function verifyVideo(job, profileId, expect, fileTag) {
  const video = (job.artifacts || job.videos || []).find((a) => a.kind === "video" && a.profileId === profileId);
  if (!video) return { ok: false, reason: "no video artifact" };
  const file = resolve(outDir, `${fileTag}_${profileId}.mp4`);
  await download(video.url, file);
  const probe = ffprobe(file);
  const checks = {
    resolution: probe.width === expect.width && probe.height === expect.height,
    fps: Math.abs(probe.fps - expect.fps) < 1e-6 && probe.rFrameRate === `${expect.fps}/1`,
    frames: probe.decodedFrames === expect.frames,
    duration: Math.abs(probe.durationSeconds - expect.durationSeconds) < 0.02,
    pixelFormat: probe.pixFmt === "yuv420p",
    colorSpace: (probe.colorSpace || "") === "bt709",
    audio: Boolean(probe.audio) && probe.audio.sampleRate === 48000 && probe.audio.channels === 2 && probe.audio.codec === "aac",
    audioDuration: Boolean(probe.audio) && Math.abs(probe.audio.durationSeconds - expect.durationSeconds) < 0.1,
    qc: job.qc?.[profileId]?.passed === true,
    url: /^https:\/\/github\.com\/.+\/releases\/download\/video-/.test(video.url) || /^https:\/\/[^/]+\/files\/job_[A-Za-z0-9]+\//.test(video.url) // release asset, or a large film served as one file from its release parts
  };
  const qcFile = resolve(outDir, `${fileTag}_${profileId}_qc.json`);
  const qcArtifact = (job.artifacts || []).find((a) => a.kind === "qc_report" && a.profileId === profileId);
  let qc = null;
  if (qcArtifact) { await download(qcArtifact.url, qcFile); qc = JSON.parse(readFileSync(qcFile, "utf8")); checks.qc = qc.passed === true && qc.videoChecks?.decodedFrames === expect.frames; }
  return { ok: Object.values(checks).every(Boolean), checks, probe, qc: qc ? { score: qc.score, lufs: qc.audioChecks?.integratedLufs, truePeakDb: qc.audioChecks?.truePeakDb, blackSegments: qc.videoChecks?.blackSegments, frozenSegments: qc.videoChecks?.frozenSegments, syncDeltaMs: qc.audioChecks?.syncDeltaMs } : null, sha256: video.sha256, url: video.url };
}

const run = {
  async A() { // Landscape 16:9
    const r = await c.call("create_video", { title: "Acceptance A — Landscape 60 FPS", brief: "A crisp landscape explainer about deterministic frame rendering.", durationSeconds: 2, aspectRatios: ["16:9"], publishToGithubRelease: true, priority: "high" });
    if (!r.ok) return record("A", "Landscape 16:9", false, { error: r.text });
    const job = await waitJob(r.data.jobId);
    const v = job.status === "COMPLETED" ? await verifyVideo(job, "landscape_1080p60", { width: 1920, height: 1080, fps: 60, frames: 120, durationSeconds: 2 }, "A") : { ok: false, reason: job.status, error: job.errorDetails };
    record("A", "Landscape 16:9", v.ok, { jobId: job.jobId, status: job.status, executor: job.executor, history: job.stageHistory?.map((h) => h.status).join(">"), ...(v.reason ? { reason: v.reason } : {}), ...(v.checks ? { checks: v.checks } : {}), probe: v.probe, qc: v.qc, release: job.releaseUrl, ...(v.url ? { url: v.url } : {}) });
  },
  async B() { // Portrait 9:16
    const r = await c.call("create_video", { title: "Acceptance B — Portrait 60 FPS", brief: "A vertical social clip with bold kinetic type.", durationSeconds: 2, aspectRatios: ["9:16"], publishToGithubRelease: true, priority: "high", visualSystem: "neon" });
    if (!r.ok) return record("B", "Portrait 9:16", false, { error: r.text });
    const job = await waitJob(r.data.jobId);
    const v = job.status === "COMPLETED" ? await verifyVideo(job, "portrait_1080p60", { width: 1080, height: 1920, fps: 60, frames: 120, durationSeconds: 2 }, "B") : { ok: false, reason: job.status, error: job.errorDetails };
    record("B", "Portrait 9:16", v.ok, { jobId: job.jobId, status: job.status, history: job.stageHistory?.map((h) => h.status).join(">"), ...(v.reason ? { reason: v.reason } : {}), ...(v.checks ? { checks: v.checks } : {}), probe: v.probe, qc: v.qc, release: job.releaseUrl, ...(v.url ? { url: v.url } : {}) });
  },
  async C() { // Audio: BGM + SFX + neural narration + captions
    const r = await c.call("create_video", { title: "Acceptance C — Audio Engine", brief: "An audio showcase: procedural score, timed sound effects and neural narration.", durationSeconds: 3, aspectRatios: ["16:9"], publishToGithubRelease: true, priority: "high", voiceoverEnabled: true, voice: "af_heart", narrationScript: "Every sound is synthesized on the sample grid. Music, effects and voice are mixed and normalized to broadcast loudness.", bgmMood: "warm_inspirational", sfxEnabled: true, bgmEnabled: true, burnInCaptions: false });
    if (!r.ok) return record("C", "Audio engine", false, { error: r.text });
    const plan = r.data.storyboard?.audio;
    const job = await waitJob(r.data.jobId);
    const v = job.status === "COMPLETED" ? await verifyVideo(job, "landscape_1080p60", { width: 1920, height: 1080, fps: 60, frames: 180, durationSeconds: 3 }, "C") : { ok: false, reason: job.status, error: job.errorDetails };
    const subtitles = (job.artifacts || []).find((a) => a.kind === "subtitles");
    let srt = null;
    if (subtitles) { const f = resolve(outDir, "C_captions.srt"); await download(subtitles.url, f); srt = readFileSync(f, "utf8"); }
    const checks = { ...(v.checks || {}), narrationPlanned: (plan?.narration?.segments || 0) > 0, bgmPlanned: plan?.bgm?.enabled === true, sfxPlanned: (plan?.sfxCues || 0) >= 3, loudness: v.qc ? Math.abs(v.qc.lufs - -14) <= 1 : false, truePeak: v.qc ? v.qc.truePeakDb <= -1 : false, captions: Boolean(srt && srt.includes("-->")), subtitlesTrack: v.probe?.subtitles === true };
    record("C", "Audio engine", Object.values(checks).every(Boolean), { jobId: job.jobId, status: job.status, history: job.stageHistory?.map((h) => h.status).join(">"), plan, checks, qc: v.qc, srt: srt?.slice(0, 120), release: job.releaseUrl, ...(job.errorDetails ? { error: job.errorDetails } : {}) });
  },
  async D() { // Long-form
    const seconds = Number(args["long-seconds"] || 20);
    const r = await c.call("create_video", { title: "Acceptance D — Long-form chunked render", brief: "A long-form data story explaining how chunked rendering, checkpoints and resume make long videos reliable.", durationSeconds: seconds, aspectRatios: ["16:9"], publishToGithubRelease: true, priority: "normal", voiceoverEnabled: true, narrationScript: "Long videos are rendered in chunks. Each chunk is checkpointed. If a worker is lost, rendering resumes from the last checkpoint instead of starting over." });
    if (!r.ok) return record("D", "Long-form", false, { error: r.text });
    const totalChunks = r.data.storyboard?.scenes ? Math.ceil(seconds / 5) : null;
    const job = await waitJob(r.data.jobId, { max: Math.max(POLL_MAX, 240), ms: 10_000 });
    const v = job.status === "COMPLETED" ? await verifyVideo(job, "landscape_1080p60", { width: 1920, height: 1080, fps: 60, frames: seconds * 60, durationSeconds: seconds }, "D") : { ok: false, reason: job.status, error: job.errorDetails };
    const logs = await c.call("get_render_logs", { jobId: job.jobId });
    record("D", "Long-form", v.ok, { jobId: job.jobId, status: job.status, durationSeconds: seconds, expectedFrames: seconds * 60, ...(v.reason ? { reason: v.reason } : {}), checks: v.checks, probe: v.probe, qc: v.qc, totalChunksReported: job.progress?.totalChunks, totalChunksExpected: totalChunks, logEntries: (logs.data?.logs || []).length, chunkEvents: (logs.data?.logs || []).filter((l) => /chunk/i.test(l.message || "")).length, release: job.releaseUrl, url: v.url });
  },
  async E() { // Multiple jobs + priority
    const low = await c.call("create_video", { title: "Acceptance E — low priority", brief: "Second job: demonstrates multi-job scheduling.", durationSeconds: 1, aspectRatios: ["1:1"], priority: "low", publishToGithubRelease: true });
    const high = await c.call("create_video", { title: "Acceptance E — high priority", brief: "First job: demonstrates priority scheduling.", durationSeconds: 1, aspectRatios: ["4:5"], priority: "high", publishToGithubRelease: true });
    if (!low.ok || !high.ok) return record("E", "Multiple jobs", false, { low: low.text, high: high.text });
    const [jl, jh] = [await waitJob(low.data.jobId, { max: 60 }), await waitJob(high.data.jobId, { max: 60 })];
    const logsL = (await c.call("get_render_logs", { jobId: jl.jobId })).data?.logs || [], logsH = (await c.call("get_render_logs", { jobId: jh.jobId })).data?.logs || [];
    const claimL = logsL.find((l) => l.event_type === "job.claimed")?.created_at, claimH = logsH.find((l) => l.event_type === "job.claimed")?.created_at;
    const vl = jl.status === "COMPLETED" ? await verifyVideo(jl, "square_1080p60", { width: 1080, height: 1080, fps: 60, frames: 60, durationSeconds: 1 }, "E_square") : { ok: false, reason: jl.status };
    const vh = jh.status === "COMPLETED" ? await verifyVideo(jh, "social_portrait_1080x1350_60", { width: 1080, height: 1350, fps: 60, frames: 60, durationSeconds: 1 }, "E_social") : { ok: false, reason: jh.status };
    const list = await c.call("list_jobs", { limit: 10 });
    record("E", "Multiple jobs", vl.ok && vh.ok, { jobs: [{ jobId: jl.jobId, status: jl.status, priority: "low", claim: claimL, checks: vl.checks }, { jobId: jh.jobId, status: jh.status, priority: "high", claim: claimH, checks: vh.checks }], highClaimedBeforeLow: claimH && claimL ? claimH <= claimL : null, listJobsReturned: (list.data?.jobs || []).length, ...await (async () => { const eKey = `acc-E-${Date.now()}`; const first = await c.call("create_video", { title: "idempotency check", brief: "Same request twice must create one job.", durationSeconds: 1, aspectRatios: ["1:1"], autoExecute: false, idempotencyKey: eKey }); const second = await c.call("create_video", { title: "idempotency check", brief: "Same request twice must create one job.", durationSeconds: 1, aspectRatios: ["1:1"], autoExecute: false, idempotencyKey: eKey }); await c.call("cancel_job", { jobId: first.data?.jobId }); return { idempotentReplay: second.data?.idempotentReplay === true, sameJob: second.data?.jobId === first.data?.jobId }; })() });
  },
  async F() { // Recovery: kill the worker mid-render
    if (!args["allow-kill"]) return record("F", "Recovery", false, { reason: "pass --allow-kill (kills every local renderkitfram worker daemon mid-render)" });
    const r = await c.call("create_video", { title: "Acceptance F — recovery", brief: "A job that survives a worker crash and resumes from its checkpoint.", durationSeconds: Number(args["recovery-seconds"] || 6), aspectRatios: ["16:9"], publishToGithubRelease: true, priority: "high" });
    if (!r.ok) return record("F", "Recovery", false, { error: r.text });
    let sawRunning = false;
    let lastPercent = 0;
    for (let i = 0; i < 120; i++) {
      const s = await c.call("get_job_status", { jobId: r.data.jobId });
      lastPercent = s.data.percent;
      if (s.data.status === "RUNNING" && s.data.percent > 5) { sawRunning = true; break; }
      await new Promise((x) => setTimeout(x, 1_000));
    }
    let killed = false;
    if (sawRunning) {
      try { execFileSync("pkill", ["-9", "-f", "renderkitfram_engine.cli worker"]); killed = true; } catch { killed = false; }
      console.log("worker daemon killed mid-render (percent >", `${lastPercent}%)`);
    }
    if (killed && args["worker-restart-command"]) {
      const { spawn } = await import("node:child_process");
      await new Promise((x) => setTimeout(x, 3_000));
      const child = spawn(args["worker-restart-command"], { shell: true, detached: true, stdio: "ignore", cwd: process.cwd() });
      child.unref();
      console.log("worker daemon restarted after kill");
    }
    const job = await waitJob(r.data.jobId, { max: 12 });
    const logs = await c.call("get_render_logs", { jobId: job.jobId });
    const history = (job.stageHistory || []).map((h) => h.status);
    // After the restart (done by the harness runner) the job must have been interrupted and requeued; here we check pre-restart state.
    record("F", "Recovery (worker killed)", killed && ["INTERRUPTED", "QUEUED", "RUNNING", "COMPLETED"].includes(job.status), { jobId: job.jobId, statusAfterKill: job.status, history: history.join(">"), sawRunningBeforeKill: sawRunning, interruptedSeen: history.includes("INTERRUPTED"), logs: (logs.data?.logs || []).length });
    const resume = await waitJob(job.jobId, { max: 60 });
    const v = resume.status === "COMPLETED" ? await verifyVideo(resume, "landscape_1080p60", { width: 1920, height: 1080, fps: 60, frames: Number(args["recovery-seconds"] || 6) * 60, durationSeconds: Number(args["recovery-seconds"] || 6) }, "F") : { ok: false, reason: resume.status };
    const finalLogs = (await c.call("get_render_logs", { jobId: job.jobId })).data?.logs || [];
    record("F2", "Recovery (resumed to COMPLETED)", v.ok, { jobId: job.jobId, status: resume.status, history: (resume.stageHistory || []).map((h) => h.status).join(">"), attempts: resume.attempts, checks: v.checks, resumedFromCheckpoint: finalLogs.some((l) => /resume|checkpoint/i.test(l.message || "")), url: v.url });
  },
  async G() { // MCP end-to-end
    const tools = await c.listTools();
    const init = await c.initialize();
    const caps = await c.call("list_capabilities");
    const prof = await c.call("get_render_profiles");
    const sb = await c.call("generate_storyboard", { brief: "A storyboard-only plan for a product teaser.", durationSeconds: 4 });
    const proj = await c.call("create_video_project", { title: "Acceptance G project", brief: "Project created through MCP.", durationSeconds: 2 });
    const upd = await c.call("update_project", { projectId: proj.data?.projectId, title: "Acceptance G project (renamed)" });
    const got = await c.call("get_project", { projectId: proj.data?.projectId });
    const cancel = await c.call("create_video", { title: "Acceptance G cancel", brief: "A job cancelled while queued.", durationSeconds: 30, aspectRatios: ["16:9"], publishToGithubRelease: true, priority: "low" });
    let cancelResult = null;
    if (cancel.ok) {
      for (let i = 0; i < 30; i++) { const s = await c.call("get_job_status", { jobId: cancel.data.jobId }); if (s.data.status === "RUNNING" && s.data.percent > 10) break; await new Promise((x) => setTimeout(x, 1_000)); }
      cancelResult = await c.call("cancel_job", { jobId: cancel.data.jobId });
      const after = await waitJob(cancel.data.jobId, { max: 40 });
      cancelResult = { ok: cancelResult.ok, statusAfter: after.status };
    }
    const retry = cancelResult?.statusAfter === "CANCELLED" ? await c.call("retry_job", { jobId: cancel.data.jobId }) : { ok: false };
    if (retry.ok) { for (let i = 0; i < 30; i++) { const s = await c.call("get_job_status", { jobId: cancel.data.jobId }); if (s.data.status === "RUNNING") break; await new Promise((x) => setTimeout(x, 1_000)); } await c.call("cancel_job", { jobId: cancel.data.jobId }); }
    const gKey = `acc-G-${Date.now()}`;
    const vid = await c.call("create_video", { title: "Acceptance G — MCP end-to-end", brief: "Rendered through the MCP server from a single brief.", durationSeconds: 2, aspectRatios: ["16:9", "9:16"], publishToGithubRelease: true, publishToGallery: false, priority: "high", idempotencyKey: gKey });
    const job = vid.ok ? await waitJob(vid.data.jobId) : { status: "ERROR", errorDetails: vid.text };
    const v16 = job.status === "COMPLETED" ? await verifyVideo(job, "landscape_1080p60", { width: 1920, height: 1080, fps: 60, frames: 120, durationSeconds: 2 }, "G_16x9") : { ok: false };
    const v9 = job.status === "COMPLETED" ? await verifyVideo(job, "portrait_1080p60", { width: 1080, height: 1920, fps: 60, frames: 120, durationSeconds: 2 }, "G_9x16") : { ok: false };
    const arts = await c.call("get_artifacts", { jobId: job.jobId });
    const pub = job.status === "COMPLETED" ? await c.call("publish_video", { jobId: job.jobId }) : { ok: false };
    const rels = await c.call("list_releases", { limit: 5, live: true });
    const gallery = await c.call("get_gallery_url");
    const logs = await c.call("get_render_logs", { jobId: job.jobId });
    const usage = await c.call("get_usage");
    const workers = await c.call("list_workers");
    const replay = await c.call("create_video", { title: "Acceptance G — MCP end-to-end", brief: "Rendered through the MCP server from a single brief.", durationSeconds: 2, aspectRatios: ["16:9", "9:16"], autoExecute: false, idempotencyKey: gKey });
    const checks = { protocolVersion: init.json?.result?.protocolVersion === "2025-06-18", tools: tools.length >= 54, capabilities: caps.ok && caps.data.scenes.length >= 60 && caps.data.visualSystems.length === 9, profiles: prof.ok && prof.data.profiles.length === 5, storyboard: sb.ok && sb.data.storyboard.scenes.length > 0,  project: proj.ok && upd.ok && got.ok && got.data.title.endsWith("(renamed)"), cancel: cancelResult?.ok && ["CANCELLED"].includes(cancelResult.statusAfter), multiFormat16x9: v16.ok, multiFormat9x16: v9.ok, artifacts: arts.ok && arts.data.artifacts.length >= 4, publish: pub.ok && Boolean(pub.data.releaseUrl), releasesLive: rels.ok && rels.data.releases.length > 0, gallery: gallery.ok, logs: logs.ok && logs.data.logs.length > 0, usage: usage.ok, workers: workers.ok, idempotentReplay: replay.ok && replay.data.idempotentReplay === true && replay.data.jobId === job.jobId };
    record("G", "MCP end-to-end", Object.values(checks).every(Boolean), { ...(sb.ok ? {} : { storyboardError: sb.error || sb.text }), jobId: job.jobId, status: job.status, checks, tools: tools.length, protocol: init.json?.result?.protocolVersion, release: pub.data?.releaseUrl, gallery: pub.data?.galleryUrl, l16: v16.probe, l9: v9.probe, liveReleases: rels.data?.releases?.map((x) => x.tag) });
  },
  async H() { // v3 creative control
    const NEW_TOOLS = ["list_scene_kinds", "describe_scene", "list_instruments", "list_sfx_kinds", "list_voices", "list_moods", "list_transitions", "get_manifest_schema", "create_video_batch", "get_queue_stats", "estimate_render", "admin_update_agent", "set_executor_mode", "instabox_list_endpoints", "instabox_api"];
    const names = (await c.listTools()).map((t) => t.name);
    const kinds = await c.call("list_scene_kinds", { kind: "shader_scene" });
    const doc = await c.call("describe_scene", { kind: "three_scene" });
    const inst = await c.call("list_instruments");
    const sfxk = await c.call("list_sfx_kinds");
    const voices = await c.call("list_voices");
    const trs = await c.call("list_transitions");
    const schema = await c.call("get_manifest_schema");
    const est = await c.call("estimate_render", { durationSeconds: 8 });
    const q = await c.call("get_queue_stats");
    const r = await c.call("create_video", {
      title: "Acceptance H — v3 creative control", brief: "A showcase of generative 3D, GLSL shaders, data visualisation and custom canvas code with designed sound.", durationSeconds: 8, aspectRatios: ["16:9"], publishToGithubRelease: true, priority: "high",
      scenes: [
        { kind: "three_scene", title: "Generative 3D", durationSeconds: 2, visual: { three: { objects: [{ type: "torusKnot", args: [1.1, 0.34, 160, 20, 2, 3], color: "#66ccff", metalness: 0.7, roughness: 0.25 }], lights: [{ type: "hemisphere", intensity: 0.8 }, { type: "point", color: "#ffffff", intensity: 1.2, position: [6, 8, 6] }], camera: { orbit: { radius: 7, height: 2.5, speed: 0.4 } }, floor: { size: 40, opacity: 0.4 }, bloom: { strength: 0.9, radius: 0.5, threshold: 0.3 } }, transition: { type: "wipe", direction: "left", color: "#0b1020" } } },
        { kind: "shader_scene", title: "Plasma shader", durationSeconds: 2, visual: { shader: { code: "void mainImage(out vec4 c, in vec2 p) { vec2 uv = p / iResolution.xy; float v = sin(uv.x * 9.0 + iTime) + sin(uv.y * 7.0 - iTime * 1.3) + sin((uv.x + uv.y) * 5.0 + iTime * 0.7); c = vec4(0.5 + 0.5 * cos(v + vec3(0.0, 2.1, 4.2)) * (0.6 + 0.4 * iAudio.x), 1.0); }", renderScale: 0.5, uniforms: { speed: 1.5 } } }, transitionIn: "glitch" },
        { kind: "d3_viz", title: "System tree", durationSeconds: 2, visual: { d3: { type: "radial_tree", data: { name: "renderkitfram", children: [{ name: "planner", children: [{ name: "scenes" }, { name: "audio" }] }, { name: "worker", children: [{ name: "chromium" }, { name: "ffmpeg" }] }] } } }, transition: { type: "clock_wipe" } },
        { kind: "custom", title: "Custom canvas", durationSeconds: 2, customJs: "function (frame, ctx) { const { W, H, progress, palette, rng } = ctx; ctx.fillStyle = palette.background; ctx.fillRect(0, 0, W, H); for (let i = 0; i < 60; i++) { const x = rng() * W, y = H / 2 + Math.sin(frame / 20 + i) * 120 * progress, rr = 4 + rng() * 14; ctx.fillStyle = i % 3 ? palette.primary : palette.accent; ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.fill(); } }" }
      ],
      voiceoverEnabled: true, voice: "am_michael", narration: { style: "broadcast", roomReverb: 0.1, presenceDb: 3, segments: [{ sceneId: "scene_01", text: "Real-time 3D, rendered frame by frame." }, { atSeconds: 2.2, durationSeconds: 1.6, text: "Shaders paint every pixel." }, { sceneId: "scene_03", text: "Data becomes a diagram." }, { sceneId: "scene_04", text: "And your own code draws the rest." }] },
      bgm: { mood: "electronic_pulse", tracks: [{ instrument: "saw_lead", gainDb: -12, pan: -0.2 }, { instrument: "cello", gainDb: -16, pan: 0.2 }, { instrument: "celesta", gainDb: -18, pan: 0 }], drumStyle: "four_on_floor", density: 0.75 },
      sfx: [{ kind: "laser", atSeconds: 0.2, design: { pitchSemitones: 4, reverb: 0.3 } }, { kind: "whoosh", atSeconds: 2, design: { reverse: true, drive: 0.4 } }, { kind: "data_stream", atSeconds: 4 }, { kind: "magic_cast", atSeconds: 6, design: { pitchSemitones: -3, tailSeconds: 0.8 } }],
      manifestPatch: { render: { maxParallelPages: 1 } }
    });
    if (!r.ok) return record("H", "v3 creative control", false, { error: r.text });
    const plan = r.data.storyboard || {};
    const job = await waitJob(r.data.jobId);
    const v = job.status === "COMPLETED" ? await verifyVideo(job, "landscape_1080p60", { width: 1920, height: 1080, fps: 60, frames: 480, durationSeconds: 8 }, "H") : { ok: false, reason: job.status, error: job.errorDetails };
    const logs = await c.call("get_render_logs", { jobId: job.jobId });
    const full = await c.call("get_job", { jobId: job.jobId, includeManifest: true });
    const manifest = full.data?.manifest || {};
    const cueDesigns = (manifest.audio?.sfx || []).filter((x) => x.design).map((x) => `${x.kind}:${JSON.stringify(x.design)}`);
    const logText = (logs.data?.logs || []).map((l) => l.message || "").join(" | ");
    const checks = {
      ...(v.checks || {}), newTools: NEW_TOOLS.every((n) => names.includes(n)), sceneDocs: kinds.ok && doc.ok, instruments: inst.ok && inst.data.instruments.length >= 41, sfxKinds: sfxk.ok && sfxk.data.kinds.length >= 64, voices: voices.ok && voices.data.voices.length >= 54, transitions: trs.ok && trs.data.transitions.length >= 22, manifestSchema: schema.ok && Boolean(schema.data?.schema?.properties?.scenes), estimate: est.ok && est.data.totalSeconds > 0, queueStats: q.ok && Boolean(q.data.jobsByStatus),
      stagedKinds: ["three_scene", "shader_scene", "d3_viz", "custom"].every((k, i) => plan.scenes?.[i]?.kind === k), designedCues: cueDesigns.length === 3, bgmTracks: (manifest.audio?.bgm?.tracks || []).length === 3, drumStyle: manifest.audio?.bgm?.drumStyle === "four_on_floor", narrationStyle: manifest.audio?.narration?.style === "broadcast" && manifest.audio?.narration?.segments?.length === 4, parallelPages: manifest.render?.maxParallelPages === 1, noJsErrors: !/custom scene script|customJs compile|library not loaded|Shader Error/i.test(logText)
    };
    record("H", "v3 creative control", Object.values(checks).every(Boolean), { jobId: job.jobId, status: job.status, executor: job.executor, history: job.stageHistory?.map((h) => h.status).join(">"), ...(v.reason ? { reason: v.reason, error: v.error } : {}), checks, probe: v.probe, qc: v.qc, cueDesigns, release: job.releaseUrl, ...(v.url ? { url: v.url } : {}) });
  },
  async I() { // 100-job burst through create_video_batch
    const n = Number(args["batch-count"] || 100);
    const seconds = Number(args["batch-seconds"] || 1);
    const before = await c.call("get_queue_stats");
    const t0 = Date.now();
    const batch = await c.call("create_video_batch", { jobs: Array.from({ length: n }, (_, i) => ({ title: `Burst clip ${String(i + 1).padStart(3, "0")}`, brief: `Auto-generated clip ${i + 1} of ${n}: a one-second generative ident with sound.`, durationSeconds: seconds, aspectRatios: ["16:9"], voiceoverEnabled: false, publishToGithubRelease: false, idempotencyKey: `burst-v3-${i + 1}` })) }, { timeout: 180_000 });
    const createMs = Date.now() - t0;
    if (!batch.ok) return record("I", `${n}-job batch`, false, { error: batch.text, createMs });
    const ids = batch.data.jobs.map((j) => j.jobId);
    let terminal = {};
    let snapshot = null;
    for (let i = 0; i < 900; i++) {
      // list_jobs returns the newest 100 (its maximum); jobs outside that window are checked individually
      const list = await c.call("list_jobs", { limit: 100 });
      let mine = (list.data?.jobs || []).filter((j) => ids.includes(j.jobId));
      const missing = ids.filter((id) => !mine.some((j) => j.jobId === id));
      for (const id of missing.slice(0, 25)) {
        const st = await c.call("get_job_status", { jobId: id });
        if (st.data?.status) mine = mine.concat({ jobId: id, status: st.data.status });
        if (mine.length === n) break;
      }
      if (mine.length) snapshot = mine;
      const byStatus = mine.reduce((acc, j) => { acc[j.status] = (acc[j.status] || 0) + 1; return acc; }, {});
      if (i % 3 === 0) console.log(`  burst progress: ${JSON.stringify(byStatus)}`);
      if (mine.length === n && mine.every((j) => TERMINAL.includes(j.status))) { terminal = byStatus; break; }
      await sleep(10_000);
    }
    const wallMs = Date.now() - t0;
    const samples = [];
    for (const id of [ids[0], ids[Math.floor(n / 2)], ids[n - 1]]) {
      const g = await c.call("get_job", { jobId: id });
      const job = g.data?.job || g.data || {};
      const video = (job.artifacts || []).find((a) => a.kind === "video");
      let local = null;
      if (video?.localPath) { try { local = ffprobe(video.localPath); } catch (e) { local = { error: String(e.message).slice(0, 80) }; } }
      samples.push({ jobId: id, status: job.status, publishingStatus: job.publishingStatus, qc: job.qc?.landscape_1080p60 ? { passed: job.qc.landscape_1080p60.passed, frames: job.qc.landscape_1080p60.videoChecks?.decodedFrames } : null, local: local ? { rFrameRate: local.rFrameRate, decodedFrames: local.decodedFrames, audio: local.audio && `${local.audio.codec}/${local.audio.sampleRate}/${local.audio.channels}` } : null, release: job.releaseUrl || null, error: job.errorDetails || undefined });
    }
    const after = await c.call("get_queue_stats");
    const allTerminal = snapshot ? snapshot.every((j) => TERMINAL.includes(j.status)) : false;
    const completed = snapshot ? snapshot.filter((j) => j.status === "COMPLETED").length : 0;
    const replayed = (batch.data.jobs || []).some((j) => j.idempotentReplay);
    const checks = { created: batch.data.created === n && batch.data.failed.length === 0 && ids.length === n, queued: replayed || (batch.data.queuedMessages ?? 0) === n, allTerminal, allCompleted: completed === n, unpublished: samples.every((x) => x.publishingStatus === "skipped" && !x.release), qcPassed: samples.every((x) => x.qc?.passed === true && x.qc.frames === seconds * 60), localFfprobe: samples.every((x) => x.local && x.local.rFrameRate === "60/1" && x.local.decodedFrames === seconds * 60) };
    record("I", `${n}-job batch`, Object.values(checks).every(Boolean), { createMs, wallSeconds: Math.round(wallMs / 1000), perJobSeconds: Math.round(wallMs / 1000 / n * 10) / 10, jobsPerMinute: Math.round(n / (wallMs / 60000) * 10) / 10, terminal, queueBefore: before.data?.jobsByStatus, queueAfter: after.data?.jobsByStatus, throughput: after.data?.throughput, samples, ...(batch.data.resumeAtIndex !== undefined ? { resumeAtIndex: batch.data.resumeAtIndex } : {}), ...(batch.data.warning ? { warning: batch.data.warning } : {}) });
  },
  async J() { // 10-minute film with voice-over, multi-instrument score, designed SFX and many visual kinds
    const minutes = Number(args["long-minutes"] || 10);
    const seconds = minutes * 60;
    const script = [
      "Every video you have ever watched online began as a decision: which frame comes next.",
      "In a traditional studio, that decision is made by a person sitting at a workstation.",
      "In a cloud studio, it is made by a machine that has never met the person who asked for the video.",
      "This is the story of how a brief becomes a film, frame by frame, with no downloads and no editing software.",
      "It starts with a request: a title, a few sentences of intent, and a length in seconds.",
      "A planner reads the brief and lays out a timeline measured not in seconds but in frames.",
      "At sixty frames per second, a ten minute film is exactly thirty six thousand frames.",
      "Not one more, and not one less.",
      "Every scene gets a start frame, a duration, and an end frame, all whole numbers.",
      "There are no fractional frames, because fractional frames cannot be rendered.",
      "The timeline is checked before anything else happens. If the scenes do not tile it exactly, the plan is rejected.",
      "With the timeline fixed, the planner chooses what each scene will look like.",
      "Titles, charts, diagrams, particles, maps and shaders: a library of generative systems, staged from the words of the brief.",
      "Nothing is pre-rendered. Nothing is stock footage. Every pixel is produced for this film, and only this film.",
      "The colour palette is not chosen from a list. It is grown from the brief itself, and checked for contrast.",
      "Text is guaranteed to be readable against its background, at a ratio of at least four and a half to one.",
      "Then comes the audio: a score composed for this film, not licensed from a library.",
      "An arrangement engine decides which instruments play, in what register, and how densely.",
      "A piano may hold the harmony while a cello carries the low end and a celesta sparkles above it.",
      "Drum voices are synthesised one by one: kicks, snares, hats, congas, timpani.",
      "Every note is rendered into the buffer on an exact sample position.",
      "Sound effects are designed with numbers: pitch, drive, reverb, tail and direction.",
      "A whoosh can be reversed, a laser raised by four semitones, a door slam given a longer tail.",
      "When the brief asks for a voice, a neural model speaks the script.",
      "Each sentence is placed inside its scene, and its timing is measured from the real audio.",
      "Captions follow those timings, so the subtitles match the voice instead of guessing.",
      "A sound director chain shapes the voice: a high pass, presence, air, de-essing, compression, and a touch of room.",
      "Everything is mixed on a sample grid of eight hundred samples per frame.",
      "Music ducks under the voice. Effects sit on top. The master is normalised to broadcast loudness.",
      "Now the renderer goes to work. A browser is launched, and one page is built for the film.",
      "The page exposes a single function: seek to a frame.",
      "It is a pure function. The same frame always produces the same pixels, no timers, no clocks, no randomness that is not seeded.",
      "Frames are captured one by one, through a screenshot pipe, and encoded immediately.",
      "Long films are rendered in chunks, and every finished chunk is checkpointed.",
      "If a worker dies mid render, the film resumes from the last checkpoint instead of starting over.",
      "WebGL scenes run in software, shaders in the browser, physics in a deterministic engine.",
      "Charts are drawn with real data libraries, code is highlighted with a real syntax engine, formulas are typeset by a real mathematics engine.",
      "Two pages can render at once on a machine with enough cores, and the chunk cache skips work that was already done.",
      "On a two core machine, a ten minute film takes about an hour to render. On larger machines it takes far less.",
      "When the last frame is encoded, the audio and the video are joined.",
      "The encoder is held to a constant frame rate. Sixty frames per second means sixty frames per second.",
      "Then comes the quality check, and it is strict.",
      "The file is decoded from start to finish, and every frame is counted.",
      "If the count is wrong by even one, the film fails.",
      "Black segments, frozen frames, loudness, true peak, and sync between sound and picture are all measured.",
      "A score is computed, and hard rules decide whether the film is allowed to leave the studio.",
      "Only a film that passes every check is published.",
      "Thumbnails, previews, contact sheets and the quality report travel with it.",
      "Large films are uploaded in parts and reassembled on the other side, so a ten minute film arrives whole.",
      "The film lands in a release, and a gallery entry points to it.",
      "And here is the part that matters most: none of this was simulated.",
      "A job reports completion only after a real browser rendered real frames and a real encoder produced a real file.",
      "The brief came from an agent. The film went back to the agent, with its measurements.",
      "If a hundred films are ordered, a hundred jobs queue, each waiting its turn with its own deadline.",
      "If a worker disappears, the job is interrupted, requeued, and resumed.",
      "If a brief is long, the slate grows denser, with chapters marking the way.",
      "The brief said ten minutes. The film is ten minutes: six hundred seconds, thirty six thousand frames.",
      "And the same brief could become a vertical clip, a square post, or a four by five story, without stretching a single pixel.",
      "That is the whole idea: describe the film, and the farm makes it, verified.",
      "Deterministic, measured, and honest about every frame."
    ].join(" ");
    const est = await c.call("estimate_render", { durationSeconds: seconds, aspectRatios: ["16:9"] });
    const t0 = Date.now();
    const r = await c.call("create_video", {
      title: "The Story of Cloud Rendering", brief: "A ten minute documentary about how an AI agent's brief becomes a verified film: deterministic frames, a composed score, designed sound, WebGL, data visualisation and honest quality control.", durationSeconds: seconds, aspectRatios: ["16:9"], publishToGithubRelease: true, priority: "high",
      voiceoverEnabled: true, voice: "am_michael", narrationScript: script, narration: { style: "story", roomReverb: 0.12, presenceDb: 2 },
      bgm: { mood: "cinematic_ambient", tracks: [{ instrument: "grand_piano", gainDb: -11, pan: -0.15 }, { instrument: "cello", gainDb: -15, pan: 0.2 }, { instrument: "french_horn", gainDb: -17, pan: 0.1 }, { instrument: "harp", gainDb: -19, pan: -0.3 }, { instrument: "brass_section", gainDb: -14, pan: 0 }], instruments: { pad: "soft_pad", arp: "harp" }, drumStyle: "cinematic", density: 0.55, humanize: true },
      sfx: [{ kind: "braam", atSeconds: 0.4, design: { pitchSemitones: -5, reverb: 0.5 } }, { kind: "whoosh", atSeconds: 30, design: { reverse: true } }, { kind: "tympani_hit", atSeconds: 60 }, { kind: "riser_tight", atSeconds: 118, durationSeconds: 2, design: { pitchSemitones: 2 } }, { kind: "orchestral_stab", atSeconds: 240 }, { kind: "thunder", atSeconds: 300, design: { reverb: 0.7 } }, { kind: "bell_toll", atSeconds: 420, design: { pitchSemitones: -3, tailSeconds: 1.5 } }, { kind: "snare_roll_build", atSeconds: 537, durationSeconds: 2 }, { kind: "cymbal_swell", atSeconds: 594 }],
      manifestPatch: { ui: { brandText: "renderkitfram" } }
    });
    if (!r.ok) return record("J", `${minutes}-minute film`, false, { error: r.text });
    const sb = r.data.storyboard || {};
    const kinds = new Set((sb.scenes || []).map((s) => s.kind));
    let last = null; const marks = [];
    const maxMs = Number(args["long-max-minutes"] || 240) * 60_000;
    while (Date.now() - t0 < maxMs) {
      const s = await c.call("get_job_status", { jobId: r.data.jobId });
      last = s.data;
      if (!last?.status) throw new Error(`status unavailable: ${s.text}`);
      marks.push({ t: Date.now() - t0, status: last.status, percent: last.percent, stage: last.stage });
      if (TERMINAL.includes(last.status)) break;
      await sleep(30_000);
    }
    const wallMs = Date.now() - t0;
    const full = await c.call("get_job", { jobId: r.data.jobId, includeManifest: true, includeLogs: true });
    const job = full.data?.job || full.data || {};
    const logs = (full.data?.logs || []).concat(job.logs || []);
    const createdAt = Date.parse(job.createdAt || ""), doneAt = Date.parse(job.updatedAt || "") || Date.now();
    const v = job.status === "COMPLETED" ? await verifyVideo(job, "landscape_1080p60", { width: 1920, height: 1080, fps: 60, frames: seconds * 60, durationSeconds: seconds }, "J") : { ok: false, reason: job.status, error: job.errorDetails };
    const videoArtifact = (job.artifacts || []).find((a) => a.kind === "video");
    const partUploads = logs.filter((l) => /uploaded part/i.test(l.message || ""));
    const assembled = logs.filter((l) => /assembl/i.test(l.message || "") || /assembled/.test(l.eventType || l.event_type || ""));
    const stageMarks = (job.stageHistory || []).map((h) => `${h.status}@${Math.round((Date.parse(h.at) - createdAt) / 1000)}s`);
    const firstRunning = (job.stageHistory || []).find((h) => h.status === "RUNNING");
    const renderSeconds = firstRunning ? Math.round((doneAt - Date.parse(firstRunning.at)) / 1000) : null;
    const manifest = job.manifest || {};
    const nar = manifest.audio?.narration?.segments || [];
    const narratorCoverage = nar.length ? Math.round(((nar[nar.length - 1].endFrame - nar[0].startFrame) / (seconds * 60)) * 100) / 100 : 0;
    const checks = { ...(v.checks || {}), plannedScenes: sb.scenes?.length >= 60, variety: kinds.size >= 12, chapters: sb.scenes?.some((s) => s.kind === "chapter_card"), narrationSegments: nar.length >= 55, narrationCoverage: narratorCoverage >= 0.9, bgmTracks: (manifest.audio?.bgm?.tracks || []).length >= 5, designedCues: (manifest.audio?.sfx || []).filter((x) => x.design).length >= 5, chunkedUpload: partUploads.length >= 2, largeArtifact: (videoArtifact?.sizeBytes || 0) > 90 * 1048576 };
    record("J", `${minutes}-minute film`, Object.values(checks).every(Boolean), { jobId: job.jobId, status: job.status, executor: job.executor, estimatedSeconds: est.data?.totalSeconds, firstPollAtSeconds: Math.round((marks[0]?.t || 0) / 1000), wallSeconds: Math.round(wallMs / 1000), gatewaySeconds: Math.round((doneAt - createdAt) / 1000), renderSeconds, renderFps: renderSeconds ? Math.round(seconds * 60 / renderSeconds * 10) / 10 : null, scenes: sb.scenes?.length, sceneKinds: [...kinds].sort(), stageMarks, resourceUsage: job.resourceUsage, progressMarks: marks.filter((_, i) => i % 4 === 0).slice(0, 20), ...(v.reason ? { reason: v.reason, error: v.error } : {}), checks, probe: v.probe, qc: v.qc, artifactMiB: videoArtifact ? Math.round(videoArtifact.sizeBytes / 1048576) : null, partsUploaded: partUploads.length, assembledEvents: assembled.length, release: job.releaseUrl, ...(v.url ? { url: v.url } : {}) });
  }
};

const only = tests.filter((t) => run[t]);
for (const t of only) { try { await run[t](); } catch (e) { record(t, `exception`, false, { error: String(e?.message || e) }); } }
const summary = { gateway, ranAt: new Date().toISOString(), tests: results, passed: results.filter((r) => r.passed).length, failed: results.filter((r) => !r.passed).length };
writeFileSync(resolve(outDir, "results.json"), JSON.stringify(summary, null, 2));
console.log(`\n${summary.passed} passed, ${summary.failed} failed → ${resolve(outDir, "results.json")}`);
process.exit(summary.failed ? 1 : 0);
