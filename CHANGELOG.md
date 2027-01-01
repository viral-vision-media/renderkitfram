# Changelog — renderkitfram

## 3.5.1 (2027-01-02)

**The gateway takes its version from the engine.** A gateway-only fix, found before the 3.5 gateway was deployed.

### Fixed — the 3.5.0 gateway still asked sandboxes for the 3.4.0 engine
- `ENGINE_VERSION` — the version a sandbox must be stamped with before it may receive a job — was a hand-typed
  literal in the gateway, as were the versions in the health endpoints, the MCP server info and the bootstrap
  script. The 3.5.0 release bumped the engine to 3.5.0 but not these five literals. Deployed like that, the gateway
  would have kept handing 3.5 manifests (4D and fractal scenes included) to a worker still bootstrapped on the 3.4.0
  engine, because a sandbox is only refreshed when the two versions differ.
- All of them now read one value, the engine catalogue's `engineVersion`, which CI already keeps equal to the Python
  engine's own version. Two tests pin it: the gateway's bootstrap stamp, health version, server info and the shell
  defaults must equal the catalogue, and the Python engine and the packages must declare the same number.
- With the fix, bumping the engine version is the one step that rolls new engine code out to existing sandboxes:
  a sandbox stamped with an older version is re-bootstrapped from `main` before its next job.

## 3.5.0 (2027-01-01)

**The fourth dimension, a rebuilt mix, and a playbook.** A new motion-design layer with true 4D geometry and
raymarched 3D fractals, a music engine that is mixed like a record instead of summed like a spreadsheet, a
sound-effects stage with real controls, the fix for a bug that had been shrinking the flagship scenes, and a
creative playbook any AI agent can read over MCP.

### Fixed — the pro scenes were rendering at 16 px
- The font stack variables (`--display`, `--body`, `--mono`) contained double quotes, and the v3.4 "pro
  motion-design" kinds interpolated them into double-quoted `style` attributes. The attribute ended early, so
  every property after it — font size, colour, line-height, shadows — was thrown away: `stat_burst`'s hero number
  rendered at the browser default 16 px inside a 300 px ring, `counter_wall`, `panel_magazine`, `quote_marker`
  and `kinetic_type_pro`'s outlined echo headline were hit the same way. The stacks are single-quoted at the
  source and the hot paths use `var(--…)` (which also removes a style recalculation per element per frame).
- New kinds no longer clobber existing ones: `split_flap` (canvas, v3) keeps its name; the new board is
  `split_flap_board`.
- The echo carried across composer blocks was one window short (the last repeats before every ~17 s block
  boundary were dropped); the regression test now compares block-wise output against a single pass.
- The automatic planner could only open a brief-only film with six of its nine scene pools (`seed % 6` against a
  nine-pool table), so three structures — process diagram + editorial quote, timeline + hero stat, typewriter +
  chapter card — were unreachable from a plain brief. All nine are reachable and a test proves that nine seeds
  yield at least seven different slates.
- `fractal_3d` and the other new kinds were absent from the "every scene kind renders a frame without JS errors"
  test; they now render in it with explicit parameters.
- **Found on the showcase renders, fixed before release.** `hyperdimensional` drew nothing whenever `visual.spin`
  was given as the documented plane names (`["zw", "xy"]`): the scene read them as four numeric speeds, the angles
  became `NaN` and the canvas stayed empty. It now accepts plane names or four speeds. The 120-cell's vertex list
  was wrong (248 vertices joined by 334 unequal chords — the real polytope has 600 vertices and 1,200 equal
  edges) and the 5-cell had no edges at all; both are built from their exact constructions (the 120-cell as the
  dual of the 600-cell) and a geometry test pins every shape's vertex count, edge count and edge regularity.
- The job schema silently dropped `value` from `hud_scifi` readouts and `color` from `orbit_system` nodes (a zod
  union kept the first matching item shape), so HUD readouts showed random percentages instead of the author's
  numbers. One item schema now carries every key, with a regression test.
- The "every scene kind renders a frame" test passed on a backdrop alone; it now also requires that a visible
  scene which owns a 2D canvas has drawn on it.
- On the fully automatic path (one-sentence brief): a long sentence remixed into `kinetic_type_pro` ran off the
  frame in its tracking mode; the scene now wraps long titles, and the planner gives a display-type scene a short
  title with the sentence as its body. `isotype_chart` and `bar_race` asked for a top caption but every 16:9
  layout forced a left-hand one, so the rows ran underneath the title; both charts now caption on top.

### Faster — fractal scenes render 3× quicker at the same quality
- Profiling every scene kind showed where a render's time goes: composing a frame costs ≤ 10 ms everywhere; the
  cost is the software-GPU rasterisation at capture. `fractal_3d` was the outlier at 665 ms per 1080p frame.
- The raymarcher is now **compiled per fractal** (one small program per mode instead of one program that branches
  between four), every ray starts at a **bounding sphere** instead of the camera, and the default Mandelbulb is
  evaluated in its own **triplex algebra** — square roots and multiply-adds instead of `acos`, `atan`, `pow` and
  four trigonometric calls per iteration. Same image (mean pixel difference under 1 % from sub-pixel shading
  noise): Mandelbulb 665 → 293 ms, Julia 493 → 248 ms, Menger 334 → 164 ms per frame.
