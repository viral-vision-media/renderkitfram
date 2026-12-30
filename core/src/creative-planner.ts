import { resolveRenderProfile, dedupeProfiles } from "./profiles.ts";
import { secondsToFrames, samplesPerFrame } from "./timeline.ts";
import type { CreateVideoProjectInput, GenerateStoryboardInput } from "./schemas.ts";
import {
  BGM_MOODS, PLATFORM_FPS, SCENE_KINDS, SCHEMA_VERSION, SFX_KINDS, VISUAL_SYSTEMS,
  type BgmMood, type ColorPalette, type NarrationSegment, type ProductionManifest,
  type SceneKind, type SceneSpec, type SfxCue, type SfxKind, type TransitionType, type VisualSystem,
} from "./types.ts";

export const SCENE_LIBRARY = SCENE_KINDS;
export const VISUAL_SYSTEM_LIST = VISUAL_SYSTEMS;
export const SFX_LIBRARY = SFX_KINDS;
export const COMMON_T = 0.34; // must match the scene runtime's entrance window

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

export type Genre = "explainer" | "documentary" | "promo" | "tutorial" | "data_story" | "brand_story" | "product" | "cinematic_art" | "social_clip" | "presentation" | "narrative" | "event";
export const GENRES: Genre[] = ["explainer", "documentary", "promo", "tutorial", "data_story", "brand_story", "product", "cinematic_art", "social_clip", "presentation", "narrative", "event"];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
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

function paletteFor(system: VisualSystem, text: string, seed: number, explicit?: string): ColorPalette {
  if (explicit && PALETTES[explicit]) return PALETTES[explicit];
  const t = text.toLowerCase();
  const pick: Array<[RegExp, string]> = [
    [/space|cosmos|quantum|star|galaxy|astro|nebula/, "mesh_sunset"], [/ocean|water|climate|marine|reef|rain/, "organic_lagoon"], [/forest|climate|nature|eco|green|earth|sustain/, "deep_forest"],
    [/finance|saas|enterprise|corporate|business|report|quarterly|bank/, "slate_corporate"], [/cinema|film|documentary|story|music|art|luxury|dream|fantasy/, "velvet_cinema"],
    [/launch|promo|sport|fitness|gaming|alert|sale|bold|energy drink/, "crimson_kinetic"], [/warm|gold|founder|inspire|education|history|heritage|coffee|food/, "solar_editorial"],
    [/tech|code|ai\b|data|science|cloud|api|software|engineering/, "ink_blueprint"], [/retro|neon|synth|cyber|night|party/, "neon_grid"],
  ];
  for (const [re, name] of pick) if (re.test(t)) return PALETTES[name];
  const bySystem: Record<VisualSystem, string[]> = {
    aurora: ["obsidian_neon", "aurora_science", "velvet_cinema"], paper: ["paper_ivory", "paper_sage", "solar_editorial"], blueprint: ["ink_blueprint", "aurora_science", "obsidian_neon"],
    cinema: ["velvet_cinema", "crimson_kinetic", "obsidian_neon"], neon: ["neon_grid", "crimson_kinetic", "obsidian_neon"], minimal: ["minimal_clay", "paper_ivory", "slate_corporate"],
    organic: ["organic_lagoon", "deep_forest", "aurora_science"], mono: ["mono_ink"], gradient_mesh: ["mesh_sunset", "velvet_cinema", "aurora_science"],
  };
  const list = bySystem[system];
  return PALETTES[list[seed % list.length]];
}

