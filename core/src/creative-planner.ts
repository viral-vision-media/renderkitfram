import { resolveRenderProfile } from "./profiles.ts";
import type { CreateVideoProjectInput } from "./schemas.ts";
import { secondsToFrames } from "./timeline.ts";
import {
  LOCKED_FPS,
  LOCKED_SAMPLE_RATE,
  SAMPLES_PER_FRAME,
  SCHEMA_VERSION,
  type BgmMood,
  type ColorPalette,
  type NarrationSegment,
  type ProductionManifest,
  type SceneSpec,
  type SceneVisualArchetype,
  type SfxCue,
  type SfxKind,
  type TransitionType
} from "./types.ts";

const PALETTES: Record<string, ColorPalette> = {
  obsidian_neon: {
    name: "Obsidian Neon",
    background: "#07090F",
    surface: "#111625",
    primary: "#38BDF8",
    secondary: "#818CF8",
    accent: "#2DD4BF",
    text: "#F8FAFC",
    muted: "#94A3B8"
  },
  solar_editorial: {
    name: "Solar Editorial",
    background: "#0C0A09",
    surface: "#1C1917",
    primary: "#F59E0B",
    secondary: "#FB7185",
    accent: "#FBBF24",
    text: "#FAFAF9",
    muted: "#A8A29E"
  },
  aurora_science: {
    name: "Aurora Science",
    background: "#041016",
    surface: "#0B1F2A",
    primary: "#10B981",
    secondary: "#06B6D4",
    accent: "#A3E635",
    text: "#ECFEFF",
    muted: "#84A9B8"
  },
  velvet_cinema: {
    name: "Velvet Cinema",
    background: "#0D0714",
    surface: "#1A1026",
    primary: "#C084FC",
    secondary: "#F472B6",
    accent: "#60A5FA",
    text: "#FAF5FF",
    muted: "#A78BFA"
  },
  crimson_kinetic: {
    name: "Crimson Kinetic",
    background: "#0A0708",
    surface: "#1A1114",
    primary: "#F43F5E",
    secondary: "#FB923C",
    accent: "#FDE047",
    text: "#FFF1F2",
    muted: "#B49BA1"
  },
  slate_corporate: {
    name: "Slate Corporate",
    background: "#0F172A",
    surface: "#1E293B",
    primary: "#3B82F6",
    secondary: "#6366F1",
    accent: "#38BDF8",
    text: "#F8FAFC",
    muted: "#94A3B8"
  }
};

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

function selectPalette(style: string, topic: string, seed: number): ColorPalette {
  const combined = `${style} ${topic}`.toLowerCase();
  if (/space|cosmos|quantum|science|bio|nature|climate|energy|ocean/.test(combined)) return PALETTES.aurora_science;
  if (/finance|saas|enterprise|corporate|business|report|quarterly/.test(combined)) return PALETTES.slate_corporate;
  if (/cinema|film|documentary|story|music|art|luxury|dream/.test(combined)) return PALETTES.velvet_cinema;
  if (/bold|launch|promo|ad|sport|fitness|gaming|alert|kinetic/.test(combined)) return PALETTES.crimson_kinetic;
  if (/warm|gold|sunset|founder|inspire|education|history/.test(combined)) return PALETTES.solar_editorial;
  const keys = Object.keys(PALETTES);
  return PALETTES[keys[seed % keys.length]];
}

function selectBgmMood(style: string, brief: string): BgmMood {
  const combined = `${style} ${brief}`.toLowerCase();
  if (/dark|tension|thriller|mystery|dramatic/.test(combined)) return "dark_tension";
  if (/electronic|tech|cyber|future|ai|launch|gaming|fast/.test(combined)) return "electronic_pulse";
  if (/corporate|business|product|saas|clean/.test(combined)) return "corporate_clean";
  if (/warm|inspire|story|human|documentary|education/.test(combined)) return "warm_inspirational";
  if (/playful|fun|social|short|viral/.test(combined)) return "playful_tech";
  return "cinematic_ambient";
}

function moodBpm(mood: BgmMood): { bpm: number; key: string } {
  switch (mood) {
    case "electronic_pulse": return { bpm: 124, key: "Dmin" };
    case "corporate_clean": return { bpm: 112, key: "Cmaj" };
    case "warm_inspirational": return { bpm: 100, key: "Gmaj" };
    case "dark_tension": return { bpm: 88, key: "Amin" };
    case "playful_tech": return { bpm: 120, key: "Fmaj" };
    case "cinematic_ambient": return { bpm: 92, key: "Emin" };
  }
}

function extractSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
}

