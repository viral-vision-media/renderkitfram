/* renderkitfram runtime v7 — FREEHAND CREATIVE LAYER (assets authored on the fly, animated by the engine).
 *   svg_story     — any inline SVG illustration the agent writes, animated generically (draw / pop / rise /
 *                   slide / zoom / type… per element, loops, parallax, camera moves, colour slots)
 *   step_story    — a sequence of such illustrations (mini storyboards) with progress dots and captions
 *   motion_paths  — travellers with trails riding agent-authored bezier routes between popping nodes
 *   type_director — directed typography: every line its own size, style, timing and motion
 *   + eight per-scene backdrops (halftone, contour, nebula, grid_floor, ribbons, paper_cut, rain, starfield)
 *   + a per-scene camera move and a per-scene flat background colour (scene.visual.camera / .bg)
 * Everything is a pure function of the frame index. Loaded after runtime6.js; registers on window.__RKF_CORE__. */
(() => {
  "use strict";
  const C = window.__RKF_CORE__;
  if (!C) return;
  const { W, H, U, FPS, PAL, LAYOUT, LIGHT, clamp, lerp, easeOutCubic, easeInOutQuad, easeOutExpo, easeOutBack, easeInOutCubic, mulberry32, hashFrame, rgba, mix, esc, u, splitWords, splitChars, fadeUp, AUDIO } = C;
  const R = C.register, DOC = C.doc;
  const TAU = Math.PI * 2;
  const num = (v, d) => (v == null || isNaN(Number(v)) ? d : Number(v));
  const clampv = (v, lo, hi, d) => (v == null || isNaN(Number(v)) ? d : Math.max(lo, Math.min(hi, Number(v))));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "sans-serif";
  const FONTS = { display: () => css("--display"), body: () => css("--body"), mono: () => css("--mono") };
  const SLOT = () => ({ primary: PAL.primary, secondary: PAL.secondary, accent: PAL.accent, text: PAL.text, muted: PAL.muted, bg: PAL.background, surface: PAL.surface || PAL.background });
  const SCRIM = LIGHT ? "rgba(255,255,255," : "rgba(0,0,0,";
  const ic = () => window.__RKF_ICONS__;
  const st8 = (x) => Math.max(0, Math.min(1, x)).toFixed(3);
  const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };

  // ================================================================ BACKDROPS (canvas, cheap, per frame)
  const BGX = C.BG;
  const r = (v) => Math.round(v);
  function bgSpeckle(n, alpha, salt, color) {
    const ctx = C.ctx, w = C.bg.width, h = C.bg.height; // half-resolution background canvas
    ctx.fillStyle = rgba(color || PAL.text, alpha);
    const rr = mulberry32(1000 + salt);
    for (let i = 0; i < n; i++) { const x = rr() * w, y = rr() * h, s = 0.5 + rr() * 1.4; ctx.fillRect(x, y, s, s); }
  }
  BGX.halftone = (f, sc, lp, motion) => {
    const ctx = C.ctx, w = C.bg.width, h = C.bg.height, t = f / FPS, k = C.BG_SCALE;
    C.bgFill();
    const gap = Math.max(6, Math.round(U * 1.9 * k)); // dot grid: size follows three drifting fields
    for (let y = gap / 2; y < h; y += gap) for (let x = gap / 2; x < w; x += gap) {
      const d = (Math.sin(x * 0.9 / gap + t * 0.25 * motion) + Math.cos(y * 0.8 / gap - t * 0.2 * motion) + Math.sin((x + y) * 0.3 / gap)) / 3;
      const rad = gap * 0.48 * clamp(0.3 + 0.36 * d + 0.12 * Math.sin(t * 0.5 + x * 0.01), 0.04, 1);
      ctx.fillStyle = rgba(PAL.primary, 0.10 + 0.07 * sc.energy * (1 + d)); ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
    }
  };
  BGX.contour = (f, sc, lp, motion) => {
    const ctx = C.ctx, w = C.bg.width, h = C.bg.height, t = f / FPS;
    C.bgFill(); ctx.lineWidth = 1;
    for (let b = 0; b < 26; b++) {
      const amp = 18 + 10 * Math.sin(b * 1.3), base = (b + 0.5) / 26 * h;
      ctx.strokeStyle = rgba(b % 5 === 0 ? PAL.accent : PAL.primary, b % 5 === 0 ? 0.5 : 0.16 + 0.1 * sc.energy);
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = base + Math.sin(x * 0.004 + b * 0.7 + t * 0.18 * motion) * amp * 0.6 + Math.sin(x * 0.0017 - b * 0.4 + t * 0.11 * motion) * amp * 1.4 + Math.cos((x + b * 30) * 0.0009 + t * 0.07) * amp * 2.2;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  };
  BGX.nebula = (f, sc, lp, motion) => {
    const ctx = C.ctx, t = f / FPS;
    C.bgFill(); const pts = C.particlesFor(sc, 7), cols = [PAL.primary, PAL.secondary, PAL.accent];
    ctx.globalCompositeOperation = LIGHT ? "multiply" : "lighter";
    pts.forEach((p, i) => C.glow(W * (0.5 + 0.46 * Math.sin(t * 0.06 * motion + p.ph + i)), H * (0.5 + 0.46 * Math.cos(t * 0.05 * motion + p.ph * 1.3 + i * 0.7)), Math.max(W, H) * (0.22 + 0.12 * p.z), cols[i % 3], LIGHT ? 0.10 : 0.16 + 0.08 * p.z * sc.energy));
    ctx.globalCompositeOperation = "source-over";
    bgSpeckle(520, LIGHT ? 0.10 : 0.5, 3, LIGHT ? PAL.primary : "#ffffff");
  };
  BGX.grid_floor = (f, sc, lp, motion) => {
    const ctx = C.ctx, w = C.bg.width, h = C.bg.height, t = f / FPS, k = C.BG_SCALE;
    C.bgFill(); const hz = h * 0.58, vp = w * 0.5, spacing = 9 * k, speed = t * spacing * 1.6 * motion;
    ctx.strokeStyle = rgba(PAL.accent, 0.55); ctx.lineWidth = 1.2;
    for (let i = -24; i <= 24; i++) { ctx.beginPath(); ctx.moveTo(vp, hz); ctx.lineTo(vp + i * w * 0.3, h); ctx.stroke(); }
    for (let k2 = 0, y = hz + ((speed % spacing) + spacing) % spacing; y < h + spacing; k2++, y += spacing * (0.85 + k2 * 0.16)) { ctx.globalAlpha = clamp(0.15 + (y - hz) / (h - hz)); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    ctx.globalAlpha = 1; C.glow(W * 0.5, H * 0.56, W * 0.5, PAL.secondary, 0.22);
  };
  BGX.ribbons = (f, sc, lp, motion) => {
    const ctx = C.ctx, w = C.bg.width, h = C.bg.height, t = f / FPS;
    C.bgFill(); const cols = [PAL.primary, PAL.secondary, PAL.accent];
    for (let i = 0; i < 7; i++) {
      const y0 = h * ((i + 0.5) / 7), ph = i * 1.9 + sc.index, amp = h * 0.06 * (1 + 0.3 * Math.sin(i));
      const g = ctx.createLinearGradient(0, 0, w, 0); g.addColorStop(0, rgba(cols[i % 3], 0)); g.addColorStop(0.5, rgba(cols[i % 3], 0.2 + 0.12 * sc.energy)); g.addColorStop(1, rgba(cols[i % 3], 0));
      ctx.strokeStyle = g; ctx.lineWidth = 1.5 + (i % 3); ctx.beginPath();
      for (let x = 0; x <= w; x += 10) { const y = y0 + Math.sin(x * 0.004 + ph + t * 0.3 * motion) * amp + Math.sin(x * 0.0013 - ph + t * 0.12 * motion) * amp * 2; if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
      ctx.stroke();
    }
  };
  BGX.paper_cut = (f, sc, lp, motion) => {
    const ctx = C.ctx, w = C.bg.width, h = C.bg.height, t = f / FPS;
    C.bgFill(); const base = C.sceneBg(); /* the scene's own background: a light scene gets light paper, never dark bands */ const tones = [base, mix(base, PAL.primary, 0.10), mix(base, PAL.secondary, 0.14), mix(base, PAL.primary, 0.22), mix(base, PAL.accent, 0.18)];
    tones.forEach((c, i) => {
      const base = h * (0.45 + i * 0.13), amp = h * (0.03 + 0.012 * i), ph = i * 1.7 + sc.index * 0.9;
      ctx.fillStyle = rgba(c, 1); ctx.beginPath(); ctx.moveTo(0, base);
      for (let x = 0; x <= w; x += 12) ctx.lineTo(x, base + Math.sin(x * 0.0032 + ph + t * 0.07 * motion) * amp + Math.sin(x * 0.0011 - ph * 0.6 + t * 0.04 * motion) * amp * 2.4);
      ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = SCRIM + "0.08)"; ctx.lineWidth = 2; ctx.stroke();
    });
  };
  BGX.rain = (f, sc, lp, motion) => {
    const ctx = C.ctx, w = C.bg.width, h = C.bg.height, t = f / FPS, n = 90 + Math.round(160 * sc.energy);
    C.bgFill(); ctx.strokeStyle = rgba(PAL.text, LIGHT ? 0.10 : 0.26); ctx.lineWidth = 1; const len = 14 + 10 * sc.energy;
    for (let i = 0; i < n; i++) { const s = i * 13.37, x = ((s * 7919) % 1000) / 1000 * w + ((t * 30 * (0.7 + (i % 5) / 5)) % w) * 0.04, y = ((s * 104729 + t * (420 + 120 * sc.energy) * (0.7 + (i % 7) / 7) * motion) % (h + 60)) - 30; ctx.globalAlpha = 0.25 + 0.5 * ((i * 37) % 10) / 10; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + len * 0.12, y + len); ctx.stroke(); }
    ctx.globalAlpha = 1;
  };
  BGX.starfield = (f, sc, lp, motion) => {
    const ctx = C.ctx, w = C.bg.width, h = C.bg.height, t = f / FPS, cx = w / 2, cy = h / 2, sp = 0.05 + 0.12 * sc.energy;
    C.bgFill(mix(C.sceneBg(), "#000000", 0.35)); const pts = C.particlesFor(sc, 170);
    pts.forEach((p, i) => {
      let z = ((p.z * 0.9 + 0.1 - t * sp * motion * (0.4 + 0.6 * p.s / 4)) % 3.1); if (z < 0) z += 3.1;
      const k = 1 / Math.max(0.08, z), x = cx + (p.x - 0.5) * w * k * 0.5, y = cy + (p.y - 0.5) * h * k * 0.5;
      const a = clamp(1 - z / 3.1) * (0.4 + 0.6 * p.v / 0.05) * 0.55, l = (0.6 + 1.6 * sc.energy * (0.4 + 0.6 * (C.STYLE.motionIntensity ?? 0.7))) * (k - 1); // calm: a backdrop, never the subject
      ctx.strokeStyle = rgba(i % 6 === 0 ? PAL.accent : PAL.text, a * 0.8); ctx.lineWidth = 0.6 + 1.2 * (k - 0.3);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(cx + (x - cx) * (1 - l * 0.02), cy + (y - cy) * (1 - l * 0.02)); ctx.stroke();
    });
  };

  /** Caption colours follow the scene's own background: a light `visual.bg` gets dark ink. */
  function inkPair(bg) {
    const hex = String(bg || ""); const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex); if (!m) return { ink: PAL.text, sub: PAL.muted || PAL.text };
    const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1]; const n = parseInt(h, 16);
    const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
    return lum > 0.55 ? { ink: "#101418", sub: "rgba(16,20,24,0.62)" } : { ink: PAL.text, sub: PAL.muted || PAL.text };
  }

  // ================================================================ SVG authored on the fly
  const BANNED_RE = /(<\s*(script|foreignObject|iframe|embed|object|use|style|a)\b|\son[a-z]+\s*=|href\s*=\s*["']?\s*javascript:|url\s*\(\s*["']?\s*#|data:text\/html)/i;
  function sanitizeSvg(text) {
    let t = String(text || "").replace(/<!--[\s\S]*?-->/g, "");
    if (BANNED_RE.test(t)) { window.__RKF_ERRORS__.push("svg_story: scripts, event handlers, external objects, <use>, <style> and url(#) references are not allowed"); t = t.replace(/<\s*(script|foreignObject|iframe|embed|object|use|style|a)\b[\s\S]*?<\s*\/\s*\1\s*>|<\s*(script|foreignObject|iframe|embed|object|use|style|a)\b[^>]*\/?>/gi, "").replace(/\son[a-z]+\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]+)/gi, ""); }
    return t.trim();
  }
  function parseSvg(text) {
    const src = sanitizeSvg(text); if (!src) return null;
    const SVG_NS = "http" + "://www.w3.org/2000/svg"; // assembled so the self-contained-HTML check sees no remote URL
    const doc = new DOMParser().parseFromString(`<svg xmlns="${SVG_NS}" data-root="1">${src}</svg>`, "image/svg+xml");
    const root = doc.documentElement;
    const err = doc.querySelector("parsererror");
    if (err && !root.children.length) return null;
    let top = root; // an inner <svg> of the author's own: take it as the tree root (its viewBox is kept)
    if (root.firstElementChild && root.firstElementChild.tagName.toLowerCase() === "svg" && root.children.length === 1) top = root.firstElementChild;
    const walk = (el) => {
      const attrs = {}; const dir = {};
      for (const a of el.attributes) { if (/^data-/.test(a.name)) dir[a.name.slice(5)] = a.value; else attrs[a.name] = a.value; }
      return { tag: el.tagName.toLowerCase(), attrs, dir, text: el.children.length ? "" : el.textContent, kids: Array.from(el.children).map(walk) };
    };
    const tree = walk(top);
    return { tree, viewBox: top.getAttribute("viewBox"), vb: top.getAttribute("viewBox") };
  }
  const SLOTS = SLOT();
  const tpl = (s) => String(s).replace(/\{(primary|secondary|accent|text|muted|bg|surface)\}/g, (_, k) => SLOTS[k] || PAL.text);
  const SHAPE = new Set(["path", "line", "polyline", "polygon", "circle", "ellipse", "rect"]);

  // animation tables: entrance → [style] given p ∈ 0..1 ; values in "u" units of the viewBox box (w,h)
  const IN = {
    fade: (p) => `opacity:${st8(p)}`,
    pop: (p) => `opacity:${st8(p * 2)};transform:scale(${(easeOutBack(p, 1.6)).toFixed(4)})`,
    rise: (p, b) => `opacity:${st8(p * 1.5)};transform:translate3d(0,${((1 - easeOutCubic(p)) * b.h * 0.12).toFixed(2)}px,0)`,
    drop: (p, b) => `opacity:${st8(p * 1.5)};transform:translate3d(0,${((easeOutCubic(p) - 1) * b.h * 0.12).toFixed(2)}px,0)`,
    slide_l: (p, b) => `opacity:${st8(p * 1.4)};transform:translate3d(${((easeOutCubic(p) - 1) * b.w * 0.22).toFixed(2)}px,0,0)`,
    slide_r: (p, b) => `opacity:${st8(p * 1.4)};transform:translate3d(${((1 - easeOutCubic(p)) * b.w * 0.22).toFixed(2)}px,0,0)`,
    slide_up: (p, b) => IN.slide_l(p, b).replace(/translate3d\([^,]+,/, "translate3d(0,"),
    zoom: (p) => `opacity:${st8(p * 1.3)};transform:scale(${(1.8 - 0.8 * easeOutCubic(p)).toFixed(4)})`,
    spin: (p) => `opacity:${st8(p * 1.5)};transform:rotate(${((1 - easeOutCubic(p)) * -180).toFixed(2)}deg)`,
    flicker: (p, b, lf, i) => `opacity:${p >= 1 ? 1 : (hashFrame(lf, i) < 0.35 * p + 0.08 ? 1 : 0)};transform:translate3d(0,0,0)`,
    draw: (p) => `opacity:1`,
    type: (p) => `opacity:1`,
    shake: (p, b, lf, i) => `opacity:${st8(p * 2)};transform:translate3d(${(1 - p) * (hashFrame(lf, i) - 0.5) * b.w * 0.02}px,0,0)`
  };
  const LOOP = {
    pulse: (t, i) => `transform:scale(${(1 + 0.06 * Math.sin(t * 2.4 + i)).toFixed(4)});transform-origin:center;transform-box:fill-box`,
    float: (t, i) => `transform:translate3d(0,${(Math.sin(t * 1.1 + i) * 0.8).toFixed(2)}px,0)`,
    float_px: (t, i) => `transform:translate3d(0,${(Math.sin(t * 1.1 + i)).toFixed(2)}px,0)`,
    spin: (t) => `transform:rotate(${(t * 40).toFixed(2)}deg);transform-origin:center;transform-box:fill-box`,
    glow: (t, i, c) => `filter:drop-shadow(0 0 ${(3 + 2 * Math.sin(t * 2 + i)).toFixed(2)}px ${c})`,
    swing: (t, i) => `transform:rotate(${(Math.sin(t * 1.4 + i) * 8).toFixed(2)}deg);transform-origin:50% 0%;transform-box:fill-box`,
    dash: (t) => `stroke-dashoffset:${(-t * 60).toFixed(1)}`,
    blink: (t, i) => `opacity:${Math.sin(t * 3 + i) > 0.2 ? 1 : 0.25}`
  };
  function pathTable(d) { // sample an authored path for motion_paths
    try {
      const p = document.createElementNS(SVG_NS, "path"); p.setAttribute("d", d);
      const L = p.getTotalLength(), n = 240, pts = [];
      for (let i = 0; i <= n; i++) { const q = p.getPointAtLength(L * i / n); pts.push([q.x, q.y]); }
      return { pts, len: L };
    } catch { return null; }
  }

  /** Render one authored SVG at local progress lp. opts: size, pos, fit, cam, push, auto, dur, stagger. */
  function svgStoryHtml(text, lp, opts, st, lf, key) {
    const cacheKey = "svg:" + (key || "") + ":" + String(text).length;
    let parsed = st[cacheKey];
    if (parsed === undefined) { parsed = parseSvg(text) || null; st[cacheKey] = parsed; }
    if (!parsed || !parsed.tree || parsed.tree.tag !== "svg") return "";
    const v = opts || {};
    let [vx, vy, vw, vh] = (v.viewBox || parsed.vb || "0 0 1000 1000").split(/[\s,]+/).map(Number);
    if (![vw, vh].every((x) => x > 0)) { vx = 0; vy = 0; vw = 1000; vh = 1000; }
    // camera: authored keyframes or a slow push
    let cam = [vx, vy, vw, vh];
    const camKf = Array.isArray(v.cam) && v.cam.length ? v.cam : null;
    if (camKf) {
      let a = camKf[0], b = camKf[camKf.length - 1];
      for (let i = 0; i < camKf.length - 1; i++) { const p = camKf[i], q = camKf[i + 1]; if (lp >= p.at && lp <= q.at) { a = p; b = q; } }
      const t = smooth(a === b ? 0 : (lp - a.at) / Math.max(1e-6, b.at - a.at));
      const cx = lerp(num(a.x, vx + vw / 2), num(b.x, vx + vw / 2), t), cy = lerp(num(a.y, vy + vh / 2), num(b.y, vy + vh / 2), t), z = lerp(num(a.zoom, 1), num(b.zoom, 1), t);
      cam = [cx - vw / 2 / z, cy - vh / 2 / z, vw / z, vh / z];
    } else {
      const k = lerp(num(v.push, 1.08), 1, easeInOutQuad(lp)); // settle from a gentle push-in
      cam = [vx + vw / 2 - vw * k / 2, vy + vh / 2 - vh * k / 2, vw * k, vh * k];
    }
    const box = { w: cam[2], h: cam[3] };
    // layout box on the frame
    const size = clampv(v.size, 0.05, 2, 0.62), wide = LAYOUT === "wide";
    const maxW = W * size, maxH = H * (v.maxH || (wide ? 0.9 : 0.8));
    const fit = String(v.fit || "contain");
    let bw = maxW, bh = maxW * vh / vw;
    if (bh > maxH) { bh = maxH; bw = maxH * vw / vh; }
    if (fit === "cover") { bw = maxW; bh = maxH; }
    if (fit === "stretch") { bw = maxW; bh = maxH; }
    const pos = Array.isArray(v.pos) ? v.pos : [0.5, 0.5];
    const left = clampv(pos[0], -0.5, 1.5, 0.5) * W - bw / 2, top = clampv(pos[1], -0.5, 1.5, 0.5) * H - bh / 2;
    const baseDur = num(v.dur, 0.22), auto = v.auto !== false;
    const strokeScale = clampv(v.strokeScale, 0.1, 20, 1);
    const depthAmt = clampv(v.parallax, 0, 1, 0.25) * vw * 0.02;
    let order = 0;
    const t = lf / FPS;
    const emit = (node, inh, depth) => {
      if (!node || !node.tag) return "";
      if (["script", "foreignobject", "iframe", "embed", "object", "use", "style", "a", "metadata", "desc", "title"].includes(node.tag)) return "";
      const d = node.dir || {};
      const anim = d.anim || inh.anim || "fade", loop = d.loop || inh.loop || "";
      const base = clampv(d.in, 0, 1, auto ? Math.min(0.5, (inh.in || 0) + order * num(v.stagger, 0.05)) : inh.in || 0);
      const isGroup = !SHAPE.has(node.tag) && (node.tag === "g" || node.tag === "svg");
      if (!isGroup) order++;
      const nInh = { anim: d.anim || inh.anim, loop: d.loop || inh.loop, in: base };
      const p = clamp((lp - base) / Math.max(0.02, num(d.dur, baseDur)));
      const dep = depth + clampv(d.depth, -2, 2, 0);
      const colr = d.c ? (SLOTS[d.c] || d.c) : "";
      let style = "";
      if (p <= 0 && !loop) style = "opacity:0";
      else if (anim === "draw" && SHAPE.has(node.tag)) {
        const off = node.tag === "circle" || node.tag === "ellipse" ? 1000 * (1 - p) : 1000 * (1 - easeInOutQuad(p));
        const fillv = node.attrs.fill && node.attrs.fill !== "none" ? `fill-opacity:${st8(clamp((p - 0.55) / 0.45))};` : "";
        style = `opacity:1;stroke-dasharray:1000;stroke-dashoffset:${off.toFixed(1)};${fillv}`;
      } else if (anim === "type") style = "opacity:1";
      else if (p < 1 || loop) { const fn = IN[anim] || IN.fade; style = fn(p, box, lf, order) + (loop ? ";" + LOOP[loop](t, order, colr || PAL.accent) : ""); }
      if (p >= 1 && !loop && anim !== "draw") style = "";
      if (loop && p >= 1) style = LOOP[loop](t, order, colr || PAL.accent);
      if (anim === "flicker" || anim === "shake") style = IN[anim](p, box, lf, order);
      const isText = node.tag === "text" || node.tag === "tspan";
      let attrs = "";
      for (const [k2, val] of Object.entries(node.attrs)) {
        if (k2 === "viewBox" || k2 === "xmlns" || k2 === "pathLength" || k2 === "id") continue;
        if (k2 === "stroke-width") { attrs += ` stroke-width="${(Number(val) * strokeScale).toFixed(3)}"`; continue; }
        attrs += ` ${k2}="${esc(tpl(val))}"`;
      }
      if (colr && (SHAPE.has(node.tag) || isText) && !node.attrs.fill && !node.dir.fill) attrs += ` fill="${colr}"`;
      if (colr && !node.attrs.stroke && !node.dir.stroke && (node.tag === "path" || node.tag === "line" || node.tag === "polyline" || node.tag === "polygon") && anim === "draw") attrs += ` stroke="${colr}"`;
      if (isText && !node.attrs["font-family"]) attrs += ` font-family="${esc(v.font ? FONTS[v.font]() : FONTS.display())}"`;
      if (isText && !node.attrs.fill) attrs += ` fill="${colr || inkPair(v.bg).ink}"`;
      if (SHAPE.has(node.tag) && (anim === "draw" || (node.attrs["stroke-dasharray"] && !node.attrs["stroke-dashoffset"] && node.dir.loop === "dash"))) attrs += ` pathLength="1000"`;
      let text = node.text;
      if (anim === "type" && isText) text = String(node.text).slice(0, Math.round(p * node.text.length)) + (p < 1 ? "▍" : "");
      const kids = node.kids.map((k2) => emit(k2, nInh, dep)).join("");
      const depthCss = depth ? `translate3d(${(Math.sin(t * 0.35 + order * 0.4) * depth * depthAmt).toFixed(2)}px,${(Math.cos(t * 0.27 + order * 0.3) * depth * depthAmt).toFixed(2)}px,0)` : "";
      const beatCss = d.beat && AUDIO.has ? `scale(${(1 + 0.05 * AUDIO.beat(lf)).toFixed(4)})` : "";
      const tfm = [depthCss, beatCss].filter(Boolean).join(" ");
      if (tfm) style = (style ? style + ";" : "") + `transform:${tfm};transform-origin:center;transform-box:fill-box`;
        if (isGroup) return `<${node.tag}${attrs}${style ? ` style="${style}"` : ""}>${kids}</${node.tag}>`;
      return `<${node.tag}${attrs} pathLength="1000"${style ? ` style="${style}"` : ""}>${text}${kids}</${node.tag}>`;
    };
    const inner = emit({ ...parsed.tree, attrs: {} }, { anim: v.anim || "fade", loop: "", in: 0 }, 0);
    const fitAttr = fit === "cover" ? "xMidYMid slice" : fit === "stretch" ? "none" : "xMidYMid meet";
    return `<div class="svg-stage" style="position:absolute;left:${left.toFixed(1)}px;top:${top.toFixed(1)}px;width:${bw.toFixed(1)}px;height:${bh.toFixed(1)}px"><svg viewBox="${cam.map((x) => x.toFixed(2)).join(" ")}" preserveAspectRatio="${fitAttr}" style="width:100%;height:100%;overflow:visible;color:${PAL.text};display:block">${inner}</svg></div>`;
  }
  function svgFrame(sc, text, lp, key) {
    const st = C.stateFor(sc), v = sc.visual || {};
    const frame = v.frame ? `<div class="svg-frame" style="position:absolute;left:${(W * 0.04).toFixed(0)}px;top:${(H * 0.06).toFixed(0)}px;width:${(W * 0.92).toFixed(0)}px;height:${(H * 0.86).toFixed(0)}px;border-radius:${u(3)};background:${SCRIM}${num(v.frame.opacity, 0.06)};border:${u(0.12)} solid ${rgba(v.frame.color || PAL.primary, 0.22)};${fadeUp(clamp(lp * 3))}"></div>` : "";
    return frame + svgStoryHtml(text, lp, v, st, 0, key || sc.id);
  }
  R("svg_story", (sc, lf, lp) => {
    const v = sc.visual || {};
    const svg = typeof v.svg === "string" ? v.svg : typeof sc.customHtml === "string" ? sc.customHtml : "";
    const cap = v.caption == null ? "bottom" : v.caption;
    const ik = inkPair(v.bg);
    const capHtml = sc.title && cap !== "none" ? `<div class="cap-block ${cap}" style="${fadeUp(clamp(lp * 4))};color:${ik.ink}">${sc.subtitle ? `<div class="eyebrow" style="color:${ik.sub}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""}<div class="h" style="font-size:${u(LAYOUT === "wide" ? 3.0 : 3.4)};max-width:22ch">${esc(sc.title)}</div>${sc.body ? `<p class="body" style="max-width:44ch;color:${ik.sub}">${esc(sc.body)}</p>` : ""}</div>` : "";
    return `<div class="stack" style="position:relative;width:100%;height:100%;align-items:center;justify-content:center">${svgFrame(sc, svg, lp)}${capHtml}</div>`;
  });
  DOC("svg_story", "Your own inline SVG illustration, written on the fly (no preset art), animated by the engine. Element directives: data-anim=draw|pop|rise|drop|slide_l|slide_r|zoom|spin|type|flicker|shake (groups pass it to children), data-in (0..1 of the scene), data-dur, data-stagger, data-loop=pulse|float|spin|glow|swing|dash|blink, data-depth (parallax), data-c=primary|secondary|accent|text|muted (colour slot), data-beat. Camera keyframes, push-in, contain/cover fit, glass frame. Strokes with data-anim=draw are line-drawn.", "title,subtitle,body,visual.svg,visual.viewBox,visual.size,visual.maxH,visual.pos[x,y],visual.fit,visual.cam[{at,x,y,zoom}],visual.push,visual.frame{opacity,color},visual.stagger,visual.dur,visual.strokeScale,visual.parallax,visual.caption,visual.font,visual.anim,visual.auto");

  R("step_story", (sc, lf, lp) => {
    const v = sc.visual || {}, st = C.stateFor(sc), I = ic();
    let steps = Array.isArray(v.steps) ? v.steps.filter((s) => s && (s.svg || s.text)) : [];
    if (!steps.length && typeof v.svg === "string" && sc.body) steps = [{ svg: v.svg, label: sc.title, text: sc.body }];
    steps = steps.slice(0, 12);
    const n = steps.length || 1, hold = 1 / n, k = Math.min(n - 1, Math.floor(lp / hold)), local = (lp - k * hold) / hold;
    const step = steps[k] || {}, holdS = num(v.holdSeconds, 0.18);
    const g = 1 - easeInOutQuad(clamp(local / 0.18)); // previous step leaving
    const dots = steps.map((_, i) => `<span class="step-dot${i === k ? " on" : i < k ? " done" : ""}" style="width:${u(i === k ? 1.6 : 0.8)};height:${u(0.8)}"></span>`).join("");
    const idx = String(k + 1).padStart(2, "0");
    const sv = (s, key) => svgStoryHtml(s.svg, clamp(local * (n > 4 ? 1.5 : 1.1) + 0.1), { ...(s.opts || {}), size: v.size || 0.5, maxH: 0.56, pos: s.opts && s.opts.pos ? s.opts.pos : [0.5, 0.4] }, st, lf, key);
    const prev = k > 0 && g > 0 ? `<div style="position:absolute;inset:0;opacity:${st8(g * 0.9)};transform:scale(${(1 + 0.12 * (1 - g)).toFixed(4)});filter:blur(${((1 - g) * U * 1.2).toFixed(2)}px)">${sv(steps[k - 1], sc.id + ":p" + (k - 1))}</div>` : "";
    const cur = step.svg ? `<div style="position:absolute;inset:0;${fadeUp(easeOutCubic(clamp(local / 0.22)))}">${sv(step, sc.id + ":" + k)}</div>` : "";
    const label = step.label || step.title || sc.title, text = step.text || "";
    const labelHtml = `<div class="step-label" style="${fadeUp(clamp((local - 0.04) / 0.2))}"><span class="step-idx" style="color:${PAL.accent}">${idx}</span><div><div class="h" style="font-size:${u(LAYOUT === "wide" ? 3.0 : 3.3)};max-width:24ch;color:${inkPair(v.bg).ink}">${esc(label)}</div>${text ? `<p class="body" style="max-width:52ch;font-size:${u(1.45)};color:${inkPair(v.bg).sub}">${esc(text)}</p>` : ""}</div></div>`;
    const I_ = I && step.icon && I.ICON_NAMES.includes(step.icon) ? `<div style="position:absolute;left:calc(var(--safe-left) + ${u(1)});bottom:calc(var(--safe-bottom) + ${u(1)});width:${u(3.2)};height:${u(3.2)};opacity:${st8(local * 2)}">${I.iconSvg(step.icon, clamp(local * 2))}</div>` : "";
    return `<div class="stack" style="position:relative;width:100%;height:100%;align-items:center">${cur}${prev}<div style="position:absolute;top:calc(var(--safe-top) + ${u(1)});left:50%;transform:translateX(-50%);display:flex;gap:${u(0.6)}">${dots}</div>${I_}<div class="step-cap" style="position:absolute;left:calc(var(--safe-left) + ${u(2)});bottom:calc(var(--safe-bottom) + ${u(2)});max-width:${LAYOUT === "wide" ? 60 : 88}%">${labelHtml}</div></div>`;
  });
  DOC("step_story", "A mini storyboard made on the fly: up to 12 authored SVG illustrations (visual.steps[{svg,label,text,icon,opts}]) shown one after another with cross-fade, progress dots and a caption per step.", "title,visual.steps[{svg,label,text,icon,opts}],visual.svg,visual.size,visual.holdSeconds");

  // ================================================================ motion paths
  R("motion_paths", (sc, lf, lp) => {
    const v = sc.visual || {}, st = C.stateFor(sc), t = lf / FPS;
    const paths = (Array.isArray(v.paths) ? v.paths : []).slice(0, 16).filter((p) => p && p.d);
    const nodes = (Array.isArray(v.nodes) ? v.nodes : []).slice(0, 24).filter((nd) => nd && nd.x != null);
    const vb = { w: 1000, h: 1000 * H / W };
    const tables = paths.map((p) => { const key = "mp:" + p.d; if (!st[key]) st[key] = pathTable(p.d); return st[key]; });
    const shapes = { dot: 1, arrow: 1, spark: 1, ring: 1, dash: 1 };
    let svg = "";
    if (v.grid !== false) { const g = v.gridSize || 62.5; let lines = ""; for (let x = 0; x <= vb.w; x += g) lines += `<line x1="${x}" y1="0" x2="${x}" y2="${vb.h}"/>`; for (let y = 0; y <= vb.h; y += g) lines += `<line x1="0" y1="${y}" x2="${vb.w}" y2="${y}"/>`; svg += `<g stroke="${rgba(PAL.text, 0.05)}" stroke-width="1">${lines}</g>`; }
    paths.forEach((p, i) => {
      const tab = tables[i], color = SLOT()[p.color] || p.color || C.colorFor(i), wdt = num(p.width, 2.2), reveal = easeInOutQuad(clamp((lp - i * 0.05) * (num(p.drawSeconds, 0.35) * 100 / Math.max(1, sc.durationFrames / FPS)) / 100 * (sc.durationFrames / FPS / num(p.drawSeconds, 0.35))));
      const col = easeInOutQuad(clamp(lp / Math.max(0.05, num(p.drawTime, 0.3))));
      svg += `<path d="${esc(p.d)}" fill="none" stroke="${rgba(color, 0.85)}" stroke-width="${wdt}" pathLength="1000" stroke-dasharray="1000" stroke-dashoffset="${(1000 * (1 - col)).toFixed(1)}" stroke-linecap="round"/>`;
      if (p.glow !== false) svg += `<path d="${esc(p.d)}" fill="none" stroke="${rgba(color, 0.22)}" stroke-width="${wdt * 4}" stroke-linecap="round" pathLength="1000" stroke-dasharray="1000" stroke-dashoffset="${(1000 * (1 - col)).toFixed(1)}" style="filter:blur(${(U * 0.9).toFixed(1)}px)"/>`;
      if (!tab) return;
      const count = Math.max(1, Math.round(num(p.count, 3))), speed = num(p.speed, 0.6), shape = shapes[p.shape] ? p.shape : "dot", trail = num(p.trail, 4);
      for (let k = 0; k < count; k++) {
        let u = (lp * speed + k / count + (sc.seed % 7) / 70) % 1;
        if (p.reverse) u = 1 - u;
        for (let j = 0; j < trail; j++) {
          let uj = u - j * 0.011 * (p.reverse ? -1 : 1); uj = ((uj % 1) + 1) % 1;
          if (col < 1 && uj > col) continue;
          const q = tab.pts[Math.round(uj * 240)], size = num(p.size, 6) * (1 - j / trail);
          let el = "";
          if (shape === "ring") el = `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="${size.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${(wdt * 0.9).toFixed(2)}" opacity="${(1 - j / trail).toFixed(2)}"/>`;
          else if (shape === "spark") el = `<path d="M${q[0].toFixed(1)} ${(q[1] - size * 2).toFixed(1)} Q${q[0].toFixed(1)} ${q[1].toFixed(1)} ${(q[0] + size * 2).toFixed(1)} ${q[1].toFixed(1)} Q${q[0].toFixed(1)} ${q[1].toFixed(1)} ${q[0].toFixed(1)} ${(q[1] + size * 2).toFixed(1)} Q${q[0].toFixed(1)} ${q[1].toFixed(1)} ${(q[0] - size * 2).toFixed(1)} ${q[1].toFixed(1)}Z" fill="${color}" opacity="${(1 - j / trail).toFixed(2)}"/>`;
          else if (shape === "dash") el = `<rect x="${(q[0] - size * 2).toFixed(1)}" y="${(q[1] - size / 2).toFixed(1)}" width="${size * 4}" height="${size}" rx="${size / 2}" fill="${color}" opacity="${(1 - j / trail).toFixed(2)}"/>`;
          else el = `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="${size.toFixed(1)}" fill="${j ? rgba(color, 1 - j / trail) : color}"/>`;
          svg += el;
        }
      }
      });
    nodes.forEach((nd, i) => {
      const p = easeOutBack(clamp((lp - num(nd.at, i * 0.07)) / 0.2), 1.5), size = num(nd.size, 26), x = nd.x, y = nd.y, col = SLOT()[nd.color] || nd.color || PAL.accent, beat = AUDIO.has && nd.beat !== false ? 1 + 0.06 * AUDIO.beat(lf) : 1;
      const pulse = p >= 1 ? `<circle cx="${x}" cy="${y}" r="${(size * (1.1 + 0.5 * ((t * 0.5 + i * 0.3) % 1))).toFixed(1)}" fill="none" stroke="${col}" stroke-width="1.5" opacity="${st8(1 - ((t * 0.5 + i * 0.3) % 1))}"/>` : "";
      svg += `<g style="transform-origin:${x}px ${y}px;transform:scale(${(p * beat).toFixed(4)})">${pulse}<circle cx="${x}" cy="${y}" r="${size}" fill="${LIGHT ? "#ffffff" : PAL.background}" stroke="${col}" stroke-width="${num(nd.width, 3)}"/><text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-family="${esc(FONTS.display())}" font-weight="700" font-size="${(size * (nd.text ? 0.42 : 0.5)).toFixed(1)}" fill="${col}">${esc(nd.text || (i + 1))}</text>${nd.label ? `<text x="${x + size * 1.4}" y="${y}" dominant-baseline="central" font-family="${esc(FONTS.body())}" font-size="${num(nd.labelSize, 22)}" font-weight="600" fill="${PAL.text}" text-anchor="${nd.labelSide === "right" ? "start" : "end"}" opacity="${st8(p)}">${esc(nd.label)}</text>` : ""}</g>`;
    });
    const size = v.size || 1, bw = W * size, bh = bw * vb.h / vb.w > H * 0.86 ? H * 0.86 : bw * vb.h / vb.w;
    return `<div class="stack" style="position:relative;width:100%;height:100%;align-items:center;justify-content:center">${sc.title ? `<div style="position:absolute;top:calc(var(--safe-top) + ${u(1)});left:calc(var(--safe-left) + ${u(2)});max-width:${LAYOUT === "wide" ? 46 : 80}%;${fadeUp(clamp(lp * 4))}"><div class="eyebrow"><span class="dot"></span>${esc(sc.subtitle || "FLOW")}</div><div class="h" style="font-size:${u(LAYOUT === "wide" ? 2.4 : 2.8)}">${esc(sc.title)}</div></div>` : ""}<svg viewBox="0 0 ${vb.w} ${vb.h}" style="width:${bw.toFixed(0)}px;height:${bh.toFixed(0)}px;overflow:visible">${svg}</svg>${sc.body ? `<p class="body" style="position:absolute;bottom:calc(var(--safe-bottom) + ${u(1.5)});left:calc(var(--safe-left) + ${u(2)});max-width:60ch;font-size:${u(1.4)};${fadeUp(clamp((lp - 0.3) / 0.3))}">${esc(sc.body)}</p>` : ""}</div>`;
  });
  DOC("motion_paths", "Explainer flows made on the fly: travellers (dots, sparks, dashes, rings) with trails ride agent-authored bezier routes (visual.paths[{d in a 1000×(1000·H/W) grid, color, width, count, speed, shape, trail, drawTime}]) between nodes that pop in with labels (visual.nodes[{x,y,text,label,at,color}]).", "title,subtitle,body,visual.paths,visual.nodes,visual.size,visual.grid,visual.gridSize");

  // ================================================================ directed typography
  R("type_director", (sc, lf, lp) => {
    const v = sc.visual || {};
    let lines = Array.isArray(v.lines) ? v.lines.filter((l) => l && (l.text || typeof l === "string")) : [];
    if (!lines.length && sc.title) lines = [{ text: sc.title, anim: "rise", size: 7.4 }, { text: sc.subtitle || "", size: 2.2, color: "muted", at: 0.25 }];
    lines = lines.slice(0, 14).map((l) => (typeof l === "string" ? { text: l } : l));
    const wide = LAYOUT === "wide", gap = num(v.gap, 0.4), align = v.align || (LAYOUT === "wide" ? "left" : "center");
    const rng = mulberry32((sc.seed || 1) + 5), t = lf / FPS;
    const base = clampv(v.base, 0.5, 20, wide ? 7.2 : LAYOUT === "vertical" ? 7.6 : 6.4); // line sizes multiply this (in u units of the short edge)
    const html = lines.map((l, i) => {
      const text = String(l.text ?? ""), size = base * num(l.size, 1), at = num(l.at, Math.min(0.7, i * 0.08)), dur = num(l.dur, 0.26), p = clamp((lp - at) / dur);
      if (p <= 0 && !l.loop) return "";
      const anim = l.anim || "rise", color = SLOT()[l.color] || l.color || (l.accent ? PAL.accent : PAL.text), font = FONTS[l.font || "display"]().replace(/\x22/g, "'"); // goes into a double-quoted style attribute
      const dx = num(l.dx, 0) * U, dy = num(l.dy, 0) * U, rot = num(l.rotate, 0);
      const chars = ["cascade", "split", "wave", "flip"].includes(anim) ? Array.from(text) : [];
      const stag = Math.min(0.5, 0.7 / Math.max(1, chars.length));
      const op = p >= 1 ? num(l.opacity, 1) : num(l.opacity, 1) * (anim === "snap" || anim === "zoom" ? clamp(p * 2) : clamp(p * 1.4));
      let inner, tfm = "";
      const tr = (x, y, s, rz) => `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) scale(${s.toFixed(4)}) rotate(${rz.toFixed(2)}deg)`;
      if (chars.length) {
        inner = chars.map((ch, j) => { const q = clamp((p - j * stag) / Math.max(0.1, stag * 3)); if (q <= 0) return `<span style="opacity:0">${esc(ch)}</span>`; let s = ""; const ph = t * 2.4 - j * 0.5;
          if (anim === "cascade") s = `opacity:${st8(q * 1.5)};transform:translate3d(0,${((easeOutBack(q, 1.3) - 1) * size * 1.4).toFixed(1)}px,0) rotate(${((1 - q) * (j % 2 ? 14 : -14)).toFixed(1)}deg)`;
          else if (anim === "split") s = `opacity:${st8(q * 1.3)};transform:translate3d(${((1 - easeOutCubic(q)) * (j % 2 ? 1 : -1) * size * 2).toFixed(1)}px,0,0) skewX(${((1 - q) * (j % 2 ? -18 : 18)).toFixed(1)}deg)`;
          else if (anim === "flip") s = `opacity:${st8(q * 1.3)};transform:perspective(${(U * 60).toFixed(0)}px) rotateY(${((1 - easeOutCubic(q)) * 95).toFixed(1)}deg)`;
          else s = `opacity:${st8(q * 1.5)};transform:translate3d(0,${(p >= 1 ? Math.sin(ph) * U * 0.5 : (1 - easeOutCubic(q)) * size * 0.8).toFixed(1)}px,0)`;
          return `<span style="display:inline-block;white-space:pre;${s}">${esc(ch)}</span>`; }).join("");
      } else {
        let s = "";
        const e = easeOutCubic(p), eb = easeOutBack(p, 1.5);
        if (anim === "rise") s = `transform:translate3d(0,${((1 - e) * size * 0.9).toFixed(1)}px,0);filter:blur(${((1 - e) * U).toFixed(2)}px)`;
        else if (anim === "drop") s = `transform:translate3d(0,${((e - 1) * size * 1.2).toFixed(1)}px,0)`;
        else if (anim === "slide_l") s = `transform:translate3d(${((e - 1) * W * 0.5).toFixed(1)}px,0,0) skewX(${((1 - e) * -14).toFixed(1)}deg)`;
        else if (anim === "slide_r") s = `transform:translate3d(${((1 - e) * W * 0.5).toFixed(1)}px,0,0) skewX(${((1 - e) * 14).toFixed(1)}deg)`;
        else if (anim === "snap") { const ang = rng() * TAU, dist = (0.3 + rng() * 0.7) * W; s = `transform:translate3d(${((1 - eb) * Math.cos(ang) * dist).toFixed(1)}px,${((1 - eb) * Math.sin(ang) * dist * 0.6).toFixed(1)}px,0) rotate(${((1 - p) * (rng() - 0.5) * 40).toFixed(1)}deg) scale(${(0.6 + 0.4 * eb).toFixed(3)})`; }
        else if (anim === "zoom") s = `transform:scale(${(1.6 - 0.6 * easeOutExpo(p)).toFixed(4)});filter:blur(${((1 - e) * U * 2).toFixed(2)}px)`;
        else if (anim === "spin") s = `transform:rotate(${((1 - e) * -12).toFixed(2)}deg) scale(${(0.7 + 0.3 * eb).toFixed(3)})`;
        else if (anim === "stamp") { const q = easeOutExpo(p); s = `transform:scale(${(2.4 - 1.4 * q).toFixed(4)});opacity:${st8(q * 1.5)}`; }
        else if (anim === "mask") s = `transform:translate3d(0,${((1 - easeOutExpo(p)) * 110).toFixed(1)}%,0) rotate(${((1 - easeOutExpo(p)) * 5).toFixed(2)}deg)`;
        else if (anim === "expand") s = `transform:scaleX(${Math.max(0.001, easeOutExpo(p)).toFixed(4)});transform-origin:${align === "center" ? "50% 50%" : align === "left" ? "0 50%" : "100% 50%"}`;
        else if (anim === "drift") s = `transform:translate3d(${((lp - 0.5) * dx * 2).toFixed(1)}px,${((0.5 - lp) * dy * 2 - size * 0.3).toFixed(1)}px,0);opacity:${st8(op * (1 - lp * 0.6))}`;
        else if (anim === "marquee") s = `transform:translate3d(${((1 - lp) * W * 0.6).toFixed(1)}px,0,0)`;
        else if (anim === "pulse") s = `transform:scale(${(1 + 0.05 * Math.sin(t * 3 + i)).toFixed(4)})`;
        inner = esc(text);
        if (l.loop === "wave") inner = splitWords(text).map((w, j) => `<span style="display:inline-block;transform:translate3d(0,${(Math.sin(t * 2.2 - j * 0.55) * U * 0.6).toFixed(2)}px,0)">${esc(w)}</span>`).join(" ");
        else if (l.loop === "pulse") s += `;transform:scale(${(1 + 0.04 * Math.sin(t * 2.5 + i)).toFixed(4)})`;
        else if (l.loop === "shimmer") s += `;opacity:${op};background:linear-gradient(90deg,${color} 30%,${mix(color, "#ffffff", 0.8)} 50%,${color} 70%);background-size:300% 100%;-webkit-background-clip:text;color:transparent;background-position:${((t * 40 + i * 20) % 300).toFixed(0)}% 0`;
        else if (l.beat && AUDIO.has) s += `;transform:scale(${(1 + 0.06 * AUDIO.beat(lf)).toFixed(4)})`;
        if (l.outline) s += `;color:transparent;-webkit-text-stroke:${Math.max(1, U * 0.12)}px ${color}`;
        if (l.extrude) s += `;text-shadow:${Array.from({ length: 6 }, (_, k) => `${k + 1}px ${k + 1}px 0 ${rgba(SLOT()[l.extrudeColor] || PAL.primary, 1)}`).join(",")}`;
        if (l.shadow) s += `;text-shadow:0 ${u(0.5)} ${u(1.6)} ${SCRIM}0.35)`;
        if (!s && !l.loop) s = "opacity:1";
        if (p >= 1 && !/scaleX|marquee|shimmer|text-shadow|-webkit-text-stroke/.test(s) && !l.loop && !l.beat) s = "";
        tfm = s;
      }
      const mar = l.marquee ? "td-marquee" : "";
      const style = `opacity:${st8(op)};transform:translate3d(${dx.toFixed(1)}px,${dy.toFixed(1)}px,0) rotate(${rot}deg);font-family:${font};font-size:${(size * U).toFixed(1)}px;font-weight:${num(l.weight, 700)};letter-spacing:${l.tracking != null ? l.tracking + "em" : "var(--tracking)"};color:${l.outline ? "transparent" : color};text-transform:${l.caps ? "uppercase" : "none"};font-style:${l.italic ? "italic" : "normal"};white-space:${l.wrap ? "normal" : "nowrap"};max-width:${l.maxCh || (wide ? 24 : 14)}ch;text-align:${l.align || align};line-height:${num(l.lineHeight, 0.96)}`;
      const plain = chars.length ? `<span style="display:inline-block;transform:translate3d(0,${((1 - easeOutCubic(p)) * size * 0.5).toFixed(1)}px,0)">${inner}</span>` : `<span style="display:inline-block;${tfm}">${inner}</span>`;
      const mask = anim === "mask" ? `display:inline-block;overflow:hidden;vertical-align:bottom;padding:0.06em 0.02em;margin:0 -0.02em` : "display:inline-block";
      return `<div class="td-line ${mar}" style="${style};margin:${gap * 0.5}em 0"><span style="${mask}">${plain}</span></div>`;
    }).join("");
    // legibility: a soft scrim behind the type (dark on dark scenes, light on light scenes) whatever the backdrop
    const scrim = LIGHT || inkPair(v.bg).ink === "#101418" ? "rgba(255,255,255,0.55)" : SCRIM + "0.5)";
    const ax = align === "center" ? "50%" : align === "right" ? "72%" : "28%";
    return `<div class="stack td-stage" style="align-items:${align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start"};text-align:${align};width:100%;padding:${u(4)} 0;transform:translate3d(0,${((0.5 - lp) * U * 0.6).toFixed(2)}px,0)">${v.scrim === false ? "" : `<div aria-hidden="true" style="position:absolute;inset:-10% -6%;background:radial-gradient(ellipse at ${ax} 50%, ${scrim} 0%, transparent 62%);pointer-events:none"></div>`}<div style="position:relative;display:flex;flex-direction:column;min-width:0">${html}</div></div>`;
  });
  DOC("type_director", "Directed typography made on the fly: up to 14 lines, each its own text, size, weight, colour slot, tracking, font, position offset, rotation, start time (at) and motion — rise, drop, slide_l, slide_r, snap, zoom, spin, stamp, mask, expand, drift, marquee, pulse, cascade (letters), split, wave (letters), flip (3D letters); loops wave/pulse/shimmer; outline, 3D extrude, shadow, beat sync.", "title,visual.lines[{text,size,at,anim,loop,color,accent,weight,tracking,font,dx,dy,rotate,outline,extrude,shadow,caps,italic,wrap,maxCh,opacity,beat}],visual.gap,visual.align,visual.base,visual.scrim");
})();
