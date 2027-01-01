"""Dev helper: render preview frames of selected scene kinds (all aspect ratios) to PNG for visual QA.
usage: python preview_frames.py <outdir> <frame_fraction> kind[:kind...]  (run from the repo root)
"""
import asyncio, json, sys, os
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "engines"))
from renderkitfram_engine.manifest import ProductionManifest
from renderkitfram_engine.creative import build_composition_html
from renderkitfram_engine.catalogue import build_catalogue

SAMPLES = {
    "icon_story": {"visual": {"icon": "rocket", "secondaryIcons": ["satellite", "planet", "star"]}, "title": "Launch faster", "body": "From brief to a verified 60 FPS film in one call." },
    "icon_grid": {"visual": {"items": [{"icon": "rocket", "label": "Launch"}, {"icon": "gear", "label": "Automate"}, {"icon": "brain", "label": "AI-directed"}, {"icon": "shield", "label": "Verified"}, {"icon": "chart", "label": "Analytics"}, {"icon": "users", "label": "Teams"}]}, "title": "What's inside", "subtitle": "SIX SYSTEMS" },
    "isotype_chart": {"visual": {"pictoRows": [{"label": "Watch time on mobile", "icon": "phone", "count": 10, "filled": 7, "value": 70, "unit": "%"}, {"label": "Retention with captions", "icon": "users", "count": 10, "filled": 8, "value": 80, "unit": "%"}, {"label": "Faster to publish", "icon": "rocket", "count": 5, "filled": 4, "value": 4, "unit": "x"}]}, "title": "By the numbers", "subtitle": "2027" },
    "bar_race": {"visual": {"series": [{"name": "Short video", "values": [30, 55, 80, 96]}, {"name": "Live", "values": [60, 55, 40, 30]}, {"name": "Podcast", "values": [10, 20, 35, 50]}], "unit": "M"}, "title": "Where attention goes", "subtitle": "2019 → 2027" },
    "journey_map": {"visual": {"milestones": [{"label": "Brief", "icon": "bulb"}, {"label": "Plan", "icon": "target"}, {"label": "Render", "icon": "camera"}, {"label": "Verify", "icon": "shield"}, {"label": "Publish", "icon": "rocket"}]}, "title": "The pipeline", "subtitle": "END TO END" },
    "blob_mascot": {"visual": {"mood": "excited"}, "title": "Meet your studio", "body": "A character that reacts to the score." },
    "kinetic_type_pro:word_snap": {"visual": {"mode": "word_snap", "accentWords": ["motion"]}, "title": "Motion speaks louder", "subtitle": "TYPE IN MOTION" },
    "kinetic_type_pro:mask_reveal": {"visual": {"mode": "mask_reveal"}, "title": "Every word lands on the beat", "subtitle": "KINETIC TYPE" },
    "kinetic_type_pro:tracking_zoom": {"visual": {"mode": "tracking_zoom"}, "title": "RENDERKITFRAM", "subtitle": "A PURE-GENERATIVE STUDIO" },
    "kinetic_type_pro:letter_cascade": {"visual": {"mode": "letter_cascade"}, "title": "Stacked type" },
    "kinetic_type_pro:wave_text": {"visual": {"mode": "wave_text"}, "title": "Ride the wave of attention" },
    "kinetic_type_pro:split_shift": {"visual": {"mode": "split_shift"}, "title": "From both sides at once" },
    "card_deck_3d": {"visual": {"items": [{"icon": "rocket", "label": "Instant"}, {"icon": "brain", "label": "AI-directed"}, {"icon": "shield", "label": "Verified"}]}, "title": "Three reasons", "subtitle": "WHY" },
    "icons:building": {"visual": {"icon": "building"}, "title": "Builders build", "subtitle": "THE BUILDER" },
    "icons:construction": {"visual": {"icon": "construction"}, "title": "Under construction" },
    "icons:gear": {"visual": {"icon": "gear"}, "title": "Automation" },
    "icons:robot": {"visual": {"icon": "robot"}, "title": "Robots" },
    "icons:clock": {"visual": {"icon": "clock"}, "title": "Time" },
    "icons:turbine": {"visual": {"icon": "turbine"}, "title": "Wind" },
    "icons:heart": {"visual": {"icon": "heart"}, "title": "Health" },
    "icons:plane": {"visual": {"icon": "plane"}, "title": "Travel" },
    "icons:dna": {"visual": {"icon": "dna"}, "title": "Biology" },
    "icons:network": {"visual": {"icon": "network"}, "title": "Networks" },
}


async def main(out: str, frac: float, kinds: list[str], ratios=("16:9", "9:16")) -> None:
    from playwright.async_api import async_playwright
    outdir = Path(out); outdir.mkdir(parents=True, exist_ok=True)
    scenes = []
    for i, k in enumerate(kinds):
        kind = "icon_story" if k.startswith("icons:") else (k.split(":")[0] if ":" in k else k)
        spec = dict(SAMPLES.get(k, {"title": k}))
        sc = {"id": f"s{i}", "index": i, "kind": kind, "title": spec.get("title", ""), "subtitle": spec.get("subtitle"), "body": spec.get("body"), "startFrame": i * 180, "endFrame": (i + 1) * 180, "durationFrames": 180, "visual": spec.get("visual", {}), "transitionIn": "cut"}
        scenes.append({k: v for k, v in sc.items() if v is not None})
    problems = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader"])
        for ratio in ratios:
            m = ProductionManifest.model_validate({"projectId": "preview", "title": "Preview", "brief": "preview", "durationSeconds": 3 * len(scenes), "totalFrames": 180 * len(scenes), "totalAudioSamples": 800 * 180 * len(scenes), "aspectRatios": [ratio], "scenes": scenes})
            prof = m.profiles[0]
            html = build_composition_html(m, prof)
            path = outdir / f"comp_{ratio.replace(':', 'x')}.html"; path.write_text(html, encoding="utf-8")
            page = await browser.new_page(viewport={"width": prof.width, "height": prof.height}, device_scale_factor=1)
            await page.goto(path.resolve().as_uri()); await page.wait_for_function("window.__RKF_READY__ === true", timeout=30000)
            for i, k in enumerate(kinds):
                frame = int(i * 180 + frac * 180)
                await page.evaluate("f => window.__RKF_SEEK__(f)", frame)
                name = k.replace(":", "_").replace("/", "_")
                await page.screenshot(path=str(outdir / f"{name}_{ratio.replace(':', 'x')}.png"))
            errs = await page.evaluate("window.__RKF_ERRORS__")
            if errs: problems.extend(errs)
            await page.close()
        await browser.close()
    print("errors:", json.dumps(problems[:20], indent=1) if problems else "none")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], float(sys.argv[2]), sys.argv[3:]))
