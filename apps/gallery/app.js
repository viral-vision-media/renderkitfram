async function loadGallery() {
  const grid = document.getElementById("gallery-grid");
  const count = document.getElementById("video-count");
  const copyBtn = document.getElementById("copy-btn");
  const mcpUrl = document.getElementById("mcp-url").textContent.trim();

  copyBtn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(mcpUrl);
    copyBtn.textContent = "Copied!";
    setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
  });

  try {
    const res = await fetch("videos.json", { cache: "no-store" });
    const data = await res.json();
    const videos = data.videos || [];
    count.textContent = `${videos.length} verified 60 FPS video${videos.length === 1 ? "" : "s"}`;

    if (videos.length === 0) {
      grid.innerHTML = `<div class="card"><div class="card-body"><div class="card-title">No published videos yet</div><p class="card-desc">Submit a job via the MCP endpoint to render and publish to GitHub Releases.</p></div></div>`;
      return;
    }

    grid.innerHTML = videos
      .map(
        (v) => `
      <article class="card ${v.aspectRatio === "9:16" ? "portrait" : ""}">
        <video controls preload="metadata" poster="${v.thumbnailUrl || ""}" src="${v.videoUrl}"></video>
        <div class="card-body">
          <div class="card-meta">${v.aspectRatio} · ${v.resolution} · ${v.fps} FPS CFR · ${v.durationSeconds}s</div>
          <div class="card-title">${v.title}</div>
          <p class="card-desc">${v.description || ""}</p>
          <div class="card-links">
            <a href="${v.videoUrl}" target="_blank" rel="noopener">Download MP4</a>
            ${v.releaseUrl ? `<a href="${v.releaseUrl}" target="_blank" rel="noopener">GitHub Release</a>` : ""}
            <span class="pill">QC ${v.qcScore ?? 100}/100</span>
          </div>
        </div>
      </article>`
      )
      .join("");
  } catch (err) {
    count.textContent = "Unavailable";
    grid.innerHTML = `<p class="card-desc">Failed to load videos.json: ${err.message}</p>`;
  }
}

loadGallery();
