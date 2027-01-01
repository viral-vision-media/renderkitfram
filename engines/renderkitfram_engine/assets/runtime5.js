/* renderkitfram runtime v5 — CONCEPT SCENES: animated pictograms (icons that draw themselves and come alive),
 * isotype charts, bar races, journey maps, icon grids and an expressive blob mascot. Every frame is a pure
 * function of the frame index (seeded, no timers). Loaded after runtime.js / 3 / 4; registers on __RKF_CORE__. */
(() => {
  "use strict";
  const C = window.__RKF_CORE__;
  if (!C) return;
  const { W, H, U, FPS, PAL, LAYOUT, LIGHT, clamp, lerp, easeOutCubic, easeInOutQuad, easeOutExpo, easeOutBack, easeInOutCubic, mulberry32, hashFrame, rgba, esc, fmtNum, u, fs, kineticWords, fadeUp, splitWords, AUDIO } = C;
  const R = C.register, DOC = C.doc;
  const TAU = Math.PI * 2, D = Math.PI / 180;
  const COL = (i) => [PAL.text, PAL.primary, PAL.secondary, PAL.accent][((i | 0) % 4 + 4) % 4];
  const num = (v, d) => (v == null || isNaN(Number(v)) ? d : Number(v));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "sans-serif";
  const FONT = { display: () => css("--display"), body: () => css("--body"), mono: () => css("--mono") };
  const font = (wgt, size, fam) => `${wgt} ${(size * U).toFixed(2)}px ${(FONT[fam] || FONT.display)()}`;
  const beat = (sc, lf) => (AUDIO.has ? AUDIO.beat(sc.startFrame + lf) : 0);
  const lvl = (sc, lf) => (AUDIO.has ? AUDIO.level(sc.startFrame + lf) : 0);

  // ------------------------------------------------------------ registration with side captions
  function caption(sc, lp, o = {}) {
    const p = clamp((lp - (o.delay || 0)) / (o.dur || 0.34));
    const pos = o.pos || "bottom";
    const size = num(o.size, fs(5.0, 5.4, 4.6, 4.8));
    const scrim = pos === "bottom" ? "linear-gradient(0deg, rgba(0,0,0,0.6), rgba(0,0,0,0))" : pos === "top" ? "linear-gradient(180deg, rgba(0,0,0,0.6), rgba(0,0,0,0))" : "none";
    return `<div class="cap-block ${pos}"><div class="cap-scrim" style="background:${LIGHT ? scrim.replace(/0,0,0/g, "255,255,255") : scrim}"></div><div class="stack">${sc.subtitle ? `<div class="eyebrow" style="${fadeUp(p * 1.2)}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""}${sc.title ? `<div class="h" style="font-size:${u(size)};max-width:${LAYOUT === "wide" ? 24 : 16}ch">${kineticWords(splitWords(sc.title), p, { rise: 1.6 })}</div>` : ""}${sc.body ? `<p class="body" style="${fadeUp(clamp((p - 0.15) / 0.3))};max-width:${LAYOUT === "wide" ? 60 : 40}ch">${esc(sc.body)}</p>` : ""}</div></div>`;
  }
  function concept(kind, desc, params, draw, opts = {}) {
    DOC(kind, desc, params, opts.libs || []);
    R(kind, (sc, lf, lp, en, st) => {
      // a scene that asks for a top caption gets it (isotype and bar-race charts draw across the full width below it);
      // the old line mapped every wide layout to a left-hand caption, which the rows then ran underneath
      const side = opts.cap === "top" ? "top" : LAYOUT === "wide" ? (opts.cap === "right" ? "right" : "left") : "bottom";
      st.capOpts = { pos: side, delay: 0.12, size: opts.capSize || fs(4.6, 5.0, 4.4, 4.6) };
      st.after = () => { st.canvas = C.content.querySelector(".full-wrap canvas"); st.ctx = st.canvas.getContext("2d"); st.capEl = C.content.querySelector(".full-wrap .cap-block"); };
      st.frame = (lf2, lp2) => {
        const canvas = st.canvas; if (!canvas) return;
        const ctx = st.ctx;
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1; ctx.filter = "none"; ctx.setLineDash([]);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        try { draw(ctx, sc, lf2, lp2, st, canvas); } catch (e) { window.__RKF_ERRORS__.push(`${kind}: ${e && (e.stack || e.message)}`); }
        if (st.capEl && st.capOpts) { st.capEl.outerHTML = caption(sc, lp2, st.capOpts); st.capEl = C.content.querySelector(".full-wrap .cap-block"); }
      };
      const scale = clamp(num(sc.visual.renderScale, opts.scale || 1), 0.1, 1);
      const cw = Math.max(2, Math.round(W * scale)), ch = Math.max(2, Math.round(H * scale));
      return `<div class="full-wrap"><canvas class="full gen-canvas ${kind}" width="${cw}" height="${ch}"></canvas>${caption(sc, lp, st.capOpts)}</div>`;
    }, { live: false });
  }
  /** Canvas area left free by the caption. */
  function area() { return LAYOUT === "wide" ? { x: W * 0.54, y: U * 8, w: W * 0.42, h: H - U * 12 } : { x: W * 0.08, y: U * 7, w: W * 0.84, h: H * (LAYOUT === "vertical" ? 0.5 : 0.5) }; }

  // ------------------------------------------------------------ pictogram engine
  // ops: l(x1,y1,x2,y2) r(x,y,w,h) c(cx,cy,r) a(cx,cy,r,a0,a1) p(x0,y0,x1,y1…) e(cx,cy,rx,ry) — filled variants with f, colour index as last digit of the type
  function parseOp(op) { const m = /^([lrcaep])(f?)([123]?)$/.exec(op[0]); return { type: m[1], fill: m[2] === "f", ci: m[3] ? Number(m[3]) : 0, args: op.slice(1).map(Number) }; }
  function opPath(ctx, o) {
    const a = o.args;
    ctx.beginPath();
    if (o.type === "l") { ctx.moveTo(a[0], a[1]); ctx.lineTo(a[2], a[3]); return Math.hypot(a[2] - a[0], a[3] - a[1]); }
    if (o.type === "r") { const [x, y, w, h, r] = a; if (r) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h); return 2 * (w + h) + (r ? 0 : 0); }
    if (o.type === "c") { ctx.arc(a[0], a[1], a[2], 0, TAU); return TAU * a[2]; }
    if (o.type === "a") { ctx.arc(a[0], a[1], a[2], a[3] * D, a[4] * D); return Math.abs(a[4] - a[3]) * D * a[2]; }
    if (o.type === "p") { ctx.moveTo(a[0], a[1]); let len = 0; for (let i = 2; i < a.length; i += 2) { len += Math.hypot(a[i] - a[i - 2], a[i + 1] - a[i - 1]); ctx.lineTo(a[i], a[i + 1]); } return len || 1; }
    ctx.ellipse(a[0], a[1], a[2], a[3], 0, 0, TAU); return TAU * (a[2] + a[3]) / 2;
  }
  /** Draw a pictogram at (x, y) with side `size`; `p` 0..1 draws it stroke by stroke, `fillP` fades its fills. */
  function drawIcon(ctx, name, x, y, size, p, opts = {}) {
    const def = ICONS[name] || ICONS.star;
    const s = size / 100, ops = def.o, n = ops.length, k = p * (n + 0.6);
    const lw = opts.lw || 3.2, mono = Boolean(opts.mono); // box units: the context is scaled by s
    const colorOf = (ci) => (mono ? PAL.muted : COL(ci));
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s); ctx.lineWidth = lw; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.globalAlpha = opts.alpha == null ? 1 : opts.alpha;
    for (let i = 0; i < n; i++) {
      const local = clamp(k - i); if (local <= 0) break;
      const o = parseOp(ops[i]);
      if (o.type === "l") { const a = o.args, q = easeOutCubic(local); ctx.strokeStyle = colorOf(o.ci); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(lerp(a[0], a[2], q), lerp(a[1], a[3], q)); ctx.stroke(); if (local >= 1 && o.fill) {} continue; }
      const len = opPath(ctx, o);
      if (o.fill) { ctx.globalAlpha = (opts.alpha == null ? 1 : opts.alpha) * clamp((p - 0.72) / 0.2) * (opts.fillAlpha ?? 0.9); ctx.fillStyle = colorOf(o.ci); ctx.fill(); ctx.globalAlpha = opts.alpha == null ? 1 : opts.alpha; continue; }
      ctx.strokeStyle = colorOf(o.ci);
      if (local < 1) { ctx.setLineDash([len * easeOutCubic(local), len * 2]); ctx.lineDashOffset = 0; }
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (mono) ctx.globalAlpha *= 0.6;
    if (def.life && p > 0.6 && !mono) def.life(ctx, (p - 0.6) / 0.4, opts.t || 0, s, lw, opts);
    ctx.restore();
  }
  // life animations: extra moving parts drawn on top of the pictogram (coordinates in the 0..100 box)
  const L = {
    flame: (ctx, q, t, s, lw, o) => { const f = 0.8 + 0.4 * Math.abs(Math.sin(t * 23)); ctx.fillStyle = COL(3); ctx.globalAlpha *= 0.85 * q; ctx.beginPath(); ctx.moveTo(40, 72); ctx.quadraticCurveTo(50, 72 + 26 * f, 60, 72); ctx.closePath(); ctx.fill(); ctx.fillStyle = COL(1); ctx.beginPath(); ctx.moveTo(44, 72); ctx.quadraticCurveTo(50, 72 + 14 * f, 56, 72); ctx.closePath(); ctx.fill(); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
    smoke: (ctx, q, t, s, lw, o) => { for (let i = 0; i < 4; i++) { const ph = (t * 0.5 + i * 0.25) % 1; ctx.globalAlpha = (1 - ph) * 0.45 * q; ctx.fillStyle = COL(0); ctx.beginPath(); ctx.arc(50 + Math.sin(ph * 5 + i) * 8, 84 + ph * 22, 4 + ph * 7, 0, TAU); ctx.fill(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
    sparks: (ctx, q, t, s, lw, o) => { for (let i = 0; i < 7; i++) { const h = hashFrame(Math.floor(t * FPS), i * 7); if (h < 0.45) continue; ctx.globalAlpha = q * (0.4 + 0.6 * h) * (o.alpha ?? 1); ctx.fillStyle = COL(3); const px = 20 + h * 60, py = 40 + hashFrame(Math.floor(t * FPS) + 1, i) * 40; ctx.fillRect(px - 1.2, py - 1.2, 2.4, 2.4); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
    pulse: (ctx, q, t, s, lw, o, cx = 50, cy = 50, r0 = 26) => { for (let i = 0; i < 2; i++) { const ph = ((t * 0.45 + i * 0.5) % 1); ctx.globalAlpha = (1 - ph) * 0.5 * q; ctx.strokeStyle = COL(1); ctx.lineWidth = lw * (1 - ph * 0.6); ctx.beginPath(); ctx.arc(cx, cy, r0 + ph * 24, 0, TAU); ctx.stroke(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; },
    rays: (ctx, q, t, s, lw, o, cx = 50, cy = 42, r0 = 28, n = 8, len = 12) => { ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 0.8; for (let i = 0; i < n; i++) { const a = i / n * TAU + t * 0.25; const on = 0.55 + 0.45 * Math.sin(t * 4 + i); ctx.globalAlpha = q * on * (o.alpha ?? 1); ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); ctx.lineTo(cx + Math.cos(a) * (r0 + len * on), cy + Math.sin(a) * (r0 + len * on)); ctx.stroke(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; },
    blink: (ctx, q, t, s, lw, o) => { const b = hashFrame(Math.floor(t * FPS / 6), 3) > 0.93 ? 0.15 : 1; if (b < 1) { ctx.fillStyle = COL(0); ctx.globalAlpha = (o.alpha ?? 1) * 0.9; for (const x of [40, 60]) { ctx.fillRect(x - 5.5, 45 - 5 * b, 11, 10 * b); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } },
    beat: (ctx, q, t, s, lw, o) => { const k = 1 + 0.06 * Math.sin(t * 6) * q; ctx.setTransform(ctx.getTransform()); ctx.translate(50, 52); ctx.scale(k, k); ctx.translate(-50, -52); },
    travel: (ctx, q, t, s, lw, o, pts, speed) => { ctx.fillStyle = COL(3); for (let i = 0; i < pts.length; i++) { const [ax, ay, bx, by] = pts[i], ph = (t * speed + i * 0.37) % 1; ctx.globalAlpha = (o.alpha ?? 1) * q; ctx.beginPath(); ctx.arc(lerp(ax, bx, ph), lerp(ay, by, ph), 2.6, 0, TAU); ctx.fill(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
    grow: (ctx, q, t, s, lw, o, bars) => { bars.forEach(([x, h], i) => { const kk = easeOutBack(clamp(q * 1.4 - i * 0.18)); ctx.fillStyle = [COL(1), COL(2), COL(3)][i % 3]; ctx.globalAlpha = (o.alpha ?? 1) * 0.9; ctx.fillRect(x, 85 - h * kk, 9, h * kk); }); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
    bubbles: (ctx, q, t, s, lw, o, x0, y0, y1) => { ctx.fillStyle = COL(1); for (let i = 0; i < 5; i++) { const ph = (t * 0.35 + i * 0.2) % 1; ctx.globalAlpha = (1 - ph) * 0.7 * q * (o.alpha ?? 1); ctx.beginPath(); ctx.arc(x0 + Math.sin(ph * 6 + i) * 5, lerp(y0, y1, ph), 1.4 + i * 0.4, 0, TAU); ctx.fill(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
    led: (ctx, q, t, s, lw, o, pts) => { pts.forEach(([x, y], i) => { const on = Math.sin(t * 3 + i * 2) > -0.2; ctx.fillStyle = COL(on ? 3 : 0); ctx.globalAlpha = (o.alpha ?? 1) * (on ? 1 : 0.35); ctx.beginPath(); ctx.arc(x, y, 2.4, 0, TAU); ctx.fill(); }); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
    bars: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(1); for (let i = 0; i < 5; i++) { const h = 6 + 12 * Math.abs(Math.sin(t * (5 + i * 1.3) + i)); ctx.globalAlpha = (o.alpha ?? 1) * 0.8; ctx.fillRect(36 + i * 7, 50 - h / 2, 4, h); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
    float: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 0.8; for (let i = 0; i < 3; i++) { const ph = (t * 0.5 + i * 0.33) % 1; ctx.globalAlpha = (1 - ph) * 0.7 * q * (o.alpha ?? 1); ctx.beginPath(); ctx.arc(84, 40, 6 + ph * 14, -50 * D, 50 * D); ctx.stroke(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; },
    sway: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(2); for (let i = 0; i < 2; i++) { const x = 12 + i * 76 + Math.sin(t * 0.8 + i * 2) * 6; ctx.globalAlpha = (o.alpha ?? 1) * 0.7; ctx.beginPath(); ctx.ellipse(x, 18 + i * 8, 12, 5, 0, 0, TAU); ctx.fill(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; },
  };
  const ICONS = {
    building: { o: [["r", 22, 12, 56, 78], ["l", 22, 32, 78, 32], ["l", 22, 52, 78, 52], ["l", 22, 72, 78, 72], ["l", 50, 12, 50, 2], ["rf1", 31, 19, 8, 8], ["rf1", 46, 19, 8, 8], ["rf1", 61, 19, 8, 8], ["rf2", 31, 39, 8, 8], ["rf2", 61, 39, 8, 8], ["rf3", 46, 59, 8, 8], ["rf3", 31, 59, 8, 8], ["rf1", 61, 59, 8, 8], ["rf3", 46, 79, 8, 9]], life: (ctx, q, t, s, lw, o) => { [[35, 23], [50, 23], [65, 23], [35, 43], [65, 43], [50, 63], [35, 63], [65, 63]].forEach(([x, y], i) => { const on = Math.sin(t * 2.4 + i * 1.9) > 0.2; if (!on) { ctx.fillStyle = COL(0); ctx.globalAlpha = (o.alpha ?? 1) * 0.55; ctx.fillRect(x - 4, y - 4, 8, 8); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } }); } },
    construction: { o: [["r", 14, 52, 44, 38], ["l", 14, 68, 58, 68], ["rf1", 20, 58, 6, 6], ["rf1", 32, 58, 6, 6], ["rf1", 44, 58, 6, 6], ["l", 82, 92, 82, 12], ["l", 82, 12, 26, 12], ["l", 90, 22, 74, 22], ["l", 82, 12, 60, 26], ["l", 60, 12, 34, 26], ["l", 26, 12, 22, 92], ["l", 50, 12, 50, 40], ["r", 45, 40, 10, 8]], life: (ctx, q, t, s, lw, o) => { L.sparks(ctx, q, t, s, lw, o); ctx.strokeStyle = COL(3); ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(50, 48); ctx.lineTo(50, 52 + 6 * Math.abs(Math.sin(t * 1.5))); ctx.stroke(); } },
    rocket: { o: [["p", 50, 4, 66, 38, 66, 70, 34, 70, 34, 38, 50, 4], ["c", 50, 38, 7], ["l", 34, 52, 20, 74, 34, 70], ["l", 66, 52, 80, 74, 66, 70], ["l", 40, 70, 60, 70], ["rf3", 40, 88, 20, 3]], life: (ctx, q, t, s, lw, o) => { L.flame(ctx, q, t, s, lw, o); L.smoke(ctx, q, t, s, lw, o); } },
    gear: { o: [["c1", 50, 50, 24], ["c", 50, 50, 9], ...Array.from({ length: 8 }, (_, i) => { const a = i * 45 * D; return ["l", 50 + Math.cos(a) * 24, 50 + Math.sin(a) * 24, 50 + Math.cos(a) * 33, 50 + Math.sin(a) * 33]; })], spin: 0.35 },
    robot: { o: [["r", 24, 28, 52, 38, 8], ["c", 50, 18, 4], ["l", 50, 22, 50, 28], ["r", 32, 70, 36, 20, 5], ["l", 32, 80, 24, 80], ["l", 68, 80, 76, 80], ["l", 24, 80, 24, 70], ["l", 76, 80, 76, 70], ["cf", 39, 46, 5], ["cf", 61, 46, 5], ["l", 42, 58, 58, 58]], life: (ctx, q, t, s, lw, o) => { L.blink(ctx, q, t, s, lw, o); L.led(ctx, q, t, s, lw, o, [[50, 18]]); } },
    brain: { o: [["a", 40, 50, 24, 110, 250], ["a", 40, 50, 24, 290, 70], ["a", 60, 50, 24, 70, 250], ["a", 60, 50, 24, 290, 110], ["l", 50, 26, 50, 74], ["p", 30, 40, 38, 44, 32, 52, 40, 58], ["p", 70, 40, 62, 44, 68, 52, 60, 58], ["l", 28, 62, 36, 66], ["l", 72, 62, 64, 66]], life: (ctx, q, t, s, lw, o) => { L.pulse(ctx, q, t, s, lw, o, 40 + 20 * (Math.sin(t * 2) > 0 ? 1 : 0), 50, 30); } },
    network: { o: [["c", 50, 50, 9], ...Array.from({ length: 6 }, (_, i) => { const a = i * 60 * D - 90 * D; return ["l", 50, 50, 50 + Math.cos(a) * 34, 50 + Math.sin(a) * 34]; }), ...Array.from({ length: 6 }, (_, i) => { const a = i * 60 * D - 90 * D; return ["c" + (1 + i % 3), 50 + Math.cos(a) * 34, 50 + Math.sin(a) * 34, 6]; })], life: (ctx, q, t, s, lw, o) => L.travel(ctx, q, t, s, lw, o, Array.from({ length: 6 }, (_, i) => { const a = i * 60 * D - 90 * D; return [50, 50, 50 + Math.cos(a) * 34, 50 + Math.sin(a) * 34]; }), 0.5) },
    chip: { o: [["r", 30, 30, 40, 40, 3], ["r1", 40, 40, 20, 20], ...[0, 1, 2, 3].flatMap((i) => [["l", 38 + i * 8, 30, 38 + i * 8, 18], ["l", 38 + i * 8, 70, 38 + i * 8, 82], ["l", 30, 38 + i * 8, 18, 38 + i * 8], ["l", 70, 38 + i * 8, 82, 38 + i * 8]])], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(3); ctx.globalAlpha = (o.alpha ?? 1) * (0.35 + 0.35 * Math.sin(t * 4)) * q; ctx.fillRect(40, 40, 20, 20); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } },
    cloud: { o: [["a", 36, 56, 16, 90, 270], ["a", 58, 40, 20, 180, 20], ["a", 74, 56, 14, 270, 90], ["l", 20, 70, 88, 70], ["l", 88, 70, 88, 56], ["l", 20, 70, 20, 56]], life: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(1); ctx.lineWidth = lw * 0.8; for (let i = 0; i < 4; i++) { const ph = (t * 0.8 + i * 0.25) % 1; ctx.globalAlpha = (o.alpha ?? 1) * (1 - ph) * q; ctx.beginPath(); ctx.moveTo(30 + i * 14, 76 + ph * 16); ctx.lineTo(30 + i * 14, 84 + ph * 16); ctx.stroke(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    server: { o: [["r", 22, 18, 56, 18, 3], ["r", 22, 41, 56, 18, 3], ["r", 22, 64, 56, 18, 3], ["l", 50, 27, 70, 27], ["l", 50, 50, 70, 50], ["l", 50, 73, 70, 73], ["cf3", 31, 27, 2.5], ["cf3", 31, 50, 2.5], ["cf3", 31, 73, 2.5]], life: (ctx, q, t, s, lw, o) => L.led(ctx, q, t, s, lw, o, [[31, 27], [31, 50], [31, 73]]) },
    growth: { o: [["l", 14, 12, 14, 88], ["l", 14, 88, 90, 88], ["p", 20, 70, 36, 56, 50, 62, 84, 24], ["p", 84, 24, 70, 26], ["p", 84, 24, 82, 38], ["l", 22, 88, 22, 88]], life: (ctx, q, t, s, lw, o) => L.grow(ctx, q, t, s, lw, o, [[24, 14], [38, 22], [52, 34], [66, 50], [80, 64]]) },
    money: { o: [["c3", 50, 50, 32], ["p1", 58, 34, 42, 34, 42, 46, 58, 46, 58, 66, 42, 66], ["l1", 50, 26, 50, 34], ["l1", 50, 66, 50, 74]], flip: 0.6 },
    cart: { o: [["p", 8, 16, 20, 16, 30, 62, 78, 62, 88, 28, 26, 28], ["c", 38, 82, 6], ["c", 72, 82, 6], ["l", 46, 40, 70, 40]], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(3); for (let i = 0; i < 2; i++) { ctx.globalAlpha = (o.alpha ?? 1) * q; ctx.fillRect(50 + i * 10, 36 + Math.sin(t * 3 + i) * 1.5, 6, 6); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } },
    truck: { o: [["r", 8, 30, 46, 36, 3], ["p", 54, 40, 72, 40, 84, 52, 84, 66, 54, 66], ["l", 54, 66, 54, 40], ["c", 24, 74, 8], ["c", 70, 74, 8], ["l", 60, 44, 72, 44], ["l", 8, 66, 16, 66], ["l", 32, 66, 62, 66]], life: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 0.7; for (const [cx, cy] of [[24, 74], [70, 74]]) { const a = t * 6; ctx.globalAlpha = (o.alpha ?? 1) * q; ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * 5, cy + Math.sin(a) * 5); ctx.lineTo(cx - Math.cos(a) * 5, cy - Math.sin(a) * 5); ctx.stroke(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    plane: { o: [["p", 6, 58, 44, 50, 66, 14, 78, 14, 62, 52, 90, 56, 94, 66, 56, 62, 24, 80, 8, 74, 22, 60]], life: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(2); ctx.lineWidth = lw * 0.6; ctx.globalAlpha = (o.alpha ?? 1) * 0.6 * q; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(0, 72); ctx.lineTo(20, 66); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    satellite: { o: [["r", 42, 42, 16, 16, 3], ["r", 8, 45, 26, 10], ["l", 21, 45, 21, 55], ["l", 14, 45, 14, 55], ["l", 28, 45, 28, 55], ["r", 66, 45, 26, 10], ["l", 79, 45, 79, 55], ["l", 72, 45, 72, 55], ["l", 86, 45, 86, 55], ["l", 58, 42, 58, 30], ["a", 58, 26, 6, 0, 180], ["l", 34, 45, 42, 50]], life: (ctx, q, t, s, lw, o) => L.float(ctx, q, t, s, lw, o) },
    planet: { o: [["c1", 50, 50, 24], ["a", 50, 50, 40, 200, 340], ["e", 50, 50, 44, 14], ["c3", 38, 42, 4], ["c3", 58, 56, 3]], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(0); for (let i = 0; i < 3; i++) { const tw = 0.4 + 0.6 * Math.abs(Math.sin(t * 2 + i * 2)); ctx.globalAlpha = (o.alpha ?? 1) * tw * q; ctx.beginPath(); ctx.arc(14 + i * 32, 10 + (i % 2) * 80, 1.6, 0, TAU); ctx.fill(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } },
    telescope: { o: [["l", 50, 56, 34, 90], ["l", 50, 56, 66, 90], ["l", 50, 56, 50, 90], ["l", 40, 60, 76, 18], ["l", 34, 50, 68, 8], ["l", 68, 8, 76, 18], ["l", 40, 60, 34, 50], ["l", 28, 34, 16, 20]], life: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 0.7; for (let i = 0; i < 3; i++) { const ph = (t * 0.6 + i * 0.33) % 1; ctx.globalAlpha = (o.alpha ?? 1) * (1 - ph) * q; ctx.beginPath(); ctx.arc(22, 28, 4 + ph * 10, -70 * D, -110 * D + 0.01); ctx.stroke(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    flask: { o: [["l", 42, 10, 42, 34], ["l", 58, 10, 58, 34], ["l", 42, 34, 18, 84], ["l", 58, 34, 82, 84], ["l", 18, 84, 82, 84], ["l", 38, 10, 62, 10], ["l", 23, 70, 77, 70]], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(1); ctx.globalAlpha = (o.alpha ?? 1) * 0.35 * q; ctx.beginPath(); ctx.moveTo(23, 70); ctx.lineTo(77, 70); ctx.lineTo(82, 84); ctx.lineTo(18, 84); ctx.closePath(); ctx.fill(); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; L.bubbles(ctx, q, t, s, lw, o, 50, 78, 72); } },
    heart: { o: [["a3", 35, 38, 17, 130, 320], ["a3", 65, 38, 17, 220, 410], ["p3", 18, 48, 50, 86, 82, 48]], life: (ctx, q, t, s, lw, o) => L.beat(ctx, q, t, s, lw, o) },
    shield: { o: [["p", 50, 8, 86, 22, 86, 54, 50, 92, 14, 54, 14, 22, 50, 8], ["p3", 34, 48, 46, 60, 68, 36]], life: (ctx, q, t, s, lw, o) => L.pulse(ctx, q, t, s, lw, o, 50, 50, 44) },
    lock: { o: [["r", 26, 48, 48, 42, 6], ["a", 50, 48, 16, 180, 360], ["l", 34, 48, 34, 30], ["l", 66, 48, 66, 30], ["c", 50, 66, 5], ["l", 50, 71, 50, 80]], life: (ctx, q, t, s, lw, o) => L.led(ctx, q, t, s, lw, o, [[50, 66]]) },
    bulb: { o: [["a", 50, 40, 22, 140, 400], ["l", 38, 56, 38, 68], ["l", 62, 56, 62, 68], ["l", 38, 68, 62, 68], ["l", 40, 76, 60, 76], ["l", 44, 62, 56, 62], ["l", 50, 62, 50, 62]], life: (ctx, q, t, s, lw, o) => L.rays(ctx, q, t, s, lw, o, 50, 40, 28, 8, 10) },
    target: { o: [["c1", 50, 50, 34], ["c", 50, 50, 22], ["c3", 50, 50, 10], ["l3", 50, 50, 90, 10], ["p3", 90, 10, 76, 10], ["p3", 90, 10, 90, 24]], life: (ctx, q, t, s, lw, o) => L.pulse(ctx, q, t, s, lw, o, 50, 50, 12) },
    trophy: { o: [["a", 30, 30, 20, 90, 270], ["a", 70, 30, 20, 270, 450], ["l", 30, 30, 30, 40], ["l", 70, 30, 70, 40], ["l", 30, 40, 70, 40], ["l", 50, 40, 50, 66], ["l", 38, 70, 62, 70], ["l", 38, 70, 34, 86], ["l", 62, 70, 66, 86], ["l", 34, 86, 66, 86], ["a", 30, 32, 12, 110, 250], ["a", 70, 32, 12, 290, 430]], life: (ctx, q, t, s, lw, o) => L.sparks(ctx, q, t, s, lw, o) },
    fire: { o: [["p", 50, 6, 64, 30, 74, 50, 74, 66, 50, 92, 26, 66, 26, 50, 38, 30, 50, 6], ["a3", 50, 66, 14, 0, 360], ["l", 30, 70, 30, 70]], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(3); ctx.globalAlpha = (o.alpha ?? 1) * 0.6; const f = 0.8 + 0.3 * Math.sin(t * 17); ctx.beginPath(); ctx.moveTo(40, 80); ctx.quadraticCurveTo(50, 80 - 18 * f, 60, 80); ctx.closePath(); ctx.fill(); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; L.smoke(ctx, q, t, s, lw, o); } },
    plant: { o: [["l", 50, 90, 50, 40], ["a", 50, 60, 18, 200, 340], ["l", 32, 42, 50, 42], ["a", 50, 44, 16, 20, 160], ["l", 68, 28, 50, 28], ["r", 34, 90, 32, 6], ["l", 36, 90, 44, 70], ["l", 64, 90, 56, 70]], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(3); for (let i = 0; i < 2; i++) { const ph = (t * 0.4 + i * 0.5) % 1; ctx.globalAlpha = (o.alpha ?? 1) * (1 - ph) * q; ctx.beginPath(); ctx.arc(50 + Math.sin(ph * 7 + i) * 10, 30 - ph * 20, 2 + ph * 2, 0, TAU); ctx.fill(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } },
    sun: { o: [["c3", 50, 50, 18], ...Array.from({ length: 8 }, (_, i) => { const a = i * 45 * D; return ["l3", 50 + Math.cos(a) * 26, 50 + Math.sin(a) * 26, 50 + Math.cos(a) * 36, 50 + Math.sin(a) * 36]; })], life: (ctx, q, t, s, lw, o) => L.pulse(ctx, q, t, s, lw, o, 50, 50, 40), spin: 0.12 },
    drop: { o: [["p", 50, 6, 74, 50, 50, 92, 26, 50, 50, 6], ["a1", 44, 62, 8, 90, 200]], life: (ctx, q, t, s, lw, o) => L.pulse(ctx, q, t, s, lw, o, 50, 90, 10) },
    recycle: { o: [["a1", 50, 50, 30, 110, 210], ["a2", 50, 50, 30, 230, 330], ["a3", 50, 50, 30, 350, 450], ["l1", 40, 22, 60, 22], ["l2", 76, 66, 76, 46], ["l3", 24, 54, 24, 74]], life: null, spin: 0.35 },
    clock: { o: [["c", 50, 50, 34], ["l", 50, 50, 50, 28], ["l", 50, 50, 64, 58], ...Array.from({ length: 12 }, (_, i) => { const a = i * 30 * D; return ["l", 50 + Math.cos(a) * 29, 50 + Math.sin(a) * 29, 50 + Math.cos(a) * 33, 50 + Math.sin(a) * 33]; })], life: null, hands: true },
    calendar: { o: [["r", 12, 18, 76, 70, 4], ["l", 12, 36, 88, 36], ["l", 28, 10, 28, 24], ["l", 72, 10, 72, 24], ...Array.from({ length: 12 }, (_, i) => ["cf", 24 + (i % 4) * 16, 48 + Math.floor(i / 4) * 16, 3]), ...Array.from({ length: 3 }, (_, i) => ["l", 20 + i * 8, 30, 24 + i * 8, 30])], life: (ctx, q, t, s, lw, o) => { const k = Math.floor((t * 3) % 12); ctx.fillStyle = COL(3); ctx.globalAlpha = (o.alpha ?? 1) * q; ctx.fillRect(24 + (k % 4) * 16 - 4, 48 + Math.floor(k / 4) * 16 - 4, 8, 8); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } },
    megaphone: { o: [["p", 10, 42, 30, 42, 72, 16, 72, 74, 30, 58, 10, 58], ["l", 30, 58, 30, 82, 16, 82, 16, 58], ["l", 72, 34, 84, 34], ["l", 72, 56, 84, 56]], life: (ctx, q, t, s, lw, o) => L.float(ctx, q, t, s, lw, o) },
    globe: { o: [["c1", 50, 50, 34], ["e", 50, 50, 14, 34], ["l", 16, 50, 84, 50], ["a", 50, 50, 34, 200, 340], ["a", 50, 50, 34, 20, 160]], life: (ctx, q, t, s, lw, o) => { const x = 16 + ((t * 0.25) % 1) * 68; ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 0.6; ctx.globalAlpha = (o.alpha ?? 1) * 0.7 * q; ctx.beginPath(); ctx.ellipse(x, 50, 6, 33, 0, 0, TAU); ctx.stroke(); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    pin: { o: [["a", 50, 40, 28, 150, 390], ["l", 25, 58, 50, 92], ["l", 75, 58, 50, 92], ["c3", 50, 40, 9]], life: (ctx, q, t, s, lw, o) => L.pulse(ctx, q, t, s, lw, o, 50, 92, 6) },
    mountain: { o: [["p", 4, 86, 34, 30, 50, 56, 70, 22, 96, 86], ["p", 70, 22, 60, 42, 66, 46, 58, 56], ["c3", 16, 16, 7], ["l", 4, 86, 96, 86]], life: L.sway },
    home: { o: [["p", 8, 50, 50, 14, 92, 50], ["l", 18, 50, 18, 88, 82, 88, 82, 50], ["r", 44, 64, 14, 24], ["r", 26, 58, 10, 10], ["l", 70, 20, 70, 8, 80, 8, 80, 28]], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(3); ctx.globalAlpha = (o.alpha ?? 1) * (0.5 + 0.3 * Math.sin(t * 2)) * q; ctx.fillRect(27, 59, 8, 8); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; L.smoke(ctx, q, t, s, lw, o); } },
    turbine: { o: [["l", 50, 90, 50, 50], ["l", 34, 90, 66, 90], ["c", 50, 50, 4], ["l", 50, 50, 50, 10], ["l", 50, 50, 85, 70], ["l", 50, 50, 15, 70]], life: null, blades: true },
    battery: { o: [["r", 14, 30, 68, 40, 4], ["l", 84, 42, 84, 58], ["l", 90, 42, 90, 58], ["p3", 50, 32, 38, 56, 48, 56, 44, 68, 62, 44, 52, 44, 56, 32]], life: (ctx, q, t, s, lw, o) => { const k = easeOutCubic(q); ctx.fillStyle = COL(1); ctx.globalAlpha = (o.alpha ?? 1) * 0.55; ctx.fillRect(17, 33, 62 * k, 34); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } },
    users: { o: [["a", 50, 62, 16, 180, 360], ["c", 50, 36, 10], ["a", 22, 66, 12, 180, 360], ["c", 22, 46, 7], ["a", 78, 66, 12, 180, 360], ["c", 78, 46, 7]], life: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 0.7; const i = Math.floor(t * 1.5) % 3; const x = [22, 78, 50][i]; ctx.globalAlpha = (o.alpha ?? 1) * q; ctx.beginPath(); ctx.arc(x, 24, 6, 0, TAU); ctx.stroke(); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    bell: { o: [["a", 50, 48, 28, 180, 360], ["l", 22, 48, 22, 70], ["l", 78, 48, 78, 70], ["l", 22, 70, 78, 70], ["c3", 50, 78, 5], ["l", 50, 20, 50, 12]], life: (ctx, q, t, s, lw, o) => L.float(ctx, q, t, s, lw, o) },
    mail: { o: [["r", 10, 24, 80, 52, 3], ["l", 10, 28, 50, 56, 90, 28], ["l", 50, 56, 50, 56]], life: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 0.7; const k = easeOutCubic(clamp((q - 0.5) / 0.5)); ctx.globalAlpha = (o.alpha ?? 1) * k; ctx.strokeRect(34, 56 - 14 * k, 32, 22); ctx.beginPath(); ctx.moveTo(34, 62 - 14 * k); ctx.lineTo(66, 62 - 14 * k); ctx.stroke(); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    music: { o: [["l", 38, 80, 38, 22, 74, 14], ["l", 74, 14, 74, 72], ["c", 30, 82, 8], ["c", 66, 74, 8]], life: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 0.7; for (let i = 0; i < 3; i++) { const ph = (t * 0.7 + i * 0.33) % 1; ctx.globalAlpha = (o.alpha ?? 1) * (1 - ph) * q; ctx.beginPath(); ctx.arc(56, 48, 24 + ph * 20, -60 * D, 60 * D); ctx.stroke(); } ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    camera: { o: [["r", 8, 28, 54, 44, 6], ["p", 62, 44, 92, 28, 92, 72, 62, 56], ["c3", 22, 40, 3], ["l", 30, 28, 36, 18, 52, 18, 56, 28]], life: (ctx, q, t, s, lw, o) => L.led(ctx, q, t, s, lw, o, [[22, 40]]) },
    gamepad: { o: [["r", 10, 32, 80, 40, 18], ["l", 26, 46, 26, 58], ["l", 20, 52, 32, 52], ["c3", 66, 46, 4], ["c3", 76, 56, 4], ["l", 60, 34, 66, 32], ["l", 70, 32, 76, 34]], life: (ctx, q, t, s, lw, o) => L.led(ctx, q, t, s, lw, o, [[66, 46], [76, 56]]) },
    wrench: { o: [["a", 30, 30, 18, 130, 410], ["l", 42, 42, 86, 86], ["l", 50, 20, 40, 30], ["l", 20, 50, 30, 40], ["a", 70, 70, 14, 0, 360]], life: (ctx, q, t, s, lw, o) => L.sparks(ctx, q, t, s, lw, o) },
    star: { o: [["p3", 50, 6, 61, 36, 94, 38, 68, 58, 78, 92, 50, 70, 22, 92, 32, 58, 6, 38, 39, 36, 50, 6]], life: (ctx, q, t, s, lw, o) => L.sparks(ctx, q, t, s, lw, o) },
    key: { o: [["c", 30, 36, 16], ["l", 41, 47, 88, 94], ["l", 70, 76, 82, 64], ["l", 80, 86, 92, 74], ["c", 30, 36, 6]], life: null, spin: 0 },
    wifi: { o: [["a", 50, 80, 14, 200, 340], ["a", 50, 80, 26, 210, 330], ["a", 50, 80, 38, 215, 325], ["c3", 50, 84, 3]], life: (ctx, q, t, s, lw, o) => { ctx.strokeStyle = COL(3); ctx.lineWidth = lw * 1.2; const i = Math.floor(t * 3) % 3; ctx.globalAlpha = (o.alpha ?? 1) * q; ctx.beginPath(); ctx.arc(50, 80, 14 + i * 12, 205 * D, 335 * D); ctx.stroke(); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; ctx.lineWidth = lw; } },
    chat: { o: [["r", 10, 20, 56, 40, 10], ["l", 24, 60, 18, 74, 36, 60], ["l", 24, 34, 52, 34], ["l", 24, 46, 44, 46], ["r2", 44, 50, 46, 32, 10], ["l", 56, 82, 62, 92, 74, 82]], life: null, spin: 0 },
    phone: { o: [["r", 30, 6, 40, 88, 8], ["l", 42, 16, 58, 16], ["l", 44, 84, 56, 84]], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(1); ctx.globalAlpha = (o.alpha ?? 1) * 0.25 * q; ctx.fillRect(33, 20, 34, 60); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; L.led(ctx, q, t, s, lw, o, [[50, 84]]); } },
    laptop: { o: [["r", 20, 18, 60, 42, 4], ["l", 10, 70, 90, 70, 80, 60, 20, 60, 10, 70], ["l", 10, 70, 90, 70]], life: (ctx, q, t, s, lw, o) => { ctx.fillStyle = COL(1); ctx.globalAlpha = (o.alpha ?? 1) * 0.25 * q; ctx.fillRect(24, 22, 52, 34); ctx.globalAlpha = o.alpha == null ? 1 : o.alpha; } },
    chart: { o: [["l", 14, 12, 14, 88], ["l", 14, 88, 90, 88], ["p1", 20, 70, 36, 56, 50, 62, 84, 24], ["p1", 84, 24, 70, 26], ["p1", 84, 24, 82, 38]], life: (ctx, q, t, s, lw, o) => L.grow(ctx, q, t, s, lw, o, [[24, 14], [38, 22], [52, 34], [66, 50], [80, 64]]) },
  };
  ICONS.dna = { o: [], custom: true };
  const ICON_NAMES = Object.keys(ICONS);
  /** Icons also as inline SVG (for DOM scenes such as the 3D card deck); `p` = draw progress. */
  function iconSvg(name, p = 1) {
    const def = ICONS[name] || ICONS.star; let out = ""; const n = def.o.length, k = p * (n + 0.6);
    def.o.forEach((op, i) => {
      const local = clamp(k - i); if (local <= 0) return;
      const o = parseOp(op), a = o.args, stroke = COL(o.ci), dash = local < 1 ? ` pathLength="100" stroke-dasharray="100" stroke-dashoffset="${(100 - 100 * easeOutCubic(local)).toFixed(1)}"` : "";
      const st = `stroke="${stroke}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"${o.fill ? ` fill="${stroke}"` : ' fill="none"'}`;
      if (o.type === "l") out += `<line x1="${a[0]}" y1="${a[1]}" x2="${local < 1 ? lerp(a[0], a[2], easeOutCubic(local)).toFixed(1) : a[2]}" y2="${local < 1 ? lerp(a[1], a[3], easeOutCubic(local)).toFixed(1) : a[3]}"${dash} ${st}/>`;
      else if (o.type === "r") out += `<rect x="${a[0]}" y="${a[1]}" width="${a[2]}" height="${a[3]}" rx="${a[4] || 0}"${dash} ${st}/>`;
      else if (o.type === "c") out += `<circle cx="${a[0]}" cy="${a[1]}" r="${a[2]}"${dash} ${st}/>`;
      else if (o.type === "a") { const x0 = a[0] + a[2] * Math.cos(a[3] * D), y0 = a[1] + a[2] * Math.sin(a[3] * D), sweep = a[3] + (a[4] - a[3]) * easeOutCubic(local), x1 = a[0] + a[2] * Math.cos(sweep * D), y1 = a[1] + a[2] * Math.sin(sweep * D); out += `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)}A${a[2]} ${a[2]} 0 ${(sweep - a[3] > 180 ? 1 : 0)} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}"${o.fill ? "Z" : ""} ${st}/>`; }
      else if (o.type === "p") out += `<path d="M${a[0]} ${a[1]}${a.slice(2).reduce((acc, v, idx) => (idx % 2 ? `${acc} ${v}` : `${acc}L${v}`, ""))}Z"${dash} ${st}/>`;
      else out += `<ellipse cx="${a[0]}" cy="${a[1]}" rx="${a[2]}" ry="${a[3]}"${dash} ${st}/>`;
    });
    return `<svg viewBox="-6 -6 112 112">${out}</svg>`;
  }

  // ------------------------------------------------------------ 1. icon_story — one pictogram draws itself and comes alive
  concept("icon_story", "A large pictogram (icon) draws itself stroke by stroke, then comes alive (rocket flames, blinking windows, network packets, clock hands, pulsing heart…), with the title and body beside it. 55+ icons: building, construction, rocket, gear, robot, brain, network, chip, cloud, server, growth, money, cart, truck, plane, satellite, planet, telescope, dna, flask, heart, shield, lock, bulb, target, trophy, fire, plant, sun, drop, recycle, clock, calendar, megaphone, globe, pin, mountain, home, turbine, battery, users, bell, mail, music, camera, gamepad, wrench, star, key, wifi, chat, phone, laptop.", "title,subtitle,body,visual.icon,visual.secondaryIcons,visual.iconSize,visual.lw", (ctx, sc, lf, lp) => {
    const v = sc.visual, t = lf / FPS, a = area();
    const p = easeOutCubic(clamp(lp / 0.55));
    const size = Math.min(a.w, a.h) * num(v.iconSize, 0.62);
    const def = ICONS[v.icon] || ICONS.star;
    const lift = (1 - easeOutBack(clamp(lp / 0.35))) * U * 3;
    const cx = a.x + a.w / 2, cy = a.y + a.h / 2 - (LAYOUT === "wide" ? 0 : U * 2) + lift, lw = size / 100 * num(v.lw, 3.4);
    ctx.save();
    // soft halo disc behind the pictogram
    ctx.fillStyle = rgba(PAL.primary, 0.08 * p); ctx.beginPath(); ctx.arc(cx, cy, size * 0.62, 0, TAU); ctx.fill();
    ctx.strokeStyle = rgba(PAL.accent, 0.35 * p); ctx.lineWidth = Math.max(1, U * 0.1); ctx.setLineDash([U * 1.2, U * 1.4]); ctx.lineDashOffset = -t * U * 2; ctx.beginPath(); ctx.arc(cx, cy, size * 0.62, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
    ctx.translate(cx, cy);
    if (def.spin && p > 0.9) ctx.rotate((t * def.spin) % TAU);
    if (def.flip && p > 0.9) ctx.scale(Math.abs(Math.cos(t * def.flip * 2)) * 0.8 + 0.2, 1);
    ctx.translate(-cx, -cy);
    drawIcon(ctx, v.icon, cx - size / 2, cy - size / 2, size, p, { t, lw: num(v.lw, 3.4) });
    if (v.icon === "dna") drawDna(ctx, cx, cy, size, p, t);
    if (def.hands && p > 0.9) { ctx.strokeStyle = COL(1); ctx.lineWidth = lw; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos((t * 0.2 - 90) * D) * size * 0.2, cy + Math.sin((t * 0.2 - 90) * D) * size * 0.2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos((t * 2.4 - 90) * D) * size * 0.3, cy + Math.sin((t * 2.4 - 90) * D) * size * 0.3); ctx.stroke(); }
    if (def.blades && p > 0.9) { ctx.strokeStyle = PAL.text; ctx.lineWidth = lw; ctx.lineCap = "round"; for (let i = 0; i < 3; i++) { const ang = t * 4 + i * TAU / 3 - Math.PI / 2; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(ang) * size * 0.36, cy + Math.sin(ang) * size * 0.36); ctx.stroke(); } }
    ctx.restore();
    const sec = Array.isArray(v.secondaryIcons) ? v.secondaryIcons.slice(0, 4) : [];
    sec.forEach((nm, i) => { const q = easeOutBack(clamp((lp - 0.5 - i * 0.08) / 0.3)); const ang = -Math.PI / 2 + i * TAU / Math.max(1, sec.length) + t * 0.15; const r = size * 0.78; const sz = size * 0.22 * Math.max(0, q); if (sz > 2) drawIcon(ctx, nm, cx + Math.cos(ang) * r - sz / 2, cy + Math.sin(ang) * r - sz / 2, sz, clamp(q * 2), { t, lw: 4, alpha: 0.95 * clamp(q) }); });
  }, { cap: "left" });
  function drawDna(ctx, cx, cy, size, p, t) {
    ctx.lineCap = "round"; ctx.strokeStyle = COL(1); ctx.lineWidth = size * 0.03;
    for (let k = 0; k < 2; k++) { ctx.beginPath(); for (let i = 0; i <= 60 * p; i++) { const y = cy - size * 0.42 + i / 60 * size * 0.84, x = cx + Math.sin(i / 60 * TAU * 2 + t * 2 + k * Math.PI) * size * 0.22; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); } ctx.stroke(); }
    ctx.strokeStyle = COL(2); for (let i = 1; i < 9 * p; i++) { const y = cy - size * 0.42 + i / 9 * size * 0.84, dx = Math.sin(i / 9 * TAU * 2 + t * 2) * size * 0.22; ctx.beginPath(); ctx.moveTo(cx - dx, y); ctx.lineTo(cx + dx, y); ctx.stroke(); }
  }

  // ------------------------------------------------------------ 2. icon_grid — features pop in as pictograms with labels
  concept("icon_grid", "A grid of pictograms (icon + label) that pop in one by one with a bounce, connected by a faint lattice — 'what we cover' / features / categories.", "title,subtitle,visual.items[{icon,label}] or strings,visual.columns,visual.icons", (ctx, sc, lf, lp) => {
    const v = sc.visual, t = lf / FPS, a = area();
    let items = Array.isArray(v.items) && v.items.length ? v.items : (sc.body ? splitWords(sc.body).slice(0, 6).map((w, i) => ({ label: w, icon: ICON_NAMES[(sc.seed + i * 7) % ICON_NAMES.length] })) : [{ label: sc.title, icon: "star" }]);
    items = items.slice(0, LAYOUT === "wide" ? 8 : 6).map((it, i) => (typeof it === "string" ? { label: it, icon: (Array.isArray(v.icons) && v.icons[i]) || ICON_NAMES[(sc.seed + i * 5) % ICON_NAMES.length] } : { label: String(it.label || ""), icon: ICONS[it.icon] ? it.icon : ICON_NAMES[(sc.seed + i * 5) % ICON_NAMES.length] }));
    const n = items.length, cols = clamp(num(v.columns, LAYOUT === "wide" ? 4 : 3), 1, 6), rows = Math.ceil(n / cols);
    const cw = a.w / cols, chh = Math.min(a.h / rows, cw * 1.15), gridW = cols * cw, gridH = rows * chh, x0 = a.x + (a.w - gridW) / 2, y0 = a.y + (a.h - gridH) / 2;
    const centers = items.map((_, i) => [x0 + (i % cols + 0.5) * cw, y0 + Math.floor(i / cols) * chh + chh * 0.4]);
    ctx.lineWidth = Math.max(0.8, U * 0.08);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const q = Math.min(clamp((lp - 0.3) * 2), 1); if (!q) continue; ctx.strokeStyle = rgba(PAL.primary, 0.18 * q); ctx.beginPath(); ctx.moveTo(centers[i][0], centers[i][1]); ctx.lineTo(centers[j][0], centers[j][1]); ctx.stroke(); }
    items.forEach((it, i) => {
      const q = easeOutBack(clamp((lp * (1 + n * 0.12) - i * 0.12) / 0.3)), [cx, cy] = centers[i];
      const sz = Math.min(cw, chh) * 0.56 * Math.max(0, q), ring = Math.min(cw, chh) * 0.38;
      ctx.fillStyle = rgba(PAL.primary, 0.12 * clamp(q)); ctx.beginPath(); ctx.arc(cx, cy, ring, 0, TAU); ctx.fill();
      ctx.strokeStyle = rgba(PAL.accent, 0.5 * clamp(q)); ctx.lineWidth = Math.max(1, U * 0.12); ctx.beginPath(); ctx.arc(cx, cy, ring, 0, TAU); ctx.stroke();
      if (sz > 1) drawIcon(ctx, it.icon, cx - sz / 2, cy - sz / 2, sz, clamp(q * 2.2), { t, lw: 4.2 });
      if (it.label) { ctx.font = font(700, 1.9, "display"); ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.fillStyle = PAL.text; ctx.globalAlpha = clamp(q * 1.2); const label = it.label.length > 22 ? it.label.slice(0, 21) + "…" : it.label; ctx.fillText(label, cx, cy + ring + U * 0.9); ctx.globalAlpha = 1; }
    });
  }, { cap: "bottom", capSize: fs(4.2, 4.4, 4.0, 4.2) });

  // ------------------------------------------------------------ 3. isotype_chart — rows of icons, a fraction of them lit
  concept("isotype_chart", "Pictograph (isotype) chart: rows of repeated icons where a number of them light up — '8 of 10 people…' made visual. Counts animate in with a counter.", "title,subtitle,visual.pictoRows[{label,icon,count,filled,value,unit}],visual.icon,visual.perRow", (ctx, sc, lf, lp) => {
    const v = sc.visual, t = lf / FPS, a = LAYOUT === "wide" ? { x: W * 0.06, y: H * 0.34, w: W * 0.88, h: H * 0.58 } : area();
    const rows = (Array.isArray(v.pictoRows) && v.pictoRows.length ? v.pictoRows : [{ label: sc.title || "Share", icon: v.icon || "users", count: 10, filled: 7, unit: "%" }]).slice(0, LAYOUT === "wide" ? 6 : 4);
    const perRow = Math.max(1, Math.round(num(v.perRow, 10))), sz = Math.min(a.w / (perRow + 2.5), a.h / (rows.length * 1.9)), rh = sz * 1.7, y0 = a.y + (a.h - rows.length * rh) / 2;
    ctx.textBaseline = "middle";
    rows.forEach((r, i) => {
      const q = easeOutCubic(clamp((lp - i * 0.1) / 0.5)), count = Math.round(num(r.count, perRow)), filled = Math.round(num(r.filled, Math.round(count * 0.7)) * q), y = y0 + i * rh + rh / 2;
      const label = String(r.label || ""), value = num(r.value ?? r.filled);
      ctx.font = font(700, 1.9, "display"); ctx.textAlign = "right"; ctx.fillStyle = PAL.text; ctx.globalAlpha = clamp(q * 1.5); ctx.fillText(label.length > 26 ? label.slice(0, 25) + "…" : label, a.x + a.w * 0.2, y - rh * 0.22);
      ctx.font = font(800, 2.6, "display"); ctx.textAlign = "left"; ctx.fillStyle = PAL.accent; ctx.fillText(`${fmtNum(value * q, value % 1 ? 1 : 0)}${r.unit ? ` ${r.unit}` : ""}`, a.x + a.w * 0.23, y - rh * 0.22);
      for (let k = 0; k < count; k++) { const x = a.x + a.w * 0.04 + k * (a.w * 0.92 / count), iy = y - sz * 0.3, lit = k < filled; ctx.globalAlpha = clamp(q * 1.5); ctx.save(); if (lit && k === filled - 1 && q < 1) { const b = 1 + 0.25 * (1 - easeOutCubic(clamp((q * count - k) / 1))); ctx.translate(x + sz / 2, iy + sz / 2); ctx.scale(b, b); ctx.translate(-(x + sz / 2), -(iy + sz / 2)); } drawIcon(ctx, r.icon || v.icon || "users", x, iy, sz, 1, { t, lw: 4.5, mono: !lit }); ctx.restore(); }
      ctx.globalAlpha = 1;
    });
    void t;
  }, { cap: "top", capSize: fs(4.0, 4.2, 3.8, 4.0) });

  // ------------------------------------------------------------ 4. bar_race — animated horizontal bars over time
  concept("bar_race", "Animated horizontal bar chart whose values change over the scene (a simplified bar race): bars grow, shrink and swap ranks, values count.", "title,subtitle,visual.series[{name,values}],visual.unit,visual.colorMode", (ctx, sc, lf, lp) => {
    const v = sc.visual, a = area(); a.y += H * 0.2; a.h -= H * 0.2; // the caption sits on top
    const series = (Array.isArray(v.series) && v.series.length ? v.series : [{ name: "A", values: [30, 60, 90] }, { name: "B", values: [80, 50, 70] }, { name: "C", values: [10, 40, 55] }]).slice(0, LAYOUT === "wide" ? 8 : 6).map((s) => ({ name: String(s.name || ""), values: (Array.isArray(s.values) ? s.values : [50]).map(Number) }));
    const vals = series.flatMap((s) => s.values), max = Math.max(1, ...vals) * 1.05, steps = Math.max(1, Math.min(...series.map((s) => s.values.length)));
    const valueAt = (s, x) => { const pos = x * (steps - 1), i = Math.min(steps - 1, Math.floor(pos)), f = easeInOutCubic(pos - i); return lerp(s.values[i], s.values[Math.min(steps - 1, i + 1)], f); };
    const rh = a.h / series.length, barH = rh * 0.52, x0 = a.x + a.w * 0.02, wMax = a.w * 0.7;
    ctx.textBaseline = "middle";
    series.forEach((s, i) => { const q = easeOutCubic(clamp((lp - i * 0.05) / 0.3)); const val = valueAt(s, clamp(lp / 0.92)) * q; const y = a.y + i * rh + rh / 2; const col = [PAL.primary, PAL.secondary, PAL.accent][i % 3]; ctx.globalAlpha = clamp(q * 1.3); ctx.font = font(700, 1.8, "display"); ctx.textAlign = "right"; ctx.fillStyle = PAL.text; ctx.fillText(s.name.length > 18 ? s.name.slice(0, 17) + "…" : s.name, x0 + a.w * 0.16, y); ctx.fillStyle = col; ctx.beginPath(); ctx.roundRect(x0 + a.w * 0.17, y - barH / 2, Math.max(0, wMax * val / max), barH, barH * 0.3); ctx.fill(); ctx.font = font(800, 1.8, "mono"); ctx.textAlign = "left"; ctx.fillStyle = PAL.text; ctx.fillText(fmtNum(val, Math.abs(val) < 10 ? 1 : 0) + (v.unit ? ` ${v.unit}` : ""), x0 + a.w * 0.17 + Math.min(wMax * val / max, wMax * 0.78) + U * 0.6, y); ctx.globalAlpha = 1; });
  }, { cap: "top", capSize: fs(4.0, 4.2, 3.8, 4.0) });

  // ------------------------------------------------------------ 5. journey_map — a path, a traveller, milestones
  concept("journey_map", "A winding route draws itself across the frame while a traveller dot moves along it; milestones pop up with labels as it passes — a journey / roadmap / pipeline.", "title,subtitle,visual.milestones[],visual.milestones[{label,icon}],visual.style(curvy|straight|steps)", (ctx, sc, lf, lp) => {
    const v = sc.visual, t = lf / FPS, a = LAYOUT === "wide" ? { x: W * 0.06, y: H * 0.3, w: W * 0.88, h: H * 0.5 } : area();
    const ms = ((Array.isArray(v.milestones) && v.milestones.length ? v.milestones : (sc.body ? splitWords(sc.body).slice(0, 5) : ["Discover", "Plan", "Build", "Verify", "Publish"]))).slice(0, 6).map((m, i) => (typeof m === "string" ? { label: m, icon: ICON_NAMES[(sc.seed + i * 3) % ICON_NAMES.length] } : { label: String(m.label || ""), icon: ICONS[m.icon] ? m.icon : ICON_NAMES[(sc.seed + i * 3) % ICON_NAMES.length] }));
    const n = ms.length, style = v.style || "curvy";
    const pts = ms.map((_, i) => { const f = n > 1 ? i / (n - 1) : 0.5; const x = a.x + a.w * f; const wave = Math.sin(f * Math.PI * (n > 4 ? 2 : 1) + 0.4); const y = LAYOUT === "wide" ? a.y + a.h * (0.5 + 0.28 * wave) : a.y + a.h * (0.35 + 0.25 * wave); return style === "straight" ? [x, a.y + a.h * 0.5] : style === "steps" ? [x, a.y + a.h * (0.3 + 0.4 * (i % 2))] : [x, y]; });
    // the route (Catmull-Rom through the points)
    const curve = []; for (let i = 0; i < n - 1; i++) { const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)]; for (let s = 0; s < 24; s++) { const u = s / 24, u2 = u * u, u3 = u2 * u; curve.push([0, 1].map((k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * u + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u3))); } }
    curve.push(pts[n - 1]);
    const len = curve.length, drawn = Math.floor(len * easeInOutQuad(clamp(lp / 0.7)));
    const progress = clamp((lp - 0.1) / 0.8);
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.strokeStyle = rgba(PAL.text, 0.22); ctx.lineWidth = Math.max(2, U * 0.6); ctx.beginPath(); curve.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke();
    ctx.strokeStyle = PAL.primary; ctx.lineWidth = Math.max(2, U * 0.6); ctx.beginPath(); curve.slice(0, drawn).forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); if (drawn) ctx.stroke();
    const tp = curve[Math.min(len - 1, Math.floor(progress * (len - 1)))] || pts[0];
    ms.forEach((m, i) => { const q = easeOutBack(clamp((progress * (n - 1) - i + 0.5) / 0.5)); if (q <= 0) return; const [x, y] = pts[i]; const up = LAYOUT === "wide" ? -1 : (i % 2 ? -1 : 1); const r = U * 2.2 * Math.max(0, q); ctx.fillStyle = PAL.background; ctx.strokeStyle = i === 0 ? PAL.accent : PAL.primary; ctx.lineWidth = U * 0.3; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); ctx.stroke(); const sz = r * 1.3; if (sz > 2) drawIcon(ctx, m.icon, x - sz / 2, y - sz / 2, sz, clamp(q * 2), { t, lw: 5 }); ctx.font = font(700, 2.0, "display"); ctx.textAlign = "center"; ctx.textBaseline = up < 0 ? "bottom" : "top"; ctx.fillStyle = PAL.text; ctx.globalAlpha = clamp(q * 1.4); const label = m.label.length > 22 ? m.label.slice(0, 21) + "…" : m.label; ctx.fillText(label, x, y + up * (r + U * 1.2)); ctx.globalAlpha = 1; });
    const pulse = 1 + 0.15 * beat(sc, lf); ctx.fillStyle = PAL.accent; ctx.beginPath(); ctx.arc(tp[0], tp[1], U * 0.9 * pulse, 0, TAU); ctx.fill(); ctx.strokeStyle = rgba(PAL.accent, 0.5); ctx.lineWidth = U * 0.15; ctx.beginPath(); ctx.arc(tp[0], tp[1], U * 1.8 * pulse, 0, TAU); ctx.stroke();
  }, { cap: "bottom", capSize: fs(4.2, 4.4, 4.0, 4.2) });

  // ------------------------------------------------------------ 6. blob_mascot — an expressive character (squash & stretch, blink, talk)
  concept("blob_mascot", "A friendly procedural character (a soft blob with eyes, brows and arms) that bounces with squash & stretch, blinks, looks around, waves and 'talks' to the music — mood: happy, excited, thinking, sleepy, curious. Speaks the caption copy.", "title,subtitle,body,visual.mood,visual.color,visual.size,visual.blink", (ctx, sc, lf, lp) => {
    const v = sc.visual, t = lf / FPS, a = area();
    const mood = ["happy", "excited", "thinking", "sleepy", "curious"].includes(v.mood) ? v.mood : "happy";
    const enter = easeOutBack(clamp(lp / 0.3)); const size = Math.min(a.w, a.h) * num(v.size, 0.5) * Math.max(0, enter);
    const cx = a.x + a.w / 2, ground = a.y + a.h * 0.9;
    const speed = mood === "excited" ? 2.2 : mood === "sleepy" ? 0.5 : 1.2, amp = mood === "excited" ? 0.16 : mood === "sleepy" ? 0.03 : 0.08;
    const hop = Math.abs(Math.sin(t * Math.PI * speed)) * amp, squash = 1 + (mood === "excited" ? 0.12 : 0.07) * Math.sin(t * Math.PI * speed * 2);
    const rx = size * 0.5 * (2 - squash) * 0.5 + size * 0.25, ry = size * 0.55 * squash;
    const cy = ground - ry - hop * size;
    const bodyCol = v.color || PAL.primary, dark = PAL.background;
    const look = mood === "curious" ? Math.sin(t * 1.5) * 0.08 : mood === "thinking" ? -0.1 : Math.sin(t * 0.7) * 0.03;
    const blinkPhase = hashFrame(Math.floor(t * FPS / 6), 5) > (num(v.blink, 0.94)) ? 0.1 : 1;
    const talk = AUDIO.has ? AUDIO.level(sc.startFrame + Math.round(t * FPS)) : 0;
    const mouthOpen = mood === "excited" ? 0.6 + 0.4 * Math.abs(Math.sin(t * 9)) : 0.15 + 0.85 * talk;
    ctx.save(); ctx.translate(cx, ground); ctx.scale(1, 0.3); ctx.fillStyle = rgba(dark, LIGHT ? 0.12 : 0.35); ctx.beginPath(); ctx.arc(0, 0, rx * 0.9, 0, TAU); ctx.fill(); ctx.restore();
    ctx.fillStyle = bodyCol; ctx.beginPath(); ctx.moveTo(cx - rx, ground); ctx.bezierCurveTo(cx - rx * 1.1, cy - ry * 0.2, cx - rx * 0.6, cy - ry, cx, cy - ry); ctx.bezierCurveTo(cx + rx * 0.6, cy - ry, cx + rx * 1.1, cy - ry * 0.2, cx + rx, ground); ctx.closePath(); ctx.fill();
    ctx.fillStyle = rgba("#ffffff", LIGHT ? 0.25 : 0.18); ctx.beginPath(); ctx.ellipse(cx - rx * 0.3, cy - ry * 0.45, rx * 0.3, ry * 0.2, -0.4, 0, TAU); ctx.fill();
    const eyeY = cy - ry * 0.25, ex = rx * 0.3, er = size * 0.075 * Math.max(0, enter);
    for (const sgn of [-1, 1]) { ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.ellipse(cx + sgn * ex, eyeY, er * 1.1, er * 1.1 * (mood === "sleepy" ? 0.35 : blinkPhase), 0, 0, TAU); ctx.fill(); ctx.fillStyle = "#0b0f19"; ctx.beginPath(); ctx.arc(cx + sgn * ex + look * size, eyeY, er * 0.55 * (mood === "sleepy" ? 0.6 : 1), 0, TAU); ctx.fill(); }
    ctx.strokeStyle = dark; ctx.lineWidth = U * 0.22; ctx.lineCap = "round";
    for (const sgn of [-1, 1]) { const bx = cx + sgn * ex, tilt = mood === "thinking" ? sgn * 0.35 : mood === "excited" ? -sgn * 0.2 : 0; ctx.beginPath(); ctx.moveTo(bx - er * 0.9, eyeY - er * 2.1 + tilt * er * 2); ctx.lineTo(bx + er * 0.9, eyeY - er * 2.1 - tilt * er * 2); ctx.stroke(); }
    const my = eyeY + er * 2.6; ctx.fillStyle = dark; ctx.beginPath();
    if (mood === "happy" || mood === "excited") { ctx.moveTo(cx - er * 1.2, my); ctx.quadraticCurveTo(cx, my + er * 2.4 * (0.3 + mouthOpen * 0.7), cx + er * 1.2, my); ctx.quadraticCurveTo(cx, my + er * 0.4, cx - er * 1.2, my); } else { ctx.ellipse(cx + look * size, my, er * 0.7, er * 0.5 * mouthOpen, 0, 0, TAU); }
    ctx.fill();
    ctx.strokeStyle = bodyCol; ctx.lineWidth = size * 0.11; const wave = mood === "excited" || mood === "happy" ? Math.sin(t * 7) * 0.6 : Math.sin(t * 2) * 0.2;
    for (const sgn of [-1, 1]) { const sx = cx + sgn * rx * 0.95, sy = cy + ry * 0.1; ctx.beginPath(); ctx.moveTo(sx, sy); ctx.quadraticCurveTo(sx + sgn * rx * 0.3, sy - ry * 0.2, sx + sgn * rx * (sgn > 0 ? 0.45 + wave * 0.3 : 0.4), sy - ry * (sgn > 0 ? 0.6 + Math.max(0, wave) * 0.4 : 0.1)); ctx.stroke(); }
    if (mood === "thinking") { const q = clamp((lp - 0.4) / 0.2); for (let i = 0; i < 3; i++) { ctx.globalAlpha = q * (0.4 + 0.3 * i); ctx.fillStyle = PAL.accent; ctx.beginPath(); ctx.arc(cx + rx * 0.9 + i * U * 1.6, cy - ry * 1.2 - i * U * 1.6, U * 0.35 + i * U * 0.3, 0, TAU); ctx.fill(); } ctx.globalAlpha = 1; }
    if (mood === "sleepy") { ctx.font = font(800, 3, "display"); ctx.fillStyle = PAL.muted; ctx.textAlign = "left"; ctx.globalAlpha = 0.5 + 0.3 * Math.sin(t * 2); ctx.fillText("z", cx + rx * 0.8, cy - ry * 1.1 - (t * 6 % 10) * U * 0.2); ctx.font = font(800, 2, "display"); ctx.fillText("z", cx + rx * 1.0, cy - ry * 1.3 - (t * 6 % 10) * U * 0.2); ctx.globalAlpha = 1; }
    if (mood === "excited") { for (let i = 0; i < 6; i++) { const ang = i / 6 * TAU + t, r = size * 0.7 + Math.sin(t * 5 + i) * U; ctx.strokeStyle = COL(3); ctx.lineWidth = U * 0.2; ctx.globalAlpha = 0.6 + 0.4 * Math.sin(t * 6 + i); ctx.beginPath(); ctx.moveTo(cx + Math.cos(ang) * r, cy - ry * 0.2 + Math.sin(ang) * r * 0.7); ctx.lineTo(cx + Math.cos(ang) * (r + U * 1.2), cy - ry * 0.2 + Math.sin(ang) * (r + U * 1.2) * 0.7); ctx.stroke(); } ctx.globalAlpha = 1; }
  }, { cap: "left" });

  window.__RKF_ICONS__ = { ICONS, ICON_NAMES, drawIcon, iconSvg };
})();
