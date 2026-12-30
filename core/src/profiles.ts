import { PLATFORM_FPS, type AspectRatioFormat, type AspectRatioProfile } from "./types.ts";

function make(id: string, format: AspectRatioFormat, aspectRatio: string, width: number, height: number, layoutMode: AspectRatioProfile["layoutMode"], margins: AspectRatioProfile["safeMarginPct"], bitrateKbps: number, description: string): AspectRatioProfile {
  return { id, format, aspectRatio, width, height, layoutMode, safeMarginPct: margins, fps: PLATFORM_FPS, codec: "h264", pixelFormat: "yuv420p", audioCodec: "aac", sampleRate: 48000, bitrateKbps, description };
}

/** Standard production profiles. Every one is rendered as genuine CFR at the requested fps (default 60). */
export const STANDARD_RENDER_PROFILES: Record<string, AspectRatioProfile> = {
  "16:9": make("landscape_1080p60", "landscape", "16:9", 1920, 1080, "wide", { top: 6, right: 6, bottom: 8, left: 6 }, 10000, "First-class 16:9 widescreen 1920x1080"),
  "9:16": make("portrait_1080p60", "portrait", "9:16", 1080, 1920, "vertical", { top: 10, right: 7, bottom: 14, left: 7 }, 10000, "First-class 9:16 vertical 1080x1920 (Reels/Shorts/TikTok)"),
  "1:1": make("square_1080p60", "square", "1:1", 1080, 1080, "square", { top: 7, right: 7, bottom: 9, left: 7 }, 8000, "Square 1:1 1080x1080"),
  "4:5": make("social_portrait_1080x1350_60", "social_portrait", "4:5", 1080, 1350, "tall", { top: 8, right: 7, bottom: 10, left: 7 }, 8500, "Social portrait 4:5 1080x1350"),
  "16:9@4k": make("landscape_2160p60", "uhd", "16:9", 3840, 2160, "wide", { top: 5, right: 5, bottom: 7, left: 5 }, 28000, "UHD 16:9 3840x2160"),
};

const ALIASES: Record<string, string> = { landscape: "16:9", portrait: "9:16", vertical: "9:16", square: "1:1", social_portrait: "4:5", uhd: "16:9@4k", "4k": "16:9@4k" };

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function resolveRenderProfile(input: string | { width: number; height: number; bitrateKbps?: number }, fps: number = PLATFORM_FPS): AspectRatioProfile {
  if (typeof input === "string") {
    let key = input.toLowerCase().trim();
    key = ALIASES[key] || key;
    if (!STANDARD_RENDER_PROFILES[key]) {
      throw new Error(`Unsupported render profile: "${input}". Use 16:9, 9:16, 1:1, 4:5, 16:9@4k, or custom {width, height}.`);
    }
    const base = { ...STANDARD_RENDER_PROFILES[key] };
    base.fps = fps;
    if (fps !== PLATFORM_FPS) base.id = base.id.replace(/_\d+$/, `_${fps}`);
    return base;
  }
  // Even dimensions for yuv420p H.264
  const width = Math.max(256, Math.min(3840, Math.round(input.width / 2) * 2));
  const height = Math.max(256, Math.min(3840, Math.round(input.height / 2) * 2));
  const d = gcd(width, height);
  const ratio = width / height;
  const layoutMode: AspectRatioProfile["layoutMode"] = ratio >= 1.3 ? "wide" : ratio <= 0.72 ? "vertical" : ratio < 0.9 ? "tall" : "square";
  return {
    id: `custom_${width}x${height}_${fps}`, format: "custom", aspectRatio: `${width / d}:${height / d}`, width, height, layoutMode,
    safeMarginPct: layoutMode === "vertical" ? { top: 10, right: 7, bottom: 14, left: 7 } : { top: 6, right: 6, bottom: 8, left: 6 },
    fps, codec: "h264", pixelFormat: "yuv420p", audioCodec: "aac", sampleRate: 48000,
    bitrateKbps: input.bitrateKbps ?? Math.min(30000, Math.max(4000, Math.round((width * height * fps) / 12000))),
    description: `Custom ${width}x${height} (${width / d}:${height / d})`,
  };
}

export function dedupeProfiles(profiles: AspectRatioProfile[]): AspectRatioProfile[] {
  const seen = new Set<string>();
  return profiles.filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });
}
