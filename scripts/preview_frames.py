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
    "stat_burst": {"visual": {"statValue": 92, "statUnit": "%", "statLabel": "KEEP WATCHING", "arc": 0.8, "mini": [{"value": 3, "unit": "×", "label": "faster"}, {"value": 48, "unit": "k", "label": "users"}, {"value": 9.4, "unit": "/10", "label": "rated"}]}, "title": "Why it works"},
    "device_mock": {"visual": {"device": "browser", "url": "nimbus.startup", "headline": "Meetings that run themselves", "blocks": [{"label": "Speed", "value": "×9"}, {"label": "Teams", "value": "4.2k"}, {"label": "Uptime", "value": "99.9%"}], "chartBars": [30, 44, 38, 58, 52, 74, 90]}, "title": "See it in action", "subtitle": "PRODUCT"},
    "counter_wall": {"visual": {"counters": [{"value": 48, "unit": "k", "label": "people"}, {"value": 9.4, "unit": "/10", "label": "would recommend"}, {"value": 172, "unit": "%", "label": "growth"}, {"value": 12, "unit": "s", "label": "to set up"}]}, "title": "The numbers", "subtitle": "STATE OF IT"},
    "panel_magazine": {"visual": {"panels": [{"kicker": "01", "title": "Plan in minutes", "text": "One brief, every format."}, {"kicker": "02", "title": "Render on the farm", "text": "Deterministic frames."}, {"kicker": "03", "title": "Ship everywhere", "text": "Gallery and releases."}]}, "title": ""},
    "comparison_wipe": {"visual": {"left": {"title": "Before", "icon": "clock", "items": ["Manual editing", "Hours of setup"]}, "right": {"title": "After", "icon": "rocket", "items": ["One MCP request", "Minutes, not hours"]}, "wipe": True, "endAt": 0.68}, "title": "The difference"},
    "quote_marker": {"body": "The best interface is one call away from a finished film.", "visual": {"highlight": "one call", "attribution": "A studio user"}, "title": ""},
    "hero_statement": {"visual": {"ctaText": "Make one today"}, "title": "Make it unforgettable", "subtitle": "THE POINT"},
    "svg_story:night": {"title": "A night in the city", "subtitle": "AUTHORED SVG", "visual": {"viewBox": "0 0 800 450", "size": 0.72, "backdrop": "nebula", "bg": "#0b1026", "camera": {"move": "push_in", "amount": 0.5}, "svg": """<defs></defs>
<rect x="0" y="300" width="800" height="150" fill="{bg}" data-anim="fade"/>
<path d="M0 300 L800 300" stroke="{accent}" stroke-width="3" fill="none" data-anim="draw"/>
<circle cx="640" cy="110" r="46" fill="#fff6d8" data-anim="pop" data-in="0.05" data-loop="pulse"/>
<g data-anim="rise" data-stagger="0.06">
 <rect x="60" y="190" width="90" height="110" fill="#1c2440" stroke="{primary}" stroke-width="2" data-depth="0.4"/>
 <rect x="170" y="120" width="70" height="180" fill="#121a30" stroke="{secondary}" stroke-width="2" data-depth="0.8"/>
 <rect x="260" y="220" width="120" height="80" fill="#1c2440" stroke="{primary}" stroke-width="2" data-depth="0.2"/>
 <rect x="400" y="150" width="80" height="160" fill="#121a30" stroke="{accent}" stroke-width="2" data-depth="1"/>
 <rect x="500" y="205" width="130" height="105" fill="#1c2440" stroke="{primary}" stroke-width="2" data-depth="0.5"/>
</g>
<g data-anim="pop" data-stagger="0.04" data-loop="blink">
 <rect x="75" y="205" width="14" height="18" fill="#ffd97a"/><rect x="110" y="240" width="14" height="18" fill="#ffd97a"/><rect x="185" y="140" width="14" height="18" fill="#ffd97a"/>
 <rect x="205" y="200" width="14" height="18" fill="#ffd97a"/><rect x="420" y="170" width="14" height="18" fill="#ffd97a"/><rect x="525" y="225" width="14" height="18" fill="#ffd97a"/>
</g>
<path d="M40 400 Q400 330 760 400" stroke="{accent}" stroke-width="4" fill="none" stroke-dasharray="14 12" data-anim="fade" data-loop="dash" data-in="0.4"/>
<path d="M100 80 C 180 20, 300 40, 340 95" stroke="#9fb4ff" stroke-width="3" fill="none" data-anim="draw" data-in="0.3"/>
<text x="400" y="60" text-anchor="middle" font-size="30" font-weight="700" data-c="text" data-anim="type">NIGHT CITY</text>"""}},
    "step_story:water": {"title": "The water cycle", "visual": {"size": 0.46, "backdrop": "contour", "bg": "#eef6ff", "steps": [
        {"svg": """<circle cx="500" cy="420" r="90" fill="#5bb6ff" data-anim="pop"/><rect x="0" y="500" width="1000" height="200" fill="#1d5d9a" data-anim="rise"/><circle cx="760" cy="140" r="55" fill="#ffd34d" data-anim="pop" data-in="0.2"/><path d="M560 380 Q600 250 760 210" stroke="#9fb4ff" stroke-width="8" fill="none" data-anim="draw" data-in="0.35"/>""", "label": "Water evaporates", "text": "The sun warms lakes and seas; water vapour rises."},
        {"svg": """<path d="M250 220 q40 -70 110 -60 q20 -60 90 -50 q60 -20 90 30 q70 0 60 60 q-20 40 -80 30 l-240 0 q-50 -10 -30 -40z" fill="#ffffff" stroke="#9fb4ff" stroke-width="4" data-anim="draw"/><path d="M310 300 l0 60 M380 300 l0 90 M450 300 l0 70 M520 300 l0 100 M590 300 l0 60" stroke="#5bb6ff" stroke-width="6" stroke-linecap="round" data-anim="draw" data-in="0.25" data-stagger="0.03"/>""", "label": "It condenses into clouds", "text": "Vapour cools, forms droplets and gathers as clouds."},
        {"svg": """<path d="M500 150 q80 -30 120 40 q60 20 40 80 q-20 60 -90 50 q-70 10 -100 -40 q-20 -70 30 -130z" fill="#1d5d9a" data-anim="pop"/><path d="M420 300 l0 200 M520 300 l0 240 M620 300 l0 200" stroke="#9fb4ff" stroke-width="7" stroke-linecap="round" data-anim="draw" data-in="0.2"/>""", "label": "Rain falls", "text": "Droplets grow heavy and fall as rain."}]}},
    "motion_paths:global": {"title": "One brief, every screen", "subtitle": "PUBLISH FLOW", "visual": {"bg": "#101418", "backdrop": "grid_floor", "paths": [{"d": "M120 500 C 300 200, 500 200, 640 420", "color": "primary", "count": 4, "shape": "dot"}, {"d": "M120 500 L 420 640 L 700 560", "color": "accent", "count": 3, "shape": "spark", "speed": 0.8}, {"d": "M640 420 Q 820 300 900 160", "color": "secondary", "count": 2, "shape": "dash"}], "nodes": [{"x": 120, "y": 500, "text": "A", "label": "Brief"}, {"x": 640, "y": 420, "text": "B", "label": "Plan", "at": 0.25}, {"x": 900, "y": 160, "label": "Render", "at": 0.5}, {"x": 700, "y": 560, "label": "Publish", "at": 0.7}]}},
    "type_director:poster": {"title": "T", "visual": {"backdrop": "halftone", "camera": {"move": "pan_left", "amount": 0.8}, "lines": [{"text": "SMALL", "size": 0.62, "color": "muted", "tracking": 0.3, "anim": "slide_l", "caps": True}, {"text": "IDEAS", "size": 1.25, "anim": "rise", "at": 0.08, "extrude": True, "accent": True}, {"text": "BIG IMPACT", "size": 1.25, "anim": "mask", "at": 0.2, "outline": True}, {"text": "cascade", "size": 0.9, "anim": "cascade", "at": 0.35, "color": "secondary", "italic": True}, {"text": "a video is worth 1.8 million words", "size": 0.34, "font": "body", "weight": 500, "anim": "rise", "at": 0.5, "color": "muted", "dx": 2, "dy": 1, "wrap": True}]}},
    "kinetic_title:paper_cut": {"title": "Paper cut backdrop", "visual": {"backdrop": "paper_cut"}, "subtitle": "BACKDROP"},
    "headline_statement:ribbons": {"title": "Ribbons behind the headline", "visual": {"backdrop": "ribbons"}},
    "big_stat:rain": {"title": "Rain", "visual": {"backdrop": "rain", "statValue": 87, "statLabel": "mm"}, "body": "Backdrops are per scene"},
    "chapter_card:starfield": {"title": "Starfield", "subtitle": "CHAPTER", "visual": {"backdrop": "starfield", "statValue": 3, "statLabel": "of 9"}},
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
