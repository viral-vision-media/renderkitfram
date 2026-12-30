/**
 * Web-Crypto-compatible deterministic SHA-256 hashing for content-based caching.
 * Works identically in Cloudflare Workers, Node.js 20+, and modern browsers.
 */
function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function computeContentHash(payload: unknown): Promise<string> {
  return sha256Hex(canonicalStringify(payload));
}

export async function computeSceneCacheKey(
  sceneSpec: unknown,
  profile: { width: number; height: number; fps: number },
  engineVersion: string
): Promise<string> {
  return computeContentHash({ sceneSpec, profile, engineVersion });
}
