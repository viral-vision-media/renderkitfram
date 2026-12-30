from __future__ import annotations

import json
import mimetypes
import os
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


def _gh_request(
    method: str,
    url: str,
    token: str,
    data: bytes | None = None,
    content_type: str = "application/json",
) -> Any:
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "renderkitfram-publisher/1.0",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if data is not None:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read()
            return json.loads(raw.decode("utf-8")) if raw else {}
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"GitHub API {method} {url} failed ({e.code}): {body[:400]}") from e


def publish_artifacts_to_github_release(
    *,
    owner: str,
    repo: str,
    tag_name: str,
    release_name: str,
    body_markdown: str,
    files: list[Path],
    token: str | None = None,
) -> dict[str, Any]:
    """
    Publish rendered MP4 videos, thumbnails, previews, and QC reports to a GitHub Release.
    Keeps large binary media out of Git history while providing stable public HTTPS URLs!
    """
    gh_token = token or os.environ.get("GITHUB_TOKEN")
    if not gh_token:
        raise RuntimeError("GITHUB_TOKEN is required to publish artifacts to GitHub Releases.")

    # Reuse release if tag already exists, otherwise create it
    release_url = f"https://api.github.com/repos/{owner}/{repo}/releases/tags/{tag_name}"
    try:
        release = _gh_request("GET", release_url, gh_token)
    except RuntimeError:
        create_url = f"https://api.github.com/repos/{owner}/{repo}/releases"
        payload = json.dumps(
            {
                "tag_name": tag_name,
                "name": release_name,
                "body": body_markdown,
                "draft": False,
                "prerelease": False,
            }
        ).encode("utf-8")
        release = _gh_request("POST", create_url, gh_token, data=payload)

    upload_base = release["upload_url"].split("{", 1)[0]
    existing_assets = {a["name"]: a for a in release.get("assets", [])}
    uploaded: list[dict[str, Any]] = []

    for fpath in files:
        if not fpath.exists() or fpath.stat().st_size == 0:
            continue
        name = fpath.name
        # Delete previous asset with same name for idempotent re-publish
        if name in existing_assets:
            del_url = existing_assets[name]["url"]
            _gh_request("DELETE", del_url, gh_token)

        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        data = fpath.read_bytes()
        asset = _gh_request(
            "POST",
            f"{upload_base}?name={name}",
            gh_token,
            data=data,
            content_type=mime,
        )
        uploaded.append(
            {
                "name": asset["name"],
                "size": asset["size"],
                "contentType": asset.get("content_type"),
                "downloadUrl": asset["browser_download_url"],
            }
        )

    return {
        "releaseId": release["id"],
        "tagName": release["tag_name"],
        "htmlUrl": release["html_url"],
        "assets": uploaded,
    }