- On a 60 fps timeline the shader already advanced at 30 fps by design, so every second frame is now reused
  instead of raymarched again. A 3-second Mandelbulb scene renders end-to-end at **4.9 fps instead of 1.5 fps**.
- `hyperdimensional` had the same problem in its glow: canvas `shadowBlur` on every edge cost 390 ms a frame for
  the tesseract and 890 ms for the 24-cell in a software GPU. The glow is now an additive halo of two wide, faint
  strokes — 58 ms and 65 ms a frame (6–14× faster), same look.
- A planner template for `device_mock` sent its bars as `visual.chart` (a bare list), which the engine's manifest
  rejects; it is `visual.chartBars`, as the scene reads it. Unreachable until the pool fix above, so it surfaced
  only on the first fully automatic render.
- `kinetic_captions` opens social clips with type sized for a phone (about 8 % of the frame height per line in
  9:16); the outlined style has a thicker stroke, a faint fill and a soft shadow so it survives busy backdrops.
- `hud_scifi` places its readouts in a left and a right column with the value in large type under each label,
  inside the frame in every aspect ratio.

### Changed — the automatic path directs promo and social briefs
- A promo, an event, a social clip, a product film or an art film planned from a one-sentence brief now places
  two pure-motion scenes (marquee wall, choreographed shapes, extruded type, an orbit system, a 4D polytope or a
  raymarched fractal, chosen by seed and carrying the brief's own words) between the opening and the subject
  scenes, and ends on the name as a `logo_sting` instead of a plain closing sentence (a CTA still ends the film).
- A social clip opens on its hook word by word (`kinetic_captions`) instead of a title card.
- `space` in the SFX design stage accepts `chamber` (room · plate · chamber · hall · cathedral).

### Added — the motion-design layer (`assets/runtime9.js`, 89 scene kinds)
- `hyperdimensional` — **true 4D geometry**: a tesseract, 16-cell, 24-cell, 120-cell, 5-cell or hypersphere
  rotated through the six rotation planes of four-dimensional space and projected 4D → 3D → 2D with
  depth-graded glow, deterministic motion trails and beat-synced rotation (the continuous "inside-out" turn
  only a 4D rotation can produce).
- `fractal_3d` — raymarched 3D fractals in GLSL: Mandelbulb (any power), quaternion Julia sets and Menger
  sponge, orbit-lit, rim glow, palette from the film, audio-reactive camera.
- `kinetic_captions` (word-by-word pop captions with highlighted key words and a progress bar — the social
  format), `extrude_text` (3D display type with a specular sweep), `marquee_wall`, `logo_sting`,
  `split_flap_board`, `hud_scifi`, `shape_choreography`, `orbit_system`.
- Social clips planned from a brief now **open on kinetic captions** (the hook), and the new kinds join the
  remix pools so long films restage titles, statements, cosmos and HUD scenes through them.
- Type scale for social video: titles 20 % larger across every kind, body copy 3 % of the frame; verified
  frame by frame in 16:9 and 9:16.

### Changed — the music (76 instruments, 64 drum voices, 28 moods)
- **Drums are balanced by loudness, not peak.** Every voice is scaled to a musical RMS target — the kick is
  the loudest element, the snare sits 4 dB under it, hats and shakers 15 dB under — instead of every hit
  peaking at the same level. Richer kick (beater knock, click, sub layer, 2nd harmonic), snare (pitch-drop
  body, crack, wire grain, room), 808/909-style hi-hats (velocity opens the band), clap, crash and timpani;
  28 new voices (trap kit, 808 toms and rim, clave, agogo, timbales, surdo, caixa, repique, tamborim, cuica,
  gong, sub boom, trailer impact, rainstick, bell tree, zap …).
- **A real mix bus.** Each role gets its EQ carve (chord instruments leave the bass its room; a 320 Hz mud
  cut), stereo width, drive, and parallel drum compression; the bass is 3.5 dB forward; the master runs
  bass-mono, a stereo imager, multiband "OTT" density for club moods, tape colour with wow for retro moods,
  a glue compressor and limiter. Measured on the same 12 s synthwave cue: sub-bass −14.5 → −5.7 dB of total
  energy, bass 60–150 Hz −13.3 → −9.6, mid 400–1.2 kHz −3.2 → −5.2, highs 4–10 kHz −18 → −11, air −34 → −19.
- **Studio reverb and a true ping-pong delay**: impulse responses with early reflections and a tail that
  builds up and darkens (plate / room / chamber / hall / cathedral, chosen per mood family), a band-limited
  reverb send (no rumble or hiss in the tail), echoes that alternate sides and get darker per repeat.
- **Voice-led chords**: every upper voice moves to the nearest tone of the next chord; pads use an open
  spread, keys a compact led triad/seventh — no more root-position blocks.
- **35 new instruments** (reese, 808 and FM basses, dubstep wobble, acid, hoover and supersaw leads, theremin,
  glockenspiel, kalimba, toy piano, FM bells, dulcimer, santur, upright piano, Wurlitzer, koto, sitar, banjo,
  nylon guitar, mandolin, saxophone, trombone, tuba, ocarina, recorder, harmonica, accordion, shakuhachi,
  choir "ooh", glass, crystal, hollow and lush pads) and **8 new moods with their grooves** — phonk, amapiano
  (log-drum bounce), drum & bass, tech house, reggaeton (dembow), drill, city pop, gospel soul — with ghost
  notes, hat accents and a drum-style gain table retuned for the new kit.
- "Retro" no longer means "muffled": the 4.6 kHz low-pass on retro moods is gone (only lofi keeps a deliberate
  tape roll-off at 7.2 kHz); tape saturation, wow and a trace of hiss carry the vintage instead.

### Changed — sound effects
- Every effect is **levelled by loudness per family** (impacts loud, whooshes moderate, UI clicks 8 dB under
  them, nature beds a quiet bed) instead of every click peaking at full scale.
- Design stage gains `width` (stereo image), `punch` (transient shaping), `space`
  (room / plate / hall / cathedral reverb) and `distortion` (soft / hard / tube / bitcrush); `keepDuration`
  now performs a true pitch shift (duration kept by construction) instead of a speed change with truncation.

### Added — for AI agents
- `get_playbook` MCP tool (and `docs/playbook.md`): 10 craft principles, 8 formats with scene-by-scene
  structure and the kinds to use, 8 hook formulas, platform rules (length, aspect, hook time, captions, safe
  zones), pacing, sound-design rules with SFX by job and moods by emotion, a kind guide by job, and the
  mistakes to avoid.
- New DSP exposed to Python callers: resonant (RBJ) filters and sweeps, studio IRs, ping-pong delay,
  Linkwitz-Riley multiband compression, bass-mono, stereo imager, tape saturation, exciter, transient
  designer, harmoniser pitch shift, time stretch, wow & flutter.

## 3.4.0 (2027-01-01)

**Pro motion-design layer + pacing + speed.** Long films cut 2.4× faster, new broadcast-grade scene
archetypes, and parallel browsers.

### Added — pro archetypes (`assets/runtime8.js`, 79 scene kinds)
- `stat_burst` — hero number with spring overshoot, counter, drawn progress arc, orbiting mini-stat chips
- `device_mock` — laptop / browser / phone with a living UI (typing URL, blocks, drawing chart, touring
  cursor with click ripples, CTA button)
- `counter_wall` — odometer counters: every digit a reel rolling into place, cards lifting with top rules
- `panel_magazine` — editorial duotone panels with giant ghost numerals sliding in with skew
- `comparison_wipe` — before/after split with an animated wipe handle and staggered lists
- `quote_marker` — serif quote with a marker-pen highlight sweeping the key phrase
- `hero_statement` — cinematic interstitial: light rays, gradient orbs, anticipation + spring word-by-word
- Craft helpers: `spring()` overshoot easing, `anticipation`, `countUp`, layered lift shadows

### Changed — pacing (`pacing: cinematic | standard | snappy`)
- Films ≥ 2 min default to **snappy** (≈4.5 s average scene); a 10-minute film now plans ~80 scenes instead
  of 33. Every existing kind re-stages through the new archetypes (REMIX) and brief-only films rotate two new
  pro pools.

### Changed — render speed
- `maxParallelBrowsers: "auto"` (new default): one browser per spare core, 2–4. A 4-vCPU sandbox roughly
  tripled frame throughput; chunk length 5 s → 8 s.

## 3.3.0 (2027-01-01)

**Freehand creative layer** — assets authored on the fly instead of picked from presets (72 scene kinds, +4), sound
and music authored from a recipe, eight per-scene backdrops, a per-scene camera, and a long-form planner.

### Added — visuals made on the fly (`assets/runtime7.js`)
- `svg_story`: any inline SVG the agent writes (illustration, diagram, character, map) animated generically — per
  element `data-anim` (draw with `pathLength`, pop, rise, drop, slide, zoom, spin, type, flicker, shake), `data-in`
  / `data-dur` / `data-stagger`, `data-loop` (pulse, float, spin, glow, swing, dash, blink), `data-depth`
  parallax, `data-c` colour slots, `data-beat`; camera keyframes or push-in, contain/cover fit, glass frame.
  Scripts, handlers, `<use>`, `<style>` and `url(#…)` are stripped.
- `step_story`: up to 12 such illustrations as a mini storyboard with cross-fade, progress dots, per-step caption.
- `motion_paths`: travellers with trails ride agent-authored bezier routes between popping, labelled nodes.
- `type_director`: up to 14 directed typography lines (own size, colour, tracking, font, offset, rotation, time
  and motion: rise, drop, slide, snap, zoom, spin, stamp, mask, expand, drift, marquee, cascade/split/wave/flip
  letters; outline, 3D extrude, shadow, beat sync).
- Eight per-scene backdrops on the canvas layer (`visual.backdrop`): halftone, contour, nebula, grid_floor,
  ribbons, paper_cut, rain, starfield; a per-scene flat background colour (`visual.bg`, captions switch ink on light
  backgrounds) and a per-scene camera move (`visual.camera`: push_in, pull_out, pan_left/right, orbit, handheld).

### Added — sound and music made on the fly
- SFX cue `kind: "custom"` with a `recipe` of up to 16 layers (tone/noise/fm/click/pluck/impulse; sweeps,
  envelopes, filters, FM, vibrato, tremolo, repeats, drive) synthesized by `audio/sfxrecipe.py`; the design stage
  still applies. Peaks are always bounded ≤ −0.3 dBFS.
- BGM `motif`: the agent's own lead melody `[{at, degree, len, vel}]` on a 2-bar 16th grid (the generated
  counter-melody answers it), plus `motifEvery`.

