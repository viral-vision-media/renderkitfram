import { resolveRenderProfile, dedupeProfiles } from "./profiles.ts";
import { secondsToFrames, samplesPerFrame } from "./timeline.ts";
import type { CreativeInput } from "./schemas.ts";
import { BGM_MOODS, SCENE_DOCS, SFX_KINDS, sceneKindOrError, describeSfx } from "./catalogue.ts";
import { PLATFORM_FPS } from "./types.ts";
import type { ColorPalette, NarrationSegment, ProductionManifest, SceneSpec, SfxCue, SfxDesign, TransitionSpec, VisualSystem } from "./types.ts";

export const SCENE_LIBRARY = Object.keys(SCENE_DOCS);
export const VISUAL_SYSTEM_LIST: VisualSystem[] = ["aurora", "paper", "blueprint", "cinema", "neon", "minimal", "organic", "mono", "gradient_mesh"];
export const COMMON_T = 0.34; // must match the scene runtime's entrance window
export const MAX_DURATION_SECONDS = 1800;

/** Named palettes stay available for explicit requests; by default the palette is generated from the brief. */
export const PALETTES: Record<string, ColorPalette> = {
  obsidian_neon: { name: "Obsidian Neon", background: "#07090F", surface: "#111625", primary: "#38BDF8", secondary: "#818CF8", accent: "#2DD4BF", text: "#F8FAFC", muted: "#94A3B8" },
  solar_editorial: { name: "Solar Editorial", background: "#0C0A09", surface: "#1C1917", primary: "#F59E0B", secondary: "#FB7185", accent: "#FBBF24", text: "#FAFAF9", muted: "#A8A29E" },
  aurora_science: { name: "Aurora Science", background: "#041016", surface: "#0B1F2A", primary: "#10B981", secondary: "#06B6D4", accent: "#A3E635", text: "#ECFEFF", muted: "#84A9B8" },
  velvet_cinema: { name: "Velvet Cinema", background: "#0D0714", surface: "#1A1026", primary: "#C084FC", secondary: "#F472B6", accent: "#60A5FA", text: "#FAF5FF", muted: "#A78BFA" },
  crimson_kinetic: { name: "Crimson Kinetic", background: "#0A0708", surface: "#1A1114", primary: "#F43F5E", secondary: "#FB923C", accent: "#FDE047", text: "#FFF1F2", muted: "#B49BA1" },
  slate_corporate: { name: "Slate Corporate", background: "#0F172A", surface: "#1E293B", primary: "#3B82F6", secondary: "#6366F1", accent: "#38BDF8", text: "#F8FAFC", muted: "#94A3B8" },
  paper_ivory: { name: "Paper Ivory", background: "#F4EFE6", surface: "#FFFFFF", primary: "#1D3557", secondary: "#457B9D", accent: "#E63946", text: "#1B1B1B", muted: "#6B6B6B" },
  paper_sage: { name: "Paper Sage", background: "#EEF1EA", surface: "#FFFFFF", primary: "#2F5D50", secondary: "#588157", accent: "#BC4749", text: "#1F2421", muted: "#6B7280" },
  ink_blueprint: { name: "Ink Blueprint", background: "#04122E", surface: "#0B2A55", primary: "#60A5FA", secondary: "#22D3EE", accent: "#FDE68A", text: "#EFF6FF", muted: "#93A7C4" },
  neon_grid: { name: "Neon Grid", background: "#0B0316", surface: "#1A0B2E", primary: "#F0ABFC", secondary: "#22D3EE", accent: "#F472B6", text: "#FDF4FF", muted: "#A99BC5" },
  mono_ink: { name: "Mono Ink", background: "#0B0B0B", surface: "#161616", primary: "#FFFFFF", secondary: "#BDBDBD", accent: "#FFFFFF", text: "#FFFFFF", muted: "#A3A3A3" },
  minimal_clay: { name: "Minimal Clay", background: "#E8E3DC", surface: "#FFFFFF", primary: "#D96C3F", secondary: "#3A6EA5", accent: "#1B1B1B", text: "#1B1B1B", muted: "#6B6B6B" },
  organic_lagoon: { name: "Organic Lagoon", background: "#06231F", surface: "#0C3A33", primary: "#34D399", secondary: "#22D3EE", accent: "#A7F3D0", text: "#ECFDF5", muted: "#8CB8AD" },
  mesh_sunset: { name: "Mesh Sunset", background: "#12081F", surface: "#231036", primary: "#FB7185", secondary: "#A78BFA", accent: "#FDBA74", text: "#FFF7ED", muted: "#C4B5FD" },
  deep_forest: { name: "Deep Forest", background: "#07140D", surface: "#0E2417", primary: "#4ADE80", secondary: "#A3E635", accent: "#FDE047", text: "#F0FDF4", muted: "#86B591" },
};
export const PALETTE_NAMES = Object.keys(PALETTES);

export type Genre = "explainer" | "documentary" | "promo" | "tutorial" | "data_story" | "brand_story" | "product" | "cinematic_art" | "social_clip" | "presentation" | "narrative" | "event";
export const GENRES: Genre[] = ["explainer", "documentary", "promo", "tutorial", "data_story", "brand_story", "product", "cinematic_art", "social_clip", "presentation", "narrative", "event"];

// ---------------------------------------------------------------- color tools (generative palettes)
function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) { h ^= input.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h >>> 0);
}
function hslToHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + h / 30) % 12; const c = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1); return Math.round(255 * c).toString(16).padStart(2, "0"); };
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16); const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function contrast(a: string, b: string): number { const la = luminance(a), lb = luminance(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); }
function readable(fg: string, bg: string, min = 4.5): string {
  let n = parseInt(fg.slice(1), 16); let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255; const light = luminance(bg) > 0.4;
  for (let i = 0; i < 40 && contrast(`#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0").toUpperCase()}`, bg) < min; i++) { r += light ? -6 : 6; g += light ? -6 : 6; b += light ? -6 : 6; r = Math.max(0, Math.min(255, r)); g = Math.max(0, Math.min(255, g)); b = Math.max(0, Math.min(255, b)); }
  n = (r << 16) | (g << 8) | b;
  return `#${n.toString(16).padStart(6, "0").toUpperCase()}`;
}
const HUE_WORDS: Array<[RegExp, number]> = [
  [/space|cosmos|quantum|star|galaxy|astro|nebula|mystery|night/, 255], [/ocean|water|climate|marine|reef|rain|sea/, 192], [/forest|nature|eco|green|earth|sustain|garden/, 140],
  [/finance|saas|enterprise|corporate|business|report|quarterly|bank/, 215], [/cinema|film|music|art|luxury|dream|fantasy|story/, 290], [/launch|promo|sport|fitness|gaming|alert|sale|energy/, 350],
  [/warm|gold|founder|inspire|education|history|heritage|coffee|food|heritage/, 30], [/tech|code|ai\b|data|science|cloud|api|software|engineering|robot/, 200], [/retro|neon|synth|cyber|party|arcade/, 310],
  [/health|wellness|bio|medical|care/, 160], [/fashion|beauty|jewel/, 320], [/sun|summer|travel|beach|festival/, 45], [/kids|play|fun|toys/, 80],
];
/** Generates a harmonious, contrast-safe palette from the brief's words + a seed (no fixed palette list). */
export function generatePalette(seed: number, text: string, light: boolean, explicitHue?: number): ColorPalette {
  const t = text.toLowerCase();
  let hue = explicitHue ?? (seed * 47) % 360;
  for (const [re, h] of HUE_WORDS) if (re.test(t)) { hue = h; break; }
  hue = (hue + ((seed % 7) - 3) * 4 + 360) % 360;
  const harmony = seed % 3; // 0 analogous, 1 complementary, 2 triadic
  const h2 = (hue + (harmony === 1 ? 180 : harmony === 2 ? 120 : 24) + 360) % 360;
  const h3 = (hue + (harmony === 2 ? 240 : harmony === 1 ? 150 : -28) + 360) % 360;
  const bg = light ? hslToHex(hue, 0.22, 0.955) : hslToHex(hue, 0.42, 0.065 + (seed % 3) * 0.015);
  const surface = light ? "#FFFFFF" : hslToHex(hue, 0.38, 0.14 + (seed % 2) * 0.02);
  const primary = readable(hslToHex(hue, light ? 0.72 : 0.85, light ? 0.36 : 0.6), bg);
  const secondary = readable(hslToHex(h2, light ? 0.62 : 0.75, light ? 0.4 : 0.64), bg);
  const accent = readable(hslToHex(h3, light ? 0.85 : 0.92, light ? 0.42 : 0.62), bg);
  const textColor = light ? "#1B1B1B" : "#F8FAFC";
  const muted = readable(hslToHex(hue, 0.18, light ? 0.42 : 0.68), bg, 3);
  return { name: `Generated H${Math.round(hue)}`, background: bg, surface, primary, secondary, accent, text: textColor, muted };
}

export function inferGenre(input: { brief?: string; topic?: string; style?: string; genre?: string }): Genre {
  if (input.genre) {
    const g = input.genre.toLowerCase();
    const hit = GENRES.find((x) => g.includes(x.split("_")[0]) || g.replace(/[\s-]/g, "_") === x);
    if (hit) return hit;
  }
  const text = `${input.style || ""} ${input.brief || ""} ${input.topic || ""}`.toLowerCase();
  const rules: Array<[RegExp, Genre]> = [
    [/tutorial|how[- ]to|guide|step[- ]by[- ]step|walkthrough|lesson|course|demo(nstration)?/, "tutorial"],
    [/documentary|history|biography|archive|reportage|interview|investigat/, "documentary"],
    [/promo(tional)?|ad(vert)?\b|launch|sale|offer|campaign|trailer|teaser|announcement/, "promo"],
    [/chart|statistic|metric|growth|revenue|kpi|dashboard|quarterly|numbers|percent|%|data/, "data_story"],
    [/brand|company|mission|values|about us|culture|founder|story of/, "brand_story"],
    [/product|feature|gadget|device|app\b|tool|review|unboxing|hardware/, "product"],
    [/music|abstract|art\b|experimental|visual poem|ambient|dream/, "cinematic_art"],
    [/reel|short|tiktok|instagram|viral|hook|social|youtube short/, "social_clip"],
    [/presentation|slides|keynote|webinar|quarterly review|all-hands|pitch/, "presentation"],
    [/chapter|epic|journey|tale|legend|drama|once upon|protagonist/, "narrative"],
    [/conference|meetup|summit|festival|event\b|countdown|save the date|webinar/, "event"],
    [/explain|why\b|how\b|what is|understand|introduction|beginner|science|concept/, "explainer"],
  ];
  for (const [re, g] of rules) if (re.test(text)) return g;
  return "explainer";
}

export function inferVisualSystem(genre: Genre, text: string, seed: number): VisualSystem {
  const t = text.toLowerCase();
  if (/paper|editorial|magazine|journal|notebook|typographic|serif|literary|memoir/.test(t)) return "paper";
  if (/blueprint|technical|engineering|code|software|api|architecture diagram|schematic|cyber|network|hardware/.test(t)) return "blueprint";
  if (/neon|retro|synth|arcade|vaporwave|night|club|glow/.test(t)) return "neon";
  if (/cinema|film|noir|drama|thriller|movie|letterbox|documentary/.test(t)) return "cinema";
  if (/minimal|clean|simple|flat|calm|zen|scandinavian|uncluttered/.test(t)) return "minimal";
  if (/organic|nature|wellness|bio|health|ocean|forest|water|flow/.test(t)) return "organic";
  if (/mono|black and white|greyscale|contrast|newspaper/.test(t)) return "mono";
  if (/gradient|mesh|colorful|vibrant|dreamy|sunset|aurora|cosmic/.test(t)) return "gradient_mesh";
  const byGenre: Record<Genre, VisualSystem[]> = {
    explainer: ["aurora", "gradient_mesh", "blueprint"], documentary: ["cinema", "paper"], promo: ["aurora", "neon", "gradient_mesh"], tutorial: ["blueprint", "aurora"],
    data_story: ["blueprint", "aurora", "minimal"], brand_story: ["minimal", "paper", "organic"], product: ["minimal", "aurora", "neon"], cinematic_art: ["cinema", "gradient_mesh", "mono"],
    social_clip: ["neon", "aurora", "gradient_mesh"], presentation: ["minimal", "aurora"], narrative: ["cinema", "paper"], event: ["neon", "gradient_mesh", "aurora"],
  };
  const opts = byGenre[genre];
  return opts[seed % opts.length];
}

function selectBgmMood(genre: Genre, text: string, explicit?: string): string {
  if (explicit) return explicit;
  const t = text.toLowerCase();
  if (/phonk|memphis|drift|midnight drive|cowbell/.test(t)) return "phonk";
  if (/amapiano|piano house|south african|log drum/.test(t)) return "amapiano";
  if (/drum.?n?.bass|drum and bass|dnb|jungle|breakbeat|170/.test(t)) return "drum_n_bass";
  if (/tech.?house|techno|warehouse|underground club|berlin/.test(t)) return "tech_house";
  if (/reggaeton|dembow|latin pop|bad bunny|maluma|daddy yankee/.test(t)) return "reggaeton";
  if (/\bdrill\b|uk drill|ny drill|sliding 808/.test(t)) return "drill";
  if (/city pop|80s japan|japanese pop|tokyo nights|anime/.test(t)) return "city_pop";
  if (/gospel|choir|church|worship|sunday|testimony/.test(t)) return "gospel_soul";
  if (/dark|tension|thriller|mystery|horror|suspense|haunt/.test(t)) return "dark_tension";
  if (/noir|detective|1940s|smoke|jazz club|shadow/.test(t)) return "cinematic_noir";
  if (/epic|trailer|hero|battle|climax|monumental|conquer|legend/.test(t)) return "epic_trailer";
  if (/victor|triumph|champion|award|ceremony|knight|kingdom|glory/.test(t)) return "heroic_orchestral";
  if (/sport|football|soccer|basketball|race|workout|training|match|athlete/.test(t)) return "sports_energy";
  if (/retro|synthwave|80s|vaporwave|arcade|neon|outrun/.test(t)) return "synthwave_retro";
  if (/future bass|edm drop|dubstep|wobble|hyper|glitch pop/.test(t)) return "future_bass";
  if (/dance|club|party|summer hit|festival anthem/.test(t)) return "dance_pop";
  if (/tropic|summer|island|beach|vacation|paradise|resort/.test(t)) return "tropical_house";
  if (/funky|funk|groove|disco|soul|70s/.test(t)) return "funky_groove";
  if (/jazz|cafe|lounge|bistro|coffee shop|late night/.test(t)) return "jazz_cafe";
  if (/afro|latin|salsa|samba|carnival|reggae?ton|world music|tribal/.test(t)) return "afro_latin";
  if (/folk|acoustic|campfire|country|singer-songwriter|road trip|hiking/.test(t)) return "acoustic_folk";
  if (/drone|meditat|ambient|mindful|sleep|breath|spa|zen/.test(t)) return "ambient_drone";
  if (/electronic|tech|cyber|future|ai\b|launch|gaming|fast|product|app\b|startup/.test(t)) return "electronic_pulse";
  if (/corporate|business|quarterly|report|presentation|webinar|saas/.test(t)) return "corporate_clean";
  if (/lofi|study|chill|calm|relax|tutorial| explainer|learning/.test(t)) return "lofi_study";
  if (/playful|fun|social|short|viral|kids|party|lifestyle/.test(t)) return "playful_tech";
  if (/warm|inspire|story|human|documentary|education|founder|heritage|wellness/.test(t)) return "warm_inspirational";
  const byGenre: Record<Genre, string> = {
    explainer: "lofi_study", documentary: "warm_inspirational", promo: "electronic_pulse", tutorial: "lofi_study", data_story: "corporate_clean", brand_story: "warm_inspirational",
    product: "corporate_clean", cinematic_art: "cinematic_ambient", social_clip: "playful_tech", presentation: "corporate_clean", narrative: "cinematic_ambient", event: "electronic_pulse",
  };
  return byGenre[genre];
}

