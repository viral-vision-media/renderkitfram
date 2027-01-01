/**
 * The engine's creative catalogue — scene kinds, instruments, drum voices, SFX kinds (+ design stage), voice styles,
 * voices, BGM moods, drum/bass grooves, transitions and visual systems. Generated from the Python engine by
 * `node scripts/sync-engine-catalogue.mjs` (CI fails when it drifts), so the gateway never advertises something
 * the worker cannot render.
 */
import raw from "./engine-catalogue.json";

export interface CatalogueEntry { kind: string; description: string; params: string[]; libs?: string[] }
export interface SfxCatalogueEntry { kind: string; defaultSeconds: number; group: string; description?: string }
export interface InstrumentEntry { name: string; family: string; description: string; range: [number, number]; tags: string[]; reverbSend: number; delaySend: number; pan: number }
export interface DrumEntry { name: string; description: string; tags: string[] }

export interface EngineCatalogue {
  engineVersion: string;
  scenes: CatalogueEntry[];
  instruments: InstrumentEntry[];
  drums: DrumEntry[];
  sfx: { kinds: SfxCatalogueEntry[]; customRecipe?: string; design: Record<string, { default: unknown; doc: string; type: string; min: unknown; max: unknown }> };
  voiceStyles: Array<Record<string, string | number>>;
  voices: { kokoro: string[]; languages: string[]; byLanguage: Record<string, string[]> };
  moods: Record<string, Record<string, unknown>>;
  drumStyles: Record<string, unknown>;
  bassStyles: string[];
  transitions: Array<{ type: string; params: string }>;
  visualSystems: string[];
  playbook?: Record<string, unknown>;
}

export const ENGINE_CATALOGUE = raw as unknown as EngineCatalogue;
export const SCENE_DOCS: Record<string, CatalogueEntry> = Object.fromEntries(ENGINE_CATALOGUE.scenes.filter((s) => s.kind !== "@libs").map((s) => [s.kind, s]));
export const SCENE_KINDS: string[] = Object.keys(SCENE_DOCS);
export const CLASSIC_SCENE_KINDS: string[] = SCENE_KINDS.filter((k) => (SCENE_DOCS[k].libs || []).length === 0 && !["custom", "d3_viz", "chart_scene", "code_block", "formula"].includes(k));
export const VENDOR_LIBS: Record<string, string> = (ENGINE_CATALOGUE.scenes.find((s) => s.kind === "@libs")?.libs as Record<string, string> | undefined) || {};
export const SFX_KINDS: string[] = ENGINE_CATALOGUE.sfx.kinds.map((k) => k.kind);
export const SFX_DESIGN = ENGINE_CATALOGUE.sfx.design;
export const INSTRUMENTS = ENGINE_CATALOGUE.instruments;
export const INSTRUMENT_NAMES = INSTRUMENTS.map((i) => i.name);
export const DRUMS = ENGINE_CATALOGUE.drums;
export const DRUM_NAMES = DRUMS.map((d) => d.name);
export const BGM_MOODS = Object.keys(ENGINE_CATALOGUE.moods);
export const DRUM_STYLES = Object.keys(ENGINE_CATALOGUE.drumStyles || {});
export const BASS_STYLES = ENGINE_CATALOGUE.bassStyles || [];
export const VOICE_STYLES = (ENGINE_CATALOGUE.voiceStyles || []).map((v) => String(v.style));
export const KOKORO_VOICES = ENGINE_CATALOGUE.voices?.kokoro || [];
export const TRANSITION_TYPES = ENGINE_CATALOGUE.transitions.map((t) => t.type);
export const VISUAL_SYSTEMS = ENGINE_CATALOGUE.visualSystems;
export const PLAYBOOK = (ENGINE_CATALOGUE.playbook || {}) as Record<string, unknown>; // the creative direction guide (get_playbook)

export function describeScene(kind: string): CatalogueEntry | undefined {
  const k = kind.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return SCENE_DOCS[k] || SCENE_DOCS[`${k}_scene`] || undefined;
}

export function sceneKindOrError(kind: string): string {
  const direct = SCENE_DOCS[kind];
  if (direct) return kind;
  const alt = kind.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (SCENE_DOCS[alt]) return alt;
  const near = SCENE_KINDS.filter((k) => k.includes(alt) || alt.includes(k) || k.split("_")[0] === alt.split("_")[0]).slice(0, 6);
  throw new Error(`Unknown scene kind "${kind}". ${near.length ? `Did you mean: ${near.join(", ")}? ` : ""}Use list_scene_kinds to see all ${SCENE_KINDS.length} kinds.`);
}

export function describeSfx(kind: string): SfxCatalogueEntry | undefined {
  const k = kind.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const alias: Record<string, string> = { chime: "reveal_chime", click: "ui_click", hit: "impact", drop: "sub_drop", sweep: "whoosh" };
  return ENGINE_CATALOGUE.sfx.kinds.find((s) => s.kind === (alias[k] || k));
}
