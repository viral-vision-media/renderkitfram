from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .manifest import ProductionManifest, STANDARD_PROFILES
from .pipeline import run_production_pipeline
from .plugins import discover_runtime_plugins
from .publisher import publish_artifacts_to_github_release
from .qc_engine import run_strict_qc


def main() -> int:
    parser = argparse.ArgumentParser(prog="renderkitfram", description="renderkitfram production engine CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("health", help="Probe available Chromium, Playwright, FFmpeg, FFprobe, and audio engines")
    sub.add_parser("plugins", help="List all runtime plugins across all 10 categories")

    p_render = sub.add_parser("render", help="Render a ProductionManifest JSON file to verified 60 FPS MP4(s)")
    p_render.add_argument("--manifest", required=True, help="Path to manifest JSON file")
    p_render.add_argument("--out", required=True, help="Output directory")
    p_render.add_argument("--stop-after-chunks", type=int, default=None, help="Pause after N chunks (checkpoint test)")
    p_render.add_argument("--jpeg-quality", type=int, default=92, help="JPEG frame pipe quality (70-98)")

    p_qc = sub.add_parser("qc", help="Run strict FFprobe 60 FPS QC on an MP4 file")
    p_qc.add_argument("--video", required=True, help="Path to MP4 video")
    p_qc.add_argument("--profile", default="16:9", choices=list(STANDARD_PROFILES.keys()))
    p_qc.add_argument("--duration", type=float, required=True, help="Expected duration in seconds")

    p_pub = sub.add_parser("publish", help="Upload rendered artifacts to a GitHub Release")
    p_pub.add_argument("--owner", required=True)
    p_pub.add_argument("--repo", required=True)
    p_pub.add_argument("--tag", required=True)
    p_pub.add_argument("--name", required=True)
    p_pub.add_argument("--body", default="Published by renderkitfram 60 FPS production engine.")
    p_pub.add_argument("--files", nargs="+", required=True)

    args = parser.parse_args()

    if args.command in ("health", "plugins"):
        print(json.dumps(discover_runtime_plugins(), indent=2))
        return 0

    if args.command == "render":
        data = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
        manifest = ProductionManifest.model_validate(data)
        report = run_production_pipeline(
            manifest,
            Path(args.out),
            stop_after_chunks=args.stop_after_chunks,
            jpeg_quality=args.jpeg_quality,
        )
        print(json.dumps(report, indent=2))
        return 0 if report["status"] in ("COMPLETED", "PARTIALLY_COMPLETED") else 1

    if args.command == "qc":
        res = run_strict_qc(Path(args.video), STANDARD_PROFILES[args.profile], args.duration)
        print(json.dumps(res, indent=2))
        return 0 if res["passed"] else 1

    if args.command == "publish":
        res = publish_artifacts_to_github_release(
            owner=args.owner,
            repo=args.repo,
            tag_name=args.tag,
            release_name=args.name,
            body_markdown=args.body,
            files=[Path(f) for f in args.files],
        )
        print(json.dumps(res, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
