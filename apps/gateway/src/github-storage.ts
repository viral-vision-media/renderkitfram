import type { Env } from "./types.ts";

export interface GitHubReleaseSummary {
  tagName: string;
  name: string;
  htmlUrl: string;
  publishedAt: string;
  assets: Array<{
    name: string;
    size: number;
    contentType: string;
    downloadUrl: string;
  }>;
}

export async function listGitHubReleases(env: Env, limit = 10): Promise<GitHubReleaseSummary[]> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "renderkitfram-gateway/1.0",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  }
  const res = await fetch(
    `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/releases?per_page=${Math.min(30, limit)}`,
    { headers }
  );
  if (!res.ok) return [];
  const data = (await res.json()) as Array<Record<string, unknown>>;
  return data.map((r) => ({
    tagName: String(r.tag_name || ""),
    name: String(r.name || ""),
    htmlUrl: String(r.html_url || ""),
    publishedAt: String(r.published_at || ""),
    assets: ((r.assets as Array<Record<string, unknown>>) || []).map((a) => ({
      name: String(a.name || ""),
      size: Number(a.size || 0),
      contentType: String(a.content_type || ""),
      downloadUrl: String(a.browser_download_url || "")
    }))
  }));
}

export async function checkGitHubHealth(env: Env): Promise<{
  ok: boolean;
  repo: string;
  authenticated: boolean;
  releaseCount: number;
  message: string;
}> {
  const repo = `${env.GITHUB_OWNER}/${env.GITHUB_REPO}`;
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "renderkitfram-gateway/1.0"
    };
    if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
    const res = await fetch(`https://api.github.com/repos/${repo}`, { headers });
    if (!res.ok) {
      return { ok: false, repo, authenticated: Boolean(env.GITHUB_TOKEN), releaseCount: 0, message: `HTTP ${res.status}` };
    }
    const releases = await listGitHubReleases(env, 10);
    return {
      ok: true,
      repo,
      authenticated: Boolean(env.GITHUB_TOKEN),
      releaseCount: releases.length,
      message: `GitHub repo reachable (${releases.length} releases for video artifact storage).`
    };
  } catch (err) {
    return {
      ok: false,
      repo,
      authenticated: Boolean(env.GITHUB_TOKEN),
      releaseCount: 0,
      message: err instanceof Error ? err.message : "GitHub unreachable"
    };
  }
}