function selectBgmMood(genre: Genre, text: string, explicit?: BgmMood): BgmMood {
  if (explicit) return explicit;
  const t = text.toLowerCase();
  if (/dark|tension|thriller|mystery|dramatic|horror|suspense/.test(t)) return "dark_tension";
  if (/epic|trailer|hero|battle|climax|monumental/.test(t)) return "epic_trailer";
  if (/electronic|tech|cyber|future|ai\b|launch|gaming|fast|product|app\b|startup/.test(t)) return "electronic_pulse";
  if (/corporate|business|quarterly|report|presentation|webinar|saas/.test(t)) return "corporate_clean";
  if (/lofi|study|chill|calm|relax|tutorial| explainer|learning/.test(t)) return "lofi_study";
  if (/playful|fun|social|short|viral|kids|party|lifestyle/.test(t)) return "playful_tech";
  if (/warm|inspire|story|human|documentary|education|founder|heritage|wellness/.test(t)) return "warm_inspirational";
  const byGenre: Record<Genre, BgmMood> = {
    explainer: "lofi_study", documentary: "warm_inspirational", promo: "electronic_pulse", tutorial: "lofi_study", data_story: "corporate_clean", brand_story: "warm_inspirational",
    product: "corporate_clean", cinematic_art: "cinematic_ambient", social_clip: "playful_tech", presentation: "corporate_clean", narrative: "cinematic_ambient", event: "electronic_pulse",
  };
  return byGenre[genre];
}

