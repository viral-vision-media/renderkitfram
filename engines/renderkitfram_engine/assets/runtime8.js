/* renderkitfram runtime v8 — PRO MOTION-DESIGN LAYER (broadcast-grade archetypes + craft easing).
 *   stat_burst       hero number with counter, spring overshoot, progress arc, orbiting mini-stat chips
 *   device_mock      laptop / browser / phone frame with living UI inside (typing, chart, cursor, clicks)
 *   counter_wall     odometer counters — every digit column rolls into place (state-of-the-world boards)
 *   panel_magazine   editorial spread: duotone panels, giant numerals, alternating slides, parallax
 *   comparison_wipe  before/after split with an animated wipe handle and staggered lists
 *   quote_marker     big serif quote with a marker highlight sweeping the key phrase
 *   hero_statement   cinematic interstitial: light rays, layered gradients, spring-settled statement
 * Craft: spring() easing (overshoot + settle), anticipation, countUp, lift shadows — the 12 principles
 * distilled into helpers every kind here shares. Loaded after runtime7.js. */
(() => {
  "use strict";
  const C = window.__RKF_CORE__;
  if (!C) return;
  const { W, H, U, FPS, PAL, LAYOUT, LIGHT, clamp, lerp, easeOutCubic, easeInOutQuad, easeOutExpo, easeOutBack, easeInOutCubic, mulberry32, hashFrame, rgba, mix, esc, u, fs, splitWords, kineticWords, fadeUp, AUDIO } = C;
  const R = C.register, DOC = C.doc;
  const TAU = Math.PI * 2;
  const num = (v, d) => (v == null || isNaN(Number(v)) ? d : Number(v));
  const clampv = (v, lo, hi, d) => (v == null || isNaN(Number(v)) ? d : Math.max(lo, Math.min(hi, Number(v))));
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || "sans-serif";
  const FONTS = { display: () => css("--display"), body: () => css("--body"), mono: () => css("--mono") };
  const SCRIM = LIGHT ? "rgba(255,255,255," : "rgba(0,0,0,";
  const ic = () => window.__RKF_ICONS__;
  const st8 = (x) => Math.max(0, Math.min(1, x)).toFixed(3);
  const beat = (sc, lf) => (AUDIO.has ? AUDIO.beat(sc.startFrame + lf) : 0);

  // ---------------------------------------------------------------- craft helpers
  /** Normalised spring: fast out with one overshoot and a settle (mass & weight, the pro default). */
  function spring(x, overshoot = 1.0) {
    x = clamp(x); if (x <= 0) return 0; if (x >= 1) return 1;
    const t = x * 1.9 - 0.35; // compress: the interesting part happens early
    const env = Math.exp(-4.2 * Math.max(0, x));
    return 1 + Math.sin(t * Math.PI) * 0.18 * overshoot * env - Math.exp(-9 * x) * 0.02;
  }
  /** Anticipation: pull back before the move (returns px offset < 0 early, > 0 late). */
  const antic = (p, amt) => (p < 0.22 ? -Math.sin((p / 0.22) * Math.PI * 0.5) * amt : Math.sin(Math.min(1, (p - 0.22) / 0.78) * Math.PI * 0.5) * amt * 0.12);
  const digitsFor = (v) => { const a = Math.abs(Number(v) || 0); return a >= 1000 ? 0 : a >= 100 ? 1 : a >= 10 ? 1 : (String(v).includes(".") ? 1 : 0); };
  const countUp = (v, p, dec = 0) => { const e = easeOutExpo(p); return (Number(v) || 0) * e < 0.5 && Math.abs(v) >= 1 ? Math.round((Number(v) || 0) * e) : (Number(v) || 0) * e; };
  const fmt = (v, dec = 0) => Number(v).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const lift = (e, col) => `box-shadow:0 ${u(e * 0.5)} ${u(e * 1.4)} ${SCRIM}${(0.18 + 0.16 * e).toFixed(2)}), 0 ${u(e * 0.2)} ${u(e * 0.5)} ${SCRIM}0.12)`;
  const chip = (p, i, col) => `opacity:${st8(clamp(p * 1.6))};transform:translate3d(0,${((1 - spring(p)) * U * 2.4).toFixed(2)}px,0) scale(${(0.85 + 0.15 * spring(p)).toFixed(4)})`;

  // ================================================================ STAT BURST
  R("stat_burst", (sc, lf, lp) => {
    const v = sc.visual || {}, t = lf / FPS, wide = LAYOUT === "wide";
    const val = num(v.statValue ?? sc.visual?.statValue, 87), dec = digitsFor(val);
    const pre = v.statPrefix || "", unit = v.statUnit || "", label = v.statLabel || "";
    const arc = clampv(v.arc, 0, 1, clamp(0.3 + (val % 100) / 140, 0.2, 0.95));
    const mini = (Array.isArray(v.mini) ? v.mini : []).slice(0, 4).map((m) => (typeof m === "object" ? m : { value: m }));
    const size = num(v.size, wide ? 15 : 12) * U;
    const pIn = easeOutExpo(clamp(lp / 0.32)), sSpring = spring(clamp(lp / 0.5), 1.2);
    const shown = countUp(val, clamp(lp / 0.55), dec);
    const R0 = Math.min(W, H) * (wide ? 0.30 : 0.36);
    const arcSvg = `<svg viewBox="0 0 200 200" style="position:absolute;left:50%;top:50%;width:${(R0 * 2.4).toFixed(0)}px;height:${(R0 * 2.4).toFixed(0)}px;transform:translate(-50%,-50%) rotate(-90deg);overflow:visible">
      <circle cx="100" cy="100" r="86" fill="none" stroke="${rgba(PAL.muted || PAL.text, 0.16)}" stroke-width="7"/>
      <circle cx="100" cy="100" r="86" fill="none" stroke="${PAL.primary}" stroke-width="7" stroke-linecap="round" pathLength="1000" stroke-dasharray="1000" stroke-dashoffset="${(1000 * (1 - arc * pIn)).toFixed(1)}"/>
      <circle cx="100" cy="100" r="74" fill="none" stroke="${rgba(PAL.accent, 0.5)}" stroke-width="1.5" stroke-dasharray="2 9" transform="rotate(${(t * 9 % 360).toFixed(1)} 100 100)"/>
    </svg>`;
    const chips = mini.map((m, i) => {
      const a = -Math.PI / 2 + (i - (mini.length - 1) / 2) * (wide ? 0.85 : 1.15) + Math.sin(t * 0.5 + i) * 0.04;
      const rr = R0 * (wide ? 1.78 : 1.5) * (1 + 0.03 * Math.sin(t + i));
      const x = W / 2 + Math.cos(a) * rr, y = H * (wide ? 0.5 : 0.42) + Math.sin(a) * rr * (wide ? 0.62 : 0.9);
      const cp = clamp((lp - 0.22 - i * 0.09) / 0.4);
      if (cp <= 0) return "";
      const mv = countUp(num(m.value, 0), clamp(cp * 1.3), digitsFor(m.value));
      return `<div class="mini-chip" style="position:absolute;left:${x.toFixed(0)}px;top:${y.toFixed(0)}px;transform:translate(-50%,-50%);${chip(cp, i)}">
        <div class="mini-val" style="color:${[PAL.primary, PAL.secondary, PAL.accent][i % 3]}">${pre || ""}${fmt(mv, digitsFor(m.value))}${m.unit ? `<span class="mini-unit">${esc(m.unit)}</span>` : ""}</div>
        ${m.label ? `<div class="mini-lab">${esc(m.label)}</div>` : ""}</div>`;
    }).join("");
    const sub = sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 4))}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : "";
    return `<div class="stack" style="position:relative;width:100%;height:100%;align-items:center;justify-content:center">
      ${sub}${arcSvg}
      <div style="position:relative;display:flex;flex-direction:column;align-items:center;transform:scale(${(0.86 + 0.14 * sSpring).toFixed(4)})">
        <div class="sb-val" style="font-family:${FONTS.display()};font-size:${size.toFixed(0)}px;font-weight:800;line-height:0.94;letter-spacing:-0.03em;filter:blur(${((1 - pIn) * U * 1.6).toFixed(2)}px);color:${PAL.text};text-shadow:0 ${u(0.8)} ${u(2.4)} ${SCRIM}0.35)">${pre}${fmt(shown, dec)}<span style="font-size:${(size * 0.36).toFixed(0)}px;color:${PAL.primary};margin-left:0.08em">${esc(unit)}</span></div>
        ${label ? `<div class="sb-lab" style="${fadeUp(clamp((lp - 0.3) / 0.3))}">${esc(label)}</div>` : ""}
        ${sc.body ? `<p class="body" style="${fadeUp(clamp((lp - 0.45) / 0.3))};max-width:${wide ? 52 : 34}ch;font-size:${u(1.5)}">${esc(sc.body)}</p>` : ""}
      </div>${chips}</div>`;
  });
  DOC("stat_burst", "Broadcast hero number: counter with blur-in and spring overshoot inside a drawn progress arc, orbiting mini-stat chips that count in, beat-reactive scale. The pro version of big_stat.", "title,subtitle,body,visual.statValue,visual.statPrefix,visual.statUnit,visual.statLabel,visual.arc,visual.mini[{value,unit,label}],visual.size");

  // ================================================================ DEVICE MOCK
  R("device_mock", (sc, lf, lp) => {
    const v = sc.visual || {}, t = lf / FPS, wide = LAYOUT === "wide";
    const device = ["browser", "laptop", "phone"].includes(v.device) ? v.device : "browser";
    const url = String(v.url || "yourproduct.com");
    const headline = String(v.headline || sc.title || "Meet your product");
    const blocks = (Array.isArray(v.blocks) ? v.blocks : [{ label: "Load", value: "×9" }, { label: "Teams", value: "4.2k" }, { label: "Uptime", value: "99.9%" }]).slice(0, 4).map((b) => (typeof b === "object" ? b : { label: String(b) }));
    const bars = (Array.isArray(v.chartBars) ? v.chartBars : [34, 52, 41, 66, 58, 78, 92]).slice(0, 10).map(Number);
    const pIn = spring(clamp(lp / 0.45), 1.1);
    const typed = url.slice(0, Math.round(clamp((lp - 0.15) / 0.3) * url.length));
    const hp = clamp((lp - 0.3) / 0.4);
    // cursor rides a little tour: nav → headline → chart → button
    const tour = [[0.3, 0.18, 0.1], [0.5, 0.42, 0.3], [0.68, 0.62, 0.5], [0.86, 0.8, 0.72]].map((k, i) => ({ at: k[0], x: k[1], y: k[2], i }));
    let seg = tour[tour.length - 1], prev = tour[0];
    for (let i = 0; i < tour.length - 1; i++) if (lp >= tour[i].at && lp <= tour[i + 1].at) { prev = tour[i]; seg = tour[i + 1]; }
    const ct = easeInOutQuad(clamp((lp - prev.at) / Math.max(0.05, seg.at - prev.at)));
    const cx = lerp(prev.x, seg.x, ct), cy = lerp(prev.y, seg.y, ct);
    const clickAt = tour.map((k) => k.at + 0.12).find((a) => Math.abs(lp - a) < 0.06);
    const uiBar = `<div class="dm-nav"><span class="dm-dot"></span><span class="dm-dot"></span><span class="dm-dot"></span><div class="dm-url">${esc(typed)}${lp < 0.5 ? "▍" : ""}</div></div>`;
    const uiHead = `<div class="dm-h" style="opacity:${st8(clamp(hp * 1.6))};transform:translate3d(0,${((1 - easeOutCubic(hp)) * U * 1.1).toFixed(2)}px,0)">${esc(headline)}</div>`;
    const uiBlocks = blocks.map((b, i) => { const bp = clamp((lp - 0.42 - i * 0.07) / 0.35); return `<div class="dm-block" style="${chip(bp, i)}"><div class="dm-bv" style="color:${[PAL.primary, PAL.secondary, PAL.accent][i % 3]}">${esc(String(b.value ?? "—"))}</div><div class="dm-bl">${esc(String(b.label))}</div></div>`; }).join("");
    const chart = `<svg viewBox="0 0 300 90" class="dm-chart" preserveAspectRatio="none">${bars.map((b, i) => { const bp = clamp((lp - 0.55 - i * 0.05) / 0.4); return `<rect x="${(14 + i * (272 / bars.length)).toFixed(1)}" y="${(84 - b * 0.78 * easeOutBack(bp, 1.4)).toFixed(1)}" width="${(272 / bars.length * 0.62).toFixed(1)}" height="${(b * 0.78 * easeOutBack(bp, 1.4) + 3).toFixed(1)}" rx="3" fill="${i === bars.length - 1 ? PAL.accent : rgba(PAL.primary, 0.85)}"/>`; }).join("")}<path d="M14 84 L286 84" stroke="${rgba(PAL.muted || PAL.text, 0.3)}" stroke-width="1.5"/></svg>`;
    const btnP = clamp((lp - 0.8) / 0.2);
    const btn = `<div class="dm-btn" style="opacity:${st8(btnP)};transform:scale(${(0.8 + 0.2 * spring(btnP)).toFixed(3)});background:${PAL.primary};color:${LIGHT ? "#fff" : PAL.background}">Get started</div>`;
    const inner = `${uiBar}<div class="dm-body"><div style="flex:1">${uiHead}<div style="display:flex;gap:${u(0.9)};flex-wrap:wrap;margin-top:${u(1.2)}">${uiBlocks}</div></div><div style="flex:0 0 ${wide ? 38 : 100}%">${chart}${btn}</div></div>`;
    const cursor = `<svg class="dm-cursor" viewBox="0 0 24 24" style="position:absolute;left:${(cx * 100).toFixed(1)}%;top:${(cy * 100).toFixed(1)}%;width:${u(2.2)};height:${u(2.2)};transform:translate(-10%,-6%);opacity:${st8(clamp(lp * 3))};filter:drop-shadow(0 2px 4px rgba(0,0,0,0.4))"><path d="M4 2 L4 20 L8.6 15.8 L11.4 22 L14 20.8 L11.2 14.8 L17 14.2 Z" fill="#fff" stroke="#1a1a1a" stroke-width="1.4"/></svg>`;
    const ripple = clickAt != null ? `<div style="position:absolute;left:${(cx * 100).toFixed(1)}%;top:${(cy * 100).toFixed(1)}%;width:${u(2.6)};height:${u(2.6)};transform:translate(-50%,-50%);border-radius:50%;border:${u(0.22)} solid ${PAL.accent};opacity:${st8(1 - Math.abs(lp - clickAt) / 0.06)}"></div>` : "";
    let frame = "";
    const shellIn = `opacity:${st8(clamp(pIn * 1.4))};transform:translate3d(0,${((1 - pIn) * U * 4).toFixed(2)}px,0) rotateX(${((1 - pIn) * -6).toFixed(2)}deg)`;
    if (device === "phone") frame = `<div class="dm-phone" style="${shellIn};${lift(pIn)}"><div class="dm-notch"></div><div class="dm-screen">${inner}</div></div>`;
    else if (device === "laptop") frame = `<div class="dm-laptop" style="${shellIn}"><div class="dm-screen" style="border-radius:${u(0.8)} ${u(0.8)} 0 0">${inner}</div><div class="dm-base"></div></div>`;
    else frame = `<div class="dm-browser" style="${shellIn};${lift(pIn)}">${inner}</div>`;
    const sub = sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 4))};margin-bottom:${u(1.2)}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : "";
    return `<div class="stack" style="width:100%;height:100%;align-items:center;justify-content:center;position:relative">${sub}${frame}${cursor}${ripple}${sc.title && v.caption !== false ? `<div class="h" style="position:absolute;bottom:calc(var(--safe-bottom) + ${u(1)});left:calc(var(--safe-left) + ${u(2)});font-size:${u(wide ? 2.6 : 3.0)};max-width:24ch;${fadeUp(clamp((lp - 0.5) / 0.3))}">${kineticWords(splitWords(sc.title), clamp(lp * 2.2))}</div>` : ""}</div>`;
  });
  DOC("device_mock", "Product-video hero shot: a laptop / browser / phone frame with a living UI inside — URL typing, headline, metric blocks, a bar chart that draws, a cursor touring the screen with click ripples, a CTA button.", "title,subtitle,visual.device=browser|laptop|phone,visual.url,visual.headline,visual.blocks[{label,value}],visual.chartBars[number[]],visual.caption");

  // ================================================================ COUNTER WALL
  R("counter_wall", (sc, lf, lp) => {
    const v = sc.visual || {}, wide = LAYOUT === "wide";
    const counters = (Array.isArray(v.counters) ? v.counters : []).slice(0, 9);
    if (!counters.length) counters.push({ label: "Metric", value: 100, unit: "%" }, { label: "Another", value: 42, unit: "k" }, { label: "Third", value: 9.9, unit: "/10" }, { label: "Growth", value: 3.4, unit: "×" });
    const n = counters.length, cols = wide ? Math.min(n, n > 4 ? 3 : 2) : Math.min(n, 2), rows = Math.ceil(n / cols);
    const odometer = (val, p, col) => {
      const dec = digitsFor(val); const str = fmt(countUp(val, p, dec), dec); const parts = String(str).split(".");
      const intChars = Array.from(parts[0]); const cells = [...intChars.map((ch) => ({ ch, roll: false })), ...(parts[1] ? Array.from(parts[1]).map((ch) => ({ ch, roll: false })) : [])];
      return cells.map((cell, i) => {
        const isDigit = /[0-9]/.test(cell.ch);
        if (!isDigit) return `<span class="odo-sep">${esc(cell.ch)}</span>`;
        const target = Number(cell.ch); const dp = clamp(p * 1.25 - i * 0.05);
        const roll = dp <= 0 ? 9 : Math.max(0, target - Math.round((1 - easeOutExpo(dp)) * 9));
        return `<span class="odo-digit"><span class="odo-reel" style="transform:translateY(${(-roll * 1.0).toFixed(2)}em)">${Array.from({ length: 10 }, (_, d) => `<span>${d}</span>`).join("")}</span></span>`;
      }).join("");
    };
    const cards = counters.map((c, i) => {
      const p = clamp((lp - i * 0.09) / 0.5); if (p <= 0) return "";
      const col = [PAL.primary, PAL.secondary, PAL.accent][i % 3];
      return `<div class="odo-card" style="${chip(p, i)};${lift(spring(p), col)};border-top:${u(0.28)} solid ${col}">
        <div class="odo-val" style="font-family:${FONTS.display()};color:${PAL.text}">${odometer(num(c.value, 0), p, i)}${c.unit ? `<span class="odo-unit" style="color:${col}">${esc(String(c.unit))}</span>` : ""}</div>
        ${c.label ? `<div class="odo-lab">${esc(String(c.label))}</div>` : ""}${c.note ? `<div class="odo-note">${esc(String(c.note))}</div>` : ""}</div>`;
    }).join("");
    const sub = sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 4))}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : "";
    return `<div class="stack" style="width:100%;height:100%;justify-content:center;position:relative">${sub}${sc.title ? `<div class="h" style="font-size:${u(wide ? 3.2 : 3.6)};${fadeUp(clamp(lp * 3))}">${kineticWords(splitWords(sc.title), clamp(lp * 2))}</div>` : ""}<div class="odo-grid" style="grid-template-columns:repeat(${cols},1fr);gap:${u(1.4)};width:${wide ? 86 : 94}%">${cards}</div>${sc.body ? `<p class="body" style="${fadeUp(clamp((lp - 0.5) / 0.3))};max-width:60ch">${esc(sc.body)}</p>` : ""}</div>`;
  });
  DOC("counter_wall", "A board of odometer counters — every digit is a reel that rolls into place with staggered springs, cards lifting with coloured top rules. The state-of-the-world moment in a professional video.", "title,subtitle,body,visual.counters[{value,unit,label,note}]");

  // ================================================================ PANEL MAGAZINE
  R("panel_magazine", (sc, lf, lp) => {
    const v = sc.visual || {}, wide = LAYOUT === "wide";
    let panels = (Array.isArray(v.panels) ? v.panels : []).slice(0, 3).map((p, i) => (typeof p === "object" ? p : { title: String(p) }));
    if (!panels.length && sc.title) panels = [{ kicker: "01", title: sc.title, text: sc.body || "" }];
    const n = panels.length || 1;
    const cols = wide ? n : 1;
    const cards = panels.map((p, i) => {
      const pr = clamp((lp - i * 0.14) / 0.55); if (pr <= 0) return "";
      const dir = i % 2 ? 1 : -1;
      const tone = [PAL.primary, PAL.secondary, PAL.accent][i % 3];
      const numeral = String(p.kicker || p.numeral || `0${i + 1}`).slice(0, 4);
      return `<div class="pm-panel" style="opacity:${st8(clamp(pr * 1.5))};transform:translate3d(${((1 - easeOutCubic(pr)) * dir * W * 0.28).toFixed(1)}px,${wide && n > 2 && i === 1 ? 6 : 0}%,0) skewX(${((1 - pr) * dir * 7).toFixed(2)}deg)">
        <div class="pm-duo" style="background:linear-gradient(135deg, ${rgba(tone, 0.9)}, ${mix(tone, LIGHT ? "#ffffff" : "#000000", 0.55)})"></div>
        <div aria-hidden="true" class="pm-num" style="color:${rgba(LIGHT ? "#101418" : "#ffffff", 0.13)};font-family:${FONTS.display()}">${esc(String(p.numeral || p.kicker || `0${i + 1}`).slice(0, 4))}</div>
        ${p.kicker && p.numeral ? `<div class="pm-kick" style="color:${tone}">${esc(String(p.kicker))}</div>` : ""}
        <div class="pm-title">${kineticWords(splitWords(String(p.title || "")), clamp(pr * 1.6))}</div>
        ${p.text ? `<div class="pm-text">${esc(String(p.text))}</div>` : ""}
      </div>`;
    }).join("");
    return `<div class="stack" style="width:100%;height:100%;justify-content:center">${sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 4))}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""}<div class="pm-grid" style="display:grid;grid-template-columns:repeat(${cols},1fr);gap:${u(1.6)};width:${wide ? 88 : 96}%;align-items:stretch">${cards}</div>${sc.title && !panels[0]?.title ? `<div class="h" style="${fadeUp(clamp(lp * 3))};font-size:${u(3.2)}">${esc(sc.title)}</div>` : ""}</div>`;
  });
  DOC("panel_magazine", "Editorial spread: duotone gradient panels with giant ghost numerals, kickers and titles, sliding in from alternating sides with skew and settling; the middle panel offsets for a magazine rhythm.", "title,subtitle,visual.panels[{kicker,numeral,title,text}]");

  // ================================================================ COMPARISON WIPE
  R("comparison_wipe", (sc, lf, lp) => {
    const v = sc.visual || {}, wide = LAYOUT === "wide";
    const left = v.left || { title: "Before", items: ["manual", "slow", "unverified"] };
    const right = v.right || { title: "After", items: ["automatic", "fast", "verified"] };
    const wipe = lerp(0.5, clampv(v.endAt, 0.3, 0.85, 0.68), easeInOutCubic(clamp(lp / 0.7)));
    const list = (side, items, delay) => (items || []).slice(0, 5).map((it, i) => { const p = clamp((lp - delay - i * 0.08) / 0.35); return `<li style="${chip(p, i)}">${esc(String(it))}</li>`; }).join("");
    const I = ic(); const licon = I && left.icon && I.ICON_NAMES.includes(left.icon), ricon = I && right.icon && I.ICON_NAMES.includes(right.icon);
    const panel = (side, d, col, alignR) => `<div style="position:absolute;inset:0;background:${rgba(col, LIGHT ? 0.10 : 0.16)};display:flex;flex-direction:column;justify-content:center;align-items:${alignR ? "flex-end" : "flex-start"};padding:calc(var(--safe-left) + ${u(wide ? 4 : 2)})">
      <div class="cw-tag" style="background:${col};color:${LIGHT ? "#fff" : PAL.background};${fadeUp(clamp((lp - d) / 0.3))}">${esc(String(side.title))}</div>
      ${licon && !alignR || ricon && alignR ? `<div style="width:${u(4.6)};height:${u(4.6)};margin:${u(1)} 0;opacity:${st8(clamp((lp - d) / 0.3))}">${I.iconSvg(alignR ? right.icon : left.icon, clamp((lp - d) / 0.3))}</div>` : ""}
      <ul class="cw-list" style="text-align:${alignR ? "right" : "left"}">${list(side, side.items, d + 0.1)}</ul></div>`;
    return `<div class="stack" style="width:100%;height:100%;position:relative">
      <div style="position:absolute;inset:0;overflow:hidden;border-radius:${u(1.4)};${lift(0.6)}">${panel(left, 0.05, PAL.muted || PAL.text, false)}</div>
      <div style="position:absolute;inset:0;overflow:hidden;border-radius:${u(1.4)};clip-path:inset(0 0 0 ${(wipe * 100).toFixed(2)}%);${lift(0.6)}">${panel(right, 0.25, PAL.primary, true)}</div>
      <div style="position:absolute;left:${(wipe * 100).toFixed(2)}%;top:0;bottom:0;width:${u(0.3)};background:${PAL.accent};transform:translateX(-50%);box-shadow:0 0 ${u(1.4)} ${rgba(PAL.accent, 0.8)}"></div>
      <div style="position:absolute;left:${(wipe * 100).toFixed(2)}%;top:50%;transform:translate(-50%,-50%) rotate(${(Math.sin(lf / FPS * 2) * 8).toFixed(1)}deg);width:${u(3.4)};height:${u(3.4)};border-radius:50%;background:${PAL.accent};display:flex;align-items:center;justify-content:center;color:${LIGHT ? "#fff" : PAL.background};font-size:${u(1.6)};font-weight:800">↔</div>
      ${sc.title ? `<div class="h" style="position:absolute;top:calc(var(--safe-top) + ${u(1)});left:50%;transform:translateX(-50%);font-size:${u(wide ? 2.6 : 3.0)};max-width:30ch;text-align:center;${fadeUp(clamp(lp * 3))}">${esc(sc.title)}</div>` : ""}</div>`;
  });
  DOC("comparison_wipe", "Before/after split screen with an animated wipe: the handle sweeps from the middle to reveal the better side, lists stagger in on both panels, the knob tilts playfully.", "title,visual.left{title,icon,items},visual.right{title,icon,items},visual.endAt");

  // ================================================================ QUOTE MARKER
  R("quote_marker", (sc, lf, lp) => {
    const v = sc.visual || {}, wide = LAYOUT === "wide";
    const text = String(sc.body || v.text || sc.title || "");
    const hl = String(v.highlight || "").trim();
    let body;
    if (hl && text.toLowerCase().includes(hl.toLowerCase())) {
      const i = text.toLowerCase().indexOf(hl.toLowerCase());
      body = `${esc(text.slice(0, i))}<span class="qm-hl"><span class="qm-marker" style="transform:scaleX(${st8(easeOutExpo(clamp((lp - 0.35) / 0.45)))})"></span><span class="qm-hl-text" style="opacity:${st8(clamp(lp * 1.4))}">${esc(text.slice(i, i + hl.length))}</span></span>${esc(text.slice(i + hl.length))}`;
    } else body = kineticWords(splitWords(text), clamp(lp * 1.1));
    const att = v.attribution || sc.subtitle || "";
    return `<div class="stack" style="width:100%;height:100%;justify-content:center;align-items:${wide ? "flex-start" : "center"};text-align:${wide ? "left" : "center"};position:relative">
      <div class="qm-quote" style="color:${rgba(PAL.primary, 0.25)};font-family:${FONTS.display()};position:absolute;top:calc(var(--safe-top) + ${u(0.5)});${wide ? "left:calc(var(--safe-left) + ${u(1)})" : "left:50%;transform:translateX(-50%)"};transform-origin:${wide ? "left" : "center"};transform:scale(${(0.8 + 0.2 * spring(clamp(lp / 0.4), 1.3)).toFixed(3)})">“</div>
      <blockquote class="qm-body" style="max-width:${wide ? 62 : 40}ch;font-size:${u(wide ? 3.4 : 3.8)};font-family:${FONTS.display()};font-weight:700;line-height:1.22;letter-spacing:-0.01em">${body}</blockquote>
      ${att ? `<div class="qm-att" style="${fadeUp(clamp((lp - 0.55) / 0.3))}"><span class="qm-rule"></span><span>${esc(att)}</span></div>` : ""}</div>`;
  });
  DOC("quote_marker", "Big editorial quote with a marker-pen highlight that sweeps across the key phrase (visual.highlight), an oversized settling quotation mark and an attribution card.", "body,visual.text,visual.highlight,visual.attribution,subtitle");

  // ================================================================ HERO STATEMENT
  R("hero_statement", (sc, lf, lp) => {
    const v = sc.visual || {}, t = lf / FPS, wide = LAYOUT === "wide";
    const words = splitWords(sc.title || "Make it unforgettable");
    const layers = [0.35, 0.6, 1.0];
    const rays = `<div aria-hidden="true" style="position:absolute;inset:-20%;background:conic-gradient(from ${(t * 6 % 360).toFixed(1)}deg at 50% 120%, ${rgba(PAL.primary, 0.10)} 0deg, transparent 24deg, ${rgba(PAL.secondary, 0.08)} 48deg, transparent 72deg, ${rgba(PAL.accent, 0.07)} 110deg, transparent 140deg);filter:blur(${u(1.2)});opacity:${st8(clamp(lp * 2))}"></div>`;
    const orbs = [PAL.primary, PAL.secondary, PAL.accent].map((c, i) => `<div aria-hidden="true" style="position:absolute;left:${(20 + i * 28 + Math.sin(t * 0.3 + i * 2) * 8).toFixed(1)}%;top:${(18 + ((i * 27 + t * 4) % 60)).toFixed(1)}%;width:${u(16 + i * 7)};height:${u(16 + i * 7)};border-radius:50%;background:radial-gradient(circle at 35% 35%, ${rgba(c, 0.5)}, ${rgba(c, 0)} 70%);filter:blur(${u(1)});opacity:0.7"></div>`).join("");
    const p = clamp(lp / 0.55);
    return `<div class="stack" style="width:100%;height:100%;align-items:center;justify-content:center;position:relative;text-align:center">
      ${rays}${orbs}
      ${sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 4))};position:relative"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""}
      <div class="h" style="position:relative;font-size:${u(fs(9, 10, 8.5, 9))};max-width:${wide ? 22 : 15}ch;line-height:0.98;filter:drop-shadow(0 ${u(0.6)} ${u(2)} ${SCRIM}0.45)">
        ${words.map((w, i) => { const wp = clamp((p - i * 0.08) / 0.5); const a = antic(wp, U * 0.8); return `<span style="display:inline-block;margin:0 0.14em;opacity:${st8(clamp(wp * 1.8))};transform:translate3d(${a.toFixed(2)}px,${((1 - spring(wp, 1.25)) * U * 2.2).toFixed(2)}px,0) scale(${(0.92 + 0.08 * spring(wp, 1.25)).toFixed(4)}) rotate(${((1 - wp) * (i % 2 ? 2 : -2)).toFixed(2)}deg);color:${i % 3 === 1 ? PAL.primary : i % 3 === 2 && words.length > 3 ? PAL.accent : PAL.text}">${esc(w)}</span>`; }).join(" ")}
      </div>
      ${sc.body ? `<p class="body" style="position:relative;${fadeUp(clamp((lp - 0.5) / 0.3))};max-width:46ch;font-size:${u(1.7)}">${esc(sc.body)}</p>` : ""}
      ${v.ctaText ? `<div class="dm-btn" style="position:relative;margin-top:${u(1)};opacity:${st8(clamp((lp - 0.6) / 0.3))};background:${PAL.primary};color:${LIGHT ? "#fff" : PAL.background};transform:scale(${(0.85 + 0.15 * spring(clamp((lp - 0.6) / 0.3))).toFixed(3)})">${esc(String(v.ctaText))}</div>` : ""}
    </div>`;
  });
  DOC("hero_statement", "Cinematic interstitial: rotating light rays, drifting gradient orbs, and the statement word-by-word with anticipation pull-back, spring overshoot and accent-coloured keywords. The trailer moment.", "title,subtitle,body,visual.ctaText");
})();