const MOOD_BPM: Record<string, { bpm: number; key: string }> = {
  cinematic_ambient: { bpm: 84, key: "Emin" }, electronic_pulse: { bpm: 124, key: "Dmin" }, corporate_clean: { bpm: 112, key: "Cmaj" },
  warm_inspirational: { bpm: 96, key: "Gmaj" }, dark_tension: { bpm: 88, key: "Amin" }, playful_tech: { bpm: 120, key: "Fmaj" },
  lofi_study: { bpm: 76, key: "Dmaj" }, epic_trailer: { bpm: 100, key: "Cmin" },
  synthwave_retro: { bpm: 100, key: "Amin" }, funky_groove: { bpm: 108, key: "Gmaj" }, acoustic_folk: { bpm: 102, key: "Dmaj" }, jazz_cafe: { bpm: 116, key: "Cmaj" },
  afro_latin: { bpm: 110, key: "Fmaj" }, tropical_house: { bpm: 114, key: "Cmaj" }, cinematic_noir: { bpm: 78, key: "Dmin" }, heroic_orchestral: { bpm: 112, key: "Emaj" },
  future_bass: { bpm: 144, key: "Gmaj" }, ambient_drone: { bpm: 68, key: "Amaj" }, dance_pop: { bpm: 122, key: "Fmaj" }, sports_energy: { bpm: 130, key: "Emin" },
  phonk: { bpm: 138, key: "C#min" }, amapiano: { bpm: 112, key: "Amaj" }, drum_n_bass: { bpm: 174, key: "Fmin" }, tech_house: { bpm: 126, key: "Amin" },
  reggaeton: { bpm: 96, key: "Bmin" }, drill: { bpm: 142, key: "Emin" }, city_pop: { bpm: 108, key: "Dmaj" }, gospel_soul: { bpm: 82, key: "Gmaj" },
};

export function splitSentences(text: string): string[] {
  return (text || "").replace(/\s+/g, " ").split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length >= 4 && s.length <= 240);
}

