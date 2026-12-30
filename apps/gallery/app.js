// renderkitfram gallery — renders apps/gallery/videos.json (written by the gateway's publish_video tool).
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function loadGallery() {
  const grid = document.getElementById("gallery-grid");
  const count = document.getElementById("video-count");
  const copyBtn = document.getElementById("copy-btn");
  const mcpUrl = document.getElementById("mcp-url").textContent.trim();

  copyBtn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(mcpUrl); copyBtn.textContent = "Copied!"; setTimeout(() => (copyBtn.textContent = "Copy"), 1500); } catch { /* clipboard unavailable */ }
  });

  try {
    const res = await fetch("videos.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const videos = (data.videos || []).filter((v) => v && Array.isArray(v.profiles) && v.profiles.length);
    count.textContent = `${videos.length} verified video${videos.length === 1 ? "" : "s"}`;

    if (videos.length === 0) {
      grid.innerHTML = `<div class="card"><div class="card-body"><div class="card-title">No published videos yet</div><p class="card-desc">Create a video through the MCP endpoint (create_video → publish_video). Every published file is a real Chromium render that passed FFprobe QC at strict 60 FPS.</p></div></div>`;
      return;
    }

    grid.innerHTML = videos
      .map((v) => {
        const first = v.profiles.find((p) => p.aspect !== "9:16") || v.profiles[0];
        const portrait = first.aspect === "9:16" || first.aspect === "4:5";
        const formatLinks = v.profiles
          .map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.aspect)}${p.width ? ` ${esc(p.width)}×${esc(p.height)}` : ""}${p.qcScore != null ? ` · QC ${esc(p.qcScore)}` : ""}</a>`)
          .join("");
        return `
      <article class="card ${portrait ? "portrait" : ""}">
        <video controls preload="metadata" poster="${esc(v.thumbnail || "")}" src="${esc(first.url)}"></video>
        <div class="card-body">
          <div class="card-meta">${v.profiles.length} format${v.profiles.length === 1 ? "" : "s"} · ${esc(v.fps)} FPS CFR · ${esc(v.durationSeconds)}s · 48 kHz${v.visualSystem ? ` · ${esc(v.visualSystem)}` : ""}${v.genre ? ` · ${esc(v.genre)}` : ""}${v.executor ? ` · ${esc(v.executor)} executor` : ""}</div>
          <div class="card-title">${esc(v.title)}</div>
          <p class="card-desc">${esc(v.brief || "")}</p>
          <div class="card-links">${formatLinks}${v.releaseUrl ? `<a href="${esc(v.releaseUrl)}" target="_blank" rel="noopener">GitHub Release</a>` : ""}</div>
        </div>
      </article>`;
      })
      .join("");
  } catch (err) {
    count.textContent = "Unavailable";
    grid.innerHTML = `<p class="card-desc">Failed to load videos.json: ${esc(err.message)}</p>`;
  }
}

loadGallery();
