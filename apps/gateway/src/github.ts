import { RenderKitError } from "@renderkitfram/core";

export interface ReleaseAsset { id: number; name: string; size: number; downloadUrl: string; contentType: string; state: string; digest: string | null }
export interface ReleaseInfo { id: number; tag: string; name: string; draft: boolean; prerelease: boolean; htmlUrl: string; uploadUrl: string; assets: ReleaseAsset[]; body: string; createdAt: string }

const API = "https://api.github.com";

/**
 * GitHub Releases as the video storage backend (controlled through MCP) + Contents API for the
 * gallery manifest. Only the token in the Worker secret reaches GitHub; nothing is logged.
 */
export class GitHubClient {
  private readonly owner: string;
  private readonly repo: string;
  constructor(private readonly token: string, owner: string, repo: string) {
    this.owner = owner; this.repo = repo;
  }
  get configured(): boolean { return Boolean(this.token); }
  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "renderkitfram/2.0", ...extra };
  }
  private async req<T>(method: string, path: string, body?: unknown, allow404 = false): Promise<T | null> {
    if (!this.configured) throw new RenderKitError("STORAGE_ERROR", "GitHub token is not configured on the gateway (GITHUB_TOKEN secret).", { httpStatus: 503, details: { setup: "wrangler secret put GITHUB_TOKEN" } });
    const res = await fetch(`${API}${path}`, { method, headers: this.headers(body !== undefined ? { "Content-Type": "application/json" } : {}), body: body !== undefined ? JSON.stringify(body) : undefined });
    if (res.status === 404 && allow404) return null;
    if (res.status === 401 || res.status === 403) {
      const j = (await res.json().catch(() => ({}))) as { message?: string };
      throw new RenderKitError("STORAGE_ERROR", `GitHub rejected the request (${res.status}): ${j.message || "bad credentials"}`, { httpStatus: 502 });
    }
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { message?: string };
      throw new RenderKitError("PUBLISHING_ERROR", `GitHub ${method} ${path} failed (${res.status}): ${j.message || res.statusText}`, { httpStatus: 502, retryable: res.status >= 500 });
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }
  private rawUpload(url: string, stream: ReadableStream<Uint8Array>, length: number, contentType: string, method = "POST"): Promise<Response> {
    // FixedLengthStream pins Content-Length: GitHub's asset upload (and S3-style endpoints) reject chunked bodies.
    const { readable, writable } = new FixedLengthStream(length);
    stream.pipeTo(writable, { preventClose: true }).catch(() => undefined);
    return fetch(url, { method, headers: this.headers({ "Content-Type": contentType, "Content-Length": String(length) }), body: readable, duplex: "half" } as RequestInit);
  }

  // ---- releases ------------------------------------------------------------
  /** Published release by tag (drafts are not visible here — use findReleaseIncludingDrafts). */
  async getReleaseByTag(tag: string): Promise<ReleaseInfo | null> {
    const r = await this.req<Record<string, unknown>>("GET", `/repos/${this.owner}/${this.repo}/releases/tags/${encodeURIComponent(tag)}`, undefined, true);
    return r ? mapRelease(r) : null;
  }
  async listReleases(page = 1, perPage = 30): Promise<ReleaseInfo[]> {
    const r = await this.req<Record<string, unknown>[]>("GET", `/repos/${this.owner}/${this.repo}/releases?per_page=${perPage}&page=${page}`);
    return (r || []).map(mapRelease);
  }
  async getReleaseById(id: number): Promise<ReleaseInfo | null> {
    const r = await this.req<Record<string, unknown>>("GET", `/repos/${this.owner}/${this.repo}/releases/${id}`, undefined, true);
    return r ? mapRelease(r) : null;
  }
  /** Every release with this tag (duplicates can exist as drafts); used to clean up race-created copies. */
  async findAllByTag(tag: string): Promise<ReleaseInfo[]> {
    const out: ReleaseInfo[] = [];
    for (let page = 1; page <= 3; page++) {
      const list = await this.req<Record<string, unknown>[]>("GET", `/repos/${this.owner}/${this.repo}/releases?per_page=100&page=${page}`);
      if (!list || !list.length) break;
      out.push(...list.filter((r) => r.tag_name === tag).map(mapRelease));
      if (list.length < 100) break;
    }
    return out;
  }
  /** Find a release by tag INCLUDING drafts (the by-tag route only returns published releases). */
  async findReleaseIncludingDrafts(tag: string): Promise<ReleaseInfo | null> {
    for (let page = 1; page <= 3; page++) {
      const list = await this.req<Record<string, unknown>[]>("GET", `/repos/${this.owner}/${this.repo}/releases?per_page=100&page=${page}`);
      if (!list || !list.length) return null;
      const hit = list.find((r) => r.tag_name === tag);
      if (hit) return mapRelease(hit);
      if (list.length < 100) return null;
    }
    return null;
  }
  async ensureRelease(tag: string, name: string, body: string, draft = false): Promise<ReleaseInfo> {
    const existing = await this.findReleaseIncludingDrafts(tag);
    if (existing) return existing;
    const created = await this.req<Record<string, unknown>>("POST", `/repos/${this.owner}/${this.repo}/releases`, { tag_name: tag, target_commitish: "main", name, body, draft, prerelease: false });
    return mapRelease(created as Record<string, unknown>);
  }
  /** Stream an artifact straight from the worker's request body to GitHub (never buffered in memory). */
  async uploadAsset(release: ReleaseInfo, filename: string, stream: ReadableStream<Uint8Array>, length: number, contentType: string): Promise<ReleaseAsset> {
    const dup = release.assets.find((a) => a.name === filename);
    if (dup) await this.req("DELETE", `/repos/${this.owner}/${this.repo}/releases/assets/${dup.id}`).catch(() => null);
    // Use the release's own upload_url template (GitHub's current template is …/releases/{id}/asset).
    const base = (release.uploadUrl || `${API}/repos/${this.owner}/${this.repo}/releases/${release.id}/assets`).split("{")[0];
    const res = await this.rawUpload(`${base}?name=${encodeURIComponent(filename)}`, stream, length, contentType);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const id = res.headers.get("x-github-request-id") || res.headers.get("x-request-id") || "";
      throw new RenderKitError("PUBLISHING_ERROR", `GitHub asset upload failed (${res.status}${id ? ` ${id}` : ""}): ${text.slice(0, 300)}`, { httpStatus: 502, retryable: res.status >= 500, details: { status: res.status, requestId: id, contentType: res.headers.get("content-type") } });
    }
    return mapAsset((await res.json()) as Record<string, unknown>);
  }
  /** Publish a release created as draft (asset uploads happen while draft so URLs only appear once complete). */
  async finalizeRelease(id: number, body: string): Promise<ReleaseInfo> {
    const r = await this.req<Record<string, unknown>>("PATCH", `/repos/${this.owner}/${this.repo}/releases/${id}`, { draft: false, make_latest: "false", body });
    return mapRelease(r as Record<string, unknown>);
  }
  async deleteReleaseById(id: number): Promise<void> { await this.req("DELETE", `/repos/${this.owner}/${this.repo}/releases/${id}`); }
  async deleteRelease(tag: string): Promise<boolean> {
    const rel = await this.findReleaseIncludingDrafts(tag);
    if (!rel) return false;
    await this.req("DELETE", `/repos/${this.owner}/${this.repo}/releases/${rel.id}`);
    return true;
  }
  async deleteAsset(assetId: number): Promise<void> { await this.req("DELETE", `/repos/${this.owner}/${this.repo}/releases/assets/${assetId}`); }
  /** Stream an asset's bytes (draft assets answer the octet-stream Accept with a redirect to storage). */
  /** Response of a release-asset download (redirect followed), optionally limited to an inclusive byte range of the
   * asset. Returns the Response so callers can check whether the storage honoured the Range (206) before piping. */
  async streamAssetRange(assetId: number, range?: string): Promise<Response> {
    const headers = this.headers({ Accept: "application/octet-stream", ...(range ? { Range: `bytes=${range}` } : {}) });
    return fetch(`${API}/repos/${this.owner}/${this.repo}/releases/assets/${assetId}`, { headers, redirect: "follow" });
  }
  async streamAsset(assetId: number, name: string): Promise<ReadableStream<Uint8Array>> {
    const res = await fetch(`${API}/repos/${this.owner}/${this.repo}/releases/assets/${assetId}`, { headers: this.headers({ Accept: "application/octet-stream" }), redirect: "follow" });
    if (!res.ok || !res.body) throw new RenderKitError("STORAGE_ERROR", `Reading release asset ${name} failed (${res.status}).`, { httpStatus: 502, retryable: res.status >= 500 });
    return res.body;
  }

  // ---- contents (gallery manifest) -----------------------------------------
  async getFile(path: string, ref = "main"): Promise<{ sha: string; content: string } | null> {
    const r = await this.req<Record<string, unknown>>("GET", `/repos/${this.owner}/${this.repo}/contents/${path.replace(/^\/+/, "")}?ref=${ref}`, undefined, true);
    if (!r) return null;
    const content = String(r.content || "").replace(/\s/g, "");
    // atob yields raw bytes as Latin-1 code points; decode them as UTF-8 so non-ASCII text survives a round trip.
    const bytes = Uint8Array.from(atob(content), (ch) => ch.charCodeAt(0));
    return { sha: String(r.sha), content: new TextDecoder().decode(bytes) };
  }
  async putFile(path: string, content: string, message: string, ref = "main"): Promise<{ sha: string }> {
    const existing = await this.getFile(path, ref);
    const r = await this.req<Record<string, unknown>>("PUT", `/repos/${this.owner}/${this.repo}/contents/${path.replace(/^\/+/, "")}`, { message, content: btoa(unescape(encodeURIComponent(content))), sha: existing?.sha, branch: ref });
    return { sha: String((r?.commit as Record<string, unknown>)?.sha ?? "") };
  }
  /** `putFile` that survives one lost race (two jobs publishing to the same file concurrently): the second
   *  writer merges its entry into the fresh content and retries instead of failing the publish. */
  async putFileMerging<T extends string>(path: string, content: T, message: string, merge: (fresh: T, mine: T) => T, ref = "main"): Promise<{ sha: string }> {
    try {
      return await this.putFile(path, content, message, ref);
    } catch (err) {
      if (!(err instanceof RenderKitError) || err.httpStatus !== 409) throw err;
      const fresh = await this.getFile(path, ref);
      if (!fresh) throw err;
      return this.putFile(path, merge(fresh as unknown as T, content), `${message} (merged after a concurrent publish)`, ref);
    }
  }
  repoUrl(): string { return `https://github.com/${this.owner}/${this.repo}`; }
  releaseDownloadUrl(tag: string, filename: string): string { return `https://github.com/${this.owner}/${this.repo}/releases/download/${tag}/${filename}`; }
}

function mapRelease(r: Record<string, unknown>): ReleaseInfo {
  return {
    id: Number(r.id), tag: String(r.tag_name), name: String(r.name || r.tag_name), draft: Boolean(r.draft), prerelease: Boolean(r.prerelease),
    htmlUrl: String(r.html_url), uploadUrl: String(r.upload_url || ""), body: String(r.body || ""), createdAt: String(r.created_at || r.published_at || ""),
    assets: ((r.assets as Array<Record<string, unknown>>) || []).map(mapAsset)
  };
}
function mapAsset(a: Record<string, unknown>): ReleaseAsset {
  return { id: Number(a.id), name: String(a.name), size: Number(a.size || 0), downloadUrl: String(a.browser_download_url), contentType: String(a.content_type || "application/octet-stream"), state: String(a.state || "uploaded"), digest: (a.digest as string) ?? null };
}

export function releaseTagForJob(jobId: string): string { return `video-${jobId}`; }
