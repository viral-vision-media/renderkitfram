/* renderkitfram runtime v4 — generative canvas scene kinds. Every visual is drawn per frame from the
 * scene parameters (scene.visual.*) with seeded randomness: no pre-built assets, no templates.
 * Loaded after runtime.js / runtime3.js; registers on window.__RKF_CORE__. */
(() => {
  "use strict";
  const C = window.__RKF_CORE__;
  if (!C) return;
  const { W, H, U, FPS, PAL, LAYOUT, LIGHT, clamp, lerp, easeOutCubic, easeInOutQuad, easeOutExpo, easeOutBack, easeInOutCubic, mulberry32, hashFrame, hexToRgb, rgba, mix, esc, fmtNum, u, fs, colorFor, splitWords, kineticWords, fadeUp, AUDIO, lib } = C;
  const R = C.register, DOC = C.doc;
  const TAU = Math.PI * 2;
  const PAL3 = () => [PAL.primary, PAL.secondary, PAL.accent];
  const col = (c, i) => (c ? (typeof c === "number" ? [PAL.primary, PAL.secondary, PAL.accent, PAL.text][c % 4] : c) : PAL3()[i % 3]);
  const num = (v, d) => (v == null || isNaN(Number(v)) ? d : Number(v));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "sans-serif";
  const FONT = { display: () => css("--display"), body: () => css("--body"), mono: () => css("--mono") };
  const font = (wgt, size, fam) => `${wgt} ${(size * U).toFixed(2)}px ${(FONT[fam] || FONT.display)()}`;
  const P = (a, d) => (Array.isArray(a) ? a : d);

  // ------------------------------------------------------------ shared canvas plumbing
  function canvasKind(kind, desc, params, draw, opts = {}) {
    DOC(kind, desc, params, opts.libs || []);
    R(kind, (sc, lf, lp, en, st) => {
      st.capOpts = { pos: sc.visual.caption || opts.cap || "bottom", delay: 0.1, size: opts.capSize };
      st.after = () => { st.canvas = C.content.querySelector(".full-wrap canvas"); st.ctx = st.canvas.getContext("2d"); st.capEl = C.content.querySelector(".full-wrap .cap-block"); };
      st.frame = (lf2, lp2) => {
        const canvas = st.canvas; if (!canvas) return;
        const ctx = st.ctx;
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1; ctx.filter = "none";
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        try { draw(ctx, sc, lf2, lp2, st, canvas); } catch (e) { window.__RKF_ERRORS__.push(`${kind}: ${e && (e.stack || e.message)}`); }
        if (st.capEl && st.capOpts) { st.capEl.outerHTML = caption(sc, lp2, st.capOpts); st.capEl = C.content.querySelector(".full-wrap .cap-block"); }
      };
      if (opts.lib) { // optional library helper (resolved lazily)
        const l = lib(opts.lib); if (!l) { st.after = () => { const c = C.content.querySelector(".full-wrap canvas"); c && c.replaceWith(`<div class="lib-missing">library "${opts.lib}" not loaded</div>`); }; }
      }
      const scale = clamp(num(sc.visual.renderScale, opts.scale || 1), 0.1, 1);
      const cw = Math.max(2, Math.round(W * scale)), ch = Math.max(2, Math.round(H * scale));
      return `<div class="full-wrap"><canvas class="full gen-canvas ${kind}" width="${cw}" height="${ch}" style="${sc.visual.pixelated ? "image-rendering:pixelated" : ""}"></canvas>${caption(sc, lp, st.capOpts)}</div>`;
    }, { live: false });
  }
  function caption(sc, lp, o = {}) {
    const p = clamp((lp - (o.delay || 0)) / (o.dur || 0.32));
    const pos = o.pos || "bottom";
    const size = num(o.size, fs(5.0, 5.4, 4.6, 4.8));
    const scrimBg = pos === "bottom" ? "linear-gradient(0deg, rgba(0,0,0,0.55), rgba(0,0,0,0))" : pos === "top" ? "linear-gradient(180deg, rgba(0,0,0,0.55), rgba(0,0,0,0))" : "none";
    return `<div class="cap-block ${pos}"><div class="cap-scrim" style="background:${LIGHT ? scrimBg.replace(/0,0,0/g, "255,255,255") : scrimBg}"></div><div class="stack">${sc.subtitle ? `<div class="eyebrow" style="${fadeUp(p * 1.2)}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""}${sc.title ? `<div class="h" style="font-size:${u(size)};max-width:${LAYOUT === "wide" ? 24 : 16}ch">${kineticWords(splitWords(sc.title), p, { rise: 1.6 })}</div>` : ""}${sc.body ? `<p class="body" style="${fadeUp(clamp((p - 0.15) / 0.3))};max-width:${LAYOUT === "wide" ? 60 : 40}ch">${esc(sc.body)}</p>` : ""}</div></div>`;
  }
  const beat = (sc, lf) => (AUDIO.has ? AUDIO.beat(sc.startFrame + lf) : 0);
  const lvl = (sc, lf) => (AUDIO.has ? AUDIO.level(sc.startFrame + lf) : 0);

  // ============================================================ 1. particle_text
  canvasKind("particle_text", "Title text formed by thousands of flying particles that converge into the glyphs, then breathe (optionally audio-reactive).", "text,particleCount,size,grid,scatter,colorMode,glow,react,fontSize,font", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS;
    if (!st.pts) {
      const text = String(v.text || sc.title || "RENDERKITFRAM"); const size = U * num(v.fontSize, 14);
      const off = document.createElement("canvas"); off.width = W; off.height = H; const o = off.getContext("2d");
      o.font = `800 ${size}px ${v.font === "mono" ? FONT.mono() : FONT.display()}`; o.textAlign = "center"; o.textBaseline = "middle";
      let fitted = size; o.font = `800 ${fitted}px ${FONT.display()}`; while (o.measureText(text).width > W * 0.86 && fitted > U * 4) { fitted -= U * 0.4; o.font = `800 ${fitted}px ${v.font === "mono" ? FONT.mono() : FONT.display()}`; }
      o.fillText(text, W / 2, H / 2);
      const img = o.getImageData(0, 0, W, H).data; const grid = Math.max(2, Math.round(num(v.grid, 0.42) * U)); const pts = [];
      for (let y = grid >> 1; y < H; y += grid) for (let x = grid >> 1; x < W; x += grid) if (img[(y * W + x) * 4 + 3] > 120) pts.push([x, y]);
      const rng = mulberry32((sc.seed || 1) + 5); const scatter = U * num(v.scatter, 70);
      st.pts = pts.map((p) => { const a = rng() * TAU, r = scatter * (0.3 + rng()); return { x: p[0], y: p[1], sx: p[0] + Math.cos(a) * r, sy: p[1] + Math.sin(a) * r, ph: rng() * TAU, d: rng() * 0.35 }; });
    }
    const pts = st.pts, n = Math.min(pts.length, Math.round(num(v.particleCount, 5000)) || pts.length); const dur = num(v.dur, 0.5); const mode = v.colorMode || "palette"; const react = num(v.react, 0);
    if (v.glow) { ctx.shadowBlur = U * num(v.glow, 1.5); ctx.shadowColor = PAL.primary; }
    for (let i = 0; i < n; i++) {
      const p = pts[i]; const k = easeOutCubic(clamp((lp - p.d) / dur)); const wob = (1 - k) * 0 + Math.sin(t * 2 + p.ph) * U * 0.08 * k; const b = react * beat(sc, lf) * U * 0.6 * k;
      const x = lerp(p.sx, p.x, k) + Math.cos(p.ph) * (wob + b), y = lerp(p.sy, p.y, k) + Math.sin(p.ph) * (wob + b);
      let c = PAL.primary; if (mode === "palette") c = [PAL.primary, PAL.secondary, PAL.accent][Math.floor(p.x / W * 3)]; else if (mode === "accent") c = PAL.accent; else if (mode === "text") c = PAL.text;
      ctx.fillStyle = c; const s = U * num(v.size, 0.38) * (0.7 + 0.3 * k);
      ctx.globalAlpha = clamp(k * 1.5) * (0.75 + 0.25 * Math.sin(t * 3 + p.ph)); ctx.fillRect(x - s / 2, y - s / 2, s, s);
    }
    ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  }, { cap: "bottom", capSize: fs(0, 0, 0, 0) });

  // ============================================================ 2. flow_field
  canvasKind("flow_field", "Flowing streamlines following a simplex-noise vector field; dashes travel along the lines, the field slowly morphs over time.", "particles,stepScale,speed,lineScale,noiseScale,dash,gap,lineWidth,colorMode", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const N = lib("noise");
    if (!st.noise) st.noise = N ? N.createNoise3D(mulberry32((sc.seed || 3) + 1)) : null;
    const f = num(v.noiseScale, 0.0022), morph = num(v.morph, 0.25); const bucket = Math.floor(t * 2);
    if (!st.lines || st.bucket !== bucket) {
      st.bucket = bucket; const rng = mulberry32((sc.seed || 3) + 7); const n = Math.round(num(v.particles, 70) * (W / 1920)); const steps = 70; const lines = [];
      for (let i = 0; i < n; i++) { let x = rng() * W, y = rng() * H; const pts = [[x, y]]; for (let k = 0; k < steps; k++) { const a = (st.noise ? st.noise(x * f, y * f, t * morph) : Math.sin(x * 0.01 + y * 0.01 + t)) * TAU * 2; x += Math.cos(a) * num(v.stepScale, 1) * U * 1.1; y += Math.sin(a) * num(v.stepScale, 1) * U * 1.1; if (x < -U || x > W + U || y < -U || y > H + U) break; pts.push([x, y]); } lines.push(pts); }
      st.lines = lines;
    }
    const dash = U * num(v.dash, 3), gap = U * num(v.gap, 7); ctx.lineWidth = Math.max(0.5, U * num(v.lineWidth, 0.18)); ctx.lineCap = "round";
    st.lines.forEach((pts, i) => { if (pts.length < 2) return; const a = (st.noise ? st.noise(pts[0][0] * f, pts[0][1] * f, 0) : Math.sin(i)) * 0.5 + 0.5; ctx.strokeStyle = rgba(col(v.color || (v.colorMode === "mono" ? 0 : Math.floor(a * 3)), i % 3), 0.18 + 0.4 * a * clamp(lp * 2)); ctx.setLineDash([dash, gap]); ctx.lineDashOffset = -t * U * num(v.speed, 9) * (0.5 + a) - i * 13; ctx.beginPath; ctx.beginPath(); pts.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke(); });
    ctx.setLineDash([]);
  }, { cap: "bottom", libs: ["noise"] });

  // ============================================================ 3. plexus
  canvasKind("plexus", "Floating nodes linked by proximity lines (network / constellation), with soft glow and slow drift.", "nodes,linkDistance,speed,nodeSize,glow,links", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; if (!st.nodes) { const rng = mulberry32((sc.seed || 9) + 2); st.nodes = Array.from({ length: Math.round(num(v.nodes, 46)) }, () => ({ x: rng(), y: rng(), r: 0.5 + rng() * 2.2, p: rng() * TAU, sp: 0.2 + rng() * 0.5, ax: 0.02 + rng() * 0.05, c: Math.floor(rng() * 3) })); }
    const pts = st.nodes.map((n) => [W / 2 + (n.x - 0.5) * W * 0.92 + Math.sin(t * n.sp + n.p) * W * n.ax, H / 2 + (n.y - 0.5) * H * 0.9 + Math.cos(t * n.sp * 0.8 + n.p) * H * n.ax, n]);
    const maxD = U * num(v.linkDistance, 18); ctx.lineWidth = Math.max(0.6, U * 0.1);
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) { const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]); if (d < maxD) { ctx.strokeStyle = rgba(col(v.color, 0), (1 - d / maxD) * 0.45 * clamp(lp * 2)); ctx.beginPath(); ctx.moveTo(pts[i][0], pts[i][1]); ctx.lineTo(pts[j][0], pts[j][1]); ctx.stroke(); } }
    if (v.glow !== false) { ctx.shadowBlur = U * 1.2; }
    pts.forEach(([x, y, n], i) => { const k = easeOutBack(clamp((lp - i * 0.004) / 0.3)); ctx.shadowColor = col(v.color, n.c); ctx.fillStyle = col(v.color, n.c); ctx.globalAlpha = clamp(k); ctx.beginPath(); ctx.arc(x, y, U * num(v.nodeSize, 0.5) * n.r * (0.6 + 0.4 * k) * (1 + 0.15 * Math.sin(t * 2 + n.p)), 0, TAU); ctx.fill(); });
    ctx.shadowBlur = 0; ctx.globalAlpha = 1;
  }, { cap: "bottom" });

  // ============================================================ 4. voronoi
  canvasKind("voronoi", "Drifting Voronoi cells (d3-delaunay) with stroked edges and translucent fills; site count, relax and stroke are parameters.", "cells,relax,strokeWidth,fillAlpha,speed,fillMode", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const d3 = lib("d3"); if (!d3) return;
    if (!st.sites) { const rng = mulberry32((sc.seed || 4) + 3); st.sites = Array.from({ length: Math.round(num(v.cells, 36)) }, () => ({ x: rng(), y: rng(), p: rng() * TAU, sp: 0.3 + rng() * 0.4, ax: 0.03 + rng() * 0.06, c: Math.floor(rng() * 3) })); }
    const sites = st.sites.map((s) => [W * clamp(s.x + Math.sin(t * s.sp + s.p) * s.ax, 0.01, 0.99), H * clamp(s.y + Math.cos(t * s.sp * 0.9 + s.p) * s.ax, 0.01, 0.99)]);
    const del = d3.Delaunay.from(sites); const vor = del.voronoi([0, 0, W, H]); const lw = Math.max(0.6, U * num(v.strokeWidth, 0.2)); const fa = num(v.fillAlpha, 0.18);
    st.sites.forEach((s, i) => { const poly = vor.cellPolygon(i); if (!poly) return; ctx.beginPath(); poly.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); if (v.fillMode !== "none") { ctx.fillStyle = rgba(col(v.color, s.c), fa * clamp(lp * 2)); ctx.fill(); } ctx.strokeStyle = rgba(v.stroke || PAL.text, 0.5 * clamp(lp * 2)); ctx.lineWidth = lw; ctx.stroke(); });
    if (v.sites !== false) { ctx.fillStyle = PAL.text; st.sites.forEach((s, i) => { ctx.beginPath(); ctx.arc(sites[i][0], sites[i][1], U * 0.3, 0, TAU); ctx.fill(); }); }
  }, { cap: "bottom", libs: ["d3"] });

  // ============================================================ 5. liquid_blobs
  canvasKind("liquid_blobs", "Soft additive blobs (radial gradients with CSS blur) that merge and split like liquid or lava; count, size, speed and blur are parameters.", "count,size,speed,blur,colorMode,drift,opacity", (ctx, sc, lf, lp, st, canvas) => {
    const v = sc.visual, t = lf / FPS;
    canvas.style.filter = `blur(${(U * num(v.blur, 1.2)).toFixed(1)}px)`;
    if (!st.blobs) { const rng = mulberry32((sc.seed || 6) + 11); st.blobs = Array.from({ length: Math.round(num(v.count, 7)) }, (_, i) => ({ p: rng() * TAU, sp: 0.15 + rng() * 0.35, r: U * num(v.size, 12) * (0.6 + rng() * 0.8), ax: 0.12 + rng() * 0.25, ay: 0.1 + rng() * 0.22, c: i % 3, ph: rng() * TAU })); }
    ctx.globalCompositeOperation = "lighter";
    st.blobs.forEach((b, i) => { const k = easeOutCubic(clamp(lp * 3 - i * 0.1)); const x = W / 2 + Math.sin(t * b.sp + b.p) * W * b.ax, y = H / 2 + Math.cos(t * b.sp * 0.8 + b.ph) * H * b.ay; const r = b.r * k * (1 + 0.1 * Math.sin(t * 1.3 + b.ph)); const g = ctx.createRadialGradient(x, y, 0, x, y, r); const c = col(v.color, b.c); const rgb = hexToRgb(c); g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${num(v.opacity, 0.75)})`); g.addColorStop(0.5, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${0.25 * num(v.opacity, 0.75)})`); g.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); });
    ctx.globalCompositeOperation = "source-over";
  }, { cap: "bottom" });

  // ============================================================ 6. isometric_grid
  canvasKind("isometric_grid", "Isometric tile landscape with animated heights (wave or noise), shaded faces and optional highlights.", "tiles,wave,amp,speed,noiseScale,highlight,tileW,tileH", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const N = lib("noise"); const n = Math.round(num(v.tiles, 16)); const tw = U * num(v.tileW, 2.2), th = tw * num(v.tileH, 0.5); const amp = U * num(v.amp, 3.2);
    const noise = N && st.noise3 ? st.noise3 : (st.noise3 = N ? N.createNoise3D(mulberry32((sc.seed || 2) + 1)) : null);
    const cx = W / 2, cy = H / 2 + (LAYOUT === "wide" ? U * 2 : U * 8);
    const light = LIGHT ? [255, 255, 255] : [0, 0, 0];
    for (let s = 0; s <= 2 * (n - 1); s++) for (let i = Math.max(0, s - (n - 1)); i <= Math.min(n - 1, s); i++) {
      const j = s - i; const u0 = (i - (n - 1) / 2) / (n - 1), v0 = (j - (n - 1) / 2) / (n - 1);
      const h = noise ? amp * noise(u0 * num(v.noiseScale, 2.2), v0 * num(v.noiseScale, 2.2), t * num(v.speed, 0.3)) + amp * Math.sin(u0 * 4 + t * num(v.wave, 1.2)) * 0.5 : amp * Math.sin(u0 * 4 + t) * Math.cos(v0 * 3 - t);
      const x = cx + (i - j) * tw, y = cy + (i + j) * th - (n - 1) * th - h; const k = easeOutCubic(clamp((lp - (i + j) / (2 * n - 2) * 0.4) / 0.3)); if (k <= 0) continue;
      const hh = Math.max(0.3, h * 0.5 + amp * 0.6 * k);
      const shade = (c, f) => { const rgb = hexToRgb(c); return `rgb(${Math.min(255, rgb[0] * f + light[0] * (1 - f)) | 0},${Math.min(255, rgb[1] * f + light[1] * (1 - f)) | 0},${Math.min(255, rgb[2] * f + light[2] * (1 - f)) | 0})`; };
      const base = col(v.color, Math.floor((u0 * 3) % 3 + 3) % 3);
      ctx.beginPath(); ctx.moveTo(x, y - hh); ctx.lineTo(x + tw, y + th - hh); ctx.lineTo(x, y + 2 * th - hh); ctx.lineTo(x - tw, y + th - hh); ctx.closePath(); ctx.fillStyle = shade(base, v.highlight && h > amp * 0.6 ? 1.25 : 1); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x - tw, y + th - hh); ctx.lineTo(x, y + 2 * th - hh); ctx.lineTo(x, y + 2 * th); ctx.lineTo(x - tw, y + th); ctx.closePath(); ctx.fillStyle = shade(base, 0.55); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x + tw, y + th - hh); ctx.lineTo(x, y + 2 * th - hh); ctx.lineTo(x, y + 2 * th); ctx.lineTo(x + tw, y + th); ctx.closePath(); ctx.fillStyle = shade(base, 0.8); ctx.fill();
      if (v.stroke) { ctx.strokeStyle = rgba(PAL.background, 0.35); ctx.lineWidth = 0.8; ctx.beginPath(); ctx.moveTo(x, y - hh); ctx.lineTo(x + tw, y + th - hh); ctx.lineTo(x, y + 2 * th - hh); ctx.lineTo(x - tw, y + th - hh); ctx.closePath(); ctx.stroke(); }
    }
  }, { cap: "bottom", libs: ["noise"] });

  // ============================================================ 7. starfield_warp
  canvasKind("starfield_warp", "Perspective star-field warp: stars streak toward the viewer, speed and streak length are parameters (optionally audio-reactive).", "stars,speed,streaks,react,size,colorMode", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; if (!st.stars) { const rng = mulberry32((sc.seed || 8) + 4); st.stars = Array.from({ length: Math.round(num(v.stars, 320)) }, () => ({ x: rng() - 0.5, y: rng() - 0.5, z: rng(), s: 0.5 + rng(), c: Math.floor(rng() * 3) })); }
    const speed = U * num(v.speed, 2.4) * (1 + num(v.react, 0) * lvl(sc, lf) * 2); const f = Math.min(W, H) * 0.9; const cx = W / 2, cy = H / 2; ctx.lineCap = "round";
    st.stars.forEach((s) => { const z = ((s.z - t * speed / (U * 120)) % 1 + 1) % 1; const zz = 0.05 + z * 0.95; const px = cx + (s.x * W) / zz, py = cy + (s.y * H) / zz; if (px < -U * 20 || px > W + U * 20 || py < -U * 20 || py > H + U * 20) return; const zz2 = zz + (v.streaks ? num(v.streaks, 0.06) : 0.025); const px2 = cx + (s.x * W) / zz2, py2 = cy + (s.y * H) / zz2; const a = (0.25 + 0.75 * (1 - zz)) * clamp(lp * 4); ctx.strokeStyle = rgba(v.color || PAL.text, a); ctx.lineWidth = s.s * U * (v.lineWidth || 0.4) * (1.8 - zz); ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px2, py2); ctx.stroke(); });
  }, { cap: "bottom" });

  // ============================================================ 8. topography
  canvasKind("topography", "Animated topographic contour map of a morphing noise terrain (marching squares via d3-contours); levels, scale and speed are parameters.", "levels,scale,speed,lineWidth,fill,offset,colorScale", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const d3 = lib("d3"), N = lib("noise"); if (!d3) return;
    if (!st.noise) st.noise = N ? N.createNoise3D(mulberry32((sc.seed || 12) + 9)) : null;
    const n = Math.round(num(v.resolution, 80) * (LAYOUT === "wide" ? 1 : 0.8)); const sc0 = num(v.scale, 0.05), sp = num(v.speed, 0.35); const off = num(v.offset, 0);
    const values = new Float64Array(n * n); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) values[y * n + x] = st.noise ? st.noise(x * sc0 * 1.4 + off, y * sc0 + off, t * sp) : Math.sin(x * 0.3 + t) * Math.cos(y * 0.25);
    const contours = d3.contours().size([n, n]).thresholds(d3.range(-1, 1.001, 2 / num(v.levels, 16)))(values); const k = clamp(lp * 2);
    ctx.save(); ctx.scale(W / n, H / n); ctx.lineWidth = Math.max(0.6, U * num(v.lineWidth, 0.16) / (W / n));
    const geoPath = d3.geoPath(); contours.forEach((c, i) => { const d = geoPath(c); if (!d) return; const p = new Path2D(d); ctx.fillStyle = rgba(PAL.primary, v.fill ? 0.04 + 0.03 * (i % 3) : 0); ctx.fill(p); ctx.strokeStyle = rgba(v.colorScale === "accent" ? PAL.accent : i % 4 === 0 ? PAL.text : PAL.primary, (0.35 + 0.4 * (i % 4 === 0)) * k); ctx.stroke(p); });
    ctx.restore();
  }, { cap: "bottom", libs: ["d3", "noise"] });

  // ============================================================ 9. geometric_pattern
  canvasKind("geometric_pattern", "Parametric geometric pattern (circles, polygons, squares, triangles, lines, dots, crosses) on a grid with rotation, scale waves and connections.", "shape,grid,rotate,scaleWave,connect,lineWidth,jitter,speed,colorMode", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const n = Math.round(num(v.grid, 12)); const shape = v.shape || "circles"; const sp = Math.min(W, H) / (n + 1); const sx = W / (n + 1), sy = H / (n + 1); const rot = t * num(v.rotate, 0.3); const lw = Math.max(0.6, U * num(v.lineWidth, 0.16));
    const rng = mulberry32((sc.seed || 5) + 8); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const jit = num(v.jitter, 0) * U; const x = sx * (i + 1) + (rng() - 0.5) * jit * 2, y = sy * (j + 1) + (rng() - 0.5) * jit * 2; const ph = Math.sin(i * 0.6 + j * 0.4 + t * num(v.speed, 1)); const s = sp * 0.36 * (1 + num(v.scaleWave, 0.25) * ph) * clamp(lp * 3 - (i + j) * 0.02); const c = col(v.color, v.colorMode === "x" ? i % 3 : (i + j) % 3); ctx.strokeStyle = rgba(c, 0.55); ctx.fillStyle = rgba(c, 0.14); ctx.lineWidth = lw; ctx.save(); ctx.translate(x, y); ctx.rotate(rot + ph * 0.3 + i * 0.2);
      ctx.beginPath();
      if (shape === "circles") ctx.arc(0, 0, s, 0, TAU); else if (shape === "squares") ctx.rect(-s, -s, 2 * s, 2 * s); else if (shape === "triangles" || shape === "polygons" || shape === "hexagons") { const sides = shape === "triangles" ? 3 : shape === "hexagons" ? 6 : 5; for (let k = 0; k <= sides; k++) { const a = k / sides * TAU; k ? ctx.lineTo(Math.cos(a) * s, Math.sin(a) * s) : ctx.moveTo(s, 0); } } else if (shape === "lines") { ctx.moveTo(-s, 0); ctx.lineTo(s, 0); } else if (shape === "crosses") { ctx.moveTo(-s, 0); ctx.lineTo(s, 0); ctx.moveTo(0, -s); ctx.lineTo(0, s); } else if (shape === "dots") { ctx.arc(0, 0, s * 0.28, 0, TAU); }
      if (shape === "lines" || shape === "crosses") ctx.stroke(); else { shape !== "dots" && ctx.fill(); ctx.stroke(); }
      ctx.restore(); }
  }, { cap: "bottom" });

  // ============================================================ 10. kaleidoscope
  canvasKind("kaleidoscope", "Kaleidoscope: a generated source pattern (lines, dots, noise) mirrored across N segments and rotated over time.", "segments,source,zoom,rotate,speed,density,colorMode", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const seg = Math.max(2, Math.round(num(v.segments, 8))); const src = v.source || "lines";
    if (!st.off) { st.off = document.createElement("canvas"); st.off.width = 320; st.off.height = 320; }
    const o = st.off.getContext("2d"); o.clearRect(0, 0, 320, 320); const rng = mulberry32((sc.seed || 7) + 13); const dens = Math.round(num(v.density, 18));
    for (let i = 0; i < dens; i++) { const ph = i / dens; const a = ph * TAU + t * num(v.speed, 0.4); const r = (0.1 + 0.8 * rng()) * 160; const x = 160 + Math.cos(a) * r * (0.5 + 0.5 * Math.sin(t * (0.5 + ph) + i)), y = 160 + Math.sin(a) * r * (0.5 + 0.5 * Math.cos(t * (0.4 + ph) + i)); o.fillStyle = rgba(col(v.color, i % 3), 0.8); o.strokeStyle = rgba(col(v.color, (i + 1) % 3), 0.7); o.lineWidth = 3; if (src === "dots") { o.beginPath(); o.arc(x, y, 4 + rng() * 10, 0, TAU); o.fill(); } else if (src === "noise") { o.fillRect(x, y, 8, 8); } else { o.beginPath(); o.moveTo(x, y); o.lineTo(160 + Math.cos(a + 1) * r * 0.8, 160 + Math.sin(a + 1) * r * 0.8); o.stroke(); } }
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(num(v.zoom, 1.1) * (W / 640), num(v.zoom, 1.1) * (W / 640)); ctx.rotate(t * num(v.rotate, 0.15)); ctx.globalCompositeOperation = "lighter";
    for (let k = 0; k < seg; k++) { ctx.save(); ctx.rotate(k / seg * TAU); if (k % 2) ctx.scale(-1, 1); ctx.globalAlpha = 0.5 * clamp(lp * 2); ctx.drawImage(st.off, -160, -160); ctx.restore(); }
    ctx.restore(); ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
  }, { cap: "bottom" });

  // ============================================================ 11. fractal_zoom
  canvasKind("fractal_zoom", "Mandelbrot / Julia set zoom (computed at scene entry, then camera-dived with easing); iterations, span, center, c and palette are parameters.", "type,c,center,span,iterations,zoom,rate,loop,palette,renderScale", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const canvas = st.canvas; const cw = canvas.width, ch = canvas.height;
    if (!st.img) {
      const img = ctx.createImageData(cw, ch); const d = img.data; const it = Math.min(220, Math.round(num(v.iterations, 90))); const cx0 = num((v.center || [])[0], -0.745), cy0 = num((v.center || [])[1], 0.186); const span = num(v.span, 3.0); const julia = (v.type || "mandelbrot") === "julia"; const jc = num((v.c || [])[0], -0.8), jd = num((v.c || [])[1], 0.156);
      const pal = [hexToRgb(PAL.background), hexToRgb(PAL.primary), hexToRgb(PAL.secondary), hexToRgb(PAL.accent), hexToRgb(PAL.text)];
      for (let py = 0; py < ch; py++) for (let px = 0; px < cw; px++) { let zx = cx0 + (px / cw - 0.5) * span * (cw / ch), zy = cy0 + (py / ch - 0.5) * span, i = 0; const ax = julia ? jc : zx, ay = julia ? jd : zy; let x = julia ? zx : 0, y = julia ? zy : 0; if (!julia) { zx = 0; zy = 0; } else { zx = x; zy = y; } while (i < it && zx * zx + zy * zy < 4) { const nx = zx * zx - zy * zy + ax, ny = 2 * zx * zy + ay; zx = nx; zy = ny; i++; } const o = (py * cw + px) * 4; if (i === it) { d[o] = d[o + 1] = d[o + 2] = 8; } else { const k = i / it; const seg = k * 4; const p0 = pal[Math.floor(seg) % 5], p1 = pal[(Math.floor(seg) + 1) % 5]; const f = seg % 1; d[o] = p0[0] * (1 - f) + p1[0] * f; d[o + 1] = p0[1] * (1 - f) + p1[1] * f; d[o + 2] = p0[2] * (1 - f) + p1[2] * f; } d[o + 3] = 255; }
      st.off = document.createElement("canvas"); st.off.width = cw; st.off.height = ch; st.off.getContext("2d").putImageData(img, 0, 0);
    }
    const rate = num(v.rate, 0.35), loop = num(v.loop, 2.2); const phase = (t * rate) % loop; const zoom = Math.pow(num(v.zoom, 2.4), phase / loop); const z = 1 + (zoom - 1) * 1; const sw = cw / z, sh = ch / z; ctx.drawImage(st.off, (cw - sw) / 2, (ch - sh) / 2, sw, sh, 0, 0, cw, ch);
  }, { cap: "bottom", scale: 0.5 });


  // ============================================================ 12. matrix_rain
  canvasKind("matrix_rain", "Falling glyph rain (Matrix-style) with per-column speed, fading trails and optional highlighted lead glyph.", "columns,charset,speed,glow,lead,fontSize", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const chars = Array.from(String(v.charset || "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉ0123456789"));
    const cols = Math.round(num(v.columns, 48)); const fs0 = U * num(v.fontSize, 2.4); const rows = Math.ceil(H / fs0); const sp = num(v.speed, 3.2); ctx.font = font(600, num(v.fontSize, 2.4), "mono"); ctx.textAlign = "center"; ctx.textBaseline = "top";
    if (v.glow) { ctx.shadowBlur = U * 0.8; ctx.shadowColor = PAL.primary; }
    for (let c = 0; c < cols; c++) { const head = ((t * sp * (0.6 + hashFrame(c, 1) * 0.8) + hashFrame(c, 2) * 20) % (rows + 18)); const trail = 14; for (let k = 0; k < trail; k++) { const row = Math.floor(head) - k; if (row < 0 || row >= rows) continue; const ch2 = chars[Math.floor(hashFrame(Math.floor(t * 8), c * 31 + row) * chars.length)]; const a = (1 - k / trail) * (k ? 0.8 : 1) * clamp(lp * 3); ctx.fillStyle = k ? rgba(PAL.primary, a * 0.8) : (v.lead === false ? rgba(PAL.primary, a) : rgba(PAL.text, a)); ctx.fillText(ch2, (c + 0.5) * (W / cols), row * fs0); } }
    ctx.shadowBlur = 0;
  }, { cap: "bottom" });

  // ============================================================ 13. particle_weather
  canvasKind("particle_weather", "Weather / ambient particles: rain, snow, embers, bubbles, sparks, confetti, petals, stars, dust, fireworks — count, speed, wind and size are parameters.", "type,count,speed,wind,size,glow,opacity", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const type = v.type || "snow"; if (!st.ps) { const rng = mulberry32((sc.seed || 3) + 21); st.ps = Array.from({ length: Math.round(num(v.count, 260)) }, () => ({ x: rng(), y: rng(), s: 0.5 + rng() * 1.5, sp: 0.6 + rng() * 0.8, ph: rng() * TAU, r: rng() * TAU, c: Math.floor(rng() * 3), b: rng() })); }
    const sp = num(v.speed, 1), wind = num(v.wind, 0.3) * W * 0.04; const size = U * num(v.size, 0.5); const k0 = clamp(lp * 2);
    if (v.glow) { ctx.shadowBlur = U; }
    st.ps.forEach((p) => {
      let x, y, a = 1;
      if (type === "rain") { const fall = (t * sp * 1.4 * p.sp + p.y) % 1; y = fall * H * 1.1 - H * 0.05; x = p.x * W + fall * wind * 2 + Math.sin(t + p.ph) * 0; const len = U * (2 + 3 * p.s) * sp; ctx.strokeStyle = rgba(PAL.primary, 0.5 * k0); ctx.lineWidth = U * 0.1 * p.s; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - wind * 0.2, y - len); ctx.stroke(); return; }
      if (type === "snow") { const fall = (t * sp * 0.22 * p.sp + p.y) % 1; y = fall * H * 1.05 - H * 0.05; x = (p.x * W + Math.sin(t * 0.8 + p.ph) * W * 0.03 + fall * wind) % W; }
      else if (type === "embers" || type === "sparks") { const rise = (t * sp * 0.25 * p.sp + p.y) % 1; y = H - rise * H * 1.05; x = (p.x * W + Math.sin(t * 1.5 + p.ph) * W * 0.04 + rise * wind * 0.4) % W; a = (1 - rise) * (0.5 + 0.5 * Math.sin(t * 6 + p.ph)); ctx.shadowColor = PAL.accent; }
      else if (type === "bubbles") { const rise = (t * sp * 0.18 * p.sp + p.y) % 1; y = H - rise * H * 1.05; x = (p.x * W + Math.sin(t * 1.1 + p.ph) * W * 0.03) % W; a = 0.6; }
      else if (type === "confetti") { const fall = (t * sp * 0.2 * p.sp + p.y) % 1; y = fall * H * 1.05; x = (p.x * W + Math.sin(t * 1.3 + p.ph) * W * 0.06 + fall * wind) % W; }
      else if (type === "petals") { const fall = (t * sp * 0.14 * p.sp + p.y) % 1; y = fall * H * 1.05; x = (p.x * W + Math.sin(t * 0.9 + p.ph) * W * 0.1 + fall * wind) % W; }
      else if (type === "stars" || type === "dust") { x = p.x * W + Math.sin(t * 0.3 + p.ph) * U * 2; y = p.y * H + Math.cos(t * 0.25 + p.ph) * U * 2; a = 0.4 + 0.6 * Math.abs(Math.sin(t * (1 + p.sp) + p.ph)); }
      else if (type === "fireworks") { const cyc = (t * sp * 0.35 * p.sp + p.b) % 1; const cy2 = (t * sp * 0.35 * p.sp + p.b); const burst = Math.floor(cy2); const cx0 = hashFrame(burst, Math.floor(p.ph * 1000)) * W, cy0 = H * (0.2 + hashFrame(burst, 77) * 0.35); const r = easeOutCubic(cyc) * U * (8 + p.s * 8); const an = p.r + burst; const fade = 1 - cyc; x = cx0 + Math.cos(an) * r; y = cy0 + Math.sin(an) * r + cyc * cyc * U * 6; a = fade; }
      if (x < -U * 5 || x > W + U * 5 || y < -U * 5 || y > H + U * 5) return;
      const c = col(v.color, p.c); ctx.fillStyle = rgba(c, a * num(v.opacity, 0.9) * k0);
      if (type === "confetti") { ctx.save(); ctx.translate(x, y); ctx.rotate(t * 2 * p.sp + p.ph); ctx.fillRect(-size * p.s, -size * p.s * 0.5, size * 2 * p.s, size * p.s); ctx.restore(); return; }
      if (type === "petals") { ctx.save(); ctx.translate(x, y); ctx.rotate(t * 1.5 * p.sp + p.ph); ctx.beginPath(); ctx.ellipse(0, 0, size * 1.6 * p.s, size * 0.8 * p.s, 0, 0, TAU); ctx.fill(); ctx.restore(); return; }
      if (type === "bubbles") { ctx.strokeStyle = rgba(c, a * 0.7 * k0); ctx.lineWidth = U * 0.08; ctx.beginPath(); ctx.arc(x, y, size * 1.4 * p.s, 0, TAU); ctx.stroke(); return; }
      ctx.beginPath(); ctx.arc(x, y, size * p.s * (type === "stars" ? (0.6 + 0.4 * Math.sin(t * 3 + p.ph)) : 1), 0, TAU); ctx.fill();
    });
    ctx.shadowBlur = 0;
  }, { cap: "bottom" });

  // ============================================================ 14. bokeh
  canvasKind("bokeh", "Drifting soft-focus bokeh discs with depth-based blur and brightness; count, size, speed and colors are parameters.", "count,size,speed,colors,opacity,blur", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; if (!st.bs) { const rng = mulberry32((sc.seed || 10) + 6); st.bs = Array.from({ length: Math.round(num(v.count, 26)) }, () => ({ x: rng(), y: rng(), s: 0.4 + rng() * 1.6, sp: 0.3 + rng() * 0.7, ph: rng() * TAU, c: Math.floor(rng() * 3), depth: rng() })); }
    st.bs.forEach((b, i) => { const x = ((b.x + t * 0.006 * b.sp * num(v.speed, 1)) % 1) * W, y = ((b.y + Math.sin(t * 0.4 * b.sp + b.ph) * 0.02 + t * 0.004 * b.sp * num(v.speed, 1)) % 1) * H; const r = U * num(v.size, 6) * b.s * (0.7 + 0.3 * b.depth); const c = col(v.color, b.c); const rgb = hexToRgb(c); const g = ctx.createRadialGradient(x, y, r * (v.solid ? 0.2 : 0.1), x, y, r); const a = num(v.opacity, 0.35) * (0.4 + 0.6 * b.depth) * clamp(lp * 2 - i * 0.01); g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`); g.addColorStop(0.75, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a * 0.75})`); g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); });
  }, { cap: "bottom" });

  // ============================================================ 15. circuit
  canvasKind("circuit", "Printed-circuit-board traces with 45° bends, pads and pulses traveling along the traces.", "traces,density,padSize,pulseSpeed,lineWidth,pads", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; if (!st.tr) { const rng = mulberry32((sc.seed || 14) + 5); const n = Math.round(num(v.traces, 46)); st.tr = []; const g = U * 2; const snap = (x) => Math.round(x / g) * g; for (let i = 0; i < n; i++) { let x = snap(rng() * W), y = snap(rng() * H), dir = Math.floor(rng() * 8); const pts = [[x, y]]; const len = 4 + Math.floor(rng() * 10); for (let k = 0; k < len; k++) { const d = (dir + (rng() < 0.4 ? (rng() < 0.5 ? 1 : -1) : 0)) % 8; dir = d; const step = g * (1 + Math.floor(rng() * 3)); x += Math.cos(d * TAU / 8) * step; y += Math.sin(d * TAU / 8) * step; if (x < 0 || x > W || y < 0 || y > H) break; pts.push([x, y]); } st.tr.push({ pts, ph: rng(), sp: 0.2 + rng() * 0.5 }); } }
    ctx.lineWidth = Math.max(0.7, U * num(v.lineWidth, 0.14)); ctx.lineCap = "round"; ctx.lineJoin = "round";
    st.tr.forEach((tr, i) => { const k = clamp(lp * 2.5 - i * 0.01); ctx.strokeStyle = rgba(PAL.primary, 0.42 * k); ctx.beginPath(); tr.pts.forEach((p, j) => (j ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke(); if (v.pads !== false) { ctx.fillStyle = rgba(PAL.accent, 0.7 * k); for (const p of [tr.pts[0], tr.pts[tr.pts.length - 1]]) { ctx.beginPath(); ctx.arc(p[0], p[1], U * num(v.padSize, 0.32), 0, TAU); ctx.fill(); } }
      const pos = ((t * num(v.pulseSpeed, 0.5) * tr.sp + tr.ph) % 1) * (tr.pts.length - 1); const i0 = Math.floor(pos), f = pos - i0; if (i0 < tr.pts.length - 1) { const a = tr.pts[i0], b = tr.pts[i0 + 1]; const px = lerp(a[0], b[0], f), py = lerp(a[1], b[1], f); ctx.shadowBlur = U * 1.2; ctx.shadowColor = PAL.accent; ctx.fillStyle = PAL.accent; ctx.beginPath(); ctx.arc(px, py, U * 0.28, 0, TAU); ctx.fill(); ctx.shadowBlur = 0; } });
  }, { cap: "bottom" });

  // ============================================================ 16. hud_dashboard (canvas widgets)
  canvasKind("hud_dashboard", "HUD / dashboard drawn on canvas: gauges, meters, progress bars, sparklines, readouts, radar scopes and oscilloscopes from data.", "widgets,columns,title,accent,mono", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const widgets = v.widgets || (sc.visual.metrics || []).map((m0) => ({ type: "readout", label: m0.label, value: m0.value, unit: m0.unit }));
    const cols = Math.round(num(v.columns, widgets.length > 3 ? 2 : widgets.length)); const rows = Math.ceil(widgets.length / cols); const pad = U * 2;
      // leave room for the caption block (title/subtitle/body) instead of drawing widgets under it
      const hasCap = Boolean(sc.title || sc.subtitle || sc.body), capTop = hasCap && sc.visual.caption === "top", capPad = hasCap ? U * 16 : 0;
      const cw = (W - pad * (cols + 1)) / cols, ch = (H - capPad - pad * (rows + 1)) / rows - (LAYOUT === "wide" ? 0 : U * 10);
    widgets.forEach((wd, i) => {
      const type = wd.type || "readout"; const cx = pad + (i % cols) * (cw + pad), cy = (capTop ? capPad : 0) + pad + Math.floor(i / cols) * (ch + pad) + (LAYOUT === "wide" ? 0 : U * 6); const k = easeOutCubic(clamp((lp - i * 0.08) / 0.35)); const val = num(wd.value, 50) * k, mn = num(wd.min, 0), mx = num(wd.max, 100); const frac = clamp((val - mn) / (mx - mn || 1)); const accent = wd.color || col(v.accent, i % 3); const lx = cx + cw / 2;
      ctx.strokeStyle = rgba(PAL.text, 0.18); ctx.lineWidth = Math.max(0.8, U * 0.1); ctx.fillStyle = "rgba(127,127,127,0.06)"; ctx.beginPath(); ctx.roundRect(cx, cy, cw, ch, U * 1.4); ctx.fill(); ctx.stroke();
      ctx.fillStyle = PAL.text; ctx.font = font(700, 1.5, "mono"); ctx.textAlign = "left"; ctx.textBaseline = "top"; ctx.fillText(String(wd.label || "").toUpperCase(), cx + U * 1.2, cy + U * 0.9);
      if (type === "gauge") { const r = Math.min(cw, ch) * 0.32; const cx2 = lx, cy2 = cy + ch * 0.62; ctx.lineWidth = U * 0.8; ctx.lineCap = "round"; ctx.strokeStyle = rgba(PAL.text, 0.12); ctx.beginPath(); ctx.arc(cx2, cy2, r, Math.PI * 0.75, Math.PI * 2.25); ctx.stroke(); ctx.strokeStyle = accent; ctx.beginPath(); ctx.arc(cx2, cy2, r, Math.PI * 0.75, Math.PI * (0.75 + 1.5 * frac)); ctx.stroke(); ctx.fillStyle = PAL.text; ctx.font = font(800, 3.4, "display"); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(fmtNum(val, 1) + (wd.unit || ""), cx2, cy2); }
      else if (type === "meter" || type === "progress" || type === "bar") { const bw = cw * 0.86, bh = U * 0.9, bx = cx + cw * 0.07, by = cy + ch * 0.55; ctx.fillStyle = rgba(PAL.text, 0.12); ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, bh / 2); ctx.fill(); ctx.fillStyle = accent; ctx.beginPath(); ctx.roundRect(bx, by, Math.max(bh, bw * frac), bh, bh / 2); ctx.fill(); ctx.fillStyle = PAL.text; ctx.font = font(800, 2.6, "display"); ctx.textAlign = "right"; ctx.textBaseline = "bottom"; ctx.fillText(`${(frac * 100).toFixed(0)}%`, bx + bw, by - U * 0.3); }
      else if (type === "sparkline" || type === "oscilloscope") { const series = Array.isArray(wd.series) ? wd.series : Array.from({ length: 40 }, (_, j) => 0.5 + 0.5 * Math.sin(j * 0.5 + i)); const sw = cw * 0.86, sh = ch * 0.42, sx = cx + cw * 0.07, sy = cy + ch * 0.36; ctx.strokeStyle = rgba(PAL.text, 0.12); ctx.lineWidth = 0.8; for (let g = 0; g <= 4; g++) { ctx.beginPath(); ctx.moveTo(sx, sy + sh * g / 4); ctx.lineTo(sx + sw, sy + sh * g / 4); ctx.stroke(); } ctx.strokeStyle = accent; ctx.lineWidth = U * 0.16; ctx.beginPath(); series.forEach((sv, j) => { const x = sx + sw * j / (series.length - 1), y = sy + sh * (1 - clamp(sv)); j ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); if (type === "oscilloscope") { ctx.strokeStyle = rgba(accent, 0.35); ctx.lineWidth = U * 0.5; ctx.beginPath(); series.forEach((sv, j) => { const x = sx + sw * j / (series.length - 1) * ((t * 0.8 + 0.2) % 1), y = sy + sh * (1 - clamp(sv + 0.05 * Math.sin(t * 40 + j))); j ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); } }
      else if (type === "radar") { const r = Math.min(cw, ch) * 0.3, cx2 = lx, cy2 = cy + ch * 0.58; ctx.strokeStyle = rgba(PAL.text, 0.18); ctx.lineWidth = 0.8; for (let g = 1; g <= 3; g++) { ctx.beginPath(); ctx.arc(cx2, cy2, r * g / 3, 0, TAU); ctx.stroke(); } const an = t * 1.6 % TAU; ctx.strokeStyle = accent; ctx.lineWidth = U * 0.14; ctx.beginPath(); ctx.moveTo(cx2, cy2); ctx.lineTo(cx2 + Math.cos(an) * r, cy2 + Math.sin(an) * r); ctx.stroke(); (wd.blips || [[0.5, 0.3], [-0.4, 0.5], [0.2, -0.6]]).forEach((b, j) => { const bx = cx2 + b[0] * r * 0.8, by = cy2 + b[1] * r * 0.8; ctx.fillStyle = rgba(accent, 0.5 + 0.5 * Math.abs(Math.sin(t * 2 + j))); ctx.beginPath(); ctx.arc(bx, by, U * 0.3, 0, TAU); ctx.fill(); }); }
      else { ctx.fillStyle = PAL.text; ctx.font = font(800, 4.2, "display"); ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillText(fmtNum(val, num(wd.decimals, 0)) + (wd.unit || ""), cx + U * 1.2, cy + ch * 0.5); }
    });
  }, { cap: "bottom" });

  // ============================================================ 17. split_flap
  canvasKind("split_flap", "Split-flap airport-board display: characters flip through glyphs before settling; text, rows, stagger and speed are parameters.", "text,rows,stagger,speed,charset,fontSize,tiles", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const lines = (Array.isArray(v.text) ? v.text : String(v.text || sc.title || sc.body || "DEPARTURES").split(/\r?\n/)); const charset = Array.from(String(v.charset || "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789:.- "));
    const size = U * num(v.fontSize, 6); const tile = size * 0.82, tw = tile * 0.78; ctx.font = font(700, num(v.fontSize, 6), "mono"); ctx.textAlign = "center"; ctx.textBaseline = "middle";
    lines.slice(0, Math.round(num(v.rows, 3))).forEach((line, r) => { const chars = Array.from(String(line).toUpperCase()); const total = chars.length * tw + (chars.length - 1) * tile * 0.1; const x0 = (W - total) / 2; const y = H / 2 - (Math.min(lines.length, num(v.rows, 3)) - 1) * tile * 0.75 + r * tile * 1.5 - (LAYOUT === "wide" ? U * 0 : U * 0);
      chars.forEach((c, i) => { const settle = 0.15 + (i + r * 4) * num(v.stagger, 0.05); const x = x0 + i * (tw + tile * 0.1); const tileFill = v.tileColor || (LIGHT ? "#14161d" : "rgba(255,255,255,0.07)"); ctx.fillStyle = tileFill; ctx.beginPath(); ctx.roundRect(x, y - tile / 2, tw, tile, U * 0.3); ctx.fill(); ctx.strokeStyle = rgba(LIGHT ? "#000" : PAL.text, 0.22); ctx.lineWidth = 1; ctx.stroke(); ctx.strokeStyle = rgba(LIGHT ? "#000" : PAL.text, 0.35); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + tw, y); ctx.stroke();
        let shown = c; if (c !== " ") { const frames = Math.round((settle * 0.6) * FPS * num(v.speed, 1)); const k = lf - Math.round(settle * FPS); if (k < frames && k >= 0) { shown = charset[Math.floor(hashFrame(Math.floor(lf / 2), i * 7 + r * 13 + (sc.seed || 1)) * charset.length)]; } else if (k < 0) shown = charset[Math.floor(hashFrame(0, i * 7 + r * 13 + (sc.seed || 1)) * charset.length)]; }
        const flap = lf - Math.round(settle * FPS) >= 0 ? 1 : (Math.sin(t * 30 + i) * 0.5 + 0.5); ctx.fillStyle = v.color || "#f5e7c4"; ctx.globalAlpha = 0.75 + 0.25 * flap; ctx.fillText(shown, x + tw / 2, y + U * 0.1); });
      ctx.globalAlpha = 1; });
  }, { cap: "bottom" });

  // ============================================================ 18. countdown
  canvasKind("countdown", "Count-up / countdown timer with a ring or bar progress and label; fromSeconds, toSeconds and format are parameters.", "fromSeconds,toSeconds,label,ring,format,fontSize,color", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const from = num(v.fromSeconds, 60), to = num(v.toSeconds, 0); const val = lerp(from, to, easeInOutQuad(clamp(lp))); const fmt = v.format || "mm:ss"; const cx = W / 2, cy = H / 2; const r = U * 26;
    if (v.ring !== false) { ctx.lineWidth = U * 0.9; ctx.lineCap = "round"; ctx.strokeStyle = rgba(PAL.text, 0.12); ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.stroke(); ctx.strokeStyle = v.color || PAL.primary; ctx.beginPath(); ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(lp)); ctx.stroke(); }
    const text = fmt === "seconds" ? fmtNum(Math.max(0, val), 0) : fmt === "raw" ? fmtNum(val, num(v.decimals, 1)) : `${String(Math.floor(Math.max(0, val) / 60)).padStart(2, "0")}:${String(Math.floor(Math.max(0, val) % 60)).padStart(2, "0")}`;
    ctx.fillStyle = v.color || PAL.text; ctx.font = font(800, num(v.fontSize, 13), "display"); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(text, cx, cy + U * 0.6); if (v.label || sc.title) { ctx.fillStyle = PAL.muted || PAL.text; ctx.font = font(600, 2, "mono"); ctx.fillText(String(v.label || sc.title).toUpperCase(), cx, cy + r * 0.55); }
  }, { cap: "bottom", capSize: fs(0, 0, 0, 0) });

  // ============================================================ 19. word_cloud
  canvasKind("word_cloud", "Word cloud with spiral placement, weight-based size, optional rotation and staggered reveal.", "words,maxWords,rotate,spiral,font,colorMode", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; if (!st.laid) { const words = (Array.isArray(v.words) ? v.words : (sc.visual.items || sc.title || "video").map?.((w) => ({ text: w, weight: 50 })) || [{ text: sc.title, weight: 100 }]).slice(0, Math.round(num(v.maxWords, 40))); const wmax = Math.max(1, ...words.map((w) => num(w.weight, 1))); const placed = []; const rot = num(v.rotate, 0.3);
      words.forEach((w, i) => { const size = U * (1.6 + 5.5 * Math.sqrt(num(w.weight, 1) / wmax)); ctx.font = font(800, size / U, "display"); const text = String(w.text || ""); const tw = ctx.measureText(text).width; const ang = (i % 3 === 0 && rot > 0) ? Math.PI / 2 : 0; const bw = (ang ? size : tw) + U * 0.6, bh = (ang ? tw : size) + U * 0.6; let ok = false, x = 0, y = 0; for (let a = 0; a < 2000 && !ok; a++) { const r = U * 0.35 * a ** 0.62; x = W / 2 + Math.cos(a * 0.3) * r * (W / Math.min(W, H)); y = H / 2 + Math.sin(a * 0.3) * r; if (x - bw / 2 < U * 4 || x + bw / 2 > W - U * 4 || y - bh / 2 < U * 6 || y + bh / 2 > H - U * 6) continue; ok = !placed.some((p) => Math.abs(p.x - x) < (p.bw + bw) / 2 && Math.abs(p.y - y) < (p.bh + bh) / 2); } if (ok) placed.push({ x, y, bw, bh, text, size, ang, i }); }); st.laid = placed; }
    st.laid.forEach((p, i) => { const k = easeOutBack(clamp((lp - p.i * 0.025) / 0.3)); if (k <= 0) return; const t = lf / FPS; ctx.save(); ctx.translate(p.x + Math.sin(t * 0.6 + p.i * 1.7) * U * 0.22, p.y + Math.cos(t * 0.5 + p.i * 2.3) * U * 0.18); ctx.rotate(p.ang + Math.sin(t * 0.4 + p.i) * 0.006); ctx.scale(k, k); ctx.fillStyle = col(v.color, p.i % 3); ctx.font = font(800, p.size / U, "display"); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.globalAlpha = 0.9; ctx.fillText(p.text, 0, 0); ctx.restore(); }); ctx.globalAlpha = 1;
  }, { cap: "bottom" });

  // ============================================================ 20. table_scene
  canvasKind("table_scene", "Data table drawn on canvas with header, row-by-row reveal, highlighted rows and right-aligned numbers.", "columns,rows,highlight,fontSize,header,zebra", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const cols = Array.isArray(v.columns) ? v.columns : ["Metric", "Value", "Change"]; const rows = Array.isArray(v.rows) ? v.rows : (sc.visual.metrics || []).map((m0) => [m0.label, m0.value, m0.note || ""]); const n = Math.max(1, cols.length); const size = U * num(v.fontSize, 2.0); const lh = size * 1.8; const pad = U * 1.2; const tw = Math.min(W * 0.9, U * 100), x0 = (W - tw) / 2; const th = lh * (rows.length + 1); const y0 = Math.max(U * 8, (H - th) / 2);
    ctx.font = font(500, num(v.fontSize, 2.0), "body"); ctx.textBaseline = "middle";
    if (v.header !== false) { ctx.fillStyle = rgba(PAL.text, 0.1); ctx.beginPath(); ctx.roundRect(x0, y0, tw, lh, U * 0.6); ctx.fill(); ctx.fillStyle = PAL.text; ctx.font = font(700, num(v.fontSize, 2.0) * 0.85, "mono"); cols.forEach((c, j) => { ctx.textAlign = j ? "right" : "left"; ctx.fillText(String(c).toUpperCase(), x0 + pad + (j ? (tw - pad * 2) * j / n : 0), y0 + lh / 2); }); ctx.font = font(500, num(v.fontSize, 2.0), "body"); }
    rows.forEach((r, i) => { const k = easeOutCubic(clamp((lp - 0.1 - i * 0.05) / 0.3)); if (k <= 0) return; const y = y0 + lh * (i + 1); const hl = Array.isArray(v.highlight) && v.highlight.includes(i); ctx.fillStyle = hl ? rgba(PAL.accent, 0.18) : v.zebra !== false && i % 2 ? rgba(PAL.text, 0.04) : "transparent"; if (hl || v.zebra !== false) { ctx.beginPath(); ctx.roundRect(x0, y, tw, lh * k, U * 0.3); ctx.fill(); } ctx.strokeStyle = rgba(PAL.text, 0.08); ctx.lineWidth = 0.8; ctx.beginPath(); ctx.moveTo(x0, y + lh); ctx.lineTo(x0 + tw * k, y + lh); ctx.stroke(); ctx.fillStyle = hl ? PAL.accent : PAL.text; Array.from({ length: n }, (_, j) => r[j] ?? "").forEach((cell, j) => { ctx.textAlign = j ? "right" : "left"; ctx.globalAlpha = k; ctx.fillText(String(cell), x0 + pad + (j ? (tw - pad * 2) * j / n : 0) - (j ? pad : 0), y + lh / 2); }); ctx.globalAlpha = 1; });
  }, { cap: "top", capSize: fs(3.4, 3.6, 3.2, 3.4) });

  // ============================================================ 21/22. mind_map / org_chart
  function treeDiagram(kind, desc, radial) {
    canvasKind(kind, desc, "root,children,nodeSize,fontSize,strokeWidth,labels,both", (ctx, sc, lf, lp, st) => {
      const v = sc.visual; const d3 = lib("d3"); if (!d3) return;
      if (!st.root) { const data = v.root || { name: sc.title || "Root", children: (sc.visual.items || ["Idea", "Plan", "Build", "Ship"]).map((n) => ({ name: n })) }; st.root = d3.hierarchy(data); }
      const t = clamp(lp / 0.8); const fs0 = num(v.fontSize, 2.1); ctx.textBaseline = "middle";
      const layout = () => { if (radial) { const r = Math.min(W, H) * 0.38; d3.tree().size([TAU, r]).separation((a, b) => (a.parent === b.parent ? 1 : 1.6) / (a.depth || 1))(st.root); st.root.each((d) => { d.px = W / 2 + Math.cos(d.x - Math.PI / 2) * d.y; d.py = H / 2 + Math.sin(d.x - Math.PI / 2) * d.y * (LAYOUT === "wide" ? 1 : 0.9); }); } else { d3.tree().size([LAYOUT === "wide" ? H * 0.8 : H * 0.7, W * 0.5])(st.root); st.root.each((d) => { d.px = W * 0.08 + d.y; d.py = H * 0.1 + d.x; }); } };
      layout();
      const link = (a, b) => { const mx = radial ? (a.px + b.px) / 2 : Math.max(a.px, b.px) + Math.abs(b.px - a.px) * 0.5, my = (a.py + b.py) / 2; return `M${a.px},${a.py}C${mx},${a.py} ${mx},${b.py} ${b.px},${b.py}`; };
      st.root.links().forEach((l, i) => { const k = easeOutCubic(clamp((t - l.target.depth * 0.12) * 2)); if (k <= 0) return; ctx.strokeStyle = rgba(PAL.text, 0.35 * k); ctx.lineWidth = Math.max(1, U * num(v.strokeWidth, 0.16)); ctx.beginPath(); ctx.moveTo(l.source.px, l.source.py); if (radial) ctx.quadraticCurveTo(W / 2 + (l.source.px - W / 2 + l.target.px - W / 2) / 2 * 1.2, H / 2 + (l.source.py - H / 2 + l.target.py - H / 2) / 2 * 1.2, l.target.px, l.target.py); else ctx.bezierCurveTo(Math.max(l.source.px, l.target.px) - (l.target.px - l.source.px) * 0.2, l.source.py, Math.max(l.source.px, l.target.px) - (l.target.px - l.source.px) * 0.2, l.target.py, l.target.px, l.target.py); ctx.stroke(); });
      st.root.descendants().forEach((d, i) => { const k = easeOutBack(clamp((t - d.depth * 0.14 - 0.05) / 0.3)); if (k <= 0) return; const r = U * num(v.nodeSize, 0.8) * (d.children ? 1.2 : 0.7) * k; const c = d.depth === 0 ? PAL.accent : [PAL.primary, PAL.secondary, PAL.accent][d.depth % 3]; ctx.fillStyle = c; ctx.beginPath(); ctx.arc(d.px, d.py, Math.max(0.5, r), 0, TAU); ctx.fill(); if (v.labels !== false) { ctx.fillStyle = PAL.text; ctx.font = font(700, fs0 * (d.depth ? 0.9 : 1.05), "body"); ctx.textAlign = radial ? (d.px > W / 2 ? "left" : "right") : "start"; ctx.fillText(String(d.data.name || ""), d.px + (radial ? (d.px > W / 2 ? 1 : -1) * U * 1.3 : U * 1.3), d.py); } });
    }, { cap: "top", capSize: fs(3.4, 3.6, 3.2, 3.4), libs: ["d3"] });
  }
  treeDiagram("mind_map", "Mind map / radial tree diagram (d3) with curved links, colored nodes and labels; nested root object.", true);
  treeDiagram("org_chart", "Organization chart / left-to-right tree (d3) with curved connectors and labeled nodes; nested root object.", false);

  // ============================================================ 23. gauge_scene
  canvasKind("gauge_scene", "Large animated gauge with needle, colored arcs and a readout; value, min, max, arcs and label are parameters.", "value,min,max,label,unit,arcs,fontSize", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const mn = num(v.min, 0), mx = num(v.max, 100); const val = lerp(mn, num(v.value, 60), easeOutCubic(clamp(lp / 0.9))); const frac = clamp((val - mn) / (mx - mn || 1)); const cx = W / 2, cy = H * 0.55, r = U * 24; const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
    ctx.lineCap = "round"; ctx.lineWidth = U * 1.1; (Array.isArray(v.arcs) ? v.arcs : [{ to: 0.5, color: PAL.secondary }, { to: 0.8, color: PAL.primary }, { to: 1, color: PAL.accent }]).forEach((arc, i) => { const from = i ? num((v.arcs || [])[i - 1]?.to, 0) : 0; const to = num(arc.to, 1); ctx.strokeStyle = arc.color || [PAL.primary, PAL.secondary, PAL.accent][i % 3]; ctx.beginPath(); ctx.arc(cx, cy, r, a0 + (a1 - a0) * from, a0 + (a1 - a0) * Math.max(from, to * clamp(lp * 3))); ctx.stroke(); });
    ctx.lineWidth = U * 0.14; ctx.strokeStyle = PAL.text; for (let g = 0; g <= 10; g++) { const an = a0 + (a1 - a0) * g / 10; ctx.beginPath(); ctx.moveTo(cx + Math.cos(an) * r * 0.88, cy + Math.sin(an) * r * 0.88); ctx.lineTo(cx + Math.cos(an) * r * 0.8, cy + Math.sin(an) * r * 0.8); ctx.stroke(); }
    const an = a0 + (a1 - a0) * frac; ctx.strokeStyle = PAL.text; ctx.lineWidth = U * 0.3; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(an) * r * 0.78, cy + Math.sin(an) * r * 0.78); ctx.stroke(); ctx.fillStyle = PAL.accent; ctx.beginPath(); ctx.arc(cx, cy, U * 0.7, 0, TAU); ctx.fill();
    ctx.fillStyle = PAL.text; ctx.font = font(800, num(v.fontSize, 6), "display"); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(fmtNum(val, num(v.decimals, 0)) + (v.unit || ""), cx, cy + r * 0.42); ctx.fillStyle = PAL.muted || PAL.text; ctx.font = font(600, 1.6, "mono"); ctx.fillText(String(v.label || sc.title || "").toUpperCase(), cx, cy + r * 0.62);
  }, { cap: "bottom", capSize: fs(0, 0, 0, 0) });

  // ============================================================ 24. pyramid
  canvasKind("pyramid", "Pyramid diagram with labeled, stacked levels; levels with label/value, reveal and colors.", "levels,reveal,fontSize,labels", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const levels = Array.isArray(v.levels) ? v.levels : (sc.visual.items || ["Vision", "Strategy", "Execution", "Habits"]).map((l, i) => ({ label: l, value: 1 + i })); const n = levels.length; const bw = U * 56, bh = U * 7.2, cx = W / 2, top = H / 2 - bh * n / 2;
    levels.forEach((l, i) => { const k = easeOutCubic(clamp((lp - (n - 1 - i) * 0.12) / 0.35)); if (k <= 0) return; const yTop = top + i * bh, wTop = bw * (i / n), wBot = bw * ((i + 1) / n); ctx.fillStyle = rgba(col(l.color, i % 3), 0.45 + 0.25 * (i % 2)); ctx.beginPath(); ctx.moveTo(cx - wTop / 2 * k, yTop + (1 - k) * bh / 2); ctx.lineTo(cx + wTop / 2 * k, yTop + (1 - k) * bh / 2); ctx.lineTo(cx + wBot / 2 * k, yTop + bh - (1 - k) * bh / 2); ctx.lineTo(cx - wBot / 2 * k, yTop + bh - (1 - k) * bh / 2); ctx.closePath(); ctx.fill(); ctx.strokeStyle = rgba(PAL.background, 0.5); ctx.lineWidth = 1; ctx.stroke(); if (v.labels !== false) { ctx.fillStyle = PAL.text; ctx.font = font(700, num(v.fontSize, 1.9), "body"); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.globalAlpha = k; ctx.fillText(String(l.label || l) + (l.value != null ? `  ·  ${fmtNum(l.value)}` : ""), cx, yTop + bh / 2); ctx.globalAlpha = 1; } });
  }, { cap: "top", capSize: fs(3.4, 3.6, 3.2, 3.4) });

  // ============================================================ 25. funnel_chart
  canvasKind("funnel_chart", "Funnel chart: centered bars narrowing by value with labels, percentages and reveal.", "stages,fontSize,gap", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const stages = Array.isArray(v.stages) ? v.stages : (sc.visual.metrics || []).map((m0) => ({ label: m0.label, value: m0.value })).length ? (sc.visual.metrics || []).map((m0) => ({ label: m0.label, value: m0.value })) : [{ label: "Visitors", value: 1000 }, { label: "Leads", value: 420 }, { label: "Trials", value: 160 }, { label: "Customers", value: 48 }]; const n = stages.length; const maxV = Math.max(1, ...stages.map((s) => num(s.value, 1))); const bw = Math.min(W * 0.6, U * 80), bh = U * 6, gap = U * num(v.gap, 1); const total = n * (bh + gap); const top = H / 2 - total / 2 + (LAYOUT === "wide" ? 0 : U * 4);
    stages.forEach((s, i) => { const k = easeOutCubic(clamp((lp - i * 0.1) / 0.35)); if (k <= 0) return; const w = bw * (num(s.value, 1) / maxV) * k, h = bh * (0.4 + 0.6 * k); const y = top + i * (bh + gap); ctx.fillStyle = rgba(col(s.color, i % 3), 0.8); ctx.beginPath(); ctx.roundRect(W / 2 - w / 2, y + (bh - h) / 2, w, h, U * 0.6); ctx.fill(); ctx.fillStyle = PAL.text; ctx.font = font(700, num(v.fontSize, 1.9), "body"); ctx.textBaseline = "middle"; ctx.textAlign = "right"; ctx.fillText(String(s.label || ""), W / 2 - bw / 2 - U * 1.5, y + bh / 2); ctx.textAlign = "left"; ctx.fillStyle = PAL.muted || PAL.text; ctx.font = font(600, num(v.fontSize, 1.9) * 0.9, "mono"); ctx.globalAlpha = k; ctx.fillText(`${fmtNum(num(s.value, 0))}  (${Math.round(num(s.value, 0) / maxV * 100)}%)`, W / 2 + bw / 2 + U * 1.5, y + bh / 2); ctx.globalAlpha = 1; });
  }, { cap: "top", capSize: fs(3.4, 3.6, 3.2, 3.4) });

  // ============================================================ 26. spectrum_dance (audio-reactive)
  canvasKind("spectrum_dance", "Audio-reactive spectrum / waveform driven by the actual score (low/mid/high bands): bars, mirror, ring, wave and particle modes; works with render.audioReactive.", "bars,mode,decay,react,mirror,colorMode,smoothing", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const mode = v.mode || "bars"; const n = Math.round(num(v.bars, 48)); const sm = Math.round(num(v.smoothing, 6)); const avg = (f) => { let s = 0, c = 0; for (let k = 0; k < sm; k++) { s += AUDIO.band(sc.startFrame + Math.max(0, f - k), "low") + AUDIO.band(sc.startFrame + Math.max(0, f - k), "mid") * 0.8 + AUDIO.band(sc.startFrame + Math.max(0, f - k), "high") * 0.6; c += 2.4; } return c ? s / c : 0; };
    // per-bar magnitude: the analysed spectrum when the pipeline produced one (bar i maps onto the log-spaced bands,
    // interpolated between band centres), else the classic low/mid/high bands — both smoothed over `smoothing` frames
    const row0 = AUDIO.spectrum ? AUDIO.spectrum(sc.startFrame) : null; const hasSpec = !!row0; const B = hasSpec ? row0.length : 0;
    const env = (i) => { const f = sc.startFrame + lf; let s = 0, c = 0;
      if (hasSpec) { const x = n > 1 ? i / (n - 1) * (B - 1) : 0; const a = Math.floor(x), b = Math.min(B - 1, a + 1), fr = x - a;
        for (let k = 0; k < sm; k++) { const row = AUDIO.spectrum(f - k); if (!row) continue; s += row[a] + (row[b] - row[a]) * fr; c++; } }
      else { const band = i % 3 === 0 ? "low" : i % 3 === 1 ? "mid" : "high"; for (let k = 0; k < sm; k++) { s += AUDIO.band(f - k, band); c++; } }
      return c ? s / c : 0; };
    const level = avg(lf); const react = num(v.react, 1);
    const fallback = (i) => { const ph = i / n; return 0.35 + 0.3 * Math.sin(t * 2.6 + ph * 9) + 0.25 * Math.sin(t * 5.1 + ph * 23 + 1) + 0.15 * Math.cos(t * 0.9 + ph * 3); };
    if (!AUDIO.has) { ctx.fillStyle = rgba(PAL.text, 0.5); ctx.font = font(600, 1.8, "mono"); ctx.textAlign = "center"; ctx.fillText("enable render.audioReactive for live bands", W / 2, H / 2); }
    const t = lf / FPS; const base = Math.sin(t * 2) * 0.05 + 0.08;
    if (mode === "ring") { const cx = W / 2, cy = H / 2, r = U * 22; for (let i = 0; i < n; i++) { const an = i / n * TAU - Math.PI / 2; const h = (base + (AUDIO.has ? env(i) * 1.6 * react : 0.4 * fallback(i))) * U * 14; ctx.strokeStyle = rgba(col(v.color, i % 3), 0.8); ctx.lineWidth = U * 0.5; ctx.beginPath(); ctx.moveTo(cx + Math.cos(an) * r, cy + Math.sin(an) * r); ctx.lineTo(cx + Math.cos(an) * (r + h), cy + Math.sin(an) * (r + h)); ctx.stroke(); } }
    else if (mode === "wave") { ctx.lineWidth = U * 0.4; ctx.lineJoin = "round"; for (let c = 0; c < 3; c++) { ctx.strokeStyle = rgba(col(v.color, c), 0.75); ctx.beginPath(); for (let x = 0; x <= W; x += W / 240) { const i = Math.floor(x / W * n); const yv = (AUDIO.has ? AUDIO.band(sc.startFrame + lf - Math.floor((W - x) / W * 20), ["low", "mid", "high"][c]) : 0.4 * Math.abs(Math.sin(x * 0.01 + t * (2 + c)) * Math.cos(x * 0.004 - t * 1.3))) * Math.sin(x * 0.02 + t * 3 + c) * U * 14; yv !== undefined && (x ? ctx.lineTo(x, H / 2 + yv) : ctx.moveTo(x, H / 2 + yv)); } ctx.stroke(); } }
    else { const bw = W / n; const mirror = mode === "mirror" || v.mirror; for (let i = 0; i < n; i++) { const e = AUDIO.has ? env(i) : fallback(i) * 0.5; const h = (base + e * 1.5 * react) * H * (mirror ? 0.22 : 0.45); const x = i * bw + bw * 0.15, w = bw * 0.7; ctx.fillStyle = rgba(col(v.color, i % 3), 0.85); const bottom = H * (mirror ? 0.5 : num(v.baseline, 0.78)); ctx.beginPath(); ctx.roundRect(x, bottom - h, w, h, U * 0.3); ctx.fill(); if (mirror) { ctx.fillStyle = rgba(col(v.color, i % 3), 0.25); ctx.beginPath(); ctx.roundRect(x, bottom + U * 0.3, w, h * 0.35, U * 0.2); ctx.fill(); } } }
  }, { cap: "bottom" });

  // ============================================================ 27. text_scramble
  canvasKind("text_scramble", "Scramble / decode typography: characters cycle through random glyphs before settling into the title; speed, charset and font are parameters.", "text,charset,speed,fontSize,font,glow,glitch", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const text = String(v.text || sc.title || "DECODE"); const chars = Array.from(String(v.charset || "!<>-_\\/[]{}—=+*^?#01")); const size = U * num(v.fontSize, 9); ctx.font = font(800, num(v.fontSize, 9), v.font === "mono" ? "mono" : "display"); ctx.textAlign = "center"; ctx.textBaseline = "middle"; const total = Array.from(text).length; const settleFrames = num(v.speed, 1.4) * FPS * 0.7; let x = W / 2 - ctx.measureText(text).width / 2; ctx.textAlign = "left";
    Array.from(text).forEach((c, i) => { const k = (lf - i * 2.2) / settleFrames; const w = ctx.measureText(c).width; if (c !== " ") { if (k < 0.25) { const r = chars[Math.floor(hashFrame(Math.floor(lf / 2), i * 17 + (sc.seed || 1)) * chars.length)]; ctx.fillStyle = rgba(PAL.muted || PAL.text, 0.6); ctx.fillText(r, x, H / 2); } else if (k < 1) { const r = chars[Math.floor(hashFrame(Math.floor(lf / 4), i * 17 + (sc.seed || 1)) * chars.length)]; ctx.fillStyle = rgba(PAL.accent, 0.85); ctx.fillText(k > 0.75 ? c : r, x, H / 2); } else { ctx.fillStyle = PAL.text; ctx.fillText(c, x, H / 2); } } x += w; });
    if (v.glow) { ctx.shadowColor = PAL.primary; ctx.shadowBlur = U * 2; }
  }, { cap: "bottom", capSize: fs(0, 0, 0, 0) });

  // ============================================================ 28. news_ticker
  canvasKind("news_ticker", "Scrolling news ticker (horizontal or vertical) of items with a headline chip and continuous motion.", "items,speed,headline,direction,fontSize", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const items = Array.isArray(v.items) ? v.items : sc.visual.items || [sc.title, sc.body]; const t = lf / FPS; const size = U * num(v.fontSize, 2.6); const sp = num(v.speed, 1) * U * 9; const dir = v.direction || "left"; ctx.font = font(600, num(v.fontSize, 2.6), "body"); ctx.textBaseline = "middle"; const gap = U * 6; const y = dir === "up" ? 0 : H - U * 6;
    if (!st.widths) st.widths = items.map((s) => ctx.measureText(String(s)).width + gap); const total = st.widths.reduce((a, b) => a + b, 0); const off = (t * sp) % total; ctx.fillStyle = rgba(PAL.background, 0.7); ctx.fillRect(0, dir === "up" ? 0 : H - U * 9, W, U * 9);
    if (dir === "up") { const rows = items.length; items.forEach((s, i) => { const yy = ((i * U * 6 + off) % (rows * U * 6)) - U * 6; ctx.fillStyle = PAL.text; ctx.textAlign = "left"; ctx.globalAlpha = clamp(lp * 3); ctx.fillText(String(s), U * 4, H - yy - U * 4); }); ctx.globalAlpha = 1; return; }
    let x = -off;
    if (v.headline !== false) { const label = String(v.headline || "LIVE"); ctx.font = font(800, num(v.fontSize, 2.6) * 0.9, "mono"); ctx.fillStyle = PAL.accent; ctx.beginPath(); ctx.roundRect(U * 3, H - U * 8.4, ctx.measureText(label).width + U * 2.4, U * 3.6, U * 0.4); ctx.fill(); ctx.fillStyle = PAL.background; ctx.textAlign = "center"; ctx.fillText(label, U * 3 + (ctx.measureText(label).width + U * 2.4) / 2, H - U * 6.6); }
    ctx.font = font(600, num(v.fontSize, 2.6), "body"); ctx.textAlign = "left"; ctx.fillStyle = PAL.text; const xStart = v.headline !== false ? U * 3 + ctx.measureText(String(v.headline || "LIVE")).width * 0.9 + U * 2.4 + U * 4 : 0;
    x = xStart - (off % Math.max(1, total)); ctx.save(); ctx.beginPath(); ctx.rect(xStart, y - size, W - xStart, size * 2.2); ctx.clip();
    for (let k = 0; k < items.length * 3; k++) { const i = k % items.length; if (x > xStart - st.widths[i] && x < W + st.widths[i]) ctx.fillText(String(items[i]), x, y); x += st.widths[i]; if (x > W + st.widths[i]) break; } ctx.restore();
  }, { cap: "top", capSize: fs(3.4, 3.6, 3.2, 3.4) });

  // ============================================================ 29. radar_sweep
  canvasKind("radar_sweep", "Radar scope: concentric rings, rotating sweep, seeded blips that light up as the beam passes.", "sweep,speed,rings,blips,range,color", (ctx, sc, lf, lp, st) => {
    const v = sc.visual; const t = lf / FPS; const cx = W / 2, cy = H / 2, r = U * 30 * num(v.range, 1); const rings = Math.round(num(v.rings, 5)); const an = t * num(v.speed, 0.8) * TAU;
    if (!st.blips) { const rng = mulberry32((sc.seed || 4) + 33); st.blips = Array.from({ length: Math.round(num(v.blips, 9)) }, () => ({ a: rng() * TAU, d: 0.2 + rng() * 0.75, s: 0.5 + rng(), ph: rng() })); }
    ctx.strokeStyle = rgba(PAL.text, 0.18); ctx.lineWidth = Math.max(0.8, U * 0.1); for (let i = 1; i <= rings; i++) { ctx.beginPath(); ctx.arc(cx, cy, r * i / rings, 0, TAU); ctx.stroke(); } ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy); ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r); ctx.stroke();
    const grad = ctx.createConicGradient ? ctx.createConicGradient(an, cx, cy) : null; if (grad) { grad.addColorStop(0, rgba(v.color || PAL.accent, 0.5)); grad.addColorStop(0.12, "rgba(0,0,0,0)"); grad.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill(); }
    ctx.strokeStyle = v.color || PAL.accent; ctx.lineWidth = U * 0.2; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(an) * r, cy + Math.sin(an) * r); ctx.stroke();
    st.blips.forEach((b, i) => { const bx = cx + Math.cos(b.a) * r * b.d, by = cy + Math.sin(b.a) * r * b.d; const diff = ((an - b.a) % TAU + TAU) % TAU; const a = Math.max(0, 1 - diff / TAU * 2.2) * clamp(lp * 3); if (a <= 0.02) return; ctx.fillStyle = rgba(PAL.accent, a); ctx.beginPath(); ctx.arc(bx, by, U * 0.45 * b.s, 0, TAU); ctx.fill(); ctx.strokeStyle = rgba(PAL.accent, a * 0.6); ctx.beginPath(); ctx.arc(bx, by, U * (0.9 + (1 - a) * 1.6), 0, TAU); ctx.stroke(); });
  }, { cap: "bottom" });

  // ============================================================ 30. terrain_wire
  canvasKind("terrain_wire", "Perspective wireframe terrain flowing toward the camera (noise heights, optional glow); speed, amplitude and density are parameters.", "rows,cols,amp,speed,glow,lineWidth,colorMode", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const N = lib("noise"); const rows = Math.round(num(v.rows, 26)), cols = Math.round(num(v.cols, 46)); const amp = U * num(v.amp, 4.5);
    if (!st.noise) st.noise = N ? N.createNoise3D(mulberry32((sc.seed || 6) + 3)) : null; const hgt = (i, j) => { const z = j + t * num(v.speed, 1.2); return st.noise ? st.noise(i * 0.09, z * 0.07, 0) * amp + Math.sin(i * 0.3 + z * 0.2) * amp * 0.3 : Math.sin(i * 0.3 + z * 0.2) * amp; };
    const horizon = H * 0.42; const proj = (i, j, h) => { const depth = j + 1; const persp = 1 / (depth * 0.18 + 0.6); const x = W / 2 + (i - cols / 2) * U * 1.6 * persp * 7; const y = horizon + (H - horizon) * (1 - persp) - h * persp * 6; return [x, y]; };
    ctx.lineWidth = Math.max(0.6, U * num(v.lineWidth, 0.1)); if (v.glow) { ctx.shadowBlur = U * 0.8; ctx.shadowColor = PAL.primary; }
    for (let j = rows; j >= 0; j--) { ctx.strokeStyle = rgba(col(v.color, Math.floor(j / 6) % 3), 0.25 + 0.55 * (j / rows)); ctx.lineWidth = Math.max(0.8, U * num(v.lineWidth, 0.14)); ctx.beginPath(); for (let i = 0; i <= cols; i++) { const p = proj(i, j, hgt(i, j)); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); } ctx.stroke(); }
    for (let i = 0; i <= cols; i += 2) { ctx.strokeStyle = rgba(PAL.text, 0.08); ctx.beginPath(); for (let j = 0; j <= rows; j++) { const p = proj(i, j, hgt(i, j)); j ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); } ctx.stroke(); }
    ctx.shadowBlur = 0;
  }, { cap: "bottom", libs: ["noise"] });

  // ============================================================ 31. orbit_diagram
  canvasKind("orbit_diagram", "Solar-system / orbital diagram: sun, elliptical orbits, planets with moons and labels, optional asteroid belt and glow.", "orbits,planets,speed,tilt,belt,labels,glow", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const n = Math.round(num(v.orbits, 6)); const cx = W / 2, cy = H * 0.5, R = U * 40 * num(v.range ?? 1, 1); const tilt = num(v.tilt, 0.32);
    if (!st.planets) { const rng = mulberry32((sc.seed || 7) + 19); st.planets = Array.from({ length: n }, (_, i) => ({ a: rng() * TAU, sp: (0.9 - i * 0.11) * num(v.speed, 0.5), r: 0.5 + rng() * 1.4, c: i % 3, moons: i > 1 && rng() < 0.5 ? 1 : 0, mp: rng() * TAU, msp: 2 + rng() * 2 })); }
    if (v.glow !== false) { const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.5); g.addColorStop(0, rgba(PAL.accent, 0.35)); g.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); }
    for (let i = 0; i < n; i++) { const rr = R * (i + 1) / n; ctx.strokeStyle = rgba(PAL.text, 0.28); ctx.lineWidth = Math.max(0.8, U * 0.12); ctx.beginPath(); ctx.ellipse(cx, cy, rr, rr * tilt, 0, 0, TAU); ctx.stroke(); }
    if (v.belt !== false) { const rng = mulberry32((sc.seed || 7) + 23); for (let k = 0; k < 160; k++) { const an = rng() * TAU + t * 0.2, rr = R * (0.5 + rng() * 0.12); ctx.fillStyle = rgba(PAL.text, 0.35); ctx.fillRect(cx + Math.cos(an) * rr, cy + Math.sin(an) * rr * tilt, U * 0.12, U * 0.12); } }
    ctx.fillStyle = PAL.accent; ctx.beginPath(); ctx.arc(cx, cy, U * 2.4, 0, TAU); ctx.fill();
    st.planets.forEach((p, i) => { const an = p.a + t * p.sp * TAU / 8; const rr = R * (i + 1) / n; const x = cx + Math.cos(an) * rr, y = cy + Math.sin(an) * rr * tilt; const k = easeOutBack(clamp((lp - i * 0.08) / 0.3)); if (k <= 0) return; ctx.fillStyle = col(v.color, p.c); ctx.beginPath(); ctx.arc(x, y, U * num(v.planetSize, 1.1) * p.r * k, 0, TAU); ctx.fill(); if (p.moons) { const mx = x + Math.cos(t * p.msp + p.mp) * U * 1.6, my = y + Math.sin(t * p.msp + p.mp) * U * 0.5; ctx.fillStyle = PAL.text; ctx.beginPath(); ctx.arc(mx, my, U * 0.18, 0, TAU); ctx.fill(); } if (v.labels !== false && v.planets && v.planets[i]) { ctx.fillStyle = PAL.text; ctx.font = font(600, 1.5, "mono"); ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillText(String(v.planets[i].name || v.planets[i]), x + U * 1.2, y - U * 0.6); } });
  }, { cap: "bottom" });

  // ============================================================ 32. dna_helix
  canvasKind("dna_helix", "Rotating DNA double helix with colored base pairs, glow and depth shading.", "turns,speed,pairs,radius,glow,labels", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS; const pairs = Math.round(num(v.pairs, 26)); const rad = U * num(v.radius, 9); const turns = num(v.turns, 2.2) * TAU; const rot = t * num(v.speed, 0.6); const bases = [PAL.primary, PAL.secondary, PAL.accent, PAL.text];
    if (!st.seq) { const rng = mulberry32((sc.seed || 11) + 2); st.seq = Array.from({ length: pairs }, () => [Math.floor(rng() * 4), Math.floor(rng() * 4)]); }
    const top = U * 10, span = H - U * 20;
    if (v.glow !== false) { ctx.shadowBlur = U * 0.8; }
    st.seq.forEach((b, i) => { const y = top + span * i / pairs; const an = rot + i / pairs * turns; const x1 = W / 2 + Math.cos(an) * rad, x2 = W / 2 + Math.cos(an + Math.PI) * rad; const d1 = Math.sin(an), d2 = Math.sin(an + Math.PI); const k = easeOutCubic(clamp(lp * 2 - i * 0.012)); if (k <= 0) return; ctx.strokeStyle = rgba(PAL.text, 0.25 * k); ctx.lineWidth = U * 0.14; ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke(); ctx.shadowColor = bases[b[0]]; ctx.fillStyle = rgba(bases[b[0]], (0.55 + 0.45 * (d1 + 1) / 2) * k); ctx.beginPath(); ctx.arc(x1, y, U * 0.42 * (0.8 + 0.2 * (d1 + 1) / 2), 0, TAU); ctx.fill(); ctx.shadowColor = bases[b[1]]; ctx.fillStyle = rgba(bases[b[1]], (0.55 + 0.45 * (d2 + 1) / 2) * k); ctx.beginPath(); ctx.arc(x2, y, U * 0.42 * (0.8 + 0.2 * (d2 + 1) / 2), 0, TAU); ctx.fill(); });
    ctx.shadowBlur = 0;
  }, { cap: "bottom" });
})();