### Changed — planner for longer films
- Directed typography enters brief-only films (kinetic titles and headlines remix to `type_director`).
- Chapter cards are time-based (≈ every 35 s) instead of every sixth scene; brief-only films vary backdrops and
  camera moves per scene.
- `inferKind` recognises the freehand payloads (`visual.svg`, `steps[{svg}]`, `paths/nodes`, `lines`); auto SFX for
  the new kinds.
- Fix from 3.2.1 rolled in: narration voice ids are mapped onto real voices (unknown ids no longer silence a film);
  `isBootstrapped` compares the engine version so a bump re-bootstraps existing sandboxes (now 3.3.0).

## 3.2.0 (2027-01-01)

Creative release: **the picture layer stops being text-only**, the sound library grows four-fold, the score gets
twelve new moods and Instabox becomes a self-managing production plane (deployed live from this workspace).

### Added — visual layer (68 scene kinds, +8)
- **Concept scenes** (`assets/runtime5.js`, `runtime6.js`): `icon_story` (a large pictogram draws itself stroke by
  stroke and comes alive — 55 icons: building, construction crane, rocket with flames and smoke, turning gear,
  blinking robot, network packets, clock hands, beating heart, DNA helix, turbine blades… — with orbiting secondary
  icons), `icon_grid` (features pop in as pictograms with labels), `isotype_chart` (rows of icons where a fraction
  light up — "8 of 10…" made visual, with counters), `bar_race` (animated bars with counting values), `journey_map`
  (a route draws itself, a traveller follows it, milestones pop up), `blob_mascot` (a squash-and-stretch character
  that blinks, looks around, waves and "talks" to the music; five moods), `kinetic_type_pro` (six motion-design type
  modes: word_snap, letter_cascade, mask_reveal, tracking_zoom, wave_text, split_shift + outlined echo headline),
  `card_deck_3d` (feature cards dealt from a stack in real 3D with self-drawing icons and a light pass).
