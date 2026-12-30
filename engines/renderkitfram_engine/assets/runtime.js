/* renderkitfram deterministic scene runtime.
 * Every visual property is a pure function of the integer frame index: the Playwright
 * controller calls window.__RKF_SEEK__(frame) and captures. No timers, no Date, no random at
 * render time — the same manifest + frame always yields the same pixels. */
(() => {
  "use strict";
  const M = window.__RKF_MANIFEST__;
  const P = window.__RKF_PROFILE__;
  const W = P.width, H = P.height, U = Math.min(W, H) / 100, FPS = M.fps, TOTAL = M.totalFrames;
  const PAL = M.palette || {};
  const STYLE = Object.assign({ visualSystem: "aurora", motionIntensity: 0.7, grain: true, vignette: true, letterbox: false }, M.style || {});
  const TYPO = Object.assign({ scale: 1, letterSpacingEm: -0.02 }, M.typography || {});
  const LAYOUT = P.layoutMode || "wide";
  const LIGHT = ["paper", "minimal"].includes(STYLE.visualSystem);
  window.__RKF_ERRORS__ = window.__RKF_ERRORS__ || [];

  // ------------------------------------------------------------------ dom
  const $ = (id) => document.getElementById(id);
  const bg = $("bg"), ctx = bg.getContext("2d"), geo = $("geo"), content = $("content"), curtain = $("curtain");
  const captions = $("captions"), hud = $("hud"), brand = $("brand"), vignette = $("vignette"), letterbox = $("letterbox"), grain = $("grain");
  const BG_SCALE = 0.5; // soft backgrounds render at half resolution (visually identical, 4x faster)
  bg.width = Math.round(W * BG_SCALE); bg.height = Math.round(H * BG_SCALE);

  // ------------------------------------------------------------------ math
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOutCubic = (x) => 1 - Math.pow(1 - clamp(x), 3);
  const easeInOutQuad = (x) => { x = clamp(x); return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; };
  const easeOutExpo = (x) => { x = clamp(x); return x === 1 ? 1 : 1 - Math.pow(2, -10 * x); };
  const easeOutBack = (x, s = 1.4) => { x = clamp(x); const c3 = s + 1; return 1 + c3 * Math.pow(x - 1, 3) + s * Math.pow(x - 1, 2); };
  const easeInOutCubic = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  function mulberry32(a) { return function () { let t = a += 0x6D2B79F5; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function hashFrame(frame, salt) { let h = (frame * 374761393 + (salt || 0) * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
  function hexToRgb(hex) { const c = String(hex || "#000").replace("#", ""); const n = parseInt(c.length === 3 ? c.split("").map((x) => x + x).join("") : c, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function rgba(hex, a) { const [r, g, b] = hexToRgb(hex); return `rgba(${r},${g},${b},${a})`; }
  function mix(hexA, hexB, t) { const a = hexToRgb(hexA), b = hexToRgb(hexB); return `rgb(${Math.round(lerp(a[0], b[0], t))},${Math.round(lerp(a[1], b[1], t))},${Math.round(lerp(a[2], b[2], t))})`; }
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  const fmtNum = (v, dec = 0) => Number(v).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const dec = (s) => (s == null ? 0 : String(s).split("0.").slice(1).join("").length);
  const u = (n) => `calc(var(--u) * ${n})`;
  function fs(wide, vertical, square, tall) { return (LAYOUT === "wide" ? wide : LAYOUT === "vertical" ? vertical : LAYOUT === "square" ? square : tall) * (TYPO.scale || 1); }
  function colorFor(i) { const base = [PAL.primary, PAL.secondary, PAL.accent]; return i < base.length ? base[i] : mix(base[i % 3], PAL.text || "#ffffff", 0.25 + 0.12 * Math.floor(i / 3)); }
  const scrim = () => (LIGHT ? "rgba(255,255,255," : "rgba(0,0,0,");
  function pad(frame, salt, period) { return Math.floor(frame / (period || 3)) % 2 === 0 && hashFrame(frame, salt) < 0.25; }

  // ---- text splitting
  const splitWords = (text) => String(text || "").trim().split(/\s+/).filter(Boolean);
  const splitChars = (text) => Array.from(String(text || ""));
  function splitSentences(text) { return String(text || "").replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 0); }
  function highlightTitle(title, keywords) { // wraps emphasis words in spans
    const kw = (keywords || []).map((k) => String(k).toLowerCase()).filter(Boolean);
    return splitWords(title).map((w) => { const clean = w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""); return kw.some((k) => clean && (clean.includes(k) || k.includes(clean))) ? `<span class="em">${esc(w)}</span>` : esc(w); });
  }

  /** word-by-word kinetic reveal: returns inline-block spans with deterministic transforms. */
  function kineticWords(htmlWords, t, opts = {}) {
    const { stagger = 0.09, dur = 0.32, rise = 1.6, blur = 1, amp = 1 } = opts;
    const n = htmlWords.length;
    return htmlWords.map((w, i) => {
      const p = easeOutCubic((t - i * stagger) / dur);
      const o = clamp(p * 1.25);
      const y = (1 - p) * U * rise * amp, bl = (1 - p) * U * 0.45 * blur, sc = 0.9 + 0.1 * p;
      return `<span class="w" style="opacity:${o.toFixed(3)};transform:translate3d(0,${y.toFixed(2)}px,0) scale(${sc.toFixed(3)});filter:blur(${bl.toFixed(2)}px)">${w}</span>`;
    }).join(" ");
  }
  function fadeUp(p, dist = 1.4) { const e = easeOutCubic(p); return `opacity:${clamp(e * 1.3).toFixed(3)};transform:translate3d(0,${((1 - e) * U * dist).toFixed(2)}px,0)`; }
  function digitsFor(v) { const a = Math.abs(v); return a >= 1000 ? 0 : a >= 100 ? 1 : a >= 10 ? 1 : dec(v) ? 1 : 0; }

  // ---- precomputed fields
  function makeParticles(seed, n) { const r = mulberry32(seed || 7); return Array.from({ length: n }, (_, i) => ({ x: r(), y: r(), z: 0.3 + r() * 1.1, s: 1 + r() * 3.2, v: 0.01 + r() * 0.05, ph: r() * Math.PI * 2, c: i % 3 })); }
  const particleCache = new Map();
  function particlesFor(scene, n) { const key = `${scene.seed}:${n}`; if (!particleCache.has(key)) particleCache.set(key, makeParticles(scene.seed, n)); return particleCache.get(key); }
  let grainTile = null;
  function grainTileUrl() { if (grainTile) return grainTile; const c = document.createElement("canvas"); c.width = c.height = 160; const g = c.getContext("2d"); const img = g.createImageData(160, 160); const r = mulberry32(99); for (let i = 0; i < img.data.length; i += 4) { const v = 90 + Math.floor(r() * 120); img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255; } g.putImageData(img, 0, 0); grainTile = c.toDataURL(); return grainTile; }

  // ================================================================ BACKGROUNDS
  function bgFill(color) { ctx.fillStyle = color || PAL.background; ctx.fillRect(0, 0, bg.width, bg.height); }
  function glow(x, y, r, color, a) { const g = ctx.createRadialGradient(x * BG_SCALE, y * BG_SCALE, 0, x * BG_SCALE, y * BG_SCALE, r * BG_SCALE); g.addColorStop(0, rgba(color, a)); g.addColorStop(1, rgba(color, 0)); ctx.fillStyle = g; ctx.fillRect(0, 0, bg.width, bg.height); }
  function wU() { return U * BG_SCALE; }
  function wW() { return W * BG_SCALE; } function wH() { return H * BG_SCALE; }

  function drawAurora(f, sc, lp, motion) {
    const t = f / FPS;
    bgFill(PAL.background);
    glow(W * (0.26 + 0.14 * Math.sin(t * 0.37 * motion + sc.index)), H * (0.30 + 0.14 * Math.cos(t * 0.31 * motion + sc.index * 0.8)), Math.max(W, H) * 0.62, PAL.primary, 0.22 + 0.1 * sc.energy);
    glow(W * (0.74 + 0.12 * Math.cos(t * 0.33 * motion + 1.7 + sc.index)), H * (0.70 + 0.13 * Math.sin(t * 0.41 * motion + sc.index)), Math.max(W, H) * 0.55, PAL.secondary, 0.16);
    glow(W * 0.5, H * 0.5, Math.max(W, H) * 0.9, PAL.accent, 0.06);
    // perspective grid
    const horizon = wH() * 0.42, vp = wW() * 0.5, spacing = wU() * 7, shift = (t * wU() * 3 * motion) % spacing;
    ctx.strokeStyle = rgba(PAL.text, 0.05); ctx.lineWidth = 1;
    for (let i = -12; i <= 12; i++) { ctx.beginPath(); ctx.moveTo(vp, horizon); ctx.lineTo(vp + i * wW() * 0.22, wH()); ctx.stroke(); }
    for (let y = horizon + spacing * 0.6 - shift; y < wH(); y += spacing * (0.85 + (y - horizon) / wH())) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(wW(), y); ctx.stroke(); }
    // ribbons
    for (let k = 0; k < 2; k++) { ctx.beginPath(); const baseY = wH() * (0.80 + k * 0.05), amp = wU() * 3.4 * (0.7 + 0.5 * sc.energy); for (let x = 0; x <= wW(); x += wW() / 90) { const nx = x / wW(); const y = baseY + Math.sin(nx * Math.PI * (3 + k) + t * (1.6 * motion + k * 0.5) + sc.index) * amp + Math.cos(nx * Math.PI * 6 - t * 1.2 * motion + k) * amp * 0.35; if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); } ctx.strokeStyle = rgba(k ? PAL.accent : PAL.primary, 0.14); ctx.lineWidth = 2; ctx.stroke(); }
    drawParticles(f, sc, t, 64, 0.5);
  }
  function drawParticles(f, sc, t, n, alpha) {
    const pts = particlesFor(sc, n); const arr = [];
    for (const p of pts) { const px = ((p.x + t * p.v * 0.3 + Math.sin(t * 0.5 + p.ph) * 0.02) % 1 + 1) % 1, py = ((p.y - t * p.v * 0.2 + Math.cos(t * 0.4 + p.ph) * 0.02) % 1 + 1) % 1; const x = px * wW(), y = py * wH(); arr.push([x, y]); const pulse = 0.7 + 0.3 * Math.sin(t * 2.2 * (0.5 + sc.energy) + p.ph); ctx.beginPath(); ctx.arc(x, y, p.s * p.z * wU() * 0.22 * pulse, 0, Math.PI * 2); ctx.fillStyle = rgba([PAL.primary, PAL.secondary, PAL.accent][p.c], (0.3 + 0.35 * pulse) * alpha); ctx.fill(); }
    ctx.lineWidth = 1; const maxD = wU() * 16; for (let i = 0; i < Math.min(arr.length, 44); i++) for (let j = i + 1; j < Math.min(arr.length, 44); j++) { const d = Math.hypot(arr[i][0] - arr[j][0], arr[i][1] - arr[j][1]); if (d < maxD) { ctx.strokeStyle = rgba(PAL.primary, (1 - d / maxD) * 0.13 * alpha); ctx.beginPath(); ctx.moveTo(arr[i][0], arr[i][1]); ctx.lineTo(arr[j][0], arr[j][1]); ctx.stroke(); } }
  }
  function drawPaper(f, sc, lp, motion) {
    const t = f / FPS; bgFill(PAL.background);
    glow(W * (0.15 + 0.05 * Math.sin(t * 0.1)), H * 0.1, Math.max(W, H) * 0.8, PAL.secondary, 0.10);
    glow(W * (0.85 + 0.05 * Math.cos(t * 0.12)), H * 0.9, Math.max(W, H) * 0.7, PAL.primary, 0.10);
    ctx.strokeStyle = rgba(PAL.primary, 0.07); ctx.lineWidth = 1;
    const spacing = wU() * 4.5, off = (t * wU() * 0.15 * motion) % spacing;
    for (let y = (off); y < wH(); y += spacing) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(wW(), y); ctx.stroke(); }
    ctx.strokeStyle = rgba(PAL.secondary, 0.25); ctx.lineWidth = Math.max(1.2, wU() * 0.18); const mx = wW() * (LAYOUT === "wide" ? 0.055 : 0.045);
    ctx.beginPath(); ctx.moveTo(mx, 0); ctx.lineTo(mx, wH()); ctx.stroke();
    // slow arc rings
    ctx.strokeStyle = rgba(PAL.accent, 0.12); for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(wW() * 0.9, wH() * 0.1, wU() * (18 + k * 9) * (1 + 0.03 * Math.sin(t * 0.3 + k)), -0.4 + k * 0.3 + t * 0.05 * motion, 1.2 + k * 0.3 + t * 0.05 * motion); ctx.lineWidth = Math.max(1, wU() * 0.12); ctx.stroke(); }
  }
  function drawBlueprint(f, sc, lp, motion) {
    const t = f / FPS; bgFill(PAL.background);
    glow(W * 0.5, H * 0.45, Math.max(W, H) * 0.7, PAL.primary, 0.10 + 0.05 * sc.energy);
    const fine = wU() * 2.5, major = fine * 5;
    ctx.lineWidth = 1; ctx.strokeStyle = rgba(PAL.primary, 0.09);
    for (let x = 0; x < wW(); x += fine) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, wH()); ctx.stroke(); }
    for (let y = 0; y < wH(); y += fine) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(wW(), y); ctx.stroke(); }
    ctx.strokeStyle = rgba(PAL.primary, 0.20);
    for (let x = 0; x < wW(); x += major) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, wH()); ctx.stroke(); }
    for (let y = 0; y < wH(); y += major) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(wW(), y); ctx.stroke(); }
    // crosses at major intersections, "drawn" progressively with frame hash
    ctx.strokeStyle = rgba(PAL.accent, 0.35); ctx.lineWidth = 1;
    for (let x = major; x < wW(); x += major) for (let y = major; y < wH(); y += major) { if (hashFrame(f, x + y) < 0.6) { ctx.beginPath(); ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y); ctx.moveTo(x, y - 3); ctx.lineTo(x, y + 3); ctx.stroke(); } }
    drawParticles(f, sc, t, 36, 0.35);
  }
  function drawCinema(f, sc, lp, motion) {
    const t = f / FPS; bgFill(PAL.background);
    // light rays
    const cx = W * 0.5, cy = H * (LAYOUT === "wide" ? -0.1 : 0.3);
    ctx.save(); ctx.translate(cx * BG_SCALE, cy * BG_SCALE);
    for (let k = 0; k < 5; k++) { const ang = (-0.6 + k * 0.3) + 0.08 * Math.sin(t * 0.25 * motion + k); ctx.rotate(ang); const g = ctx.createLinearGradient(0, 0, 0, wH() * 1.2); g.addColorStop(0, rgba(k % 2 ? PAL.secondary : PAL.primary, 0.14 + 0.06 * sc.energy)); g.addColorStop(1, rgba(PAL.primary, 0)); ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-wW() * 0.12, wH() * 1.2); ctx.lineTo(wW() * 0.12, wH() * 1.2); ctx.closePath(); ctx.fill(); ctx.rotate(-ang); }
    ctx.restore();
    glow(W * (0.2 + 0.1 * Math.sin(t * 0.2)), H * 0.8, Math.max(W, H) * 0.5, PAL.accent, 0.08);
    drawParticles(f, sc, t, 40, 0.25);
  }
  function drawNeon(f, sc, lp, motion) {
    const t = f / FPS; bgFill(PAL.background);
    glow(W * 0.5, H * 0.55, Math.max(W, H) * 0.6, PAL.primary, 0.10 + 0.08 * sc.energy);
    const horizon = wH() * 0.5, vp = wW() * 0.5, spacing = wU() * 6, shift = (t * wU() * 5 * motion) % spacing;
    ctx.strokeStyle = rgba(PAL.secondary, 0.22); ctx.lineWidth = 1;
    for (let i = -14; i <= 14; i++) { ctx.beginPath(); ctx.moveTo(vp, horizon); ctx.lineTo(vp + i * wW() * 0.24, wH()); ctx.stroke(); }
    for (let k = 0, y = horizon + spacing * 0.5 - shift; y < wH(); k++, y += spacing * (0.8 + k * 0.12)) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(wW(), y); ctx.stroke(); }
    // scan lines
    ctx.fillStyle = rgba(PAL.accent, 0.05); const sy = ((t * wU() * 40 * motion) % (wU() * 8)); for (let y = sy; y < wH(); y += wU() * 8) ctx.fillRect(0, y, wW(), wU() * 0.5);
  }
  function drawMinimal(f, sc, lp, motion) {
    const t = f / FPS; bgFill(PAL.background);
    const shapes = particlesFor(sc, 4);
    shapes.forEach((p, i) => { const x = wW() * (0.1 + 0.8 * p.x) + Math.sin(t * 0.2 * motion + p.ph) * wU() * 6, y = wH() * (0.1 + 0.8 * p.y) + Math.cos(t * 0.17 * motion + p.ph) * wU() * 5, r = wU() * (14 + p.z * 22); ctx.fillStyle = rgba([PAL.primary, PAL.secondary, PAL.accent, PAL.text][i % 4], 0.10 + 0.05 * p.z); ctx.beginPath(); if (i % 2) ctx.arc(x, y, r, 0, Math.PI * 2); else { ctx.roundRect(x - r, y - r * 0.6, r * 2, r * 1.2, r * 0.3); } ctx.fill(); });
  }
  function drawOrganic(f, sc, lp, motion) {
    const t = f / FPS; bgFill(PAL.background);
    const pts = particlesFor(sc, 5);
    pts.forEach((p, i) => glow(W * (0.5 + 0.42 * Math.sin(t * 0.13 * motion + p.ph + i)), H * (0.5 + 0.42 * Math.cos(t * 0.11 * motion + p.ph * 1.3 + i)), Math.max(W, H) * (0.38 + 0.1 * p.z), [PAL.primary, PAL.secondary, PAL.accent, PAL.primary, PAL.secondary][i], 0.22));
  }
  function drawMono(f, sc, lp, motion) {
    const t = f / FPS; bgFill(PAL.background);
    const step = wU() * 3.2, base = wU() * 1.2; ctx.fillStyle = rgba(PAL.text, 0.16);
    for (let y = step; y < wH(); y += step) for (let x = step; x < wW(); x += step) { const d = Math.hypot(x - wW() * 0.5, y - wH() * 0.5) / (wW() * 0.7); const r = base * (0.15 + 0.85 * clamp(1 - d + 0.25 * Math.sin(t * 0.6 * motion + x * 0.01 + y * 0.013 + sc.index))); ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
  }
  function drawGradientMesh(f, sc, lp, motion) {
    const t = f / FPS; bgFill(mix(PAL.background, PAL.surface || PAL.background, 0.4));
    const pts = particlesFor(sc, 6), cols = [PAL.primary, PAL.secondary, PAL.accent, PAL.primary, PAL.secondary, PAL.accent];
    ctx.globalCompositeOperation = "lighter";
    pts.forEach((p, i) => glow(W * (0.5 + 0.45 * Math.sin(t * 0.17 * motion + p.ph + i * 1.1)), H * (0.5 + 0.45 * Math.cos(t * 0.14 * motion + p.ph * 1.7 + i * 0.7)), Math.max(W, H) * (0.3 + 0.12 * p.z), cols[i], 0.20 + 0.08 * sc.energy));
    ctx.globalCompositeOperation = "source-over";
  }
  const BG = { aurora: drawAurora, paper: drawPaper, blueprint: drawBlueprint, cinema: drawCinema, neon: drawNeon, minimal: drawMinimal, organic: drawOrganic, mono: drawMono, gradient_mesh: drawGradientMesh };

  // ---- geometry layer (SVG) per scene kind
  function geoLayer(sc, f, lf, lp) {
    const t = f / FPS; let svg = "";
    const cx = LAYOUT === "wide" ? W * 0.80 : W * 0.5, cy = LAYOUT === "wide" ? H * 0.48 : H * 0.17, R = U * 17;
    if (sc.kind === "geometric_morph") {
      const n = parseInt(sc.visual.shape, 10) || 6; const rot = t * 0.3 * (0.6 + sc.energy) + sc.index;
      const pts = (k, rr) => Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2 + rot + k; return `${(Math.cos(a) * rr * (0.78 + 0.22 * Math.sin(t * 2 + i))).toFixed(1)},${(Math.sin(a) * rr * (0.78 + 0.22 * Math.cos(t * 1.7 + i))).toFixed(1)}`; }).join(" ");
      svg = `<g transform="translate(${cx},${cy})"><circle r="${R * 1.25}" fill="none" stroke="${rgba(PAL.accent, 0.18)}" stroke-width="1.5" stroke-dasharray="4 12" transform="rotate(${-t * 14 % 360})"/><circle r="${R * 0.95}" fill="none" stroke="${rgba(PAL.primary, 0.25)}" stroke-width="2" stroke-dasharray="14 10" transform="rotate(${t * 20 % 360})"/><polygon points="${pts(0, R * 0.72)}" fill="${rgba(PAL.primary, 0.07)}" stroke="${rgba(PAL.secondary, 0.35)}" stroke-width="2"/></g>`;
    } else if (sc.kind === "particle_cosmos") {
      svg = `<g transform="translate(${cx},${cy})">${[0.9, 1.35, 1.9].map((k, i) => `<ellipse rx="${R * k}" ry="${R * k * 0.42}" fill="none" stroke="${rgba([PAL.primary, PAL.accent, PAL.secondary][i], 0.28)}" stroke-width="1.4" transform="rotate(${t * (8 + i * 6) % 180 + i * 60})"/>`).join("")}</g>`;
    } else if (sc.kind === "parallax_scene") {
      const layers = [[0.55, 0.10, "primary"], [0.35, 0.16, "secondary"], [0.2, 0.22, "accent"]];
      svg = layers.map(([depth, alpha, key], i) => { const dx = Math.sin(t * 0.35 * depth * 2 + i) * W * 0.08 * depth * 3, dy = Math.cos(t * 0.28 * depth * 2 + i) * H * 0.05 * depth * 3; const r = U * (26 + i * 9); return `<g transform="translate(${W * 0.5 + dx},${H * (LAYOUT === "wide" ? 0.5 : 0.22) + dy})" opacity="${alpha}"><rect x="${-r}" y="${-r * 0.7}" width="${r * 2}" height="${r * 1.4}" rx="${r * 0.2}" fill="${PAL[key]}" transform="rotate(${i * 9 - 8})"/></g>`; }).join("");
    } else if (STYLE.visualSystem === "blueprint") {
      svg = `<g transform="translate(${cx},${cy})" opacity="0.5"><circle r="${R * 1.3}" fill="none" stroke="${PAL.primary}" stroke-width="1" stroke-dasharray="${(Math.PI * R * 2.6 * clamp(lp * 1.3)).toFixed(1)} 9999" transform="rotate(-90)"/><line x1="${-R * 1.6}" y1="0" x2="${R * 1.6}" y2="0" stroke="${rgba(PAL.accent, 0.5)}" stroke-width="1"/><line x1="0" y1="${-R * 1.6}" x2="0" y2="${R * 1.6}" stroke="${rgba(PAL.accent, 0.5)}" stroke-width="1"/><circle r="${R * 0.5}" fill="none" stroke="${rgba(PAL.secondary, 0.6)}" stroke-width="1.5" stroke-dasharray="6 4" transform="rotate(${t * 30 % 360})"/></g>`;
    } else if (STYLE.visualSystem === "neon") {
      const n = 6, rot = t * 0.5 * (0.6 + sc.energy) + sc.index; const poly = Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2 + rot; return `${(cx + Math.cos(a) * R * 1.1).toFixed(1)},${(cy + Math.sin(a) * R * 1.1).toFixed(1)}`; }).join(" ");
      svg = `<polygon points="${poly}" fill="none" stroke="${PAL.secondary}" stroke-width="2.5" opacity="0.55"/><polygon points="${poly}" fill="none" stroke="${PAL.accent}" stroke-width="6" opacity="0.18"/>`;
    }
    geo.innerHTML = svg ? `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">${svg}</svg>` : "";
  }

  // ================================================================ COMPONENTS
  const COMMON_T = 0.34; // fraction of scene used for staggered entrances

  function eyebrow(sc, p) { return sc.subtitle ? `<div class="eyebrow" style="${fadeUp(p, 1)}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""; }
  function headline(sc, words, p, cls = "", style = "") { return `<div class="h ${cls}" style="${style}">${kineticWords(words, p * (1 + words.length * 0.09) * 1.15 + 0.09, { rise: 1.8 })}</div>`; }
  function bodyText(sc, p, extra = "") { return sc.body ? `<p class="body" style="${fadeUp(p, 1.2)};${extra}">${esc(sc.body)}</p>` : ""; }
  function alignOf(sc) { const a = (sc.layout && sc.layout.align) || null; return a; }
  function densityCls() { return ""; }

  const COMPONENTS = {
    kinetic_title(sc, lf, lp, en) {
      const words = highlightTitle(sc.title, sc.visual.keywords);
      const p = clamp(lp / COMMON_T); const barW = easeOutExpo(clamp((lp - 0.08) / 0.25));
      const size = fs(8.4, 8.6, 7.4, 7.8);
      return `${eyebrow(sc, clamp(p * 1.3))}<div class="stack"><div class="h" style="font-size:${u(size)};max-width:${LAYOUT === "wide" ? 16 : 13}ch">${kineticWords(words, p * 1.2, { rise: 1.9, stagger: 0.08 })}</div><div class="rule-accent" style="${fadeUp(barW)};transform:scaleX(${(0.2 + 0.8 * easeOutExpo(clamp((lp - 0.05) / 0.3))).toFixed(3)})"></div>${bodyText(sc, clamp((lp - 0.12) / 0.3))}</div>`;
    },
    headline_statement(sc, lf, lp, en) {
      const words = highlightTitle(sc.title || sc.body, sc.visual.keywords);
      const p = clamp(lp / (COMMON_T * 1.2)); const size = fs(7.6, 8.0, 6.8, 7.2);
      return `<div class="stack">${eyebrow(sc, clamp(p * 1.5))}<div class="h" style="font-size:${u(fs(7.6, 8.0, 6.8, 7.2))};max-width:${LAYOUT === "wide" ? 18 : 12}ch">${kineticWords(words, p, { rise: 2.2, stagger: 0.11, dur: 0.4, amp: sc.energy })}</div></div>`;
    },
    typewriter(sc, lf, lp, en) {
      const text = sc.title + (sc.body ? "\n\n" + sc.body : ""); const chars = Array.from(text); const n = Math.floor(easeInOutQuad(clamp(lp / 0.72)) * chars.length);
      const shown = esc(chars.slice(0, n).join("")).replace(/\n/g, "\n"); const caretOn = Math.floor(lf / 12) % 2 === 0 || lp > 0.72;
      return `<div class="stack" style="align-items:flex-start;text-align:left"><div class="eyebrow" style="${fadeUp(clamp(lp * 4))}"><span class="dot"></span>${esc(sc.subtitle || "SYSTEM LOG")}</div><pre class="type-line" style="font-size:${u(fs(2.5, 2.7, 2.5, 2.6))};${fadeUp(clamp(lp * 6))}">${shown}${caretOn && lp <= 0.99 ? '<span class="caret"></span>' : ""}</pre></div>`;
    },
    lower_third(sc, lf, lp, en) {
      const p = easeOutExpo(clamp(lp / 0.18)); const slide = (1 - p) * -110; const out = sc.durationFrames > 60 ? clamp((lp - 0.9) / 0.1) : 0;
      return `<div class="lft-wrap"><div class="lft" style="opacity:${(1 - out).toFixed(3)};transform:translateX(${slide}%)"><div class="bar" style="transform:scaleY(${easeOutCubic(clamp(lp / 0.1))})"></div><div class="pad"><div class="name" style="${fadeUp(clamp((lp - 0.04) / 0.15))}">${esc(sc.title)}</div>${sc.subtitle ? `<div class="role" style="${fadeUp(clamp((lp - 0.1) / 0.15))}">${esc(sc.subtitle)}</div>` : ""}</div></div></div>`;
    },
    bullet_list(sc, lf, lp, en) {
      const items = (sc.visual.items && sc.visual.items.length ? sc.visual.items : splitSentences(sc.body || sc.title)).slice(0, 6);
      const t = lp / COMMON_T;
      const size = fs(3.1, 3.4, 3.0, 3.2);
      const lis = items.map((it, i) => { const p = easeOutCubic(t - i * 0.22); return `<div class="li" style="opacity:${clamp(p * 1.4).toFixed(3)};transform:translate3d(${((1 - p) * U * 3).toFixed(2)}px,0,0)"><div class="li-num">${String(i + 1).padStart(2, "0")}</div><div class="li-text" style="font-size:${u(fs(3.1, 3.4, 3.0, 3.2))}">${esc(it)}</div><div class="li-line" style="transform:scaleX(${easeOutCubic(t - i * 0.22 - 0.1)});transform-origin:left"></div></div>`; }).join("");
      return `${eyebrow(sc, clamp(t * 1.5))}<div class="list">${lis}</div>`;
    },
    chapter_card(sc, lf, lp, en) {
      const num = sc.visual.statValue != null ? Math.round(sc.visual.statValue) : sc.index + 1; const label = sc.visual.statLabel || "CHAPTER"; const big = String(num).padStart(2, "0");
      const p = easeOutCubic(clamp(lp / 0.3)); const sz = 1 + (1 - easeOutExpo(clamp(lp / 0.2))) * 0.15;
      return `<div class="stack"><div class="caption" style="${fadeUp(p)}">${esc(label)}</div><div class="chapter-num" style="opacity:${clamp(p * 1.2)};transform:scale(${sz})">${big}</div><div class="rule" style="transform:scaleX(${easeInOutQuad(clamp((lp - 0.1) / 0.3))});width:${(LAYOUT === "wide" ? 30 : 50)}%"></div><div class="h" style="font-size:${u(fs(6.4, 6.8, 5.8, 6.2))}">${kineticWords(highlightTitle(sc.title, sc.visual.keywords), clamp((lp - 0.15) / 0.4))}</div></div>`;
    },
    data_infographic(sc, lf, lp, en) {
      const mets = (sc.visual.metrics || [{ label: "Metric", value: 50, unit: "%" }, { label: "Metric", value: 50, unit: "%" }]).slice(0, 4);
      const t = lp / COMMON_T;
      const cards = mets.map((m, i) => { const p = easeOutExpo(t - i * 0.12); const v = Number(m.value || 0) * p; const d = dec(m.value); const pct = clamp(clamp(Number(m.value) / (Number(m.value) > 100 ? Number(m.value) : 100) * easeOutCubic(t - i * 0.12 - 0.05), 0, 1) * 100, 4, 100);
        return `<div class="card" style="opacity:${clamp(p * 1.3)};transform:translateY(${((1 - p) * U * 2.2).toFixed(2)}px)"><div class="metric-value num">${esc(m.statPrefix || "")}${fmtNum(v, d)}${m.unit ? `<span class="metric-unit">${esc(m.unit)}</span>` : ""}</div><div class="metric-label">${esc(m.label)}</div><div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%;background:linear-gradient(90deg,${m.color || PAL.primary},${PAL.accent})"></div></div></div>`; }).join("");
      const split = LAYOUT === "wide" && mets.length === 4;
      return `${split ? `<div class="split"><div class="stack">${eyebrow(sc, clamp(t * 1.5))}<div class="h" style="font-size:${u(fs(5.6, 0, 0, 0))}">${kineticWords(splitWords(sc.title), clamp(t * 1.2))}</div>${bodyText(sc, clamp((lp - 0.1) / 0.3))}</div><div class="grid2">${cards}</div></div>` : `${eyebrow(sc, clamp(t * 1.5))}<div class="h" style="font-size:${u(fs(0, 5.2, 4.8, 5.0))}">${kineticWords(splitWords(sc.title), clamp(t * 1.2))}</div><div class="grid2">${cards}</div>`}`;
    },
    big_stat(sc, lf, lp, en) {
      const v = Number(sc.visual.statValue ?? 0); const p = easeOutExpo(clamp(lp / 0.6)); const shown = v * p; const d = dec(v);
      const pop = 0.92 + 0.08 * easeOutBack(clamp(lp / 0.15));
      return `<div class="stack">${eyebrow(sc, clamp(lp * 4))}<div class="big num" style="font-size:${u(fs(17, 16, 14, 15))};transform:scale(${pop.toFixed(4)});opacity:${clamp(lp * 5)}">${esc(sc.visual.statPrefix || "")}${fmtNum(shown, d)}${sc.visual.statUnit ? `<span class="unit">${esc(sc.visual.statUnit)}</span>` : ""}</div><div class="big-label" style="${fadeUp(clamp((lp - 0.15) / 0.3))}">${esc(sc.visual.statLabel || sc.title)}</div>${bodyText(sc, clamp((lp - 0.25) / 0.3), `text-align:center`)}</div>`;
    },
    animated_chart(sc, lf, lp, en) {
      const c = sc.visual.chart || { kind: "bar", categories: ["A", "B", "C", "D"], series: [{ values: [40, 70, 55, 90] }] };
      const n = Math.max(c.categories.length || 1, 1); const t = clamp(lp / 0.7);
      const vbW = 1000, vbH = LAYOUT === "wide" ? 460 : 640; const padL = 56, padB = 70, padT = 20, padR = 20; const plotW = vbW - padL - padR, plotH = vbH - padT - padB;
      const allVals = c.series.flatMap((s) => s.values || []); const yMax = c.yMax || Math.max(1, ...allVals) * 1.15; const y = (v) => padT + plotH * (1 - v / yMax);
      let inner = "";
      if (c.kind === "donut") { const vals = c.series[0].values || [1]; const sum = vals.reduce((a, b) => a + b, 0) || 1; const r = 200, cx = vbW / 2, cy = vbH / 2, pw = easeOutCubic(t) * 100; let off = 25; vals.forEach((v, i) => { const len = v / sum * pw; inner += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colorFor(i)}" stroke-width="58" pathLength="100" stroke-dasharray="${len} ${100 - len}" stroke-dashoffset="${-off}" transform="rotate(-90 ${cx} ${cy})"/><text x="${cx}" y="${cy + 8}" text-anchor="middle" font-size="64" font-weight="800" fill="${PAL.text}" font-family="var(--display)">${fmtNum(sum * easeOutCubic(t))}</text>`; off += len; }); }
      else if (c.kind === "bar" || c.kind === "area") { const bw = plotW / n * 0.56, gap = plotW / n; const stacked = c.series.length > 1 && c.kind !== "area"; c.series.forEach((s, si) => { if (c.kind === "area") { const pts = (s.values || []).map((v, i) => `${padL + gap * i + gap / 2},${y(v * easeOutCubic(t - si * 0.1))}`); const poly = [`${padL + gap / 2},${padT + plotH}`, ...pts, `${padL + gap * (n - 1) + gap / 2},${padT + plotH}`].join(" "); inner += `<polygon points="${poly}" fill="${rgba(colorFor(si), 0.25)}"/><polyline points="${pts.join(" ")}" fill="none" stroke="${colorFor(si)}" stroke-width="7" stroke-linejoin="round" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="${(1 - easeInOutQuad(t - si * 0.1)).toFixed(3)}"/>`; return; } (s.values || []).slice(0, n).forEach((v, i) => { const h = (v / yMax) * plotH * easeOutCubic(t - i * 0.07 - si * 0.08); const x = padL + gap * i + gap / 2 - bw / 2 + (stacked ? si * bw * 0.25 : 0); const w = stacked ? bw * 0.5 : bw; inner += `<rect x="${x.toFixed(1)}" y="${(padT + plotH - h).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="${w * 0.18}" fill="${colorFor(i % 3 === 2 ? 2 : si)}"/>`; }); }); }
      else { c.series.forEach((s, si) => { const pts = (s.values || []).map((v, i) => [padL + plotW / n * i + plotW / n / 2, y(v)]); const d = pts.map((p, i) => (i ? `L${p[0].toFixed(1)} ${p[1].toFixed(1)}` : `M${p[0].toFixed(1)} ${p[1].toFixed(1)}`)).join(" "); let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); inner += `<path d="${d}" fill="none" stroke="${colorFor(si)}" stroke-width="7" stroke-linejoin="round" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="${(1 - easeInOutQuad(t - si * 0.1)).toFixed(3)}"/>` + pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="11" fill="${PAL.background}" stroke="${colorFor(si)}" stroke-width="5" opacity="${clamp((t - si * 0.1) * pts.length - i * 0.5)}"/>`).join(""); }); }
      const grid = [0, 0.5, 1].map((g) => `<line x1="${padL}" x2="${vbW - padR}" y1="${padT + plotH * g}" y2="${padT + plotH * g}" stroke="${rgba(PAL.text, 0.10)}" stroke-width="1"/>`).join("") + `<line x1="${padL}" x2="${padL}" y1="${padT}" y2="${padT + plotH}" stroke="${rgba(PAL.text, 0.25)}" stroke-width="2"/>`;
      const labels = (c.categories || []).slice(0, n).map((cat, i) => `<text class="axis-label" x="${padL + plotW / n * i + plotW / n / 2}" y="${vbH - 24}" text-anchor="middle" opacity="${clamp(t * n - i * 0.5)}">${esc(cat)}</text>`).join("");
      const legend = c.series.length > 1 ? `<div class="legend" style="${fadeUp(clamp(t * 3))}">${c.series.map((s, i) => `<span><i style="background:${colorFor(i)}"></i>${esc(s.name || `Series ${i + 1}`)}</span>`).join("")}</div>` : "";
      return `${eyebrow(sc, clamp(t * 2))}<div class="h" style="font-size:${u(fs(4.6, 4.8, 4.4, 4.6))};text-align:center">${kineticWords(splitWords(c.title || sc.title), clamp(t * 1.2))}</div><div class="chart-wrap"><svg class="chart-svg" viewBox="0 0 ${vbW} ${vbH}" preserveAspectRatio="xMidYMid meet">${grid}${inner}${labels}</svg>${legend}</div>`;
    },
    process_diagram(sc, lf, lp, en) {
      const steps = (sc.visual.steps && sc.visual.steps.length ? sc.visual.steps : splitSentences(sc.body || sc.title)).slice(0, LAYOUT === "wide" ? 4 : 5); const t = lp / COMMON_T;
      const html = steps.map((s, i) => { const p = easeOutCubic(t - i * 0.2); return `<div class="card" style="opacity:${clamp(p * 1.3)};transform:translateY(${((1 - p) * U * 2.6).toFixed(2)}px)"><div class="step-num">0${i + 1}</div><div class="step-title">${esc(s)}</div></div>`; }).join("");
      return `${eyebrow(sc, clamp(t * 1.4))}<div class="h" style="font-size:${u(fs(4.8, 5.0, 4.6, 4.8))}">${kineticWords(splitWords(sc.title), clamp(t * 1.1))}</div><div class="steps"><div class="conn" style="transform:scaleX(${easeInOutQuad(clamp(lp / 0.7))})"></div>${html}</div>`;
    },
    timeline_flow(sc, lf, lp, en) {
      const ms = (sc.visual.milestones && sc.visual.milestones.length ? sc.visual.milestones : ["Discover", "Plan", "Produce", "Verify", "Publish"]).slice(0, 5); const t = clamp(lp / 0.8);
      const nodes = ms.map((m, i) => { const p = clamp((t - i / ms.length) * ms.length); return `<div class="tl-node"><div class="tl-label" style="opacity:${clamp(p * 1.3)};transform:translateY(${((1 - easeOutCubic(p)) * U * 1.4).toFixed(2)}px)">${esc(m)}</div><div class="tl-dot" style="transform:scale(${easeOutBack(p)});box-shadow:0 0 ${U * 1.6}px ${rgba(PAL.accent, 0.8 * p)};opacity:${clamp(p * 2)}"></div></div>`; }).join("");
      return `${eyebrow(sc, clamp(t * 3))}<div class="h" style="font-size:${u(fs(4.8, 5.0, 4.6, 4.8))};text-align:center">${kineticWords(splitWords(sc.title), clamp(t * 1.6))}</div><div class="timeline"><div class="tl-axis"><div class="tl-fill" style="transform:scaleX(${easeInOutQuad(t)})"></div></div><div class="tl-nodes">${nodes}</div></div>`;
    },
    split_comparison(sc, lf, lp, en) {
      const L = sc.visual.left || { title: "Before", items: [] }, R = sc.visual.right || { title: "After", items: [] }; const t = lp / COMMON_T;
      const panel = (d, p, color) => `<div class="glass" style="opacity:${clamp(p * 1.3)};transform:translateY(${((1 - p) * U * 2.4).toFixed(2)}px)"><div class="panel-title" style="color:${color}">${esc(d.title || "")}</div><div class="panel-list">${(d.items || []).slice(0, 5).map((it, i) => `<div style="opacity:${clamp((p - i * 0.08) * 2)}">${esc(typeof it === "string" ? it : JSON.stringify(it))}</div>`).join("")}</div></div>`;
      return `<div class="split"><div class="stack" style="${LAYOUT === "wide" ? "" : "align-items:center;text-align:center"}">${eyebrow(sc, clamp(t * 1.5))}<div class="h" style="font-size:${u(fs(4.8, 5.2, 4.6, 4.8))}">${kineticWords(splitWords(sc.title), clamp(t * 1.1))}</div>${panel(L, easeOutCubic(t - 0.05), PAL.primary)}</div><div class="stack">${bodyText(sc, clamp((lp - 0.1) / 0.3))}${panel(R, easeOutCubic(t - 0.2), PAL.accent)}</div></div>`;
    },
    editorial_quote(sc, lf, lp, en) {
      const words = splitWords(sc.body || sc.title).map(esc); const p = clamp(lp / (COMMON_T * 1.3)); const qm = 1 + (1 - easeOutExpo(clamp(lp / 0.2))) * 0.4;
      return `<div class="stack" style="align-items:center;text-align:center"><div class="quote-mark" style="opacity:${clamp(lp * 6)};transform:scale(${qm})">“</div><div class="h serif" style="font-size:${u(fs(5.4, 5.8, 5.0, 5.2))};font-weight:700;max-width:${LAYOUT === "wide" ? 24 : 16}ch;line-height:1.25">${kineticWords(words, p, { rise: 1.2, stagger: 0.07, dur: 0.45 })}</div>${sc.visual.attribution ? `<div class="attr" style="${fadeUp(clamp((lp - 0.3) / 0.2))}">— ${esc(sc.visual.attribution)}</div>` : ""}</div>`;
    },
    particle_cosmos(sc, lf, lp, en) {
      const p = clamp(lp / COMMON_T);
      return `<div class="stack"><div class="h" style="font-size:${u(fs(7.6, 8.2, 7.0, 7.4))};text-align:center">${kineticWords(highlightTitle(sc.title, sc.visual.keywords), p, { rise: 2.4, stagger: 0.12 })}</div>${bodyText(sc, clamp((lp - 0.12) / 0.3), "text-align:center")}</div>`;
    },
    geometric_morph(sc, lf, lp, en) {
      const p = clamp(lp / COMMON_T);
      return `<div class="stack" style="${LAYOUT === "wide" ? "align-items:flex-start;text-align:left" : "align-items:center;text-align:center"}">${eyebrow(sc, clamp(p * 1.4))}<div class="h" style="font-size:${u(fs(6.6, 7.4, 6.4, 6.8))}">${kineticWords(highlightTitle(sc.title, sc.visual.keywords), p, { rise: 2 })}</div>${bodyText(sc, clamp((lp - 0.1) / 0.3))}</div>`;
    },
    wave_visualizer(sc, lf, lp, en) {
      const p = clamp(lp / COMMON_T); const bars = 28, html = [];
      for (let i = 0; i < bars; i++) { const e = 0.25 + 0.75 * Math.abs(Math.sin(lf * (0.05 + 0.12 * sc.energy) + i * 0.55) * Math.cos(i * 0.31 + lf * 0.03)); const h = U * (3 + e * 16) * easeOutCubic(p); html.push(`<div style="width:${U * 0.9}px;height:${h}px;border-radius:${U * 0.45}px;background:linear-gradient(180deg,${PAL.accent},${PAL.primary});opacity:${clamp(p * 1.4)}"></div>`); }
      return `<div class="stack"><div class="h" style="font-size:${u(fs(6.6, 7.2, 6.2, 6.6))};text-align:center">${kineticWords(splitWords(sc.title), p, { rise: 2 })}</div><div style="display:flex;align-items:center;justify-content:center;gap:${U * 1.1}px;height:${U * 20}px">${html.join("")}</div>${bodyText(sc, clamp((lp - 0.1) / 0.3), "text-align:center")}</div>`;
    },
    parallax_scene(sc, lf, lp, en) {
      const p = clamp(lp / COMMON_T);
      return `<div class="stack" style="${LAYOUT === "wide" ? "align-items:flex-start;text-align:left" : "align-items:center;text-align:center"}">${eyebrow(sc, clamp(p * 1.3))}<div class="h" style="font-size:${u(fs(7.4, 7.8, 6.8, 7.2))}">${kineticWords(highlightTitle(sc.title, sc.visual.keywords), p, { rise: 2.6, stagger: 0.1 })}</div>${bodyText(sc, clamp((lp - 0.1) / 0.3))}</div>`;
    },
    outro_cta(sc, lf, lp, en) {
      const p = clamp(lp / COMMON_T); const cta = sc.visual.ctaText || sc.title; const pp = easeOutBack(clamp((lp - 0.3) / 0.25));
      return `<div class="stack" style="align-items:center;text-align:center"><div class="eyebrow" style="${fadeUp(clamp(p * 1.5))}"><span class="dot"></span>${esc(sc.subtitle || "THANK YOU")}</div><div class="h" style="font-size:${u(fs(6.6, 7.0, 6.2, 6.6))}">${kineticWords(highlightTitle(sc.body || sc.title, sc.visual.keywords), p, { rise: 2 })}</div><div class="cta" style="opacity:${clamp(pp)};transform:scale(${(0.7 + 0.3 * pp).toFixed(3)})">${esc(cta)}</div></div>`;
    },
    custom(sc, lf, lp, en) { return `<div style="${fadeUp(en)}">${sc.customHtml || esc(sc.title)}</div>`; },
  };

  // ================================================================ TRANSITIONS
  function applyTransition(sc, lf, isFirst) {
    const T = Math.max(1, Math.min(sc.transitionDurationFrames || 0, Math.floor(sc.durationFrames / 2)));
    let style = "", curtainStyle = "opacity:0";
    if (!isFirst && T > 0 && lf < T) {
      const q = 1 - lf / T; // 1 -> 0 during transition-in
      const tr = sc.transitionIn || "fade";
      if (tr === "wipe_left") { style = `clip-path:inset(0 ${q * 100}% 0 0)`; curtainStyle = `opacity:0.9;background:${PAL.background};transform:translateX(${q * 100}%)`; }
      else if (tr === "wipe_right") { style = `clip-path:inset(0 0 0 ${q * 100}%)`; curtainStyle = `opacity:0.9;background:${PAL.background};transform:translateX(${-q * 100}%)`; }
      else if (tr === "wipe_up") { style = `clip-path:inset(${q * 100}% 0 0 0)`; curtainStyle = `opacity:0.9;background:${PAL.background};transform:translateY(${q * 100}%)`; }
      else if (tr === "slide_push") { style = `transform:translateX(${easeOutCubic(q) * 18}%);opacity:${1 - q * 0.6}`; }
      else if (tr === "iris") { const r = (1 - easeInOutCubic(q)) * 75; style = `clip-path:circle(${r}% at 50% 50%)`; curtainStyle = "opacity:1;background:" + PAL.background; }
      else if (tr === "zoom_through") { style = `transform:scale(${(1 + q * 0.16).toFixed(4)});filter:blur(${(q * U * 0.6).toFixed(2)}px);opacity:${(1 - q * 0.5)}`; }
      else if (tr === "morph_glow") { style = `opacity:${1 - q * 0.9}`; curtainStyle = `opacity:${(q * 0.75)};background:radial-gradient(circle at 50% 50%, ${rgba(PAL.primary, q)}, ${rgba(PAL.background, q * 1.2)})`; }
      else if (tr === "cut") { style = ""; }
      else { style = `opacity:${1 - q}`; curtainStyle = `opacity:${q * 0.9};background:${PAL.background}`; }
    }
    content.style.cssText = content.style.cssText.replace(/(?:clip-path|transform|filter|opacity):[^;]*;?/g, "").trimEnd();
    if (style) content.style.cssText += ";" + style;
    curtain.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:20;" + curtainStyle;
  }

  // ================================================================ CAPTIONS / HUD
  function captionsFor(frame) {
    const nar = M.audio && M.audio.narration; if (!nar || !nar.enabled || !nar.burnIn || !nar.segments || !nar.segments.length) return "";
    for (const seg of nar.segments) {
      if (frame >= seg.startFrame && frame < seg.endFrame) {
        const chunks = splitSentences(seg.text); const total = chunks.reduce((a, s) => a + s.length + 3, 0) || 1; let cursor = seg.startFrame; const span = seg.endFrame - seg.startFrame;
        for (const ch of chunks) { const len = span * (ch.length + 3) / total; if (frame < cursor + len) { const words = splitWords(ch).map((w, i) => `<span class="w" style="opacity:${clamp((frame - cursor) * 0.5 - i * 0.12).toFixed(3)}">${esc(w)}</span>`).join(" "); return `<div class="cap">${words}</div>`; } cursor += len; }
      }
    }
    return "";
  }
  function updateHud(frame, sc) {
    if (!M.ui || !M.ui.showHud) { hud.className = ""; return; }
    hud.className = "on" + (M.ui.showProgress ? " progress" : "");
    hud.children[0].textContent = (M.ui.brandText || "RENDERKITFRAM") + (sc ? `  ·  SCENE ${String(sc.index + 1).padStart(2, "0")}/${String(M.scenes.length).padStart(2, "0")}` : "");
    hud.children[1].textContent = M.ui.timecode ? `${fmtTC(frame)}  ·  ${FPS} FPS  ·  ${P.width}×${P.height}` : "";
    hud.children[2].firstElementChild.style.width = (TOTAL > 1 ? (frame / (TOTAL - 1)) * 100 : 100).toFixed(2) + "%";
  }
  function fmtTC(frame) { const s = Math.floor(frame / FPS), f = frame % FPS; const pad = (n) => String(n).padStart(2, "0"); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f)}`; }

  // ================================================================ SEEK
  function seek(frame) {
    try {
      const f = Math.max(0, Math.min(TOTAL - 1, Math.round(frame)));
      let sc = M.scenes[0]; for (const s of M.scenes) if (f >= s.startFrame && f < s.endFrame) { sc = s; break; }
      if (f >= M.scenes[M.scenes.length - 1].endFrame) sc = M.scenes[M.scenes.length - 1];
      const lf = f - sc.startFrame, n = sc.durationFrames, lp = n > 1 ? lf / (n - 1) : 1;
      const T = Math.max(6, Math.min(sc.transitionDurationFrames || 18, Math.floor(n / 3)));
      const motion = 0.55 + 0.6 * (STYLE.motionIntensity == null ? 0.7 : STYLE.motionIntensity);
      (BG[STYLE.visualSystem] || drawAurora)(f, sc, lp, motion);
      geoLayer(sc, f, lf, lp);
      const comp = COMPONENTS[sc.kind] || COMPONENTS.kinetic_title;
      content.innerHTML = `<div class="scene">${comp(sc, lf, lp, easeOutCubic(lf / T))}</div>`;
      content.dataset.align = (sc.layout && sc.layout.align) || (["kinetic_title", "particle_cosmos", "editorial_quote", "wave_visualizer", "big_stat", "outro_cta", "chapter_card", "headline_statement"].includes(sc.kind) ? "center" : LAYOUT === "wide" ? "left" : "center");
      applyTransition(sc, lf, f < T + sc.startFrame && sc.index === 0 ? true : sc.index === 0);
      // overlays
      vignette.style.cssText = `pointer-events:none;background:${STYLE.vignette ? `radial-gradient(ellipse at 50% 45%, transparent ${LAYOUT === "vertical" ? 42 : 50}%, ${scrim()}0.42) 100%)` : "none"}`;
      const bars = STYLE.letterbox && LAYOUT === "wide" ? 5.2 : 0;
      letterbox.style.cssText = `pointer-events:none;background:linear-gradient(180deg, #000 ${bars}%, transparent ${bars}%, transparent ${100 - bars}%, #000 ${100 - bars}%);`;
      grain.style.cssText = `pointer-events:none;background-image:url(${grainTileUrl()});opacity:${STYLE.grain ? (LIGHT ? 0.05 : 0.06) : 0};background-position:37px 91px`; // static: per-frame jitter defeats compression without a visible benefit
      captions.innerHTML = captionsFor(f);
      const bt = sc.brandText != null ? sc.brandText : (M.ui && M.ui.watermark);
      brand.className = bt ? "on" : ""; brand.textContent = bt || "";
      updateHud(f, sc);
      if (typeof window.__RKF_CUSTOM__ === "function") { try { window.__RKF_CUSTOM__(f, { scene: sc, localFrame: lf, progress: lp, U, W, H }); } catch (e) { window.__RKF_ERRORS__.push("custom scene script: " + (e && e.message)); } }
      window.__RKF_FRAME__ = f;
      return { frame: f, sceneId: sc.id };
    } catch (e) { window.__RKF_ERRORS__.push(String(e && e.stack || e)); throw e; }
  }
  // init
  try {
    document.body.dataset.layout = LAYOUT; document.body.dataset.system = STYLE.visualSystem; document.body.dataset.light = LIGHT ? "1" : "0";
    const root = document.documentElement.style;
    for (const k of ["background", "surface", "primary", "secondary", "accent", "text", "muted"]) root.setProperty(`--${k}`, PAL[k] || "#000");
    root.setProperty("--w", W + "px"); root.setProperty("--h", H + "px"); root.setProperty("--u", U + "px");
    const sm = P.safeMarginPct || { top: 6, right: 6, bottom: 8, left: 6 };
    root.setProperty("--safe-top", sm.top + "%"); root.setProperty("--safe-right", sm.right + "%"); root.setProperty("--safe-bottom", sm.bottom + "%"); root.setProperty("--safe-left", sm.left + "%");
    const fam = { inter: '"Inter", system-ui, sans-serif', "jetbrains-mono": '"JetBrains Mono", ui-monospace, monospace', playfair: '"Playfair Display", Georgia, serif', bebas: '"Bebas Neue", "Inter", sans-serif' };
    root.setProperty("--display", fam[TYPO.display] || fam.inter); root.setProperty("--body", fam[TYPO.body] || fam.inter); root.setProperty("--mono", fam[TYPO.mono] || fam["jetbrains-mono"]);
    root.setProperty("--display-weight", TYPO.displayWeight || 800); root.setProperty("--body-weight", TYPO.bodyWeight || 400); root.setProperty("--tracking", (TYPO.letterSpacingEm != null ? TYPO.letterSpacingEm : -0.02) + "em");
    hud.innerHTML = `<span></span><span></span><div class="bar"><div class="fill"></div></div>`;
    const customs = M.scenes.filter((s) => s.customCss || s.customJs);
    for (const s of customs) { if (s.customCss) { const st = document.createElement("style"); st.textContent = s.customCss; document.head.appendChild(st); } if (s.customJs) { try { new Function("frame", "ctx", s.customJs); const fn = new Function("frame", "ctx", s.customJs); window.__RKF_CUSTOM__ = fn; } catch (e) { window.__RKF_ERRORS__.push("customJs compile: " + (e && e.message)); } } }
    window.__RKF_SEEK__ = seek;
    window.__RKF_READY__ = true;
    seek(0);
  } catch (e) { window.__RKF_ERRORS__.push("init: " + (e && e.stack || e)); }
})();