const STOP = new Set(["the", "and", "for", "with", "that", "this", "from", "are", "into", "your", "our", "will", "can", "about", "a", "an", "of", "to", "in", "is", "it", "on", "as", "at", "by", "be", "or", "how", "why", "what", "when", "all", "more", "than", "their", "they", "we", "you"]);
function keywords(text: string, n = 8): string[] {
  const words = (text || "").toLowerCase().replace(/[^a-z0-9\s'-]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w));
  const freq = new Map<string, number>();
  for (const w of words) freq.set(w, (freq.get(w) || 0) + 1);
  return [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([w]) => w);
}
function titleCase(s: string): string { return s.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()); }
function titleOf(kw: string[], n = 3): string { return kw.length ? titleCase(kw.slice(0, n).join(" ")) : "The Big Picture"; }

function inferKind(v: Record<string, unknown>): string {
  if (v.chart) return "animated_chart";
  if (typeof v.shape === "string" && ["tesseract", "16cell", "24cell", "120cell", "5cell", "hypersphere"].includes(v.shape)) return "hyperdimensional";
  if (typeof v.fractal === "string" || typeof v.power === "number") return "fractal_3d";
  if (Array.isArray(v.lines) && typeof v.logoText === "string") return "logo_sting";
  if (Array.isArray(v.metrics) && v.metrics.length) return "data_infographic";
  if (typeof v.statValue === "number") return "big_stat";
  // v3.3 freehand layer: an authored illustration / storyboard / flow / type block is recognised from its payload
  // v3.4 pro layer: broadcast archetypes are recognised from their payloads
  if (v.device) return "device_mock";
  if (Array.isArray(v.counters)) return "counter_wall";
  if (Array.isArray(v.panels)) return "panel_magazine";
  if (Array.isArray(v.mini) || (v.arc != null && typeof v.statValue === "number")) return "stat_burst";
  if (v.highlight) return "quote_marker";
  if ((v.left || v.right) && v.wipe) return "comparison_wipe";
  if (v.hero) return "hero_statement";

  if (typeof v.svg === "string" && !Array.isArray(v.steps)) return "svg_story";
  if (Array.isArray(v.steps) && v.steps.length && typeof v.steps[0] === "object") return "step_story";
  if (Array.isArray(v.paths) || Array.isArray(v.nodes)) return "motion_paths";
  if (Array.isArray(v.lines) && v.lines.length) return "type_director";
  if (Array.isArray(v.steps) && v.steps.length) return "process_diagram";
  if (Array.isArray(v.milestones) && v.milestones.length) return "timeline_flow";
  if (v.left || v.right) return "split_comparison";
  // v3.2 concept scenes
  if (typeof v.icon === "string") return "icon_story";
  if (Array.isArray(v.pictoRows)) return "isotype_chart";
  if (Array.isArray(v.series)) return "bar_race";
  if (Array.isArray(v.cards)) return "card_deck_3d";
  if (Array.isArray(v.items) && v.items.length && typeof v.items[0] === "object") return "card_deck_3d";
  if (Array.isArray(v.milestones) && v.milestones.length && typeof v.milestones[0] === "object") return "journey_map";
  if (typeof v.mode === "string" && ["word_snap", "letter_cascade", "mask_reveal", "tracking_zoom", "wave_text", "split_shift"].includes(v.mode)) return "kinetic_type_pro";
  if (Array.isArray(v.items) && v.items.length) return "bullet_list";
  if (v.attribution) return "editorial_quote";
  for (const key of ["three", "shader", "physics", "sketch", "zdog", "d3", "echarts", "code", "math"]) if (v[key] != null) return `${key === "math" ? "formula" : key === "d3" ? "d3_viz" : key === "code" ? "code_block" : key === "echarts" ? "chart_scene" : `${key}_scene`}`;
  if (!v.title && v.body) return "headline_statement";
  return "kinetic_title";
}

/** Directed typography from a plain title: eyebrow + alternating sizes with mixed motion (v3.3). */
export function typeLines(title: string, eyebrow?: string): Array<Record<string, unknown>> {
  const words = String(title).trim().split(/\s+/).filter(Boolean).slice(0, 6);
  const anims = ["rise", "mask", "cascade", "zoom", "slide_l"];
  const lines: Array<Record<string, unknown>> = [];
  if (eyebrow) lines.push({ text: eyebrow.toUpperCase().slice(0, 40), size: 0.3, color: "muted", tracking: 0.3, anim: "slide_l", at: 0, caps: true, weight: 600 });
  words.forEach((w, i) => lines.push({ text: w, size: [1.25, 0.78, 1.05][i % 3], anim: anims[(i + w.length) % anims.length], at: 0.07 + i * 0.07, accent: i % 3 === 1, outline: i % 3 === 2 }));
  return lines;
}

const KIND_WEIGHT: Record<string, number> = {
  kinetic_title: 0.8, headline_statement: 1.0, typewriter: 1.0, lower_third: 0.7, bullet_list: 1.5, chapter_card: 0.6, data_infographic: 1.5, big_stat: 1.0,
  animated_chart: 1.6, process_diagram: 1.5, timeline_flow: 1.5, split_comparison: 1.5, editorial_quote: 1.2, particle_cosmos: 1.1, geometric_morph: 1.1,
  wave_visualizer: 1.0, parallax_scene: 1.0, outro_cta: 1.0, custom: 1.2,
  three_scene: 1.2, shader_scene: 1.2, physics_scene: 1.2, sketch_scene: 1.3, flat_3d: 1.1, d3_viz: 1.4, chart_scene: 1.5, code_block: 1.4, formula: 1.2,
  particle_text: 1.0, flow_field: 1.1, plexus: 1.1, voronoi: 1.0, liquid_blobs: 1.1, isometric_grid: 1.1, starfield_warp: 1.1, topography: 1.1, geometric_pattern: 1.0, kaleidoscope: 1.1,
  fractal_zoom: 1.2, matrix_rain: 1.0, particle_weather: 1.1, bokeh: 1.0, circuit: 1.0, hud_dashboard: 1.3, split_flap: 1.0, countdown: 1.1, word_cloud: 1.1, table_scene: 1.3,
  mind_map: 1.3, org_chart: 1.3, gauge_scene: 1.1, pyramid: 1.2, funnel_chart: 1.2, spectrum_dance: 1.1, text_scramble: 1.0, news_ticker: 1.0, radar_sweep: 1.1, terrain_wire: 1.1, orbit_diagram: 1.1, dna_helix: 1.1,
  icon_story: 1.5, icon_grid: 1.4, isotype_chart: 1.6, bar_race: 1.5, journey_map: 1.5, blob_mascot: 1.3, kinetic_type_pro: 1.1, card_deck_3d: 1.5,
  svg_story: 1.4, step_story: 1.7, motion_paths: 1.5, type_director: 1.2,
  stat_burst: 1.2, device_mock: 1.4, counter_wall: 1.5, panel_magazine: 1.4, comparison_wipe: 1.5, quote_marker: 1.3, hero_statement: 1.0,
};
const KIND_ENERGY: Record<string, number> = { kinetic_title: 0.9, headline_statement: 0.75, typewriter: 0.5, lower_third: 0.4, bullet_list: 0.7, chapter_card: 0.85, data_infographic: 0.8, big_stat: 0.9, animated_chart: 0.8, process_diagram: 0.7, timeline_flow: 0.75, split_comparison: 0.7, editorial_quote: 0.55, particle_cosmos: 0.85, geometric_morph: 0.8, wave_visualizer: 0.9, parallax_scene: 0.8, outro_cta: 0.75, custom: 0.7, three_scene: 0.9, shader_scene: 0.9, physics_scene: 0.85, sketch_scene: 0.6, flat_3d: 0.75, d3_viz: 0.75, chart_scene: 0.75, code_block: 0.5, formula: 0.55, particle_text: 0.9, flow_field: 0.6, plexus: 0.7, voronoi: 0.6, liquid_blobs: 0.6, isometric_grid: 0.7, starfield_warp: 0.9, topography: 0.6, geometric_pattern: 0.6, kaleidoscope: 0.8, fractal_zoom: 0.7, matrix_rain: 0.8, particle_weather: 0.6, bokeh: 0.5, circuit: 0.7, hud_dashboard: 0.75, split_flap: 0.8, countdown: 0.85, word_cloud: 0.7, table_scene: 0.7, mind_map: 0.7, org_chart: 0.7, gauge_scene: 0.8, pyramid: 0.7, funnel_chart: 0.7, spectrum_dance: 0.9, text_scramble: 0.85, news_ticker: 0.7, radar_sweep: 0.7, terrain_wire: 0.8, orbit_diagram: 0.7, dna_helix: 0.7, icon_story: 0.75, icon_grid: 0.7, isotype_chart: 0.75, bar_race: 0.85, journey_map: 0.8, blob_mascot: 0.85, kinetic_type_pro: 0.9, card_deck_3d: 0.75, svg_story: 0.7, step_story: 0.7, motion_paths: 0.8, type_director: 0.85, stat_burst: 0.9, device_mock: 0.75, counter_wall: 0.8, panel_magazine: 0.75, comparison_wipe: 0.8, quote_marker: 0.6, hero_statement: 1.0 };
// v3.5 kinds join the duration-weight and energy tables (longer holds for the 4D / fractal reveals)
Object.assign(KIND_WEIGHT, { hyperdimensional: 1.3, fractal_3d: 1.2, kinetic_captions: 1.1, hud_scifi: 1.2, logo_sting: 1.1, split_flap_board: 1.0, extrude_text: 1.0, shape_choreography: 1.1, orbit_system: 1.3, marquee_wall: 1.0 });
Object.assign(KIND_ENERGY, { hyperdimensional: 0.95, fractal_3d: 0.85, kinetic_captions: 0.9, hud_scifi: 0.7, logo_sting: 1.0, split_flap_board: 0.6, extrude_text: 0.95, shape_choreography: 0.8, orbit_system: 0.7, marquee_wall: 0.9 });

/** v3.2: topic words → the pictogram that visualises them (icon_story / icon_grid / cards). */
const ICON_FOR: Array<[RegExp, string]> = [
  [/build|construct|architect|estate|developer|growth|company|startup|scale/, "building"], [/construct|engineering|crane|assembly|infrastructure|road/, "construction"],
  [/launch|rocket|start|ship(ping)?\b|release|deploy|liftoff/, "rocket"], [/automat|gear|machin|pipeline|workflow|system|process/, "gear"], [/robot|ai\b|bot|automation|agent|assistant/, "robot"],
  [/brain|mind|learn|think|intelligen|cognitiv|memory|psycholog/, "brain"], [/network|connect|node|blockchain|social|telegram|community/, "network"], [/chip|cpu|hardware|semiconductor|compute|silicon/, "chip"],
  [/cloud|saas|hosting|serverless|storage/, "cloud"], [/server|data ?center|database|backend/, "server"], [/growth|chart|invest|revenue|metric|kpi|analys/, "growth"],
  [/money|price|cash|funding|finance|bank|revenue|profit|cost/, "money"], [/shop|ecommerce|cart|buy|store|retail|market/, "cart"], [/truck|deliver|logistic|freight|supply/, "truck"],
  [/travel|flight|airline|tourism|vacation|trip\b/, "plane"], [/satellite|orbit|space|nasa|telecom/, "satellite"], [/planet|earth|climate|world|global|geograph/, "planet"],
  [/telescope|astronom|star(gaz|light)|observ/, "telescope"], [/dna|gene|biolog|genome|medic|health science/, "dna"], [/lab|research|science|experiment|chemistr/, "flask"],
  [/health|heart|cardio|fit|wellness|care|medic/, "heart"], [/secur|protect|shield|privacy|defen|safety/, "shield"], [/lock|password|access|encrypt/, "lock"],
  [/idea|bulb|insight|innovat|creativ|light/, "bulb"], [/goal|target|aim|focus|objectiv|kpi/, "target"], [/win|trophy|award|champion|achiev|success/, "trophy"],
  [/fire|heat|energy|burn|hot/, "fire"], [/plant|agri|farm|crop|garden|leaf|sustainab/, "plant"], [/sun|solar|day|summer|light/, "sun"], [/water|ocean|river|hydro|drop|rain/, "drop"],
  [/recycl|waste|circul|eco|renew/, "recycle"], [/time|clock|hour|deadlin|schedul|history/, "clock"], [/calendar|event|date|meeting|plan\b/, "calendar"],
  [/marketing|announce|campaign|promot|advert|trumpet/, "megaphone"], [/global|world|internet|web|language|international/, "globe"], [/location|map|place|city|address|local/, "pin"],
  [/mountain|hik|adventure|nature|landscap|travel/, "mountain"], [/home|house|real ?estate|family|liv/, "home"], [/wind|turbine|renewable|electric/, "turbine"],
  [/battery|charg|ev\b|power|electric/, "battery"], [/team|people|user|communit|staff|customer/, "users"], [/notif|alert|remind|bell|signal/, "bell"],
  [/mail|email|inbox|message|newsletter/, "mail"], [/music|audio|sound|song|beat/, "music"], [/video|film|camera|record|cinema/, "camera"],
  [/game|gaming|play|esport/, "gamepad"], [/tool|fix|repair|maint|wrench|hack/, "wrench"], [/star|famous|celebr|highlight|vip/, "star"],
  [/key|token|licen|credential/, "key"], [/wifi|wireless|network|connectivity|5g|internet/, "wifi"], [/chat|messag|convers|dialog|support/, "chat"],
  [/phone|mobile|app\b|smartphone|android|ios/, "phone"], [/laptop|computer|desktop|workstation|pc\b/, "laptop"],
];
export function iconFor(text: string, fallback = "star"): string {
  const t = (text || "").toLowerCase();
  for (const [re, icon] of ICON_FOR) if (re.test(t)) return icon;
  return fallback;
}
const SYSTEM_TRANSITIONS: Record<VisualSystem, string[]> = {
  aurora: ["wipe_left", "morph_glow", "zoom_through", "wipe_up"], paper: ["fade", "wipe_up", "iris"], blueprint: ["wipe_left", "wipe_up", "slide_push"],
  cinema: ["fade", "iris", "morph_glow"], neon: ["slide_push", "zoom_through", "wipe_left", "cut"], minimal: ["fade", "wipe_up", "wipe_left"],
  organic: ["morph_glow", "fade", "iris"], mono: ["cut", "fade", "wipe_left"], gradient_mesh: ["morph_glow", "zoom_through", "fade"],
};
/** Extra parametrized transitions introduced by the runtime (direction / colour / intensity). */
const RICH_TRANSITIONS: TransitionSpec[] = [
  { type: "wipe", direction: "left" }, { type: "dip_to_color" }, { type: "slide", direction: "up" }, { type: "zoom", direction: "in", scale: 0.25 }, { type: "flip", axis: "x" },
  { type: "whip", direction: "left" }, { type: "blur", amount: 2.5 }, { type: "flash", intensity: 0.6 }, { type: "glitch", intensity: 0.7 }, { type: "split" }, { type: "streaks", direction: "left" }, { type: "luma_fade" }, { type: "clock_wipe" },
];

type SceneDraft = { kind: string; title: string; subtitle?: string; body?: string; visual?: Record<string, unknown>; narration?: string; durationFrames?: number; align?: "center" | "left" | "right" | "top" | "bottom"; transition?: TransitionSpec | string; transitionDurationFrames?: number; energy?: number; seed?: number; customHtml?: string; customCss?: string; customJs?: string; libs?: string[]; id?: string };

type DraftInput = { title: string; brief: string; topic?: string; script?: string; narrationScript?: string; scenes?: Array<Record<string, unknown>>; brandText?: string; genre: Genre; durationSeconds?: number; fps?: number; pacing?: string };

/** Variety for long-form briefs: the same content re-staged through a different generative system (cycle ≥ 2). */
const REMIX: Record<string, Array<(d: SceneDraft, kw: string[]) => SceneDraft>> = {
  bullet_list: [
    (d) => ({ ...d, kind: "panel_magazine", visual: { panels: (((d.visual?.items as string[]) || [])).slice(0, 3).map((x, i) => ({ kicker: String(i + 1).padStart(2, "0"), title: String(x).slice(0, 40), text: "" })) } }),
    (d) => ({ ...d, kind: "table_scene", visual: { columns: ["#", "Point"], rows: ((d.visual?.items as string[]) || []).slice(0, 10).map((x, i) => [String(i + 1), x]) } }),
    (d, kw) => ({ ...d, kind: "d3_viz", visual: { d3: { type: "radial_tree", data: { name: d.title, children: ((d.visual?.items as string[]) || kw.slice(0, 5)).map((n) => ({ name: String(n).slice(0, 28) })) } } } }),
    (d) => ({ ...d, kind: "pyramid", visual: { levels: ((d.visual?.items as string[]) || []).slice(0, 5).map((l) => ({ label: String(l).slice(0, 24) })) } }),
    (d) => ({ ...d, kind: "word_cloud", visual: { words: ((d.visual?.items as string[]) || []).map((x, i) => ({ text: String(x).slice(0, 22), weight: 100 - i * 12 })) } }),
    (d) => ({ ...d, kind: "mind_map", visual: { root: { name: d.title || "Ideas", children: ((d.visual?.items as string[]) || []).slice(0, 6).map((n) => ({ name: String(n).slice(0, 24) })) } } }),
  ],
  big_stat: [
    (d) => ({ ...d, kind: "stat_burst", visual: { statValue: Number(d.visual?.statValue ?? 60), statUnit: d.visual?.statUnit, statLabel: d.visual?.statLabel ?? "AT A GLANCE", arc: 0.72, mini: [{ value: Number(d.visual?.statValue ?? 60), unit: String(d.visual?.statUnit || ""), label: "today" }, { value: 2, unit: "×", label: "vs last year" }] } }),
    (d) => ({ ...d, kind: "gauge_scene", visual: { value: Number(d.visual?.statValue ?? 60), label: d.visual?.statLabel ?? d.title, unit: d.visual?.statUnit } }),
    (d) => ({ ...d, kind: "countdown", visual: { fromSeconds: Number(d.visual?.statValue ?? 60), toSeconds: 0, label: d.title } }),
    (d) => ({ ...d, kind: "hud_dashboard", visual: { widgets: [{ type: "readout", label: d.visual?.statLabel ?? d.title, value: Number(d.visual?.statValue ?? 60), unit: d.visual?.statUnit }, { type: "sparkline", label: "trend", series: Array.from({ length: 40 }, (_, i) => Math.abs(Math.sin(i * 0.3) * 0.8 + 0.1)) }, { type: "gauge", label: "load", value: 62, unit: "%" }] } }),
    (d) => ({ ...d, kind: "particle_text", visual: { text: `${d.visual?.statPrefix ?? ""}${d.visual?.statValue ?? 60}${d.visual?.statUnit ?? ""}` } }),
  ],
  animated_chart: [
    (d) => { const c = (d.visual?.chart || {}) as Record<string, unknown>; const cats = ((c.categories as string[]) || ["A", "B"]).slice(0, 12); const series = ((c.series as Array<{ name?: string; values?: number[] }>) || [{ name: "Series", values: [40, 60] }]); return { ...d, kind: "chart_scene", visual: { echarts: { option: { xAxis: { type: "category", data: cats }, yAxis: { type: "value" }, series: series.map((s) => ({ type: "line", smooth: true, areaStyle: {}, name: s.name, data: s.values })) } } } }; },
    (d) => { const c = (d.visual?.chart || {}) as Record<string, unknown>; const vals = ((c.series as Array<{ values?: number[] }>) || [{ values: [40, 35, 25] }])[0].values || [40, 35, 25]; return { ...d, kind: "chart_scene", visual: { echarts: { option: { series: [{ type: "pie", radius: "70%", data: vals.map((v, i) => ({ name: ((c.categories as string[]) || [])[i] || `Slice ${i + 1}`, value: v })), label: { show: true } }] } } } }; },
    (d) => { const c = (d.visual?.chart || {}) as Record<string, unknown>; return { ...d, kind: "d3_viz", visual: { d3: { type: "treemap", data: { name: d.title || "Chart", children: ((c.categories as string[]) || []).slice(0, 8).map((name, i) => ({ name, value: ((c.series as Array<{ values?: number[] }>) || [{ values: [] }])[0].values?.[i] ?? i + 1 })) } } } }; },
    (d) => { const c = (d.visual?.chart || {}) as Record<string, unknown>; return { ...d, kind: "funnel_chart", visual: { stages: ((c.categories as string[]) || []).slice(0, 6).map((label, i) => ({ label, value: ((c.series as Array<{ values?: number[] }>) || [{ values: [] }])[0].values?.[i] ?? 100 - i * 15 })) } }; },
  ],
  process_diagram: [
    (d) => { const steps = ((d.visual?.steps as string[]) || []).slice(0, 5); const n = steps.length; const bw = 84 / Math.max(1, n); return { ...d, kind: "sketch_scene", visual: { sketch: { shapes: steps.flatMap((s, i) => [{ type: "rect", x: 6 + i * bw, y: 38, w: bw * 0.78, h: 14, label: String(s).slice(0, 18) }, ...(i < n - 1 ? [{ type: "arrow", x1: 6 + i * bw + bw * 0.8, y1: 45, x2: 6 + (i + 1) * bw - bw * 0.05, y2: 45 }] : [])]) } } }; },
    (d) => ({ ...d, kind: "mind_map", visual: { root: { name: d.title || "Process", children: ((d.visual?.steps as string[]) || []).slice(0, 6).map((n) => ({ name: String(n).slice(0, 24) })) } } }),
    (d) => ({ ...d, kind: "org_chart", visual: { root: { name: d.title || "Process", children: ((d.visual?.steps as string[]) || []).slice(0, 6).map((n) => ({ name: String(n).slice(0, 24) })) } } }),
  ],
  timeline_flow: [
    (d) => ({ ...d, kind: "org_chart", visual: { root: { name: d.title || "Timeline", children: ((d.visual?.milestones as string[]) || []).slice(0, 6).map((n) => ({ name: String(n).slice(0, 24) })) } } }),
    (d) => ({ ...d, kind: "news_ticker", visual: { items: ((d.visual?.milestones as string[]) || []).map((m) => String(m).toUpperCase()), headline: "MILESTONES" } }),
    (d) => ({ ...d, kind: "split_flap", visual: { text: ((d.visual?.milestones as string[]) || []).slice(0, 3).map((m) => String(m).toUpperCase().slice(0, 20).padEnd(14, " ")), rows: 3 } }),
  ],
  split_comparison: [
    (d) => ({ ...d, kind: "comparison_wipe", visual: { ...d.visual, wipe: true, endAt: 0.68 } }),
    (d) => { const L = (d.visual?.left || {}) as { title?: string; items?: string[] }; const R = (d.visual?.right || {}) as { title?: string; items?: string[] }; return { ...d, kind: "table_scene", visual: { columns: ["", L.title || "Before", R.title || "After"], rows: Math.max((L.items || []).length, (R.items || []).length) === 0 ? [["", "", ""]] : Array.from({ length: Math.max((L.items || []).length, (R.items || []).length) }, (_, i) => [`Aspect ${i + 1}`, (L.items || [])[i] || "", (R.items || [])[i] || ""]) } }; },
    (d) => ({ ...d, kind: "d3_viz", visual: { d3: { type: "force", data: { nodes: [...((d.visual?.left as { items?: string[] })?.items || []).map((id) => ({ id: id.slice(0, 20), group: 0 })), { id: (d.visual?.left as { title?: string })?.title || "Before", group: 0 }, ...((d.visual?.right as { items?: string[] })?.items || []).map((id) => ({ id: id.slice(0, 20), group: 1 })), { id: (d.visual?.right as { title?: string })?.title || "After", group: 1 }], links: [] } } } }),
  ],
  particle_cosmos: [
    (d) => ({ ...d, kind: "three_scene", visual: { three: { objects: [{ type: "torusKnot", color: 0, metalness: 0.6, roughness: 0.25, motion: { spin: [12, 30, 0] } }, { type: "icosahedron", position: [3, 0.5, -1], color: 1, emissive: 1, emissiveIntensity: 0.4, motion: { spin: [40, 10, 0] } }], stars: { count: 1200 }, bloom: { strength: 0.7 }, camera: { orbit: { radius: 7, height: 2.4, speed: 10 } } } } }),
    (d) => ({ ...d, kind: "particle_text", visual: { text: d.title || "Studio", particleCount: 4500 } }),
    (d) => ({ ...d, kind: "plexus", visual: { nodes: 54 } }), (d) => ({ ...d, kind: "voronoi", visual: { cells: 42 } }), (d) => ({ ...d, kind: "starfield_warp", visual: { stars: 420 } }),
    (d) => ({ ...d, kind: "orbit_diagram", visual: { orbits: 6, planets: ["Mercury", "Venus", "Earth", "Mars", "Jupiter", "Saturn"] } }), (d) => ({ ...d, kind: "dna_helix", visual: {} }), (d) => ({ ...d, kind: "terrain_wire", visual: {} }), (d) => ({ ...d, kind: "liquid_blobs", visual: { count: 8 } }),
  ],
  geometric_morph: [
    (d) => ({ ...d, kind: "flat_3d", visual: { zdog: { shapes: [{ type: "cylinder", diameter: 12, length: 8, color: 0, translate: { z: -5 } }, { type: "cone", diameter: 10, length: 8, color: 1, translate: { z: 5 }, spin: [0, 40, 0] }], spin: [0, 25, 0] } } }),
    (d) => ({ ...d, kind: "kaleidoscope", visual: { segments: 8 } }), (d) => ({ ...d, kind: "geometric_pattern", visual: { shape: "hexagons", grid: 10 } }), (d) => ({ ...d, kind: "fractal_zoom", visual: { type: "julia", c: [-0.8, 0.156] } }),
    (d) => ({ ...d, kind: "isometric_grid", visual: { tiles: 16 } }), (d) => ({ ...d, kind: "topography", visual: {} }), (d) => ({ ...d, kind: "circuit", visual: {} }),
  ],
  parallax_scene: [
    (d) => ({ ...d, kind: "flow_field", visual: { particles: 70 } }), (d) => ({ ...d, kind: "terrain_wire", visual: {} }), (d) => ({ ...d, kind: "bokeh", visual: { count: 26 } }), (d) => ({ ...d, kind: "particle_weather", visual: { type: "snow" } }),
    (d) => ({ ...d, kind: "radar_sweep", visual: {} }), (d) => ({ ...d, kind: "matrix_rain", visual: {} }),
  ],
  typewriter: [
    (d) => ({ ...d, kind: "counter_wall", visual: { counters: [{ value: 48, unit: "k", label: "words" }, { value: 9.4, unit: "/10", label: "clarity" }, { value: 172, unit: "%", label: "pace" }] } }),
    (d) => ({ ...d, kind: "code_block", visual: { code: { language: "python", filename: "pipeline.py", code: `# ${d.title || "pipeline"}\ndef run(brief):\n    plan = plan_from_brief(brief)\n    frames = [seek(scene, fps=60) for scene in plan.scenes]\n    return verify_cfr(frames, audio=mix_master(plan))` } } }),
    (d) => ({ ...d, kind: "split_flap", visual: { text: String(d.title || "LOG").toUpperCase().slice(0, 14).padEnd(14, " ").split(/(?<=^.{14})/).filter(Boolean).slice(0, 3), rows: 3 } }),
    (d) => ({ ...d, kind: "text_scramble", visual: { text: d.title || "DECODE" } }), (d) => ({ ...d, kind: "hud_dashboard", visual: { widgets: [{ type: "oscilloscope", label: "signal", series: Array.from({ length: 60 }, (_, i) => 0.5 + 0.45 * Math.sin(i * 0.5)) }, { type: "meter", label: "render", value: 72 }, { type: "readout", label: "frames", value: 3600 }] } }),
  ],
  headline_statement: [
    (d) => ({ ...d, kind: "hero_statement", visual: {} }),(d) => ({ ...d, kind: "text_scramble", visual: { text: d.title || "" } }), (d) => ({ ...d, kind: "particle_text", visual: { text: d.title || "" } }), (d) => ({ ...d, kind: "formula", visual: { math: { latex: ["E = mc^2", "\\int_0^T f(t)\\,dt = F(T)"] } } }), (d) => ({ ...d, kind: "type_director", visual: { lines: typeLines(d.title || d.body || "", d.subtitle || "KEY IDEA"), camera: { move: "push_in", amount: 0.6 } } })],
  editorial_quote: [
    (d) => ({ ...d, kind: "quote_marker", visual: { highlight: String(d.body || d.title || "").trim().split(/\s+/).slice(0, 2).join(" "), attribution: d.visual?.attribution } }),(d, kw) => ({ ...d, kind: "word_cloud", visual: { words: (d.body || d.title || "").replace(/[“”".,]/g, "").split(/\s+/).filter((w) => w.length > 3).slice(0, 16).map((w, i) => ({ text: w, weight: 100 - i * 5 })) } }), (d) => ({ ...d, kind: "sketch_scene", visual: { sketch: { shapes: [{ type: "circle", x: 50, y: 45, d: 40 }, { type: "line", x1: 30, y1: 60, x2: 70, y2: 60 }], labels: [{ x: 50, y: 45, text: String(d.title || "Quote").slice(0, 20) }] } } })],
  kinetic_title: [(d) => ({ ...d, kind: "particle_text", visual: { text: d.title || "", particleCount: 5000 } }), (d) => ({ ...d, kind: "spectrum_dance", visual: { mode: "ring" } }), (d) => ({ ...d, kind: "type_director", visual: { lines: typeLines(d.title || "TITLE", d.subtitle || "INTRO") } })],
  // v3.2 concept scenes re-stage each other on long films
  icon_story: [(d) => ({ ...d, kind: "icon_grid", visual: { items: [d.visual?.icon, "star", "bulb", "target"].filter(Boolean).map((icon) => ({ icon, label: String(d.title || "Idea").slice(0, 24) })) } }), (d, kw) => ({ ...d, kind: "kinetic_type_pro", title: String(d.title || "").length > 40 ? titleOf(kw || [], 4) : d.title, body: String(d.title || "").length > 40 && !d.body ? d.title : d.body, visual: { mode: "tracking_zoom" } }), (d, kw) => ({ ...d, kind: "icon_story", visual: { icon: iconFor(d.title || "", "star"), secondaryIcons: kw.slice(0, 3).map((k) => iconFor(k)) } })],
  icon_grid: [(d) => ({ ...d, kind: "card_deck_3d", visual: { items: d.visual?.items } }), (d) => ({ ...d, kind: "icon_story", visual: { icon: iconFor(d.title || "", "gear") } }), (d) => ({ ...d, kind: "journey_map", visual: { milestones: d.visual?.items } })],
  isotype_chart: [(d) => ({ ...d, kind: "bar_race", visual: { series: ((d.visual?.pictoRows as Array<{ label: string; filled?: number }>) || []).map((r) => ({ name: r.label, values: [20, 40, 60, 80, (r.filled ?? 5) * 10] })) } }), (d) => ({ ...d, kind: "big_stat", visual: { statValue: 80, statUnit: "%", statLabel: d.title } }), (d) => ({ ...d, kind: "icon_grid", visual: { items: ((d.visual?.pictoRows as Array<{ label: string; icon?: string }>) || []).map((r) => ({ icon: r.icon || "users", label: r.label })) } })],
  bar_race: [(d) => ({ ...d, kind: "isotype_chart", visual: { pictoRows: ((d.visual?.series as Array<{ name: string; values: number[] }>) || []).map((sr) => ({ label: sr.name, icon: "users", count: 10, filled: Math.round((sr.values?.[sr.values.length - 1] ?? 50) / 10), value: sr.values?.[sr.values.length - 1] })) } }), (d) => ({ ...d, kind: "animated_chart", visual: { chart: { kind: "line", categories: ["1", "2", "3", "4", "5"], series: (d.visual?.series as Array<{ name: string; values: number[] }>) || [] } } })],
  journey_map: [(d) => ({ ...d, kind: "timeline_flow", visual: { milestones: ((d.visual?.milestones as Array<{ label: string } | string>) || []).map((m) => (typeof m === "string" ? m : m.label)) } }), (d) => ({ ...d, kind: "process_diagram", visual: { steps: ((d.visual?.milestones as Array<{ label: string } | string>) || []).map((m) => (typeof m === "string" ? m : m.label)) } })],
  card_deck_3d: [(d) => ({ ...d, kind: "icon_grid", visual: { items: d.visual?.items } }), (d) => ({ ...d, kind: "bullet_list", visual: { items: ((d.visual?.items as Array<string | { label: string }>) || []).map((x) => (typeof x === "string" ? x : x.label)) } })],
  kinetic_type_pro: [(d) => ({ ...d, kind: "kinetic_type_pro", visual: { ...d.visual, mode: "word_snap" } }), (d) => ({ ...d, kind: "headline_statement" }), (d) => ({ ...d, kind: "particle_text", visual: { text: d.title || "" } })],
  blob_mascot: [(d) => ({ ...d, kind: "blob_mascot", visual: { mood: "happy" } }), (d) => ({ ...d, kind: "icon_story", visual: { icon: iconFor(d.title || "", "bulb") } })],
};
// v3.5: the 4D, fractal and motion-design kinds re-stage the classics on longer films
const caps = (d: SceneDraft) => ({ ...d, kind: "kinetic_captions", visual: { text: String(d.body || d.title || ""), style: "boxed" } });
const extrude = (d: SceneDraft) => ({ ...d, kind: "extrude_text", visual: { text: String(d.title || "").slice(0, 24) } });
const wall = (d: SceneDraft, kw: string[]) => ({ ...d, kind: "marquee_wall", visual: { items: [String(d.title || kw[0] || "MORE").toUpperCase(), ...kw.slice(0, 3).map((x) => x.toUpperCase())] } });
for (const key of ["headline_statement", "kinetic_title", "typewriter", "geometric_morph", "chapter_card"]) {
  const list = REMIX[key] || (REMIX[key] = []);
  list.push(caps, extrude, wall, (d) => ({ ...d, kind: "shape_choreography", visual: { pattern: ["wave", "ripple", "spiral", "pulse"][key.length % 4] } }));
}
(REMIX.particle_cosmos || (REMIX.particle_cosmos = [])).push(
  (d) => ({ ...d, kind: "hyperdimensional", visual: { shape: "tesseract", trails: true } }),
  (d) => ({ ...d, kind: "hyperdimensional", visual: { shape: "24cell", colorMode: "palette" } }),
  (d) => ({ ...d, kind: "hyperdimensional", visual: { shape: "hypersphere", points: 480 } }),
  (d) => ({ ...d, kind: "fractal_3d", visual: { fractal: "mandelbulb", power: 8, renderScale: 0.4 } }),
  (d) => ({ ...d, kind: "fractal_3d", visual: { fractal: "julia", julia: [-0.45, 0.55, 0.4], renderScale: 0.4 } }),
  (d) => ({ ...d, kind: "orbit_system", visual: { items: ["Plan", "Create", "Render", "Verify", "Publish"] } }),
);
(REMIX.orbit_diagram || (REMIX.orbit_diagram = [])).push((d) => ({ ...d, kind: "orbit_system", visual: { items: ((d.visual?.planets as string[]) || []).slice(0, 8).map((x) => ({ label: x })) } }));
(REMIX.hud_dashboard || (REMIX.hud_dashboard = [])).push((d) => ({ ...d, kind: "hud_scifi", visual: {} }));
(REMIX.outro_cta || (REMIX.outro_cta = [])).push((d) => ({ ...d, kind: "logo_sting", visual: { logoText: d.title || "", tagline: d.body || "" } }));
(REMIX.timeline_flow || (REMIX.timeline_flow = [])).push((d) => ({ ...d, kind: "split_flap_board", visual: { text: ((d.visual?.milestones as string[]) || []).slice(0, 3).map((m) => String(m).toUpperCase().slice(0, 12)).join(" ") } }));

function buildDrafts(input: DraftInput, seed: number): { drafts: SceneDraft[]; keywords: string[] } {
  const kw = keywords(`${input.title} ${input.brief}`);
  const narrationLines = input.narrationScript ? splitSentences(input.narrationScript) : [];
  if (Array.isArray(input.scenes) && input.scenes.length > 0) {
    const drafts: SceneDraft[] = input.scenes.map((raw, i) => {
      const v = (raw.visual || {}) as Record<string, unknown>;
      const kind = raw.kind ? sceneKindOrError(String(raw.kind)) : inferKind({ ...v, title: typeof raw.title === "string" ? raw.title : undefined, body: typeof raw.body === "string" ? raw.body : undefined });
      return {
        kind, id: typeof raw.id === "string" ? raw.id : undefined, title: String(raw.title ?? (kind === "outro_cta" ? input.title : "")), subtitle: typeof raw.subtitle === "string" ? raw.subtitle : undefined, body: typeof raw.body === "string" ? raw.body : undefined,
        visual: v, narration: typeof raw.narration === "string" ? raw.narration : undefined, durationFrames: raw.durationSeconds ? Math.round(Number(raw.durationSeconds) * (input.fps ?? PLATFORM_FPS)) : undefined,
        align: raw.align as SceneDraft["align"], transitionIn: typeof raw.transitionIn === "string" ? raw.transitionIn : undefined, transition: (raw.transition as TransitionSpec | undefined) || (typeof raw.transitionIn === "string" ? raw.transitionIn : undefined),
        transitionDurationFrames: typeof raw.transitionDurationFrames === "number" ? raw.transitionDurationFrames : undefined, energy: typeof raw.energy === "number" ? raw.energy : undefined, seed: typeof raw.seed === "number" ? raw.seed : undefined,
        customHtml: typeof raw.customHtml === "string" ? raw.customHtml : undefined, customCss: typeof raw.customCss === "string" ? raw.customCss : undefined, customJs: typeof raw.customJs === "string" ? raw.customJs : undefined, libs: Array.isArray(raw.libs) ? (raw.libs as string[]) : undefined,
      };
    });
    return { drafts, keywords: kw };
  }
  const script = input.script ? splitSentences(input.script) : [];
  if (script.length > 0) {
    const drafts: SceneDraft[] = [];
    const genre = inferGenre({ brief: input.brief, genre: input.genre });
    const hookWords = splitSentences(input.title || "").join(" ").split(/\s+/).length;
    drafts.push(genre === "social_clip" && hookWords <= 16
      ? { kind: "kinetic_captions", title: input.title, visual: { text: input.title, style: "boxed", position: "center" }, narration: narrationLines[0] } // the hook, word by word
      : { kind: "kinetic_title", title: input.title, subtitle: input.topic?.toUpperCase() || "PRESENTS", narration: narrationLines[0] });
    script.forEach((s, i) => {
      const last = i === script.length - 1;
      const kind: string = last && input.brandText ? "outro_cta" : i % 4 === 3 ? "bullet_list" : "headline_statement";
      drafts.push({
        kind, title: kind === "outro_cta" ? input.title : s.length > 70 ? titleOf(kw, 3) : s,
        subtitle: `CHAPTER ${String(Math.min(i + 1, 99)).padStart(2, "0")}`,
        body: kind === "bullet_list" ? s : kind === "outro_cta" ? s : undefined,
        visual: kind === "bullet_list" ? { items: script.slice(Math.max(0, i - 2), i + 1).map((x) => (x.length > 60 ? x.slice(0, 57) + "…" : x)) } : undefined,
        narration: narrationLines[i + 1] || (kind === "headline_statement" ? s : undefined),
        energy: last ? 0.7 : 0.6 + ((seed + i * 17) % 30) / 100,
      });
      if (i % 4 === 1 && script.length > 8) drafts.push(remix({ kind: "particle_cosmos", title: titleOf(kw, 2), subtitle: "IN CONTEXT", body: s, narration: narrationLines[i + 2] || undefined }, kw, seed + i));
    });
    if (!drafts.some((d) => d.kind === "outro_cta")) drafts[drafts.length - 1].narration = drafts[drafts.length - 1].narration || script[script.length - 1];
    return { drafts, keywords: kw };
  }
  // Brief-only: synthesize a varied structure from the brief itself (never one fixed template).
  // (a device_mock takes its bars as visual.chartBars: in the engine's manifest visual.chart is a ChartSpec object)
  const sentences = splitSentences(input.brief);
  const s0 = sentences[0] || input.brief.slice(0, 140);
  const rest = sentences.slice(1);
  const items = kw.slice(0, 4).map((k) => titleCase(k));
  const variant = seed % 9; // the index of the opening pool — `pools` below has nine entries (a % 6 here made three of them unreachable)
  const genre = inferGenre({ brief: input.brief, genre: input.genre });
  const hookWords = String(input.title || "").split(/\s+/).filter(Boolean).length;
  // a social clip opens on its hook word by word (v3.5); every other film opens on the kinetic title
  const drafts: SceneDraft[] = [genre === "social_clip" && hookWords > 0 && hookWords <= 16
    ? { kind: "kinetic_captions", title: input.title, visual: { text: input.title, style: "boxed", position: "center", progress: true }, narration: narrationLines[0] || s0 }
    : { kind: "kinetic_title", title: input.title, subtitle: input.topic?.toUpperCase() || "A PURE-GENERATIVE FILM", visual: { keywords: kw.slice(0, 3) }, narration: narrationLines[0] || s0 }];
  // v3.2: briefs are staged visually first — pictograms, isotypes, journeys, cards and motion typography — text-only
  // scenes (bullet lists, headlines) carry what the pictures cannot
  const iconWords = kw.slice(0, 6).map((k) => ({ label: titleCase(k), icon: iconFor(k) }));
    const pools: SceneDraft[][] = [
    [{ kind: "stat_burst", title: titleCase(kw[0] || "Impact"), subtitle: "AT A GLANCE", visual: { statValue: [87, 64, 92, 3][variant % 4], statUnit: ["%", "%", "%", "×"][variant % 4], statLabel: "WHY IT MATTERS", arc: 0.72, mini: [{ value: 2, unit: "×", label: "vs before" }, { value: 48, unit: "k", label: "and counting" }] }, narration: narrationLines[1] || rest[0] },
     { kind: "counter_wall", title: "The numbers", subtitle: "STATE OF IT", visual: { counters: [{ value: 48, unit: "k", label: "people" }, { value: 9.4, unit: "/10", label: "would recommend" }, { value: 172, unit: "%", label: "growth" }] }, narration: narrationLines[2] || rest[1] }],
    [{ kind: "device_mock", title: "See it in action", subtitle: "PRODUCT", visual: { device: "browser", url: "yourproduct.com", headline: titleOf(kw, 3), blocks: [{ label: "Speed", value: "×9" }, { label: "Teams", value: "4.2k" }, { label: "Uptime", value: "99.9%" }], chartBars: [30, 44, 38, 58, 52, 74, 90] }, narration: narrationLines[1] || rest[0] },
     { kind: "hero_statement", title: titleOf(kw, 4), subtitle: "THE POINT", body: rest[1] || s0, narration: narrationLines[2] || rest[1] }],
    [{ kind: "panel_magazine", title: "", subtitle: "THE SPREAD", visual: { panels: kw.slice(0, 3).map((k, i) => ({ kicker: String(i + 1).padStart(2, "0"), title: titleCase(k), text: rest[i] || "" })) }, narration: narrationLines[1] || rest[0] },
     { kind: "quote_marker", title: "Perspective", body: `“${rest[1] || s0}”`, subtitle: "PERSPECTIVE", visual: { highlight: kw[0] || "", attribution: input.topic }, narration: narrationLines[2] || rest[1] }],
    [{ kind: "icon_story", title: titleOf(kw, 3), subtitle: (input.topic || "THE SUBJECT").toUpperCase().slice(0, 40), body: s0.length > 120 ? s0.slice(0, 117) + "…" : s0, visual: { icon: iconFor(`${input.topic} ${titleOf(kw, 2)}`, "bulb"), secondaryIcons: kw.slice(2, 5).map((k) => iconFor(k)) }, narration: narrationLines[1] || s0 }, { kind: "icon_grid", title: rest[0] ? (rest[0].length > 60 ? titleOf(kw, 3) : rest[0]) : titleOf(kw, 2), subtitle: "KEY POINTS", visual: { items: iconWords.slice(0, 6), columns: 3 }, narration: narrationLines[2] || rest[0] }],
    [{ kind: "card_deck_3d", title: "How it comes together", subtitle: "THE PROCESS", visual: { items: kw.slice(0, 4).map((k) => ({ label: titleCase(k), icon: iconFor(k) })) }, narration: narrationLines[1] || rest[0] }, { kind: "journey_map", title: "Milestones", subtitle: "THE JOURNEY", visual: { milestones: kw.slice(0, 5).map((k) => ({ label: titleCase(k), icon: iconFor(k) })) }, narration: narrationLines[1] || rest[0] }],
    [{ kind: "isotype_chart", title: rest[1] ? (rest[1].length > 70 ? titleOf(kw, 3) : rest[1]) : titleOf(kw, 2), subtitle: "BY THE NUMBERS", visual: { pictoRows: [{ label: "Of viewers watch to the end", icon: "users", count: 10, filled: 8, value: 80, unit: "%" }, { label: "Faster than manual editing", icon: "rocket", count: 5, filled: 4, value: 4, unit: "×" }, { label: "Formats from one brief", icon: "phone", count: 4, filled: 4, value: 4, unit: "" }] }, narration: narrationLines[2] || rest[1] }, { kind: "kinetic_type_pro", title: rest[0] || s0, subtitle: "IN SHORT", visual: { mode: ["mask_reveal", "word_snap", "tracking_zoom"][variant % 3], accentWords: kw.slice(0, 3) }, narration: narrationLines[1] || rest[0] }],
    [{ kind: "bar_race", title: "Where attention goes", subtitle: "TREND", visual: { series: [{ name: titleCase(kw[0] || "Topic"), values: [30, 48, 62, 80, 96] }, { name: "Everything else", values: [70, 60, 45, 30, 18] }, { name: titleCase(kw[1] || "New"), values: [5, 18, 30, 48, 62] }] }, narration: narrationLines[1] || rest[0] }, { kind: "blob_mascot", title: rest[1] ? (rest[1].length > 70 ? titleOf(kw, 3) : rest[1]) : "Made simple", subtitle: (input.topic || "EXPLAINED").toUpperCase().slice(0, 40), visual: { mood: (["happy", "excited", "curious", "thinking"] as string[])[variant % 4] }, narration: narrationLines[2] || rest[1] }],
    [{ kind: "process_diagram", title: "How it comes together", subtitle: "THE PROCESS", visual: { steps: kw.slice(0, 4).map((k) => titleCase(k)) }, narration: narrationLines[1] || rest[0] }, { kind: "editorial_quote", title: "Perspective", body: `“${rest[1] || s0}”`, visual: { attribution: input.topic }, narration: narrationLines[2] || rest[1] }],
    [{ kind: "timeline_flow", title: "Milestones", subtitle: "THE JOURNEY", visual: { milestones: kw.slice(0, 5).map((k) => titleCase(k)) }, narration: narrationLines[1] || rest[0] }, { kind: "big_stat", title: kw[0] ? titleCase(kw[0]) : "Impact", visual: { statValue: 60, statUnit: "FPS", statLabel: "DETERMINISTIC RENDERING" }, body: rest[1] || s0, narration: narrationLines[2] || rest[1] }],
    [{ kind: "split_comparison", title: "Why it matters", subtitle: "COMPARISON", visual: { left: { title: "Before", items: [rest[0] || "Manual editing", "Hours of setup", "No verification"] }, right: { title: "After", items: [rest[1] || "One MCP request", "Minutes, not hours", "FFprobe-verified"] } }, narration: narrationLines[1] || rest[0] }, { kind: "geometric_morph", title: titleOf(kw, 3), subtitle: "SYSTEMATIC", body: rest[1] || s0, narration: narrationLines[2] }],
    [{ kind: "parallax_scene", title: titleOf(kw, 3), subtitle: "DEPTH", body: rest[0] || s0, narration: narrationLines[1] || rest[0] }, { kind: "animated_chart", title: "By the numbers", visual: { chart: { kind: "bar", categories: kw.slice(0, 4).map((k) => k.toUpperCase()), series: [{ name: "Signal", values: [42, 58, 71, 88] }] } }, narration: narrationLines[2] || rest[1] }, { kind: "headline_statement", title: rest[1] || s0, narration: narrationLines[3] }],
    [{ kind: "typewriter", title: "> " + s0.slice(0, 60), subtitle: "LOG", body: rest[0] || undefined, narration: narrationLines[1] || rest[0] }, { kind: "chapter_card", title: titleOf(kw, 2), visual: { statLabel: "PART" }, narration: narrationLines[2] || rest[1] }],
  ];
  drafts.push(...pools[variant % pools.length]);
  // every brief-only film shows its subject as a living pictogram (v3.2): a film about builders opens on a
  // building that draws itself — not on text alone
  if (!drafts.some((d) => d.kind === "icon_story" || d.kind === "icon_grid")) {
    drafts.splice(1, 0, { kind: "icon_story", title: s0.length > 110 ? titleOf(kw, 3) : s0, subtitle: (input.topic || "THE SUBJECT").toUpperCase().slice(0, 40), visual: { icon: iconFor(`${input.topic} ${kw.slice(0, 3).join(" ")}`, "bulb"), secondaryIcons: kw.slice(1, 4).map((k) => iconFor(k)).filter((ic, _i, arr) => arr.indexOf(ic) === _i && ic !== iconFor(`${input.topic} ${kw.slice(0, 3).join(" ")}`, "bulb")).slice(0, 3), }, narration: narrationLines[1] || s0 });
  }
  // v3.5: a promo, an event, a social clip, a product film or an art film is carried by motion. Two pure-motion
  // scenes from the v3.5 layer — a marquee wall, choreographed shapes, extruded type, an orbit system, a 4D
  // polytope, a raymarched fractal — sit between the opening and the subject scenes; the pair is chosen by seed
  // so two briefs never open the same way, and each carries the brief's own words
  if (["promo", "event", "social_clip", "product", "cinematic_art"].includes(genre) && (input.durationSeconds ?? 15) >= 10) {
    const motion: SceneDraft[] = [
      { kind: "marquee_wall", title: titleOf(kw, 2), visual: { items: kw.slice(0, 6).map((k) => k.toUpperCase()), rows: 5 + (variant % 3), angle: variant % 2 ? 6 : -6 } },
      { kind: "shape_choreography", title: titleOf(kw, 3), subtitle: "IN MOTION", visual: { pattern: ["wave", "ripple", "spiral", "pulse"][(seed + 1) % 4], cols: 12, react: true } },
      { kind: "extrude_text", title: titleOf(kw, 2), visual: { text: titleOf(kw, 2), depth: 0.35, sweep: true, rotate: true, react: true } },
      { kind: "orbit_system", title: titleOf(kw, 3), subtitle: "IN ORBIT", visual: { items: kw.slice(0, 5).map((k) => ({ label: titleCase(k) })), orbits: 3, trails: true, react: true } },
      { kind: "hyperdimensional", title: titleOf(kw, 2), subtitle: "ANOTHER DIMENSION", visual: { shape: ["tesseract", "24cell", "hypersphere"][variant % 3], spin: ["zw", "xy"], trails: true, react: true } },
      { kind: "fractal_3d", title: titleOf(kw, 2), subtitle: "INFINITE DETAIL", visual: { fractal: ["mandelbulb", "julia", "menger"][(seed + 2) % 3], glow: 1.2 } },
    ];
    const first = motion[seed % motion.length];
    const second = motion[(seed + 2 + (variant % 3)) % motion.length];
    drafts.splice(2, 0, first);
    drafts.splice(Math.min(5, drafts.length - 1), 0, second);
  }
  // Longer films get a denser slate: one extra pool (~2–3 scenes) per extra 8 s, re-staged through other
  // generative systems on every later cycle so a 10-minute film never repeats the same look twice.
  // v3.4 pacing: long films cut faster. The pool count targets an average scene length
  // (cinematic 10 s · standard 6.5 s · snappy 4.5 s); every pool adds ~2.6 scenes.
  const pacing = String((input as { pacing?: string }).pacing || ((input.durationSeconds ?? 15) >= 120 ? "snappy" : "standard"));
  const targetSceneSeconds = pacing === "cinematic" ? 10 : pacing === "snappy" ? 4.5 : 6.5;
  const extraPools = Math.max(0, Math.min(80, Math.round((input.durationSeconds ?? 15) / targetSceneSeconds / 2.6) - 2));
  for (let k = 1; k <= extraPools; k++) {
    const pool = pools[(variant + k) % pools.length];
    const cycle = Math.floor(k / pools.length);
    pool.forEach((d, j) => {
      const variantIdx = (seed + k * 7 + j * 3) % 5;
      drafts.push(cycle >= 1 ? remix(d, kw, variantIdx) : { ...d });
    });
  }
  // v3.5: a promo, an event or a social clip ends on the name as a logo sting (particles, light sweep, ring) —
  // never on a plain closing sentence; films with a CTA keep the CTA
  const showreelTail = ["promo", "event", "social_clip"].includes(genre) && (input.durationSeconds ?? 15) >= 10;
  const tail: SceneDraft = input.brandText ? { kind: "outro_cta", title: input.title, subtitle: "THANK YOU", body: rest[rest.length - 1] || s0, visual: { ctaText: input.brandText } }
    : showreelTail ? { kind: "logo_sting", title: input.title, visual: { logoText: String(input.title || titleOf(kw, 3)).toUpperCase().slice(0, 28), tagline: (rest[rest.length - 1] || s0).slice(0, 90), particles: true, sweep: true, ring: true } }
    : { kind: "headline_statement", title: rest[rest.length - 1] || s0, subtitle: "IN SHORT" };
  tail.narration = narrationLines[narrationLines.length - 1];
  // A narration script is shared proportionally by every scene and the tail, so a long script covers the whole
  // film (never only the first few scenes); scenes without script lines speak their own on-screen copy.
  const L = narrationLines.length;
  if (L > 0) {
    // A film with a script speaks only script lines (every other scene stays visual, carried by the score), and
    // the script is shared proportionally: line 1 lands on the title, the last line on the tail, and the lines in
    // between are spread evenly over the whole timeline (a 60-line script voices every third scene of a 10-min film).
    const slots = drafts.length + 1;
    drafts.forEach((d, i) => {
      const from = Math.floor((i * L) / slots), to = Math.floor(((i + 1) * L) / slots);
      d.narration = to > from ? narrationLines.slice(from, to).join(" ").slice(0, 320) : "";
    });
    tail.narration = narrationLines.slice(Math.floor((drafts.length * L) / slots)).join(" ").slice(0, 320) || undefined;
  }
  drafts.push(tail);
  return { drafts, keywords: kw };
}

// A display-type scene gets a short title: when a remix turns a long sentence into kinetic type, the sentence
// becomes the body and the title is drawn from the keywords.
function remix(d: SceneDraft, kw: string[], variantIdx: number): SceneDraft {
  const list = REMIX[d.kind];
  if (!list) return { ...d };
  try { return list[variantIdx % list.length]({ ...d }, kw); } catch { return { ...d }; }
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return (patch === undefined ? base : patch) as T;
  if (!base || typeof base !== "object" || Array.isArray(base)) return patch as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) out[k] = v !== undefined ? deepMerge(out[k], v) : out[k];
  return out as T;
}

export function createProductionManifest(input: CreativeInput, projectId: string): ProductionManifest {
  const title = input.title || input.brief.slice(0, 80);
  const topic = input.topic?.trim() || title;
  const style = input.style?.trim() || "cinematic generative motion graphics";
  const seed = hashString(`${projectId}:${title}:${input.brief}:${style}`);
  const fps = (input.fps ?? PLATFORM_FPS) as number;
  const durationSeconds = Math.max(1, Math.min(MAX_DURATION_SECONDS, Number(input.durationSeconds) || 15));
  const totalFrames = secondsToFrames(durationSeconds, fps);
  const genre = inferGenre({ brief: input.brief, topic, style, genre: input.genre });
  const systemText = `${style} ${input.brief}`;
  const visualSystem = (input.styleParams?.visualSystem || input.visualSystem || inferVisualSystem(genre, systemText, seed)) as VisualSystem;
  // palette: explicit object → named palette when it exists → generated from the brief (never a fixed list by default)
  const light = ["paper", "minimal"].includes(visualSystem);
  const pal = input.palette;
  const palette: ColorPalette = typeof pal === "object" && pal ? { ...pal, name: pal.name || "Custom" } : (typeof pal === "string" && PALETTES[pal]) ? { ...PALETTES[pal], name: pal } : generatePalette(seed, `${systemText} ${topic}`, light);
  const mood = selectBgmMood(genre, systemText, input.bgm?.mood ?? input.bgmMood);
  const musical = MOOD_BPM[mood] || { bpm: 96, key: "Amin" };
  const requestedRatios = Array.isArray(input.aspectRatios) && input.aspectRatios.length ? input.aspectRatios : (["16:9"] as unknown as typeof input.aspectRatios);
  const kindOf = input.genre as string | undefined;
  const profiles = dedupeProfiles(requestedRatios.map((r) => resolveRenderProfile(r as string | { width: number; height: number; bitrateKbps?: number }, fps)));
  const pacing = String((input as { pacing?: string }).pacing || (durationSeconds >= 120 ? "snappy" : "standard"));
  const { drafts, keywords: kw } = buildDrafts({ title, brief: input.brief, topic, script: input.script, narrationScript: input.narrationScript, scenes: input.scenes as Array<Record<string, unknown>> | undefined, brandText: input.brandText, genre, durationSeconds, fps, pacing }, seed);
  const voiceover = Boolean(input.voiceoverEnabled);
  const explicitScenes = Array.isArray(input.scenes);

  // chaptering for long-form: insert a chapter card roughly every 6 content scenes
  const draftsList: SceneDraft[] = [];
  // one chapter card every ≈35 s (time-based, so a 5-minute film gets ~8 chapters, not 50)
  const chapterEvery = Math.max(3, Math.min(14, Math.round(35 / Math.max(0.5, durationSeconds / Math.max(1, drafts.length)))));
  if (durationSeconds >= 75 && drafts.length >= 6 && !explicitScenes) {
    let n = 0;
    drafts.forEach((d, i) => {
      if (i > 0 && n > 0 && n % chapterEvery === 0 && d.kind !== "outro_cta") draftsList.push({ kind: "chapter_card", title: d.title || "Chapter", visual: { statLabel: "PART", statValue: Math.round(n / chapterEvery) + 1, camera: { move: "push_in", amount: 0.7 } }, energy: 0.8 });
      draftsList.push(d); n++;
    });
  } else draftsList.push(...drafts);

  // brief-only films: varied backdrops and camera moves so a long film never has one flat look (v3.3)
  if (!explicitScenes) {
    const dark = !["paper", "minimal"].includes(visualSystem);
    const bds = (dark ? ["nebula", "halftone", "contour", "grid_floor", "ribbons", "starfield"] : ["contour", "halftone", "paper_cut", "ribbons"]);
    const cams: Array<Record<string, unknown>> = [{ move: "push_in", amount: 0.6 }, { move: "pan_left", amount: 0.7 }, { move: "pan_right", amount: 0.7 }, { move: "pull_out", amount: 0.6 }, { move: "orbit", amount: 0.6 }];
    draftsList.forEach((d, i) => {
      const v = { ...(d.visual || {}) };
      if (!v.backdrop && i % 3 === 2 && !["chapter_card", "liquid_blobs", "bokeh", "shader_scene", "three_scene"].includes(d.kind)) v.backdrop = bds[(seed + i * 3) % bds.length];
      if (!v.camera && i % 3 !== 0) v.camera = cams[(seed + i) % cams.length];
      d.visual = v;
    });
  }

  // Short clips: every scene needs at least MIN_SCENE_FRAMES (≈0.35 s) to animate in, so trim the slate
  // (explicit agent-authored scenes are left alone and validated instead of silently dropped).
  const minSceneFrames = Math.max(6, Math.round(0.35 * fps));
  if (!explicitScenes) {
    const maxScenes = Math.max(1, Math.floor(totalFrames / minSceneFrames));
    if (draftsList.length > maxScenes) {
      const closing = draftsList[draftsList.length - 1];
      const kept = draftsList.slice(0, Math.max(1, maxScenes - 1));
      if (kept.length < maxScenes && kept[kept.length - 1] !== closing) kept.push(closing);
      draftsList.length = 0;
      draftsList.push(...kept.slice(0, maxScenes));
    }
  }

  // allocate exact integer frames by weight (explicit durations win), zero drift
  const pacingScale = pacing === "cinematic" ? 1.5 : pacing === "snappy" ? 0.6 : 1.0; // long films cut faster (snappy)
  const weights = draftsList.map((d) => d.durationFrames ?? (KIND_WEIGHT[d.kind] ?? 1) * pacingScale);
  const fixed = draftsList.reduce((a, d) => a + (d.durationFrames || 0), 0);
  if (fixed > totalFrames) throw new Error(`Explicit scene durations sum to ${(fixed / fps).toFixed(2)} s but the video is ${durationSeconds} s (${totalFrames} frames).`);
  const remaining = Math.max(totalFrames - fixed, Math.ceil(draftsList.length * 0.5 * fps));
  const flexibleWeight = draftsList.reduce((a, d, i) => a + (d.durationFrames ? 0 : weights[i]), 0) || 1;
  const durations = draftsList.map((d, i) => d.durationFrames ?? Math.max(Math.round(0.5 * fps), Math.round(remaining * weights[i] / flexibleWeight)));
  let sum = durations.reduce((a, b) => a + b, 0);
  if (sum !== totalFrames) {
    const scale = totalFrames / sum;
    durations.forEach((v, i) => (durations[i] = Math.max(Math.round(0.25 * fps), Math.round(v * scale))));
    sum = durations.reduce((a, b) => a + b, 0);
    const remainder = totalFrames - sum;
    const last = durations.length - 1;
    if (durations[last] + remainder >= minSceneFrames || last === 0) durations[last] += remainder; // absorb rounding in the last scene
    else {
      // rounding would shrink the last scene below the minimum: take the difference from the longest scene instead
      const oldLast = durations[last];
      durations[last] = minSceneFrames;
      let biggest = 0;
      for (let i = 1; i < last; i++) if (durations[i] > durations[biggest]) biggest = i;
      durations[biggest] += remainder - (minSceneFrames - oldLast);
    }
    sum = durations.reduce((a, b) => a + b, 0);
    if (sum !== totalFrames) durations[last] += totalFrames - sum;
  }
  const transitions = SYSTEM_TRANSITIONS[visualSystem] || SYSTEM_TRANSITIONS.aurora;
  let cursor = 0;
  const usedIds = new Set<string>();
  const scenes: SceneSpec[] = draftsList.map((d, i) => {
    const durationFrames = durations[i];
    const endFrame = cursor + durationFrames;
    let id = d.id && /^[a-zA-Z0-9_-]{2,60}$/.test(d.id) && !usedIds.has(d.id) ? d.id : `scene_${String(i + 1).padStart(2, "0")}`;
    usedIds.add(id);
    const trIn: string = i === 0 ? "fade" : typeof d.transition === "object" ? d.transition.type : (d.transition as string | undefined) || transitions[(seed + i) % transitions.length];
    const rich = RICH_TRANSITIONS[(seed + i * 3) % RICH_TRANSITIONS.length];
    const transition: TransitionSpec | undefined = typeof d.transition === "object" ? d.transition : (durationFrames >= 2 * fps && !explicitScenes && (seed + i) % 5 === 0 ? { ...rich } : undefined);
    const sc: SceneSpec = {
      id, index: i, kind: d.kind, title: d.title || "", subtitle: d.subtitle, body: d.body,
      startFrame: cursor, durationFrames, endFrame,
      transitionIn: trIn, transition, transitionDurationFrames: Math.min(d.transitionDurationFrames ?? 24, Math.floor(durationFrames / 4)),
      energy: d.energy ?? KIND_ENERGY[d.kind] ?? 0.7, seed: d.seed ?? ((seed + i * 9973) >>> 0),
      visual: d.visual, narration: d.narration, layout: d.align ? { align: d.align } : undefined, brandText: input.brandText && d.kind === "outro_cta" ? input.brandText : undefined,
      customHtml: d.customHtml, customCss: d.customCss, customJs: d.customJs, libs: d.libs,
    };
    cursor = endFrame;
    return sc;
  });

  // ---------------- narration (explicit segments win; otherwise one segment per scene, text falls back to scene copy)
  const segments: NarrationSegment[] = [];
  const nar = input.narration;
  if (voiceover && nar?.segments?.length) {
    nar.segments.forEach((seg, i) => {
      let start = seg.atSeconds != null ? secondsToFrames(seg.atSeconds, fps) : null;
      const scene = seg.sceneId ? scenes.find((s) => s.id === seg.sceneId) : undefined;
      if (scene && start != null) start += scene.startFrame;
      if (start == null && scene) start = scene.startFrame + Math.min(12, Math.floor(scene.durationFrames * 0.06));
      if (start == null) return;
      const end = seg.durationSeconds != null ? start + secondsToFrames(seg.durationSeconds, fps) : scene ? scene.endFrame : start + Math.round(4 * fps);
      if (end <= start || start >= totalFrames) return;
      segments.push({ id: `nar_${String(i + 1).padStart(2, "0")}`, sceneId: seg.sceneId || "", text: seg.text.slice(0, 600), startFrame: Math.min(totalFrames - 1, start), endFrame: Math.min(totalFrames, end), voice: seg.voice || nar.voice || input.voice || "af_heart", speed: seg.speed ?? nar.speed ?? 1, pauseAfterSeconds: 0.25, pitchSemitones: seg.pitchSemitones, gainDb: seg.gainDb });
    });
  } else if (voiceover) {
    const spoken = new Set<string>();
    scenes.forEach((s) => {
      // `narration: ""` marks a scene as intentionally silent (film with a script, no line for this scene).
      const text = (s.narration !== undefined ? s.narration : s.body || s.title || "").trim();
      if (!text) return;
      const norm = text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (spoken.has(norm)) return; // never repeat the same line in one film (long slates remix the same copy)
      spoken.add(norm);
      const pad = Math.min(12, Math.floor(s.durationFrames * 0.06));
      const end = Math.max(s.startFrame + pad + 10, s.endFrame - pad);
      if (end <= s.startFrame) return;
      segments.push({ id: `nar_${s.id}`, sceneId: s.id, text: text.slice(0, 320), startFrame: s.startFrame + pad, endFrame: end, voice: input.voice || nar?.voice || "af_heart", speed: nar?.speed ?? 1, pauseAfterSeconds: 0.25 });
    });
  }

  // ---------------- SFX aligned to the runtime's actual animation events (+ explicit sound-design cues)
  const sfx: SfxCue[] = [];
  const sceneIds = new Set(scenes.map((s) => s.id));
  if (input.sfxEnabled !== false) {
    const push = (kind: string, frame: number, reason: string, sceneId?: string, volumeDb = -8, durationSeconds = 0.45, pan = 0, design?: SfxDesign) => {
      const f = Math.max(0, Math.min(totalFrames - 1, Math.round(frame)));
      sfx.push({ id: `sfx_${String(sfx.length + 1).padStart(3, "0")}`, kind, frame: f, timestampSeconds: f / fps, durationSeconds, volumeDb, reason, sceneId, pan, design });
    };
    const revealFrame = (s: SceneSpec, t: number) => s.startFrame + Math.round(Math.min(1, t) * COMMON_T * (s.durationFrames - 1));
    const T = (spec: TransitionSpec | string | undefined, s: SceneSpec) => (typeof spec === "object" ? spec.type : (spec as string) || s.transitionIn);
    scenes.forEach((s, i) => {
      const v = s.visual || {};
      const tr = T(s.transition, s);
      const sceneSec = s.durationFrames / fps;
      if (i === 0) push(input.brandText || ["promo", "product", "brand_story", "event", "social_clip"].includes(genre) ? "logo_hit" : "impact", 0, "Opening hit", s.id, -6, 0.8);
      else if (tr !== "cut") {
        if (tr === "morph_glow" || tr === "fade" || tr === "dip_to_color" || tr === "luma_fade" || tr === "blur") push("transition_sweep", s.startFrame - 4, `${tr} transition into "${s.title.slice(0, 30)}"`, s.id, -10, 0.6, 0);
        else if (tr === "glitch") push("glitch", s.startFrame - 2, `glitch transition into "${s.title.slice(0, 30)}"`, s.id, -9, 0.4);
        else if (tr === "flash") push("camera_shutter", s.startFrame - 2, `flash transition into "${s.title.slice(0, 30)}"`, s.id, -10, 0.3);
        else if (tr === "whip") push("blade_swoosh", s.startFrame - 5, `whip transition into "${s.title.slice(0, 30)}"`, s.id, -9, 0.35);
        else if (tr === "flip") push("toggle", s.startFrame - 3, `flip transition into "${s.title.slice(0, 30)}"`, s.id, -12, 0.2);
        else if (tr === "zoom" || tr === "zoom_through") push(((s.transition as TransitionSpec | undefined)?.direction === "out") ? "downlifter_soft" : "riser_tight", s.startFrame - Math.round(0.3 * fps), `${tr} transition into "${s.title.slice(0, 30)}"`, s.id, -11, 0.5);
        else if (tr === "streaks") push("pass_by", s.startFrame - 4, `streaks transition into "${s.title.slice(0, 30)}"`, s.id, -10, 0.4, (s.transition as TransitionSpec | undefined)?.direction === "right" ? -0.5 : 0.5);
        else if (tr === "split") push("swipe", s.startFrame - 4, `split transition into "${s.title.slice(0, 30)}"`, s.id, -11, 0.35);
        else if (tr === "clock_wipe" || tr === "iris") push("whoosh_soft", s.startFrame - 6, `${tr} transition into "${s.title.slice(0, 30)}"`, s.id, -11, 0.5);
        else push(tr === "slide" || tr === "slide_push" ? "whoosh_fast" : "whoosh", s.startFrame - 6, `${tr} transition into "${s.title.slice(0, 30)}"`, s.id, -8, 0.45, tr === "wipe_left" || tr === "slide_push" || tr === "wipe" ? 0.5 : -0.5);
      }
      // ---- event-derived layers: the sounds follow what the scene actually animates
      if (s.kind === "data_infographic" || s.kind === "big_stat" || s.kind === "hud_dashboard" || s.kind === "gauge_scene") push("reveal_chime", revealFrame(s, 0.12), "Metric cards reveal", s.id, -9, 0.9, 0.2);
      if (s.kind === "big_stat" && Number(v.statValue ?? 0)) push("sub_impact", revealFrame(s, 0.6), "The number lands", s.id, -11, 0.5);
      if (s.kind === "gauge_scene") push("ui_confirm", revealFrame(s, 0.7), "Gauge reaches its value", s.id, -14, 0.4);
      if (s.kind === "hud_dashboard") push("scanner_beep", revealFrame(s, 0.3), "Widgets come online", s.id, -15, 0.7, -0.3);
      if (s.kind === "animated_chart" || s.kind === "chart_scene" || s.kind === "d3_viz") { push("riser", s.startFrame + 2, "Chart build-up riser", s.id, -12, Math.min(0.9, sceneSec * 0.5)); push("sparkle", revealFrame(s, 0.4), "Chart reveals", s.id, -10, 0.9, -0.3); }
      if (s.kind === "funnel_chart") push("whoosh_soft", revealFrame(s, 0.35), "Stages funnel down", s.id, -12, 0.6);
      if (s.kind === "pyramid") ((v.levels as unknown[]) || []).slice(0, 6).forEach((_, k) => push("pop", revealFrame(s, k * 0.18), `Level ${k + 1} stacks`, s.id, -13, 0.18, (k - 2) * 0.2));
      if (s.kind === "bullet_list" || s.kind === "table_scene" || s.kind === "pyramid") (((v.items as unknown[]) || (v.rows as unknown[]) || [])).slice(0, 6).forEach((_, k) => push("ui_tap", revealFrame(s, k * 0.22), `Row ${k + 1} appears`, s.id, -14, 0.08, k % 2 ? 0.3 : -0.3));
      if (s.kind === "process_diagram" || s.kind === "timeline_flow" || s.kind === "mind_map" || s.kind === "org_chart" || s.kind === "sketch_scene" || s.kind === "orbit_diagram") ((v.steps || v.milestones || (v.root as { children?: unknown[] })?.children) as unknown[] || []).slice(0, 5).forEach((_, k) => push("pop", revealFrame(s, k * 0.2), `Step ${k + 1} highlights`, s.id, -13, 0.18, (k - 2) * 0.25));
      if (s.kind === "sketch_scene") push("pen_scratch", s.startFrame + Math.round(0.05 * fps), "Sketch is drawn", s.id, -16, Math.min(1.2, sceneSec * 0.5), 0.1);
      if (s.kind === "chapter_card") push("boom_soft", s.startFrame, "Chapter marker", s.id, -9, 1.0);
      if (s.kind === "chapter_card" && sceneSec > 1.2) push("sting_short", revealFrame(s, 0.25), "Chapter title lands", s.id, -13, 0.5);
      if (s.kind === "typewriter" || s.kind === "code_block") push("keyboard_burst", s.startFrame + Math.round(0.1 * fps), "Typing", s.id, -15, Math.min(1.6, sceneSec * 0.55));
      if (s.kind === "matrix_rain") push("data_stream", s.startFrame, "Digital rain", s.id, -16, Math.min(1.5, sceneSec * 0.6));
      if (s.kind === "split_flap") for (let k = 0; k < 5; k++) push("toggle", s.startFrame + Math.round(sceneSec * 0.1 * fps) + k * 7, "Flap", s.id, -14, 0.08, (k % 2 ? 0.3 : -0.3));
      // v3.3 freehand scenes      // v3.4 pro archetypes
      if (s.kind === "stat_burst") { push("reveal_chime", s.startFrame + Math.round(0.1 * fps), "Hero number lands", s.id, -9, 1.0); push("sub_impact", revealFrame(s, 0.55), "Counter settles", s.id, -12, 0.5); (((v.mini as unknown[]) || []).slice(0, 4)).forEach((_, k) => push("pop", revealFrame(s, 0.24 + k * 0.09), `Mini stat ${k + 1}`, s.id, -15, 0.16, k % 2 ? 0.3 : -0.3)); }
      if (s.kind === "device_mock") { push("keyboard_burst", s.startFrame + Math.round(0.2 * fps), "URL types in", s.id, -16, Math.min(1.2, sceneSec * 0.3)); (((v.blocks as unknown[]) || [0, 1, 2])).forEach((_, k) => push("ui_tap", revealFrame(s, 0.42 + k * 0.07), `UI block ${k + 1}`, s.id, -15, 0.08, (k % 2 ? 0.25 : -0.25))); push("swipe", revealFrame(s, 0.68), "Chart draws", s.id, -13, 0.5, 0.2); }
      if (s.kind === "counter_wall") { push("toggle", s.startFrame + Math.round(0.12 * fps), "Counters start rolling", s.id, -14, 0.6); push("success_chime", revealFrame(s, 0.75), "Board settles", s.id, -10, 1.0); }
      if (s.kind === "panel_magazine") (((v.panels as unknown[]) || [0, 1])).forEach((_, k) => push("whoosh_fast", revealFrame(s, 0.05 + k * 0.14), `Panel ${k + 1} slides in`, s.id, -12, 0.4, k % 2 ? 0.35 : -0.35));
      if (s.kind === "comparison_wipe") { push("swipe", s.startFrame + Math.round(0.25 * fps), "Wipe reveals the better side", s.id, -10, 0.7, 0.1); push("impact_soft", revealFrame(s, 0.7), "Handle settles", s.id, -13, 0.5); }
      if (s.kind === "quote_marker") { push("pen_scratch", s.startFrame + Math.round(0.35 * fps), "Marker highlights the phrase", s.id, -15, 0.9, 0.15); push("sparkle", revealFrame(s, 0.8), "Quote settles", s.id, -16, 0.9, -0.2); }
      if (s.kind === "hero_statement") { push("riser", s.startFrame, "Rays rise behind the statement", s.id, -13, Math.min(1.4, sceneSec * 0.4)); push("boom_soft", revealFrame(s, 0.42), "Statement lands", s.id, -9, 1.0); }

      if (s.kind === "svg_story") { push("pen_scratch", s.startFrame + Math.round(0.04 * fps), "Illustration is drawn", s.id, -17, Math.min(1.6, sceneSec * 0.45), 0.15); push("sparkle", revealFrame(s, 0.4), "Illustration settles", s.id, -18, 0.9, 0.2); }
      if (s.kind === "step_story") (((v.steps as unknown[]) || []).slice(0, 12)).forEach((_, k) => push(k % 2 ? "swipe" : "pop", s.startFrame + Math.round(sceneSec * (k + 0.08) / Math.max(1, ((v.steps as unknown[]) || []).length) * fps), `Step ${k + 1} of the storyboard`, s.id, -14, 0.35, k % 2 ? 0.25 : -0.25));
      if (s.kind === "motion_paths") { push("riser", s.startFrame, "Routes draw themselves", s.id, -15, Math.min(1.2, sceneSec * 0.4)); (((v.nodes as unknown[]) || []).slice(0, 8)).forEach((_, k) => push("pop", revealFrame(s, 0.06 + k * 0.08), `Node ${k + 1} pops`, s.id, -14, 0.16, (k % 2 ? 0.3 : -0.3))); }
      if (s.kind === "type_director") (((v.lines as unknown[]) || []).slice(0, 10)).forEach((_, k) => push(k === 0 ? "impact_soft" : "whoosh_fast", revealFrame(s, Math.min(0.6, k * 0.09)), `Line ${k + 1} of directed type`, s.id, -14, 0.4, k % 2 ? 0.2 : -0.2));
      if (s.kind === "outro_cta") { push("success_chime", revealFrame(s, 0.3), "Call-to-action lands", s.id, -8, 1.1); push("badge_unlock", revealFrame(s, 0.55), "Closing sparkle", s.id, -13, 1.1); }
      if (s.kind === "split_comparison") push("swipe", revealFrame(s, 0.2), "Panels slide in", s.id, -11, 0.35, 0.4);
      if (s.kind === "particle_text") push("riser_tight", s.startFrame, "Particles converge", s.id, -12, 0.8);
      if (s.kind === "three_scene" || s.kind === "shader_scene") push("portal", s.startFrame, "3D scene opens", s.id, -13, 1.5);
      if (s.kind === "hyperdimensional") { push("portal", s.startFrame, "4D shape unfolds", s.id, -13, 1.6); push("energy_hum", s.startFrame, "Dimensional hum", s.id, -19, Math.min(3, sceneSec * 0.8)); }
      if (s.kind === "fractal_3d") push("deep_rumble", s.startFrame, "Fractal dive", s.id, -13, Math.min(2.8, sceneSec * 0.9));
      if (s.kind === "kinetic_captions") splitSentences(String((v.text as string) || s.body || s.title || "")).slice(0, 14).forEach((_, k) => push(k % 3 === 0 ? "pop" : "ui_tap", s.startFrame + Math.round(sceneSec * (0.12 + 0.8 * k / 14) * fps), `Word ${k + 1} pops`, s.id, -17, 0.2, 0.1));
      if (s.kind === "hud_scifi") { push("sonar_ping", revealFrame(s, 0.3), "Radar ping", s.id, -14, 1.0); push("scanner_beep", revealFrame(s, 0.6), "Readouts settle", s.id, -17, 0.6); }
      if (s.kind === "logo_sting") { push("logo_hit", revealFrame(s, 0.25), "Logo lands", s.id, -7, 2.0); push("sparkle", revealFrame(s, 0.5), "Light sweep", s.id, -14, 1.1); }
      if (s.kind === "split_flap_board") push("keyboard_burst", s.startFrame, "Flaps flip into place", s.id, -15, Math.min(1.4, sceneSec * 0.5));
      if (s.kind === "extrude_text") { push("impact", revealFrame(s, 0.2), "Type lands", s.id, -9, 0.6); push("whoosh_fast", revealFrame(s, 0.5), "Specular sweep", s.id, -15, 0.35); }
      if (s.kind === "shape_choreography") push("chord_swell", s.startFrame, "Shapes dance in", s.id, -15, 1.2);
      if (s.kind === "orbit_system") { push("portal", s.startFrame, "System opens", s.id, -14, 1.4); (((v.items as unknown[]) || []).slice(0, 6)).forEach((_, k) => push("ui_confirm", revealFrame(s, 0.2 + k * 0.08), `Node ${k + 1} labelled`, s.id, -19, 0.3, 0.15)); }
      if (s.kind === "marquee_wall") { push("whoosh_long", s.startFrame, "Wall scrolls in", s.id, -14, 1.2); push("impact_soft", revealFrame(s, 0.3), "Statement lands", s.id, -11, 0.5); }
      if (s.kind === "starfield_warp") push("hyperspace", s.startFrame, "Warp jump", s.id, -11, Math.min(1.2, sceneSec * 0.5));
      if (s.kind === "flat_3d") push("servo", revealFrame(s, 0.2), "3D shape turns", s.id, -15, 0.5);
      if (s.kind === "physics_scene") { push("thud", revealFrame(s, 0.25), "Bodies land", s.id, -10, 0.4); push("impact_wood", revealFrame(s, 0.5), "Bodies collide", s.id, -13, 0.35, 0.3); }
      if (s.kind === "countdown") push("clock_accel", s.startFrame, "Countdown accelerates", s.id, -13, Math.min(1.6, sceneSec * 0.6));
      if (s.kind === "text_scramble") push("data_stream", s.startFrame, "Decode", s.id, -14, 0.8);
      if (s.kind === "radar_sweep") push("sonar_ping", revealFrame(s, 0.3), "Radar ping", s.id, -14, 1.0);
      if (s.kind === "fractal_zoom") push("deep_rumble", s.startFrame, "Fractal dive", s.id, -13, 2.5);
      if (s.kind === "word_cloud") push("sparkle", revealFrame(s, 0.5), "Words settle", s.id, -12, 0.8);
      if (s.kind === "spectrum_dance") push("cymbal_swell", s.startFrame, "Spectrum opens", s.id, -13, 1.0);
      if (s.kind === "kaleidoscope" || s.kind === "geometric_pattern") push("treasure", revealFrame(s, 0.35), "Pattern locks into symmetry", s.id, -14, 1.0);
      if (s.kind === "circuit") push("zap", revealFrame(s, 0.4), "Current jumps the trace", s.id, -15, 0.3, 0.4);
      if (s.kind === "dna_helix") push("energy_hum", s.startFrame, "Helix hums", s.id, -17, Math.min(2.5, sceneSec * 0.7));
      if (s.kind === "terrain_wire" || s.kind === "topography") push("wind_bed", s.startFrame, "Landscape ambience", s.id, -18, Math.min(4, sceneSec * 0.8));
      if (s.kind === "flow_field" || s.kind === "particle_weather" || s.kind === "bokeh") push("wind_bed", s.startFrame, "Air bed", s.id, -20, Math.min(4, sceneSec * 0.8));
      if (s.kind === "liquid_blobs" || s.kind === "voronoi") push("splash", s.startFrame + Math.round(0.05 * fps), "Liquid forms", s.id, -15, 0.5);
      if (s.kind === "isometric_grid") push("gears_turning", s.startFrame, "Grid rises", s.id, -17, Math.min(1.2, sceneSec * 0.5));
      if (s.kind === "plexus") push("scanner_beep", revealFrame(s, 0.4), "Nodes connect", s.id, -16, 0.5);
      if (s.kind === "news_ticker") push("keyboard_burst", s.startFrame, "Headline types in", s.id, -16, 0.6);
      if (s.kind === "editorial_quote") push("chord_swell", s.startFrame, "Quote swells in", s.id, -14, Math.min(1.6, sceneSec * 0.6));
      if (s.kind === "lower_third") push("whoosh_fast", s.startFrame - 2, "Lower-third slides in", s.id, -12, 0.3, -0.4);
      if (s.kind === "formula") push("sparkle", revealFrame(s, 0.5), "Formula typesets", s.id, -13, 0.6);
      if (s.kind === "headline_statement" && sceneSec > 1.5) push("sub_boom", revealFrame(s, 0.12), "Statement lands", s.id, -14, 1.2);
      if (s.kind === "timeline_flow") push("clock_tick", revealFrame(s, 0.3), "Milestones tick by", s.id, -16, 0.5);
      if (s.kind === "icon_story") { push("pen_scratch", s.startFrame + Math.round(0.05 * fps), "Pictogram draws itself", s.id, -18, 0.5); push("sparkle", revealFrame(s, 0.55), "Icon comes alive", s.id, -13, 0.8, 0.5); }
      if (s.kind === "icon_grid") ((v.items as unknown[]) || []).slice(0, 8).forEach((_, k) => push(k % 2 ? "ui_tap" : "pop", revealFrame(s, k * 0.1), `Icon ${k + 1} pops in`, s.id, -14, 0.1, (k % 4) * 0.2 - 0.3));
      if (s.kind === "isotype_chart") ((v.pictoRows as unknown[]) || []).slice(0, 6).forEach((_, k) => push("pop", revealFrame(s, k * 0.1 + 0.2), `Row ${k + 1} icons light up`, s.id, -14, 0.16, (k - 2) * 0.25));
      if (s.kind === "bar_race") push("riser_noise", s.startFrame, "Race starts", s.id, -15, Math.min(1.2, sceneSec * 0.5));
      if (s.kind === "journey_map") { push("whoosh_long", s.startFrame, "Route draws", s.id, -13, Math.min(1.6, sceneSec * 0.6)); ((v.milestones as unknown[]) || []).slice(0, 6).forEach((_, k) => push("ui_confirm", revealFrame(s, 0.1 + k * 0.13), `Milestone ${k + 1}`, s.id, -15, 0.2, (k - 2) * 0.25)); }
      if (s.kind === "card_deck_3d") ((v.items as unknown[]) || v.cards || []).slice(0, 8).forEach((_, k) => push("whoosh_fast", revealFrame(s, 0.05 + k * 0.1), `Card ${k + 1} dealt`, s.id, -14, 0.25, k % 2 ? 0.4 : -0.4));
      if (s.kind === "kinetic_type_pro") push(v.mode === "tracking_zoom" ? "sub_boom" : "impact_soft", revealFrame(s, 0.45), "Type lands", s.id, -12, 0.6);
      if (s.kind === "blob_mascot") push("boing", revealFrame(s, 0.1), "Mascot bounces in", s.id, -13, 0.5, -0.4);
      if (s.kind === "custom" && tr === "cut") push("whoosh_fast", s.startFrame - 2, "Cut into a custom scene", s.id, -12, 0.3);
    });
    // ---- genre / topic layers (words in the brief steer the palette; never more than a few per film)
    const brief = `${input.brief} ${input.topic || ""} ${input.style || ""}`.toLowerCase();
    const bed = (kind: string, reason: string, vol = -24) => { if (sfx.filter((x) => x.kind === kind).length) return; const span = scenes.length ? Math.min(scenes.length, 3) : 1; push(kind, scenes[0].endFrame, reason, scenes[0].id, vol, Math.min(6, (totalFrames / fps) * 0.4)); };
    if (/nature|forest|ocean|wildlife|planet|earth|climate/.test(brief)) bed("forest_birds", "Nature ambience bed");
    else if (/city|urban|traffic|street|night|cyber/.test(brief)) bed("city_bed", "City ambience bed");
    else if (/sport|stadium|crowd|fans|concert|festival|event/.test(brief) && !voiceover) bed("crowd_bed", "Crowd ambience bed", -22);
    else if (/space|cosmos|galaxy|sci-?fi|future|quantum/.test(brief)) bed("energy_hum", "Sci-fi ambience bed", -26);
    else if (/horror|scary|dark|haunted|suspense/.test(brief)) bed("rumble_low", "Dread bed", -24);
    else if (/rain|storm|weather/.test(brief)) bed("rain_bed", "Rain bed");
    if (/laugh|funny|comedy|meme/.test(brief)) push("rimshot_comedy", Math.floor(totalFrames * 0.7), "Comedy punchline", scenes[scenes.length - 1].id, -10, 1.0);
    if (/money|price|sale|revenue|profit|cash|coin|earning/.test(brief)) push("coin_drop", Math.floor(totalFrames * 0.55), "Money cue", scenes[Math.min(scenes.length - 1, 1)].id, -12, 0.6);
    if (/win|victory|success|achiev|champion|level/.test(brief)) push("level_up", Math.floor(totalFrames * 0.8), "Success cue", scenes[scenes.length - 1].id, -11, 0.7);
    if (/alarm|urgent|deadline|warning|alert/.test(brief)) push("alarm_clock", Math.floor(totalFrames * 0.3), "Alarm cue", scenes[0].id, -16, 0.8);
    if (totalFrames >= 3 * fps) push("sub_drop", totalFrames - Math.min(60, Math.round(1.1 * fps)), "Outro resolution", scenes[scenes.length - 1].id, -10, 0.9);
    if (sfx.length < 3) push("riser", Math.floor(totalFrames * 0.42), "Mid-film tension riser", scenes[0].id, -12, 0.9);
    if (sfx.length < 3) push("sparkle", Math.floor(totalFrames * 0.78), "Final highlight sparkle", scenes[scenes.length - 1].id, -10, 0.9);
  }
  if (Array.isArray(input.sfx) && input.sfx.length) {
    for (const cue of input.sfx) {
      const kind = describeSfx(cue.kind);
      if (!kind && !(cue.kind === "custom" && cue.recipe)) throw new Error(`Unknown SFX kind "${cue.kind}". Use list_sfx_kinds to see all ${SFX_KINDS.length} kinds, or kind "custom" with a recipe.`);
      let frame = cue.frame != null ? cue.frame : cue.atSeconds != null ? Math.round(cue.atSeconds * fps) : null;
      if (cue.sceneId) {
        if (!sceneIds.has(cue.sceneId)) throw new Error(`SFX cue "${cue.kind}" references unknown sceneId "${cue.sceneId}".`);
        const scene = scenes.find((s) => s.id === cue.sceneId)!;
        frame = (frame ?? 0) + scene.startFrame;
      }
      if (frame == null) throw new Error(`SFX cue "${cue.kind}" needs frame, atSeconds or sceneId.`);
      const f = Math.max(0, Math.min(totalFrames - 1, frame));
      sfx.push({ id: `sfx_x_${String(sfx.length + 1).padStart(3, "0")}`, kind: kind ? kind.kind : "custom", recipe: cue.recipe, frame: f, timestampSeconds: f / fps, durationSeconds: cue.durationSeconds ?? (kind ? kind.defaultSeconds : 0.6), volumeDb: cue.volumeDb ?? -8, reason: cue.reason || "sound-design cue", sceneId: cue.sceneId, pan: cue.pan ?? 0, design: cue.design });
    }
  }
  sfx.sort((a, b) => a.frame - b.frame);

  const editorial = visualSystem === "paper" || genre === "documentary" || genre === "narrative";
  const promo = ["promo", "product", "social_clip", "event"].includes(genre);
  const typography = { display: editorial ? "playfair" : promo ? "bebas" : "inter", body: "inter", mono: "jetbrains-mono", displayWeight: editorial ? 700 : 800, bodyWeight: 400, scale: 1, letterSpacingEm: editorial ? -0.01 : -0.02, ...(input.typography || {}) };
  const long = durationSeconds > 90;
  const renderIn = input.render || {};
  const bgmIn = input.bgm || {};
  const manifest: ProductionManifest = {
    schemaVersion: "1.1.0", projectId, title, brief: input.brief, topic, genre, libs: input.libs,
    style: {
      visualSystem,
      motionIntensity: Math.round((0.6 + 0.3 * (["promo", "social_clip", "product", "cinematic_art"].includes(genre) ? 1 : 0) + (seed % 10) / 100) * 100) / 100,
      grain: visualSystem !== "minimal" && visualSystem !== "paper",
      vignette: visualSystem !== "paper" && visualSystem !== "minimal",
      letterbox: visualSystem === "cinema",
      audioReactivity: 0.35,
      ...(input.styleParams || {}),
    },
    durationSeconds, totalFrames, totalAudioSamples: totalFrames * samplesPerFrame(fps), fps, profiles,
    palette, typography,
    ui: { showHud: Boolean(input.showHud), showProgress: false, timecode: false, brandText: input.brandText, watermark: input.watermark },
    scenes,
    audio: {
      sampleRate: 48000, channels: 2,
      bgm: { enabled: input.bgmEnabled ?? true, mood, bpm: bgmIn.bpm ?? musical.bpm, key: bgmIn.key ?? musical.key, volumeDb: bgmIn.volumeDb ?? (voiceover ? -14 : -9), fadeInSeconds: Math.min(1, durationSeconds * 0.1), fadeOutSeconds: Math.min(1.5, durationSeconds * 0.15), duckUnderVoiceDb: bgmIn.duckUnderVoiceDb ?? -9, source: input.bgmSource || "auto", externalUrl: input.bgmUrl, introSeconds: long ? 4 : 0, outroSeconds: long ? 5 : 0,
        ...(bgmIn.instruments ? { instruments: bgmIn.instruments } : {}), ...(bgmIn.tracks ? { tracks: bgmIn.tracks } : {}), ...(bgmIn.mode ? { mode: bgmIn.mode } : {}), ...(bgmIn.progression ? { progression: bgmIn.progression } : {}), ...(bgmIn.drumStyle ? { drumStyle: bgmIn.drumStyle } : {}), ...(bgmIn.bassStyle ? { bassStyle: bgmIn.bassStyle } : {}), ...(bgmIn.density != null ? { density: bgmIn.density } : {}), ...(bgmIn.humanize != null ? { humanize: bgmIn.humanize } : {}), ...(bgmIn.leadRegister != null ? { leadRegister: bgmIn.leadRegister } : {}), ...(bgmIn.motif ? { motif: bgmIn.motif } : {}), ...(bgmIn.motifEvery != null ? { motifEvery: bgmIn.motifEvery } : {}), ...(bgmIn.seed != null ? { seed: bgmIn.seed } : {}) },
      sfx,
      narration: { enabled: voiceover, provider: nar?.provider ?? (voiceover ? "auto" : "none"), voice: nar?.voice || input.voice || "af_heart", language: nar?.language || input.language || "en", segments, generateSubtitles: nar?.generateSubtitles ?? voiceover, burnIn: nar?.burnIn ?? Boolean(input.burnInCaptions),
        ...(nar?.style ? { style: nar.style } : {}), ...(nar && nar.pitchSemitones != null ? { pitchSemitones: nar.pitchSemitones } : {}), ...(nar && nar.speed != null ? { speed: nar.speed } : {}), ...(nar && nar.lowCutHz != null ? { lowCutHz: nar.lowCutHz } : {}), ...(nar && nar.presenceDb != null ? { presenceDb: nar.presenceDb } : {}), ...(nar && nar.airDb != null ? { airDb: nar.airDb } : {}), ...(nar && nar.compressDb != null ? { compressDb: nar.compressDb } : {}), ...(nar && nar.deEssDb != null ? { deEssDb: nar.deEssDb } : {}), ...(nar && nar.roomReverb != null ? { roomReverb: nar.roomReverb } : {}), ...(nar && nar.stereoWidth != null ? { stereoWidth: nar.stereoWidth } : {}) },
      master: { targetLufs: input.master?.targetLufs ?? input.targetLufs ?? -14, truePeakDb: input.master?.truePeakDb ?? -1.5, normalize: input.master?.normalize ?? true, sfxPriorityDb: input.master?.sfxPriorityDb ?? 0 },
    },
    output: {
      format: "mp4", generateThumbnail: input.generateThumbnail ?? true, generatePreview: input.generatePreview ?? true, previewDurationSeconds: Math.min(5, durationSeconds),
      preserveStems: input.preserveStems ?? false, publishToGithubRelease: input.publishToGithubRelease ?? true, publishToGallery: input.publishToGallery ?? false, generateQaFrames: true,
      subtitlesFormat: ["srt", "vtt"],
    },
    render: { chunkDurationSeconds: input.chunkDurationSeconds ?? renderIn.chunkDurationSeconds ?? 5, maxParallelBrowsers: input.maxParallelBrowsers ?? renderIn.maxParallelBrowsers ?? 1, maxParallelPages: renderIn.maxParallelPages ?? 2, jpegQuality: renderIn.jpegQuality ?? 92, deviceScaleFactor: 1, maxMemoryMiB: 2048, encoderPreset: renderIn.encoderPreset ?? "veryfast", encoderCrf: renderIn.encoderCrf ?? 20, encoderThreads: renderIn.encoderThreads ?? 0, screenshotMode: renderIn.screenshotMode ?? "cdp", audioReactive: renderIn.audioReactive ?? true },
    createdAt: new Date().toISOString(),
  };
  const patched = input.manifestPatch ? deepMerge(manifest, input.manifestPatch) : manifest;
  validateManifestShape(patched);
  return patched;
}

/** Structural checks the engine would otherwise fail on late: scenes must tile the timeline exactly. */
export function validateManifestShape(m: ProductionManifest): void {
  if (!Array.isArray(m.scenes) || !m.scenes.length) throw new Error("The manifest needs at least one scene.");
  let cursor = 0;
  m.scenes.forEach((s, i) => {
    if (s.startFrame !== cursor) throw new Error(`Scene ${i + 1} (${s.id}) starts at frame ${s.startFrame}, expected ${cursor}: scenes must tile the timeline without gaps.`);
    if (!(s.durationFrames > 0) || s.endFrame !== s.startFrame + s.durationFrames) throw new Error(`Scene ${i + 1} (${s.id}) must have a positive durationFrames and endFrame = startFrame + durationFrames.`);
    cursor = s.endFrame;
  });
  if (cursor !== m.totalFrames) throw new Error(`Scenes end at frame ${cursor} but totalFrames is ${m.totalFrames}.`);
  if (m.fps * m.scenes.length < 0) throw new Error("invalid fps");
}

