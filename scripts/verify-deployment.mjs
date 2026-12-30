const BASE_URL = process.env.RENDERKITFRAM_GATEWAY_URL || "https://renderkitfram-gateway.renderkitfram.workers.dev";
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN || "";

function headers() {
  const h = { "Content-Type": "application/json" };
  if (AUTH_TOKEN) h.Authorization = `Bearer ${AUTH_TOKEN}`;
  return h;
}

async function rpc(method, params = {}, id = 1) {
  const res = await fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
  });
  if (!res.ok) throw new Error(`MCP ${method} HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

async function main() {
  console.log(`Verifying live renderkitfram gateway at ${BASE_URL} ...`);

  // 1. Root & /health
  const root = await fetch(`${BASE_URL}/`).then((r) => r.json());
  console.log("[1] GET / ->", root.name, root.version, "tools:", root.toolCount);

  const health = await fetch(`${BASE_URL}/health`).then((r) => r.json());
  console.log("[2] GET /health ->", health.status, "D1:", health.d1?.ok, "Instabox:", health.instabox?.ok, "GitHub:", health.github?.ok);

  // 2. MCP initialize + tools/list
  const init = await rpc("initialize", { protocolVersion: "2024-11-05", clientInfo: { name: "verify-script", version: "1.0.0" } }, 1);
  console.log("[3] MCP initialize ->", init.result?.serverInfo);

  const list = await rpc("tools/list", {}, 2);
  console.log("[4] MCP tools/list ->", list.result?.tools?.length, "tools");

  // 3. Call health_check & list_capabilities & get_render_profiles
  const hc = await rpc("tools/call", { name: "health_check", arguments: {} }, 3);
  const hcData = JSON.parse(hc.result.content[0].text);
  console.log("[5] health_check ->", hcData.status, "| Instabox msg:", hcData.instabox?.message);

  const cap = await rpc("tools/call", { name: "list_capabilities", arguments: {} }, 4);
  const capData = JSON.parse(cap.result.content[0].text);
  console.log("[6] list_capabilities -> locked FPS:", capData.renderingEngine?.lockedFps, capData.renderingEngine?.frameRateMode);

  // 4. Generate storyboard
  const sb = await rpc("tools/call", {
    name: "generate_storyboard",
    arguments: {
      title: "Live MCP Verification Film",
      brief: "Showcase pure-generative 60 FPS cloud video production through renderkitfram.",
      durationSeconds: 10,
      aspectRatios: ["16:9", "9:16"],
      voiceoverEnabled: true
    }
  }, 5);
  const sbData = JSON.parse(sb.result.content[0].text);
  console.log("[7] generate_storyboard -> frames:", sbData.storyboard.totalFrames, "scenes:", sbData.storyboard.scenes.length, "sfx:", sbData.storyboard.audio.sfx.length);

  // 5. Submit real job -> check status -> cancel cleanly so we verify full D1 lifecycle!
  const sub = await rpc("tools/call", {
    name: "submit_video_job",
    arguments: {
      title: "Live Smoke Test Job",
      brief: "Verify D1 persistence, Queue dispatch, and MCP job lifecycle end-to-end.",
      durationSeconds: 4,
      aspectRatios: ["16:9"],
      idempotencyKey: `smoke-${Date.now()}`
    }
  }, 6);
  if (sub.result?.isError) {
    console.log("[8] submit_video_job returned error (expected if auth token required):", sub.result.content[0].text);
  } else {
    const subData = JSON.parse(sub.result.content[0].text);
    console.log("[8] submit_video_job -> jobId:", subData.jobId, "status:", subData.status);

    const st = await rpc("tools/call", { name: "get_job_status", arguments: { jobId: subData.jobId } }, 7);
    console.log("[9] get_job_status ->", JSON.parse(st.result.content[0].text).status);

    const cancel = await rpc("tools/call", { name: "cancel_job", arguments: { jobId: subData.jobId } }, 8);
    console.log("[10] cancel_job ->", JSON.parse(cancel.result.content[0].text).status);
  }

  console.log("ALL LIVE GATEWAY CHECKS COMPLETED.");
}

main().catch((err) => {
  console.error("VERIFICATION FAILED:", err);
  process.exit(1);
});