- The planner stages briefs **visually first**: every brief-only film opens on its subject as a living pictogram
  (`iconFor()` maps 50+ topic words to icons — a film about builders opens on a building under construction), and
  features, numbers, journeys and comparisons default to icon grids, isotypes, journey maps, 3D cards and motion
  type; text-only scenes carry what pictures cannot. New kinds remix each other on long films.
- New `visual` fields: `icon`, `secondaryIcons`, `items[{icon,label,text}]`, `milestones[{label,icon}]`, `rows`,
  `series`, `cards`, `icons` (zod + pydantic). Side captions (`.cap-block.left/right`) for the wide layout.
- `scripts/preview_frames.py`: renders preview frames of any scene kind in every aspect ratio for visual QA.

### Added — sound
- **244 SFX kinds** (+180, `audio/sfxextra.py` + `sfxextra2.py` + `sfxregistry.py`): UI/app (20), stingers &
  idents (30: logo hits, genre stings, fanfares, level-up, coins, gong, rimshot, boing, slide whistle, sad trombone),
  transitions & clocks (15), sub/bass (5), mechanical (20), sci-fi (17), nature & ambience beds (20), creatures (13),
  foley (22), impacts (15), whooshes (8). Every kind is normalized to a common peak (beds sit 9 dB lower), verified
  finite and bounded by a test. `list_sfx_kinds` gains a `group` filter; `list_audio_capabilities` lists groups.
- The planner layers **event-accurate cues for all 68 scene kinds** (a pictogram that draws gets a pen scratch, a
  card dealt a whoosh, a milestone a confirm, the type landing a sub boom…) plus topic-driven beds and stingers
  (nature → birds, city → traffic, sport → crowd, space → energy hum, horror → dread rumble, money → coins…).
- **12 new BGM moods** (20 total): synthwave_retro, funky_groove, acoustic_folk, jazz_cafe, afro_latin,
  tropical_house, cinematic_noir, heroic_orchestral, future_bass, ambient_drone, dance_pop, sports_energy — with
  **10 new drum styles** (22 total) and their bass vocabularies; `selectBgmMood` infers them from the brief.

### Added — Instabox production plane
- Key ring is **capacity-aware**: for provisioning, a workspace with free machine slots outranks a full one and a
  sandbox already rendering waits its turn, so a big order spreads over every key's machines (`busyJobs` from the
  worker table). New MCP tool `admin_sandbox_storage` (disk usage per sandbox + idle-safe purge).
- **Batch fast path**: when a sandbox daemon heart-beated within 90 s, a queue message only renews the lease —
  a 50-job batch no longer costs 4–6 Instabox API calls per job for a machine that is already running.
- **Queue liveness** (`keepQueueAlive`): while any executor is alive, waiting jobs never expire (deadlines are
  pushed 45 min ahead as they near); a job whose sandbox died is re-dispatched.
- **Storage hygiene in the daemon**: a delivered job's directory is removed entirely (`done` 200 + no upload
  errors); failed jobs drop all heavy media and keep reports; the chunk cache is trimmed to `RKF_CACHE_MAX_GB`
  (4 GiB); a disk guard runs every 60 s and after every job — under pressure every non-running job directory goes,
  oldest first; before a job the daemon refuses early with a retryable `STORAGE_ERROR` when < 2 GiB are free.
  The gateway sweeps the closing job's sandbox directory as a second guarantee (`WorkerApi.sweep`) and every
  running job marks its directory with `.running` so a purge never touches live work.
