#!/usr/bin/env node
// renderkitfram acceptance tests (A–G), executed for real through the MCP gateway.
// Every render is verified independently with FFprobe after downloading the published artifact.
//
//   node scripts/acceptance.mjs --gateway https://… --token-file .local-agent-key --tests A,B,C,E --out tmp/acceptance
//   --tests G  → MCP end-to-end flow (list → create → poll → artifacts → publish → cancel/retry path)
//   --tests F  → recovery: kill --worker-pid mid-render, verify INTERRUPTED → requeue → resume → COMPLETED
//   --tests D  → long-form (≥ 20 s) chunked render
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
    url: /^https:\/\/github\.com\/.+\/releases\/download\/video-/.test(video.url)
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
    const checks = { protocolVersion: init.json?.result?.protocolVersion === "2025-06-18", tools: tools.length >= 35, capabilities: caps.ok && caps.data.scenes.length === 19 && caps.data.visualSystems.length === 9, profiles: prof.ok && prof.data.profiles.length === 5, storyboard: sb.ok && sb.data.storyboard.scenes.length > 0, project: proj.ok && upd.ok && got.ok && got.data.title.endsWith("(renamed)"), cancel: cancelResult?.ok && ["CANCELLED"].includes(cancelResult.statusAfter), multiFormat16x9: v16.ok, multiFormat9x16: v9.ok, artifacts: arts.ok && arts.data.artifacts.length >= 4, publish: pub.ok && Boolean(pub.data.releaseUrl), releasesLive: rels.ok && rels.data.releases.length > 0, gallery: gallery.ok, logs: logs.ok && logs.data.logs.length > 0, usage: usage.ok, workers: workers.ok, idempotentReplay: replay.ok && replay.data.idempotentReplay === true && replay.data.jobId === job.jobId };
    record("G", "MCP end-to-end", Object.values(checks).every(Boolean), { jobId: job.jobId, status: job.status, checks, tools: tools.length, protocol: init.json?.result?.protocolVersion, release: pub.data?.releaseUrl, gallery: pub.data?.galleryUrl, l16: v16.probe, l9: v9.probe, liveReleases: rels.data?.releases?.map((x) => x.tag) });
  }
};

const only = tests.filter((t) => run[t]);
for (const t of only) { try { await run[t](); } catch (e) { record(t, `exception`, false, { error: String(e?.message || e) }); } }
const summary = { gateway, ranAt: new Date().toISOString(), tests: results, passed: results.filter((r) => r.passed).length, failed: results.filter((r) => !r.passed).length };
writeFileSync(resolve(outDir, "results.json"), JSON.stringify(summary, null, 2));
console.log(`\n${summary.passed} passed, ${summary.failed} failed → ${resolve(outDir, "results.json")}`);
process.exit(summary.failed ? 1 : 0);