function buildSceneArchetypes(count: number, seed: number): SceneVisualArchetype[] {
  const middlePool: SceneVisualArchetype[] = [
    "particle_cosmos",
    "data_infographic",
    "geometric_morph",
    "process_diagram",
    "split_comparison",
    "wave_visualizer",
    "editorial_quote",
    "chapter_card"
  ];
  const result: SceneVisualArchetype[] = ["kinetic_title"];
  for (let i = 1; i < count - 1; i++) {
    result.push(middlePool[(seed + i * 3) % middlePool.length]);
  }
  if (count >= 2) result.push("outro_cta");
  return result;
}

const TRANSITIONS: TransitionType[] = ["fade", "wipe_left", "zoom_through", "morph_glow", "wipe_up"];

export function createProductionManifest(
  input: CreateVideoProjectInput,
  projectId: string
): ProductionManifest {
  const topic = input.topic?.trim() || input.title;
  const style = input.style?.trim() || "cinematic generative motion graphics";
  const seed = hashString(`${projectId}:${input.title}:${input.brief}:${style}`);
  const durationSeconds = Math.max(2, Math.min(1800, input.durationSeconds));
  const totalFrames = secondsToFrames(durationSeconds);
  const totalAudioSamples = totalFrames * SAMPLES_PER_FRAME;
  const palette = selectPalette(style, topic, seed);
  const mood = input.bgmMood ?? selectBgmMood(style, input.brief);
  const musical = moodBpm(mood);

  const profiles = input.aspectRatios.map((r) => resolveRenderProfile(r));

  // Determine scene count organically from duration (2s -> 1, 5s -> 2, 10s -> 3, 15s -> 4, 60s -> 8, etc.)
  const desiredSceneCount =
    durationSeconds <= 3 ? 1 :
    durationSeconds <= 6 ? 2 :
    durationSeconds <= 11 ? 3 :
    durationSeconds <= 18 ? 4 :
    Math.min(24, Math.max(4, Math.round(durationSeconds / 7.5)));

  const archetypes = buildSceneArchetypes(desiredSceneCount, seed);
  const sentences = extractSentences(input.script?.trim() || input.brief);

  // Split totalFrames cleanly with exact integer boundaries (zero drift)
  const baseFrames = Math.floor(totalFrames / desiredSceneCount);
  let remainder = totalFrames - baseFrames * desiredSceneCount;
  const scenes: SceneSpec[] = [];
  let cursor = 0;

  for (let i = 0; i < desiredSceneCount; i++) {
    const durationFrames = baseFrames + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    const endFrame = cursor + durationFrames;
    const archetype = archetypes[i];
    const sentence = sentences[i % Math.max(1, sentences.length)] || input.brief;

    const sceneTitle =
      i === 0 ? input.title :
      i === desiredSceneCount - 1 ? "Built with renderkitfram" :
      sentence.split(/\s+/).slice(0, 6).join(" ").replace(/[.,;:!?]+$/, "");

    const sceneSubtitle =
      i === 0 ? topic.toUpperCase() :
      i === desiredSceneCount - 1 ? "60 FPS Pure-Generative Cloud Studio" :
      `CHAPTER ${String(i + 1).padStart(2, "0")} · ${archetype.replace(/_/g, " ").toUpperCase()}`;

    const metrics = archetype === "data_infographic" || archetype === "split_comparison"
      ? [
          { label: "Frame Rate", value: 60, unit: "FPS", color: palette.primary },
          { label: "Audio Sync", value: 99, unit: "%", color: palette.accent },
          { label: "Clarity", value: 94, unit: "pts", color: palette.secondary },
          { label: "Scale", value: 88, unit: "idx", color: palette.primary }
        ]
      : undefined;

    const highlights = archetype === "process_diagram"
      ? ["Creative Brief", "Chromium 60 FPS", "Audio Mastering", "FFprobe QC"]
      : undefined;

    scenes.push({
      id: `scene_${String(i + 1).padStart(2, "0")}`,
      index: i,
      title: sceneTitle,
      subtitle: sceneSubtitle,
      body: sentence.slice(0, 180),
      archetype,
      startFrame: cursor,
      durationFrames,
      endFrame,
      transitionIn: i === 0 ? "fade" : TRANSITIONS[(seed + i) % TRANSITIONS.length],
      transitionDurationFrames: Math.min(24, Math.floor(durationFrames / 4)),
      energy: i === 0 ? 0.85 : i === desiredSceneCount - 1 ? 0.65 : 0.6 + ((seed + i * 17) % 35) / 100,
      seed: (seed + i * 9973) >>> 0,
      metrics,
      highlights
    });
    cursor = endFrame;
  }

  // Always synthesize at least 3 intentional, frame-synced SFX cues when SFX enabled
  const sfx: SfxCue[] = [];
  if (input.sfxEnabled) {
    const pushCue = (kind: SfxKind, frame: number, reason: string, sceneId?: string, volumeDb = -8) => {
      const clampedFrame = Math.max(0, Math.min(totalFrames - 6, Math.round(frame)));
      sfx.push({
        id: `sfx_${String(sfx.length + 1).padStart(2, "0")}`,
        kind,
        frame: clampedFrame,
        timestampSeconds: clampedFrame / LOCKED_FPS,
        durationSeconds: kind === "riser" ? 0.9 : kind === "impact" || kind === "sub_drop" ? 0.75 : 0.45,
        volumeDb,
        reason,
        sceneId
      });
    };

    // Cue 1: Opening impact / reveal
    pushCue("impact", 0, "Opening kinetic title impact", scenes[0].id, -6);

    // Cue 2+: Transition whooshes and reveals aligned to exact scene starts
    for (let i = 1; i < scenes.length; i++) {
      const s = scenes[i];
      pushCue(i % 2 === 1 ? "whoosh" : "reveal_chime", Math.max(0, s.startFrame - 6), `Transition into ${s.title}`, s.id, -8);
    }

    // Guarantee at least 3 intentional SFX cues even for short 1-2 scene videos
    if (sfx.length < 3) {
      pushCue("riser", Math.floor(totalFrames * 0.42), "Mid-scene tension riser", scenes[0].id, -10);
    }
    if (sfx.length < 3) {
      pushCue("sparkle", Math.floor(totalFrames * 0.78), "Final highlight reveal chime", scenes[scenes.length - 1].id, -8);
    }
    if (totalFrames >= 180) {
      pushCue("sub_drop", totalFrames - Math.min(48, Math.floor(totalFrames * 0.12)), "Outro signature resolution", scenes[scenes.length - 1].id, -9);
    }
    sfx.sort((a, b) => a.frame - b.frame);
  }

  // Optional narration segments aligned per scene
  const narrationSegments: NarrationSegment[] = [];
  if (input.voiceoverEnabled) {
    for (const s of scenes) {
      const padStart = Math.min(18, Math.floor(s.durationFrames * 0.08));
      const padEnd = Math.min(18, Math.floor(s.durationFrames * 0.08));
      narrationSegments.push({
        id: `nar_${s.id}`,
        sceneId: s.id,
        text: s.body || s.title,
        startFrame: s.startFrame + padStart,
        endFrame: Math.max(s.startFrame + padStart + 15, s.endFrame - padEnd),
        voice: input.voice,
        speed: 1.0,
        pauseAfterSeconds: 0.25
      });
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    projectId,
    title: input.title,
    brief: input.brief,
    topic,
    style,
    durationSeconds,
    totalFrames,
    totalAudioSamples,
    fps: LOCKED_FPS,
    chunkDurationSeconds: input.chunkDurationSeconds,
    palette,
    typography: {
      displayFont: "Inter, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
      bodyFont: "Inter, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
      monoFont: "JetBrains Mono, ui-monospace, SFMono-Regular, monospace",
      scale: 1.0
    },
    profiles,
    scenes,
    audio: {
      sampleRate: LOCKED_SAMPLE_RATE,
      channels: 2,
      targetLufs: -14,
      bgm: {
        enabled: input.bgmEnabled,
        mood,
        bpm: musical.bpm,
        key: musical.key,
        volumeDb: input.voiceoverEnabled ? -14 : -9,
        fadeInSeconds: Math.min(1.0, durationSeconds * 0.12),
        fadeOutSeconds: Math.min(1.5, durationSeconds * 0.18),
        duckUnderVoiceDb: -9,
        source: "procedural"
      },
      sfx,
      narration: {
        enabled: input.voiceoverEnabled,
        provider: input.voiceoverEnabled ? "kokoro" : "none",
        voice: input.voice,
        language: input.language,
        segments: narrationSegments,
        generateSubtitles: input.voiceoverEnabled
      }
    },
    output: {
      format: "mp4",
      generateThumbnail: input.generateThumbnail,
      generatePreview: input.generatePreview,
      previewDurationSeconds: Math.min(5, durationSeconds),
      preserveStems: input.preserveStems,
      publishToGithubRelease: input.publishToGithubRelease,
      publishToGallery: input.publishToGallery
    },
    createdAt: new Date().toISOString()
  };
}