- Concurrency defaults to one job per 4 vCPUs (`RKF_MAX_CONCURRENCY`).

### Fixed
- `wake`-then-poll could leave a job waiting forever when its sandbox died: re-dispatched now.
- 4 SFX generator defects found by the new exhaustive check (an unbounded bounce loop, an array pan, formant peaks).

## 3.1.0 (2027-01-01)

Reliability release: **one revoked Instabox key can no longer freeze the studio**, long films are cheaper to edit,
the master honours its true-peak ceiling, and a 3-minute brand film (`showcase/renderkitfram-3min.brief.json`) was
produced with the real pipeline as the acceptance piece. Engine and gateway are versioned 3.1.0.

### Added
- **Instabox key ring.** Several Instabox API keys can be registered at once: the Worker secret `INSTABOX_API_KEY`
  is the implicit `env` key, any number of keys are added at runtime (D1 `instabox_keys`, migration `0005`,
  AES-256-GCM at rest with a HKDF-derived sealing key — optional `INSTABOX_KEY_ENC_SECRET`; SHA-256 lookup hash,
  prefix-only display). Every key is **validated live before it is stored** (`GET /v1/me`, org, usage) and carries a
  durable status — `ok`, `card_blocked`, `invalid`, `payment_blocked`, `unavailable` — refreshed by every call and
  a 10-minute TTL. The pool provisions with the best eligible key (tier headroom, recency, priority; card-blocked keys
  only as a last resort for creating machines), fails over to the next key on refusal, and addresses each machine
  through the key that owns it. A revoked or invalid key is never retried until it is re-added or re-checked.
