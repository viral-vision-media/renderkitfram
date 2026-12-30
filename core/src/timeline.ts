import { SAMPLES_PER_FRAME } from "./types.ts";

/**
 * Integer frame/sample clock. Audio (48 kHz) is measured in samples, video in frames; the two share a
 * grid because 48000 % fps === 0 for every allowed rate (800 samples per frame at 60 FPS), so there is
 * zero floating-point accumulation on arbitrarily long timelines.
 */

export function samplesPerFrame(fps: number): number {
  if (48000 % fps !== 0) throw new Error(`fps ${fps} does not divide the 48 kHz sample rate evenly`);
  return 48000 / fps;
}

export function secondsToFrames(seconds: number, fps = 60): number {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`Invalid duration seconds: ${seconds}`);
  }
  return Math.round(seconds * fps);
}

export function framesToSeconds(frames: number, fps = 60): number {
  if (!Number.isInteger(frames) || frames < 0) {
    throw new Error(`Invalid frame index: ${frames}`);
  }
  return frames / fps;
}

export function framesToAudioSamples(frames: number, fps = 60): number {
  if (!Number.isInteger(frames) || frames < 0) {
    throw new Error(`Invalid frame count: ${frames}`);
  }
  return frames * samplesPerFrame(fps);
}

export function audioSamplesToFrames(samples: number, fps = 60): number {
  return Math.round(samples / samplesPerFrame(fps));
}

export interface TimelineChunk {
  index: number; startFrame: number; endFrame: number; /* exclusive */ frameCount: number;
  startSeconds: number; endSeconds: number; startSample: number; endSample: number;
}

/** Minimum chunk length is one second so every chunk boundary is a keyframe-aligned, resumable unit. */
export function buildTimelineChunks(totalFrames: number, chunkDurationSeconds = 5, fps = 60): TimelineChunk[] {
  if (!Number.isInteger(totalFrames) || totalFrames <= 0) {
    throw new Error(`totalFrames must be a positive integer, got ${totalFrames}`);
  }
  const spf = samplesPerFrame(fps);
  const chunkFrames = Math.max(fps, Math.round(chunkDurationSeconds * fps));
  const chunks: TimelineChunk[] = [];
  let cursor = 0;
  let index = 0;
  while (cursor < totalFrames) {
    const endFrame = Math.min(totalFrames, cursor + chunkFrames);
    chunks.push({ index, startFrame: cursor, endFrame, frameCount: endFrame - cursor, startSeconds: cursor / fps, endSeconds: endFrame / fps, startSample: cursor * spf, endSample: endFrame * spf });
    cursor = endFrame;
    index += 1;
  }
  return chunks;
}

export function verifyTimelineIntegrity(totalFrames: number, scenes: Array<{ startFrame: number; endFrame: number; durationFrames: number }>, fps = 60): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (scenes.length === 0) {
    return { valid: false, errors: ["Timeline must contain at least one scene."] };
  }
  let expectedStart = 0;
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    if (s.startFrame !== expectedStart) errors.push(`Scene ${i} starts at frame ${s.startFrame}, expected ${expectedStart}.`);
    if (s.endFrame - s.startFrame !== s.durationFrames) errors.push(`Scene ${i} durationFrames (${s.durationFrames}) does not match endFrame-startFrame (${s.endFrame - s.startFrame}).`);
    if (s.durationFrames <= 0) errors.push(`Scene ${i} must have positive durationFrames.`);
    expectedStart = s.endFrame;
  }
  if (expectedStart !== totalFrames) errors.push(`Scenes end at frame ${expectedStart}, but manifest totalFrames is ${totalFrames}.`);
  if (48000 % fps !== 0) errors.push("fps must divide the 48 kHz sample rate evenly.");
  return { valid: errors.length === 0, errors };
}

export function formatTimecode(frame: number, fps = 60): string {
  const totalSeconds = Math.floor(frame / fps);
  const f = frame % fps;
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}

export const SAMPLES_PER_FRAME_AT_60 = SAMPLES_PER_FRAME;