const MOOD_BPM: Record<BgmMood, { bpm: number; key: string }> = {
  cinematic_ambient: { bpm: 84, key: "Emin" }, electronic_pulse: { bpm: 124, key: "Dmin" }, corporate_clean: { bpm: 112, key: "Cmaj" },
  warm_inspirational: { bpm: 96, key: "Gmaj" }, dark_tension: { bpm: 88, key: "Amin" }, playful_tech: { bpm: 120, key: "Fmaj" },
  lofi_study: { bpm: 76, key: "Dmaj" }, epic_trailer: { bpm: 100, key: "Cmin" },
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

function titleCase(s: string): string {
  return s.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

function inferKind(v: { metrics?: unknown[]; items?: unknown[]; steps?: unknown[]; milestones?: unknown[]; chart?: unknown; statValue?: unknown; attribution?: unknown; left?: unknown; right?: unknown; title?: string; body?: string; narration?: string }): SceneKind {
  if (v.chart) return "animated_chart";
  if (Array.isArray(v.metrics) && v.metrics.length) return "data_infographic";
  if (typeof v.statValue === "number") return "big_stat";
  if (Array.isArray(v.steps) && v.steps.length) return "process_diagram";
  if (Array.isArray(v.milestones) && v.milestones.length) return "timeline_flow";
  if (v.left || v.right) return "split_comparison";
  if (Array.isArray(v.items) && v.items.length) return "bullet_list";
  if (v.attribution) return "editorial_quote";
  if (!v.title && v.body) return "headline_statement";
  return "kinetic_title";
}

const KIND_WEIGHT: Record<string, number> = {
  kinetic_title: 0.8, headline_statement: 1.0, typewriter: 1.0, lower_third: 0.7, bullet_list: 1.5, chapter_card: 0.6, data_infographic: 1.5, big_stat: 1.0,
  animated_chart: 1.6, process_diagram: 1.5, timeline_flow: 1.5, split_comparison: 1.5, editorial_quote: 1.2, particle_cosmos: 1.1, geometric_morph: 1.1,
  wave_visualizer: 1.0, parallax_scene: 1.0, outro_cta: 1.0, custom: 1.0,
};
const KIND_ENERGY: Record<string, number> = {
  kinetic_title: 0.9, headline_statement: 0.75, typewriter: 0.5, lower_third: 0.4, bullet_list: 0.7, chapter_card: 0.85, data_infographic: 0.8, big_stat: 0.9,
  animated_chart: 0.8, process_diagram: 0.7, timeline_flow: 0.75, split_comparison: 0.7, editorial_quote: 0.55, particle_cosmos: 0.85, geometric_morph: 0.8,
  wave_visualizer: 0.9, parallax_scene: 0.8, outro_cta: 0.75, custom: 0.7,
};
const SYSTEM_TRANSITIONS: Record<VisualSystem, TransitionType[]> = {
  aurora: ["wipe_left", "morph_glow", "zoom_through", "wipe_up"], paper: ["fade", "wipe_up", "iris"], blueprint: ["wipe_left", "wipe_up", "slide_push"],
  cinema: ["fade", "iris", "morph_glow"], neon: ["slide_push", "zoom_through", "wipe_left", "cut"], minimal: ["fade", "wipe_up", "wipe_left"],
  organic: ["morph_glow", "fade", "iris"], mono: ["cut", "fade", "wipe_left"], gradient_mesh: ["morph_glow", "zoom_through", "fade"],
};

type SceneDraft = { kind: SceneKind; title: string; subtitle?: string; body?: string; visual?: ProductionManifest["scenes"][number]["visual"]; narration?: string; durationFrames?: number; align?: "center" | "left" | "right" | "top" | "bottom"; transitionIn?: TransitionType; energy?: number };

function buildDrafts(input: { title: string; brief: string; topic?: string; script?: string; narrationScript?: string; scenes?: Array<Record<string, unknown>>; brandText?: string; genre: Genre; durationSeconds?: number }, seed: number): { drafts: SceneDraft[]; keywords: string[] } {
  const kw = keywords(`${input.title} ${input.brief}`);
  const narrationLines = input.narrationScript ? splitSentences(input.narrationScript) : [];
  if (Array.isArray(input.scenes) && input.scenes.length > 0) {
    const drafts: SceneDraft[] = input.scenes.map((raw, i) => {
      const v = (raw.visual || {}) as Record<string, unknown>;
      const kind = (raw.kind as SceneKind) || inferKind({ ...v, title: typeof raw.title === "string" ? raw.title : undefined, body: typeof raw.body === "string" ? raw.body : undefined });
      return {
        kind, title: String(raw.title ?? (kind === "outro_cta" ? input.title : "")), subtitle: typeof raw.subtitle === "string" ? raw.subtitle : undefined, body: typeof raw.body === "string" ? raw.body : undefined,
        visual: v as SceneDraft["visual"], narration: typeof raw.narration === "string" ? raw.narration : undefined, durationFrames: raw.durationSeconds ? Math.round(Number(raw.durationSeconds) * PLATFORM_FPS) : undefined,
        align: raw.align as SceneDraft["align"], transitionIn: raw.transitionIn as TransitionType | undefined, energy: raw.energy as number | undefined,
      };
    });
    return { drafts, keywords: kw };
  }
  const script = input.script ? splitSentences(input.script) : [];
  if (script.length > 0) {
    const drafts: SceneDraft[] = [];
    drafts.push({ kind: "kinetic_title", title: input.title, subtitle: input.topic?.toUpperCase() || "PRESENTS", narration: narrationLines[0] });
    script.forEach((s, i) => {
      const last = i === script.length - 1;
      const kind: SceneKind = last && input.brandText ? "outro_cta" : i % 4 === 3 ? "bullet_list" : "headline_statement";
      drafts.push({
        kind, title: kind === "outro_cta" ? input.title : s.length > 70 ? titleCase(kw.slice(0, 3).join(" ")) : s,
        subtitle: `CHAPTER ${String(Math.min(i + 1, 99)).padStart(2, "0")}`,
        body: kind === "bullet_list" ? s : kind === "outro_cta" ? s : undefined,
        visual: kind === "bullet_list" ? { items: script.slice(Math.max(0, i - 2), i + 1).map((x) => (x.length > 60 ? x.slice(0, 57) + "…" : x)) } : undefined,
        narration: narrationLines[i + 1] || (kind === "headline_statement" ? s : undefined),
        energy: last ? 0.7 : 0.6 + ((seed + i * 17) % 30) / 100,
      });
    });
    if (!drafts.some((d) => d.kind === "outro_cta")) drafts[drafts.length - 1].narration = drafts[drafts.length - 1].narration || script[script.length - 1];
    return { drafts, keywords: kw };
  }
  // Brief-only: synthesize a varied structure from the brief itself (never one fixed template).
  const sentences = splitSentences(input.brief);
  const s0 = sentences[0] || input.brief.slice(0, 140);
  const rest = sentences.slice(1);
  const items = kw.slice(0, 4).map((k) => titleCase(k));
  const variant = seed % 6;
  const drafts: SceneDraft[] = [{ kind: "kinetic_title", title: input.title, subtitle: input.topic?.toUpperCase() || "A PURE-GENERATIVE FILM", visual: { keywords: kw.slice(0, 3) }, narration: narrationLines[0] || s0 }];
  const pools: SceneDraft[][] = [
    [{ kind: "bullet_list", title: s0.length > 48 ? titleCase(kw.slice(0, 3).join(" ")) : s0, subtitle: "KEY POINTS", visual: { items: rest.slice(0, 4).map((x) => (x.length > 60 ? x.slice(0, 57) + "…" : x)).concat(rest.length ? [] : items) }, narration: narrationLines[1] || rest[0] }, { kind: "particle_cosmos", title: titleCase(kw.slice(0, 3).join(" ")), subtitle: "IN CONTEXT", body: rest[1] || s0, narration: narrationLines[2] }],
    [{ kind: "process_diagram", title: "How it comes together", subtitle: "THE PROCESS", visual: { steps: kw.slice(0, 4).map((k) => titleCase(k)) }, narration: narrationLines[1] || rest[0] }, { kind: "editorial_quote", title: "Perspective", body: `“${rest[1] || s0}”`, visual: { attribution: input.topic }, narration: narrationLines[2] || rest[1] }],
    [{ kind: "timeline_flow", title: "Milestones", subtitle: "THE JOURNEY", visual: { milestones: kw.slice(0, 5).map((k) => titleCase(k)) }, narration: narrationLines[1] || rest[0] }, { kind: "big_stat", title: kw[0] ? titleCase(kw[0]) : "Impact", visual: { statValue: 60, statUnit: "FPS", statLabel: "DETERMINISTIC RENDERING" }, body: rest[1] || s0, narration: narrationLines[2] || rest[1] }],
    [{ kind: "split_comparison", title: "Why it matters", subtitle: "COMPARISON", visual: { left: { title: "Before", items: [rest[0] || "Manual editing", "Hours of setup", "No verification"] }, right: { title: "After", items: [rest[1] || "One MCP request", "Minutes, not hours", "FFprobe-verified"] } }, narration: narrationLines[1] || rest[0] }, { kind: "geometric_morph", title: titleCase(kw.slice(0, 3).join(" ")), subtitle: "SYSTEMATIC", body: rest[1] || s0, narration: narrationLines[2] }],
    [{ kind: "parallax_scene", title: titleCase(kw.slice(0, 3).join(" ")), subtitle: "DEPTH", body: rest[0] || s0, narration: narrationLines[1] || rest[0] }, { kind: "animated_chart", title: "By the numbers", visual: { chart: { kind: "bar", categories: kw.slice(0, 4).map((k) => k.toUpperCase()), series: [{ name: "Signal", values: [42, 58, 71, 88] }] } }, narration: narrationLines[2] || rest[1] }, { kind: "headline_statement", title: rest[1] || s0, narration: narrationLines[3] }],
    [{ kind: "typewriter", title: "> " + s0.slice(0, 60), subtitle: "LOG", body: rest[0] || undefined, narration: narrationLines[1] || rest[0] }, { kind: "chapter_card", title: titleCase(kw.slice(0, 2).join(" ")), visual: { statLabel: "PART" }, narration: narrationLines[2] || rest[1] }],
  ];
  drafts.push(...pools[variant % pools.length]);
  // Longer films get a denser slate: one extra scene pool (~2 scenes) per extra 8 s, up to 4 pools.
  const extraPools = Math.max(0, Math.min(4, Math.floor((input.durationSeconds ?? 15) / 8) - 1));
  for (let k = 1; k <= extraPools; k++) drafts.push(...pools[(variant + k) % pools.length]);
  const tail: SceneDraft = input.brandText ? { kind: "outro_cta", title: input.title, subtitle: "THANK YOU", body: rest[rest.length - 1] || s0, visual: { ctaText: input.brandText } } : { kind: "headline_statement", title: rest[rest.length - 1] || s0, subtitle: "IN SHORT" };
  tail.narration = narrationLines[narrationLines.length - 1];
  drafts.push(tail);
  return { drafts, keywords: kw };
}

export function createProductionManifest(input: GenerateStoryboardInput & Partial<CreateVideoProjectInput>, projectId: string): ProductionManifest {
  const title = input.title || input.brief.slice(0, 80);
  const topic = input.topic?.trim() || title;
  const style = input.style?.trim() || "cinematic generative motion graphics";
  const seed = hashString(`${projectId}:${title}:${input.brief}:${style}`);
  const fps = (input.fps ?? PLATFORM_FPS) as number;
  const durationSeconds = Math.max(1, Math.min(1800, input.durationSeconds));
  const totalFrames = secondsToFrames(durationSeconds, fps);
  const genre = inferGenre({ brief: input.brief, topic, style, genre: input.genre });
  const systemText = `${style} ${input.brief}`;
  const visualSystem = (input.visualSystem || inferVisualSystem(genre, systemText, seed)) as VisualSystem;
  const palette = paletteFor(visualSystem, `${systemText} ${topic}`, seed, input.palette);
  const mood = selectBgmMood(genre, systemText, input.bgmMood as BgmMood | undefined);
  const musical = MOOD_BPM[mood];
  const requestedRatios = Array.isArray(input.aspectRatios) && input.aspectRatios.length ? input.aspectRatios : (["16:9"] as unknown as typeof input.aspectRatios);
  const profiles = dedupeProfiles(requestedRatios.map((r) => resolveRenderProfile(r as string | { width: number; height: number; bitrateKbps?: number }, fps)));
  const { drafts, keywords: kw } = buildDrafts({ title, brief: input.brief, topic, script: input.script, narrationScript: input.narrationScript, scenes: input.scenes as Array<Record<string, unknown>> | undefined, brandText: input.brandText, genre, durationSeconds }, seed);
  const voiceover = Boolean(input.voiceoverEnabled);

  // chaptering for long-form: insert a chapter card roughly every 7 content scenes
  const draftsList: SceneDraft[] = [];
  if (durationSeconds >= 75 && drafts.length >= 6 && !Array.isArray(input.scenes)) {
    drafts.forEach((d, i) => {
      if (i > 0 && i % 6 === 0 && d.kind !== "outro_cta") draftsList.push({ kind: "chapter_card", title: d.title || "Chapter", visual: { statLabel: "PART" }, energy: 0.8 });
      draftsList.push(d);
    });
  } else draftsList.push(...drafts);

  // Short clips: every scene needs at least MIN_SCENE_FRAMES (≈0.35 s) to animate in, so trim the slate
  // (explicit agent-authored scenes are left alone and validated instead of silently dropped).
  const minSceneFrames = Math.max(6, Math.round(0.35 * fps));
  if (!Array.isArray(input.scenes)) {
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
  const weights = draftsList.map((d) => d.durationFrames ?? KIND_WEIGHT[d.kind] ?? 1);
  const fixed = draftsList.reduce((a, d) => a + (d.durationFrames || 0), 0);
  const remaining = Math.max(totalFrames - fixed, Math.ceil(draftsList.length * 0.5 * fps));
  const flexibleWeight = draftsList.reduce((a, d, i) => a + (d.durationFrames ? 0 : weights[i]), 0) || 1;
  const durations = draftsList.map((d, i) => d.durationFrames ?? Math.max(Math.round(0.5 * fps), Math.round(remaining * weights[i] / flexibleWeight)));
  let sum = durations.reduce((a, b) => a + b, 0);
  // scale proportionally to land exactly on totalFrames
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
  const transitions = SYSTEM_TRANSITIONS[visualSystem];
  let cursor = 0;
  const scenes: SceneSpec[] = draftsList.map((d, i) => {
    const durationFrames = durations[i];
    const endFrame = cursor + durationFrames;
    const sc: SceneSpec = {
      id: `scene_${String(i + 1).padStart(2, "0")}`, index: i, kind: d.kind, title: d.title || "", subtitle: d.subtitle, body: d.body,
      startFrame: cursor, durationFrames, endFrame,
      transitionIn: i === 0 ? "fade" : d.transitionIn || transitions[(seed + i) % transitions.length],
      transitionDurationFrames: Math.min(24, Math.floor(durationFrames / 4)),
      energy: d.energy ?? KIND_ENERGY[d.kind] ?? 0.7, seed: (seed + i * 9973) >>> 0,
      visual: d.visual, narration: d.narration, layout: d.align ? { align: d.align } : undefined, brandText: input.brandText && d.kind === "outro_cta" ? input.brandText : undefined,
    };
    cursor = endFrame;
    return sc;
  });

  // ---------------- narration (segment per scene; sentence text falls back to scene copy)
  const segments: NarrationSegment[] = [];
  if (voiceover) {
    scenes.forEach((s) => {
      const text = (s.narration || s.body || s.title || "").trim();
      if (!text) return;
      const pad = Math.min(12, Math.floor(s.durationFrames * 0.06));
      const end = Math.max(s.startFrame + pad + 10, s.endFrame - pad);
      if (end <= s.startFrame) return;
      segments.push({ id: `nar_${s.id}`, sceneId: s.id, text: text.slice(0, 320), startFrame: s.startFrame + pad, endFrame: end, voice: input.voice || "af_heart", speed: 1, pauseAfterSeconds: 0.25 });
    });
  }

  // ---------------- SFX aligned to the runtime's actual animation events
  const sfx: SfxCue[] = [];
  if (input.sfxEnabled !== false) {
    const push = (kind: SfxKind, frame: number, reason: string, sceneId?: string, volumeDb = -8, durationSeconds = 0.45, pan = 0) => {
      const f = Math.max(0, Math.min(totalFrames - 1, Math.round(frame)));
      sfx.push({ id: `sfx_${String(sfx.length + 1).padStart(2, "0")}`, kind, frame: f, timestampSeconds: f / fps, durationSeconds, volumeDb, reason, sceneId, pan });
    };
    const revealFrame = (s: SceneSpec, t: number) => s.startFrame + Math.round(Math.min(1, t) * COMMON_T * (s.durationFrames - 1));
    scenes.forEach((s, i) => {
      const v = s.visual || {};
      if (i === 0) push("impact", 0, "Opening title impact", s.id, -6, 0.8);
      else if (s.transitionIn !== "cut") {
        if (s.transitionIn === "morph_glow" || s.transitionIn === "fade") push("transition_sweep", s.startFrame - 4, `${s.transitionIn} transition into "${s.title.slice(0, 30)}"`, s.id, -10, 0.6, 0);
        else push("whoosh", s.startFrame - 6, `${s.transitionIn} transition into "${s.title.slice(0, 30)}"`, s.id, -8, 0.45, s.transitionIn === "wipe_left" || s.transitionIn === "slide_push" ? 0.5 : -0.5);
      }
      if (s.kind === "data_infographic" || s.kind === "big_stat") push("reveal_chime", revealFrame(s, 0.12), "Metric cards reveal", s.id, -9, 0.9, 0.2);
      if (s.kind === "animated_chart") { push("riser", s.startFrame + 2, "Chart build-up riser", s.id, -12, Math.min(0.9, s.durationFrames / fps * 0.5)); push("sparkle", revealFrame(s, 0.4), "Chart reveals", s.id, -10, 0.9, -0.3); }
      if (s.kind === "bullet_list") (v.items || []).slice(0, 6).forEach((_, k) => push("ui_click", revealFrame(s, k * 0.22), `List item ${k + 1} appears`, s.id, -12, 0.12, k % 2 ? 0.3 : -0.3));
      if (s.kind === "process_diagram" || s.kind === "timeline_flow") (s.visual?.steps || s.visual?.milestones || []).slice(0, 5).forEach((_, k) => push("pop", revealFrame(s, k * 0.2), `Step ${k + 1} highlights`, s.id, -13, 0.18, (k - 2) * 0.25));
      if (s.kind === "chapter_card") push("boom_soft", s.startFrame, "Chapter marker", s.id, -9, 1.0);
      if (s.kind === "typewriter") for (let k = 0; k < 6; k++) push("typewriter_key", s.startFrame + Math.round((s.durationFrames * 0.72) * (k + 0.5) / 6), "Typing", s.id, -16, 0.09);
      if (s.kind === "outro_cta") push("success_chime", revealFrame(s, 0.3), "Call-to-action lands", s.id, -8, 1.1);
      if (s.kind === "split_comparison") push("swipe", revealFrame(s, 0.2), "Panels slide in", s.id, -11, 0.35, 0.4);
    });
    if (totalFrames >= 3 * fps) push("sub_drop", totalFrames - Math.min(60, Math.round(1.1 * fps)), "Outro resolution", scenes[scenes.length - 1].id, -10, 0.9);
    if (sfx.length < 3) push("riser", Math.floor(totalFrames * 0.42), "Mid-film tension riser", scenes[0].id, -12, 0.9);
    if (sfx.length < 3) push("sparkle", Math.floor(totalFrames * 0.78), "Final highlight sparkle", scenes[scenes.length - 1].id, -10, 0.9);
    sfx.sort((a, b) => a.frame - b.frame);
  }

  const editorial = visualSystem === "paper" || genre === "documentary" || genre === "narrative";
  const promo = ["promo", "product", "social_clip", "event"].includes(genre);
  const typography = { display: editorial ? "playfair" : promo ? "bebas" : "inter", body: "inter", mono: visualSystem === "blueprint" || visualSystem === "neon" ? "jetbrains-mono" : "jetbrains-mono", displayWeight: editorial ? 700 : 800, bodyWeight: 400, scale: 1, letterSpacingEm: editorial ? -0.01 : -0.02 };
  const long = durationSeconds > 90;
  const narrationText = segments.map((s) => s.text).join(" ").length;
  return {
    schemaVersion: SCHEMA_VERSION, projectId, title, brief: input.brief, topic, genre,
    style: {
      visualSystem,
      motionIntensity: Math.round((0.6 + 0.3 * (["promo", "social_clip", "product", "cinematic_art"].includes(genre) ? 1 : 0) + (seed % 10) / 100) * 100) / 100,
      grain: visualSystem !== "minimal" && visualSystem !== "paper",
      vignette: visualSystem !== "paper" && visualSystem !== "minimal",
      letterbox: visualSystem === "cinema",
    },
    durationSeconds, totalFrames, totalAudioSamples: totalFrames * samplesPerFrame(fps), fps, profiles,
    palette, typography,
    ui: { showHud: Boolean(input.showHud), showProgress: false, timecode: false, brandText: input.brandText, watermark: input.watermark },
    scenes,
    audio: {
      sampleRate: 48000, channels: 2,
      bgm: { enabled: input.bgmEnabled ?? true, mood, bpm: musical.bpm, key: musical.key, volumeDb: voiceover ? -14 : -9, fadeInSeconds: Math.min(1, durationSeconds * 0.1), fadeOutSeconds: Math.min(1.5, durationSeconds * 0.15), duckUnderVoiceDb: -9, source: input.bgmSource || "auto", externalUrl: input.bgmUrl, introSeconds: long ? 4 : 0, outroSeconds: long ? 5 : 0 },
      sfx,
      narration: { enabled: voiceover, provider: voiceover ? "auto" : "none", voice: input.voice || "af_heart", language: input.language || "en", segments, generateSubtitles: voiceover, burnIn: Boolean(input.burnInCaptions) },
      master: { targetLufs: input.targetLufs ?? -14, truePeakDb: -1.5, normalize: true, sfxPriorityDb: 0 },
    },
    output: {
      format: "mp4", generateThumbnail: input.generateThumbnail ?? true, generatePreview: input.generatePreview ?? true, previewDurationSeconds: Math.min(5, durationSeconds),
      preserveStems: input.preserveStems ?? false, publishToGithubRelease: input.publishToGithubRelease ?? true, publishToGallery: input.publishToGallery ?? false, generateQaFrames: true,
      subtitlesFormat: ["srt", "vtt"],
    },
    render: { chunkDurationSeconds: input.chunkDurationSeconds ?? 5, maxParallelBrowsers: input.maxParallelBrowsers ?? 1, jpegQuality: 92, deviceScaleFactor: 1, maxMemoryMiB: 2048 },
    createdAt: new Date().toISOString(),
  };
}

export { PLATFORM_FPS, BGM_MOODS };