- **Gallery admin panel — "Instabox Keys"** (`apps/gallery/admin.js`): add (validated on the spot — a revoked key is
  refused with Instabox's own message and nothing is stored), enable/disable, priority, remove, check-now, masked
  list with status and limits. The admin key lives only in the browser's `sessionStorage` and is sent only to an
  allow-listed gateway origin; CORS on the gateway is an explicit allow-list (`*.workers.dev`,
  `*.cloudflareworkers.com`, localhost, optional `ADMIN_ORIGINS`).
- **MCP: 59 tools** (+5): `admin_list_instabox_keys`, `admin_add_instabox_key`, `admin_update_instabox_key`,
  `admin_remove_instabox_key`, `admin_check_instabox_keys`. `health_check` and `get_usage` show the key-ring summary
  (per-key details for admins); `instabox_api` takes `keyId` to address a machine through its owning key.
- **New error codes**: `INSTABOX_KEY_INVALID` (401, non-retryable — all keys revoked/invalid, with the dashboard URL
  to create a new key) and `INSTABOX_PAYMENT_REQUIRED` (402).
- **Instabox REST v1 contract** verified against the published OpenAPI document (181 routes, 79 error codes): the
  registry `infrastructure/instabox/endpoints.json` grew from 25 to **40 endpoints** with scopes, content types,
  body fields and a `destructive` flag; `POST /v1/machines/{id}/wake` (resume fallback), `X-Confirm-Delete`,
  exec body (`cmd/argv/envs/cwd/timeoutSeconds/stdin/noHistory`), metrics, history, processes, disk, usage,
  upload URL, ports, restore, errors and health. Key management itself is dashboard-session-only and is therefore not
  callable with an API key (the panel stores keys; it does not create them).
- **Scoped chunk cache keys**: a chunk's identity covers only the scenes that reach it (overlapping it) and the
  captions inside it, plus the global look. Editing one title of a 30-minute film re-renders that scene's chunks only.
- **Explicit chords in `bgm.progression`**: scale-degree roots (`[0, 5, 3, 4]` = i–VI–iv–v) and/or semitone stacks
  relative to the tonic (`[0, 3, 7, 10]` = minor seventh, `[-4, 0, 3, 7]` = the major chord a third below), which
  the tool description already promised (it crashed before — see Fixed).
- `update_job { queue: true }` queues a job created with `autoExecute: false`.
- `scripts/check-d3-layout.mjs`: runs the shipped radial-tree layout over a manifest and reports every pair of
  overlapping labels (exit code 1 when any remain; `--json` for label positions, `--wide` for a stricter box).
- **A real spectrum for audio-reactive scenes**: the score analysis now carries 24 log-spaced bands per frame
  (40 Hz–16 kHz, one 43 ms STFT window per frame, auto-ranged per band with a silence gate) next to the RMS
  envelope and the three classic bands. `spectrum_dance` maps every bar onto it (interpolated), so bars, mirror,
  ring and wave modes move with the actual register of the score instead of repeating three heights; the
  three-band behaviour stays as the fallback when no analysis is present.
- **`scripts/plan-manifest.mjs`**: plan a creative brief JSON (the `create_video` input) into a ProductionManifest
  for local renders; **`showcase/`** holds the brief of the 3-minute film "renderkitfram — Drawn, Not Recorded"
  (21 scenes on a 100 BPM grid, 17 Kokoro narration lines, 86 sound cues, D-minor score with an explicit
  Dm7–B♭maj7–Fmaj7–Cmaj7 progression).

### Fixed
- **Mastering did not honour the true-peak ceiling**: `alimiter` is a sample-peak limiter, so a "−1.5 dBTP" master
  measured −1.0 dBTP (`truePeakOk: false`). The normaliser now measures the true peak after limiting, lowers the
  sample ceiling by the overshoot and re-limits until the true peak is inside the target, then refines the gain so the
  integrated loudness lands on target (the 3-minute film: −14.1 LUFS, −1.6 dBTP).
- **`bgm.progression` crashed the composer** with the documented example (`TypeError: can only concatenate list`) — the
  gateway schema accepted only nested arrays while the engine understood only scale degrees. Both forms work now.
- **A finished master outlived its soundtrack**: when audio was regenerated (stems missing, a new mixer), the pipeline
  re-synthesised it and then reported the old master from `completedFormats` without re-assembling. Finished formats are
  now invalidated by a generation counter whenever the audio is regenerated (robust even if a sibling process writes
  back stale entries); the 3-minute film's final master was re-assembled that way from 36 resumed chunks (0 frames).
- **Ducking started from silence**: the side-chain followers began at a zero initial state, so the first ~5 ms of
  the score were muted (−67 dB at sample 0, inaudible under a fade-in but wrong); they now start in steady state at
  unity.
- **Checkpoint staleness**: a checkpoint of a different cut of the manifest (edited brief rendered into the same
  directory) reused stale chunks/audio; the store is now bound to the manifest hash and discards foreign entries;
  parent and child writers merge on save under a file lock instead of overwriting each other's chunk records.
- **Content cache**: a truncated cached MP4 (interrupted copy) was served and broke later renders; entries are
  validated (`ftyp` + `moov`) and deleted when incomplete, and stored atomically (copy + rename).
- **Chunk cache keys missed render inputs** (encoder preset/CRF, audio-reactive score analysis, BGM changes, runtime
  assets, engine sources) and served stale chunks.
- **Kokoro provisioning loop**: a 404 on `config.json` made provisioning fail on every call and re-download 325 MB;
  it is idempotent now and never deletes a good model.
- **Frozen tails**: DOM scenes whose entrance animation ends before the cut (chapter cards, quotes, comparisons) held a
  perfectly still frame for a second or more (QC counted 2.07 s of `freezedetect` hits in the 3-minute film); live DOM
  scenes now rise slowly (≈15 px over the scene) and the word cloud breathes, so no frame is ever frozen.
- **Captions of once-mounted components never appeared**: `d3_viz` and `chart_scene` mount at local frame 0 and built
  their caption once — at opacity 0 — so a real render never showed it (single stills sought mid-scene and hid the bug;
  the film's instrument-tree scene had no caption). Both now animate their caption from the frame loop like the canvas kinds.
- **ECharts** count-up labels showed raw floats (`56.862435569234194 s`) during the reveal; values are rounded while they
  count. `d3_viz` captions can be placed on top (`visual.caption: "top"`) so tree labels clear them.
- **Runtime scenes**: `split_flap` split its text on the two characters `\n` (never a real newline); `spectrum_dance`
  "mirror" drew its reflection detached at screen centre; `hud_dashboard` drew its widgets under the caption in 16:9;
  split-flap tiles were invisible on dark palettes; seek/capture had no timeout (a hung scene blocked a render forever).
- **Audio**: knee saturates at 1.0; ducking ignored its sign and could boost music under the voice; the envelope
  follower mixed channels/axis; random seeds drifted between renders (blake2b-stable); BGM delay carry lost its echo
  tail and chord tones drifted off pitch class; SFX could start/end with a click; `_first_attr` dropped a real 0.0 s
  timing span (first caption); narration never lost a line when pitch/polish fails.
- **Gateway**: idempotency lookups leaked across tenants (keys are scoped `@tenant::key`); a worker could report on jobs
  it was not assigned to (`requireAssigned` must match the worker id in payload, query and job); poll/event/done/artifact
  routes lacked worker authentication; the daemon heartbeat overwrote `engine_json` (losing the owning Instabox key);
  `delete_release` was not tenant-scoped; `retry_job` re-queued with no executor available; batch creation ignored its
  concurrency budget; `get_job`/`list_jobs` exposed statuses to keys without `jobs:read` (now implied); MCP
  `structuredContent` was not redacted; zod intersection schemas merged incorrectly; release upserts clobbered fields
  with NULL; stale-job reconcile could double-requeue (now a compare-and-set with `staleBefore`).
- **Worker daemon**: bound to the parent process (`PR_SET_PDEATHSIG`) so an Instabox `pkill` never leaves orphans;
  failed jobs clean up; `done` is retried; the checkpoint is refreshed before assembly; the bootstrap installs
  `libasound2t64` on Ubuntu 24.04; `scripts/run-acceptance-tests.py` used the old manifest schema.
- **Render settings that were accepted but ignored**: `render.deviceScaleFactor` is validated to be `1` (frames are
  captured at exactly the profile resolution — use a larger profile instead) and `render.maxMemoryMiB` now caps the
  browser's JS heap (half of the budget), so a leaking scene fails inside its own chunk instead of OOM-killing the
  browser.
- **Radial-tree labels overlapped** (`d3_viz`, `radial_tree`): neighbouring leaves landed on the same spot whenever
  their labels were wider than the angular gap between them — in the showcase film's instrument tree six pairs
  (Drone/Glass harp, Grand piano/Electric piano, Flute/French horn …) printed on top of each other. Leaves now
  alternate between two radii in circular order, a bounded de-collision sweep rotates them apart **inside their own
  family's sector** (families stay visually apart), and a tree too dense for its labels shrinks them (down to half
  size) until everything fits; labels are semibold. The solved layout is cached per scene, so dense trees cost
  nothing per frame.

### Tests
- Vitest **59** (was 29) and pytest **92** (was 62), every new test asserting the measured property of a defect fixed
  above: key-ring selection and failover, sealing, live validation, CORS, the documented `progression` example, the
  true-peak ceiling on an inter-sample-heavy signal, the 24-band spectrum, chunk-cache scoping, checkpoint binding
  and merge-on-save, the completion check of cached MP4s, profile validators, idempotent Kokoro provisioning and the
  label layout of radial trees (the showcase tree, 60-leaf and 56-name dense trees that must shrink to fit, family
  sectors kept apart).
- Real A–F acceptance script (`scripts/run-acceptance-tests.py`) rerun on the 3.1 engine: exit 0 (16:9 + 9:16 QC 100,
  interrupted 12 s render resumed 2 chunks, two parallel jobs).
- The 3-minute showcase film rendered four times end to end while its defects were being fixed (the last render
  after the tree-label fix: 36/36 chunks, 928 s wall, 0 errors); the final file's numbers are in
  `docs/evidence/showcase-film-3.1.json` (full decode = 10,800 frames, EBU R128, true peak, 0 freezes).

### Docs
- `docs/instabox-integration.md`: key ring, error-code table, registry; `docs/deployment.md`: migration `0005`,
  optional secrets, runtime key management; `docs/security.md`: sealing, admin REST CORS, key invariants;
  `docs/limitations.md`: the revoked key, measured throughput; `docs/mcp-tools.md`: the five tools and two error codes;
  README: 59 tools, local planning, honest status.

## 3.0.0 (2026-12-30)

Creative-control release: "nothing pre-built, everything through the MCP link", long films, hundreds of videos,
honest measurements. Engine and gateway are versioned 3.0.0.

### Added
- **MCP: 54 tools** (+15): read-only creative catalogue (`list_scene_kinds`, `describe_scene`, `list_instruments`,
  `list_sfx_kinds`, `list_voices`, `list_moods`, `list_transitions`, `get_manifest_schema`), `create_video_batch`
  (≤100 full jobs per call, deadlines that grow with the queue position), `get_queue_stats`, `estimate_render`,
  `admin_update_agent`, `set_executor_mode`, `instabox_list_endpoints` + `instabox_api`.
- **Full creative control in `create_video`**: explicit `scenes[]` with free `visual` objects, per-scene
  `customHtml`/`customCss`/`customJs` (canvas with `ctx.lib(name)`), `transition` objects, multi-track `bgm`
  (`tracks`, `instruments`, `drumStyle`, `bassStyle`, `density`, `humanize`), designed `sfx` cues (9-parameter
  `design`), voice `narration` direction (8 styles + explicit parameters, 54 voices, per-segment pitch/gain),
  `palette` object, `styleParams`, `typography`, `render` (`maxParallelPages`, `encoderPreset`, `encoderCrf`,
  `screenshotMode`, `audioReactivity`), `manifestPatch` (validated deep-merge), films up to 30 minutes.
- **60 generative scene kinds** (was 19): three.js WebGL scenes, GLSL `shader_scene` (Shadertoy-style uniforms),
  matter-js physics, ECharts charts, d3 (tree/radial/treemap/pack/sunburst/force/sankey/chord/world map/…),
  KaTeX formulas, highlight.js code blocks, rough.js sketches, Zdog flat-3D, mind maps / org charts and 33
  generative canvas systems (particle text, flow fields, plexus, voronoi, starfield warp, kaleidoscope, fractal
  zoom, matrix rain, HUD dashboards, split-flap, word clouds, terrain wire, DNA helix, audio-reactive spectrum…).
  Vendored libraries (pinned, esbuild-built IIFE globals, deterministic rebuild checked in CI) are inlined only
  when a manifest needs them. 22 parametrized transitions, audio-reactive hooks.
- **Audio studio**: DSP toolkit, 41 synthesised instruments, 36 drum voices, style-aware arrangement engine
  (multi-track scores — a 10-minute score composes in ~40 s), 64 SFX kinds with a sound-design stage (pitch, drive,
  reverb, tail, reverse, filter, brightness, intensity), Kokoro narration with real timings across 54 voices and
  a voice-direction chain (high-pass, presence, air, de-esser, compressor, width, room, pitch), per-frame score
  analysis injected into the manifest for audio-reactive scenes.
- **Generated engine catalogue**: `renderkitfram_engine.catalogue` → `core/src/engine-catalogue.json`
  (`scripts/sync-engine-catalogue.mjs`, `--check` in CI) so the gateway's tool descriptions and validation never
  drift from the engine.
- **Instabox endpoint registry** (`infrastructure/instabox/endpoints.json`, 25 documented endpoints): add an API by
  adding a JSON entry; `instabox_api` calls any registered endpoint with redacted results and an audit trail.
- **Large artefacts**: files over 80 MiB (a 10-minute 1080p60 film) upload as numbered parts. Up to 95 MiB the
  gateway streams them into one asset (`/v1/jobs/{id}/assemble`); above that — a Worker can send at most 100 MiB per
  outbound request (Cloudflare limit, observed on production as a `413` after 2 MB of a 213 MB upload) — the parts
  stay in the release and the public `/files/{jobId}/{filename}` endpoint serves them as one contiguous file with
  HTTP Range support (native `pipeTo` per part + bounded upstream ranges — a JS loop over every chunk is killed by
  the free plan's 10 ms CPU limit, observed as `exceededCpu`). D1 migration `0004_artifact_meta.sql`. Unpublished jobs (`publishToGithubRelease:false`) report artefacts with their worker-side
  `localPath`.
- **Acceptance harness** A–J: H (v3 creative control), I (100-job burst), J (10-minute film, timed, chunked
  assembly). Live verifier 20 checks.

### Changed
- Planner: palettes are **generated** from the brief (harmony + WCAG contrast ≥ 4.5) instead of picked from a
  fixed list; long briefs get a denser, re-staged slate (≤ 80 extra pools, remixing on later cycles, chapters every
  6 scenes); a `narrationScript` is shared proportionally across the whole film and a film never repeats a line.
- Renderer defaults measured on a 2-core host: CDP `Page.captureScreenshot` with `optimizeForSpeed` (≈ +10 %),
  x264 `veryfast` (≈ +17 % vs `medium` at CRF 20), 2 parallel pages per profile (clamped by CPU/memory).
- Batch job creation costs one D1 round trip per job and one queue `sendBatch` per 100 messages.
- Long-form robustness (all found by the real 10-minute render): worker lease keep-alive during silent phases
  (minutes of narration synthesis, QC of a 36,000-frame master), asynchronous event delivery (≈39 % faster per
  short clip: 32.6 s → 20.0 s claim→finish), bounded-memory streaming stem mix (the full-length float64 mix was
  OOM-killed at 3.85 GB), float32 buses, parallel pages clamped by *available* memory, captions never past the
  segment end and timed from the Kokoro duration output (model export `model-files-v1.1`), `get_job` artefacts carry
  `localPath` for unpublished jobs, `estimateSeconds` includes the measured per-job overhead.
- Versions: engine, gateway, packages → 3.0.0.

### Fixed
- Worker uploads crashed with `NameError: PART_BYTES` on every artefact (class attribute referenced as a bare
  name) — caught by the new chunked-upload test.
- `enqueue()` overwrote the batch queue deadline, so later jobs of a big order could expire before being claimed.
- Planner consumed a long `narrationScript` only in the first few scenes; repeated scene copy as narration.
- Kokoro timings: `create_timed` + per-language codes; voice list completed to the real 54 voices.

## 2.0.0 (2026-12-30)

Control plane v2 + production plane v2. Everything below was executed and verified in this build unless marked
"not executed" (see [docs/limitations.md](docs/limitations.md)).

### Added
- MCP gateway v2 on Cloudflare Workers: proper Streamable HTTP transport (protocol negotiation, notifications → 202,
  session-tolerant), 39 tools, agent registry with SHA-256 hashed keys, scopes, per-minute rate limits, tenant
  isolation and revocation; minimal public `/health`.
- Job lifecycle with leases, heartbeats, atomic claims, priority scheduling, idempotency keys, checkpoint resume,
  cancel propagation (Instabox `pkill`), cron reconciler and recovery of gateway-side publishing.
- Pull-based worker protocol (`/v1/workers/poll|events|artifacts|done`) shared by Instabox sandboxes and self-hosted
  daemons; streaming artifact upload to GitHub Releases (draft → publish → public URLs).
- Instabox REST v1 client aligned with the published API (`Idempotency-Key`, `X-Confirm-Delete`, `wait=` long-poll,
  streamed file download, activity leases, snapshots) and a plan-aware sandbox pool with auto-bootstrap and snapshot
  reuse; precise `INSTABOX_CARD_REQUIRED` classification with dashboard/docs URLs.
- Creative planner: 19 aspect-aware scene components × 9 visual systems, scene-density scaling for long-form,
  exact integer-frame allocation for any duration, narration segments, frame-aligned SFX cues.
- Audio studio: streaming BGM composer (8 moods), 18 synthesized SFX kinds, Kokoro-82M ONNX narration with
  eSpeak-NG fallback and `ensure_kokoro_model`, Csound/SuperCollider/FAUST adapters, LUFS normalisation.
- QC v2 (decoded frame count, exact CFR, black/freeze, loudness, sync, weighted score), content-addressed chunk
  cache, benchmarks.
- Tests: 19 Vitest, 50 pytest (real Chromium renders), acceptance harness A–G with FFprobe verification,
  secret scanner, live deployment verifier.

### Fixed during real execution
- Draft releases are invisible to `by-tag` lookups (each upload created another draft); GitHub's current
  `upload_url` is `…/releases/{id}/asset` — the client now uses the release's own template.
- Poll response shape matched to the daemon contract (`{ job }`), worker load recomputed from assigned jobs.
- Worker daemon crashed for videos without narration (`Path("")` → directory).
- Planners produced zero-length scenes for sub-2 s clips; artifact URLs now refreshed after the release is published.
- Gateway redacted freshly issued keys before handing them to the admin.
