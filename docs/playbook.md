# The renderkitfram creative playbook

Generated from `engines/renderkitfram_engine/playbook.py` (engine 3.5) — the same guide the `get_playbook` MCP tool returns.

The direction knowledge an agent (or a person) needs to make a video people finish, expressed against what the engine can do. It teaches *judgement*: which format fits which intent, how to open, how to pace, how to sound, and what to avoid.

## How to use it

1. 1. Pick a format below from the intent of the brief (teach, prove, announce, compare, list, story).
2. 2. Write the hook first: one sentence a stranger would stop scrolling for. It is scene 1.
3. 3. Give every scene ONE job and ONE idea; 3–6 s per scene (snappy), never more than 10 s without a visual change.
4. 4. Choose kinds from kindGuide by job, set a backdrop and a camera move per scene, and alternate visual families.
5. 5. Pick the BGM mood from the emotion, not the topic; let the planner place SFX and add 3–6 designed cues on the beats that matter.
6. 6. Render a 9:16 and a 16:9 cut from the same brief; captions on for social; narration only when it adds information.

## Craft principles

| Principle | Rule | Why |
|---|---|---|
| **The first second is the whole video** | Open on the most interesting image or sentence you have — never on a logo, a title card or an introduction. | Retention curves are decided in the first 1–3 seconds; everything later is multiplied by that number. |
| **One idea per scene** | A scene shows one number, one step, one comparison or one sentence. Split anything that needs two. | Viewers read at ~3 words per second on screen; two ideas means neither lands. |
| **Change something every 2–4 seconds** | Cut, move the camera, change the backdrop, start a sound, or animate a new element at least every 4 s — even inside a long scene. | Motion is the signal that the video is still going somewhere. |
| **Type you can read on a phone** | The main statement of a scene at 8–15 % of the frame height, captions ≥ 4 % (the engine's type scale is tuned for this; use visual.size only to go bigger). | Most video is watched on a phone at arm's length, often without sound. |
| **Show, then tell** | Put a picture, a number or a shape on screen first; the sentence that explains it arrives after the picture has landed. | Pictures are understood in ~100 ms, sentences in seconds; the picture makes the sentence faster to read. |
| **Numbers need a face** | Every statistic gets a hero number (stat_burst, big_stat, counter_wall) and a comparison the viewer already understands. | A number alone has no size; '3× faster than making coffee' does. |
| **Sound is half of the design** | Every entrance, reveal and cut has a sound; music changes energy at every section; silence before the biggest hit. | Sound tells the viewer how to feel about what they see and hides small visual imperfections. |
| **End with one action** | The last 2–3 s are a single call to action (outro_cta, logo_sting) over a resolving chord. | A clear ending is what converts attention into a follow, a click or a decision. |
| **Alternate the visual family** | Do not put two text scenes, two chart scenes or two 3D scenes next to each other; alternate text ↔ picture ↔ number ↔ motion. | Variety keeps the eye awake; sameness reads as a slide deck. |
| **Cut on the beat** | Choose the BPM so a bar is a whole number of scene lengths (100 BPM → 2.4 s per bar; 120 BPM → 2 s), or let scenes be 2 or 4 bars long. | Cuts that land on the beat feel intentional and 'produced'. |

## Formats

Pick the format from the intent of the brief. Shares are fractions of the total duration.

### Hook → Story → Payoff (`hook_story_payoff`)

*Best for:* explainers, brand stories, documentaries, most social videos · *Length:* 15–90 s

| Beat | Share | Scene kinds | Goal |
|---|---|---|---|
| Hook | 10 % | `kinetic_captions`, `extrude_text`, `hero_statement`, `marquee_wall` | The claim or the question. No preamble. |
| Stakes | 15 % | `icon_story`, `stat_burst`, `big_stat`, `isotype_chart` | Why it matters: one picture and one number. |
| Story | 50 % | `step_story`, `svg_story`, `motion_paths`, `journey_map`, `bullet_list`, `process_diagram` | Three to five steps or events, one per scene, in order. |
| Proof | 15 % | `data_infographic`, `bar_race`, `comparison_wipe`, `counter_wall`, `animated_chart` | Evidence the viewer can check at a glance. |
| Payoff | 10 % | `outro_cta`, `logo_sting`, `hero_statement` | One sentence of meaning + one action. |

*Sound:* moods `warm_inspirational`, `electronic_pulse`, `corporate_clean` — Riser into Story, impact on Proof, logo_hit on Payoff.

### Numbered list (`listicle`)

*Best for:* tips, mistakes, reasons, features · *Length:* 12–45 s

| Beat | Share | Scene kinds | Goal |
|---|---|---|---|
| Promise | 12 % | `kinetic_captions`, `extrude_text`, `headline_statement` | '5 things that…' — the number is the hook. |
| Items | 75 % | `icon_grid`, `card_deck_3d`, `panel_magazine`, `counter_wall`, `bullet_list`, `split_flap_board` | One item per scene, numbered, in descending importance; alternate layouts. |
| Recap + CTA | 13 % | `counter_wall`, `outro_cta` | All items in one frame, then the action. |

*Sound:* moods `playful_tech`, `dance_pop`, `funky_groove` — A 'pop' or 'ui_confirm' on every item, pitched up by one semitone per item.

### Before / After / Versus (`versus`)

*Best for:* comparisons, product value, myths · *Length:* 10–30 s

| Beat | Share | Scene kinds | Goal |
|---|---|---|---|
| The contest | 15 % | `kinetic_captions`, `comparison_wipe` | Name both sides in one sentence. |
| Side A | 30 % | `device_mock`, `icon_story`, `bullet_list` | The old way, with one cost. |
| Side B | 35 % | `device_mock`, `card_deck_3d`, `stat_burst` | The new way, with the gain as a number. |
| Verdict | 20 % | `comparison_wipe`, `counter_wall`, `outro_cta` | Both sides in one frame; the winner is obvious. |

*Sound:* moods `electronic_pulse`, `tech_house`, `funky_groove` — whoosh at the wipe, impact on the verdict.

### Data story (`data_story`)

*Best for:* reports, trends, research, market stories · *Length:* 15–60 s

| Beat | Share | Scene kinds | Goal |
|---|---|---|---|
| The surprising number | 15 % | `stat_burst`, `big_stat`, `kinetic_captions` | One number, huge, with a comparison. |
| How it changed | 40 % | `bar_race`, `animated_chart`, `journey_map` | Motion over time, categories labelled. |
| Why | 30 % | `process_diagram`, `icon_story`, `svg_story` | The mechanism behind the number. |
| What next | 15 % | `data_infographic`, `counter_wall`, `outro_cta` | Three takeaways as numbers. |

*Sound:* moods `corporate_clean`, `lofi_study`, `city_pop` — counter ticks (loading_tick, slider_tick) while numbers count.

### Step-by-step tutorial (`tutorial`)

*Best for:* how-to, product tours, recipes · *Length:* 20–120 s

| Beat | Share | Scene kinds | Goal |
|---|---|---|---|
| Result first | 10 % | `device_mock`, `hero_statement`, `logo_sting` | Show the finished result before the steps. |
| Steps | 70 % | `step_story`, `device_mock`, `split_flap_board`, `process_diagram`, `code_block` | One action per scene, numbered, with the screen or the illustration. |
| Recap | 10 % | `bullet_list`, `counter_wall` | The steps in one frame. |
| Try it | 10 % | `outro_cta` | The action. |

*Sound:* moods `lofi_study`, `corporate_clean`, `playful_tech` — keyboard_burst / ui_tap on each step; a soft 'success_chime' at the end.

### Announcement / launch (`announce`)

*Best for:* launches, events, sales, trailers · *Length:* 6–20 s

| Beat | Share | Scene kinds | Goal |
|---|---|---|---|
| Tease | 25 % | `marquee_wall`, `shape_choreography`, `hyperdimensional`, `fractal_3d` | Motion and mystery, one word. |
| Reveal | 35 % | `extrude_text`, `logo_sting`, `hero_statement`, `kinetic_captions` | The name, huge, on the biggest hit of the track. |
| Promise | 25 % | `stat_burst`, `icon_grid`, `device_mock` | One benefit, one number. |
| Date + CTA | 15 % | `split_flap_board`, `outro_cta` | When and where. |

*Sound:* moods `epic_trailer`, `dance_pop`, `phonk`, `drum_n_bass` — Riser → silence → logo_hit with the reveal; sub_boom on the date.

### Abstract concept made visible (`concept_explainer`)

*Best for:* technology, science, maths, systems, philosophy · *Length:* 15–60 s

| Beat | Share | Scene kinds | Goal |
|---|---|---|---|
| The question | 15 % | `kinetic_captions`, `headline_statement` | The thing nobody explains. |
| Visual model | 50 % | `hyperdimensional`, `fractal_3d`, `orbit_system`, `hud_scifi`, `flow_field`, `plexus`, `dna_helix`, `three_scene`, `shader_scene` | A moving model of the idea; one parameter changes at a time. |
| Plain-language mapping | 20 % | `icon_story`, `bullet_list`, `type_director` | Name what each part of the model is. |
| So what | 15 % | `stat_burst`, `outro_cta` | Why it matters to the viewer. |

*Sound:* moods `cinematic_ambient`, `dark_tension`, `drum_n_bass`, `synthwave_retro` — energy_hum or air bed under the model; 'portal' when it opens; a riser before the mapping.

### Quote / manifesto (`quote_card`)

*Best for:* brand values, inspirational posts, thought leadership · *Length:* 6–15 s

| Beat | Share | Scene kinds | Goal |
|---|---|---|---|
| Attribution | 15 % | `lower_third`, `split_flap_board` | Who is speaking. |
| The quote | 70 % | `quote_marker`, `kinetic_captions`, `type_director`, `editorial_quote` | Word by word, the key phrase highlighted. |
| Mark | 15 % | `logo_sting` | The brand. |

*Sound:* moods `cinematic_noir`, `jazz_cafe`, `acoustic_folk`, `gospel_soul` — pen_scratch under the highlight; piano_hit on the last word.

## Hook formulas

| Formula | Example | Scene kinds |
|---|---|---|
| The surprising number | “73% of viewers decide in the first 3 seconds.” | `kinetic_captions`, `stat_burst`, `big_stat` |
| The mistake | “You're editing videos the slow way. Here's the fast way.” | `kinetic_captions`, `comparison_wipe` |
| The promise with a deadline | “By the end of this, you'll render a video with one sentence.” | `kinetic_captions`, `extrude_text`, `hero_statement` |
| The question nobody asks | “What does a 4D object look like when it turns?” | `kinetic_captions`, `hyperdimensional` |
| The contrarian claim | “More features don't make a better video. Fewer, louder ones do.” | `extrude_text`, `marquee_wall`, `headline_statement` |
| Show the result first | “(the finished video) — here's how it was made in one call.” | `device_mock`, `logo_sting`, `hero_statement` |
| The list | “Five sounds that make a video feel expensive.” | `kinetic_captions`, `counter_wall`, `icon_grid` |
| The pattern interrupt | “(a 4D shape folding inside-out) This is not an animation trick.” | `hyperdimensional`, `fractal_3d`, `shape_choreography` |

## Platforms

| Platform | Aspect | Length | Hook by | Captions | Pacing | Notes |
|---|---|---|---|---|---|---|
| tiktok | 9:16 | 9–34 s | 1.5 s | always (kinetic_captions or burn-in) | snappy | Safe zones: keep text between 12 % and 78 % of the height; UI covers the bottom 20 % and the right 15 %. |
| instagram_reels | 9:16 | 7–30 s | 2 s | always | snappy | Cover frame = the hook; the grid crops the bottom 20 %. |
| youtube_shorts | 9:16 | 15–60 s | 2 s | always | snappy | Loops that restart seamlessly get rewatched; end on the first frame's image. |
| youtube | 16:9 | 60–900 s | 5 s | optional (burn-in for silence) | cinematic for stories, snappy for lists | Chapter cards every ~35 s; thumbnails come from the QC frames. |
| linkedin | 1:1 or 16:9 | 30–120 s | 3 s | recommended | standard | Numbers and captions win; keep the brand mark on the last frame. |
| x | 16:9 or 1:1 | 10–140 s | 1.5 s | always | snappy | Autoplay is muted: the picture must work without sound. |

## Pacing

- **snappy** — scenes of 2.5–5 s, 110–142 BPM. Use: social clips, lists, announcements, anything under 60 s.
- **standard** — scenes of 4–7 s, 96–124 BPM. Use: explainers, tutorials, product tours.
- **cinematic** — scenes of 6–10 s, 70–100 BPM. Use: brand films, documentaries, manifestos.

- A 15-second video has 4–6 scenes, a 60-second video 12–18, a 3-minute film 40–60.
- Longer films need a chapter card about every 35 seconds.
- Never let a single sentence stay on screen longer than it takes to read it twice.

## Sound design

- Pick the mood by emotion (inspiring → warm_inspirational or gospel_soul; tense → dark_tension or drill; fun → playful_tech or amapiano; premium → cinematic_ambient or city_pop).
- One sound per visual event: entrances (whoosh, swipe), landings (impact, thud, pop), reveals (riser + logo_hit / reveal_chime), confirmations (ui_confirm, success_chime).
- Leave 0.5–1 s of silence or a filtered drop before the biggest hit (the reveal).
- Narration sits at −16 LUFS over music ducked by 9–12 dB; the master is normalised automatically.
- Use the design stage to make a sound yours: pitchSemitones ±4, space (room → cathedral), punch 1.4 for clicks, distortion 'tube' for warmth.
- Trap, drill, phonk and amapiano want the 808 tuned to the key (drumStyle + bassStyle).

| Job | SFX kinds |
|---|---|
| hook | `impact`, `braam`, `logo_hit`, `sub_boom` |
| entrance | `whoosh`, `swipe`, `whoosh_fast` |
| reveal | `riser`, `reveal_chime`, `sparkle`, `cymbal_swell` |
| landing | `thud`, `impact_soft`, `pop`, `punch` |
| confirm | `ui_confirm`, `success_chime`, `badge_unlock`, `notification` |
| number | `loading_tick`, `slider_tick`, `coin`, `jackpot` |
| transition | `riser_tonal`, `reverse_cymbal`, `downlifter`, `glitch_burst` |
| scifi | `portal`, `teleport`, `energy_hum`, `sonar_ping`, `warp_in` |
| nature | `wind_bed`, `rain_bed`, `forest_birds`, `ocean_waves` |
| cta | `success_chime`, `logo_soft`, `chord_swell` |

| Emotion | Moods |
|---|---|
| inspiring | `warm_inspirational`, `heroic_orchestral`, `gospel_soul` |
| happy | `tropical_house`, `dance_pop`, `city_pop` |
| tense | `dark_tension`, `drill`, `cinematic_noir` |
| cool | `phonk`, `drum_n_bass`, `synthwave_retro` |
| warm | `acoustic_folk`, `jazz_cafe`, `lofi_study` |
| premium | `cinematic_ambient`, `ambient_drone`, `epic_trailer` |
| energetic | `electronic_pulse`, `tech_house`, `sports_energy`, `amapiano` |
| playful | `playful_tech`, `funky_groove`, `reggaeton` |

## Scene kinds by job

- **openers** — `kinetic_captions`, `extrude_text`, `hero_statement`, `marquee_wall`, `headline_statement`, `hyperdimensional`, `fractal_3d`
- **pictures** — `icon_story`, `icon_grid`, `svg_story`, `step_story`, `blob_mascot`, `device_mock`, `card_deck_3d`
- **numbers** — `stat_burst`, `big_stat`, `counter_wall`, `data_infographic`, `isotype_chart`, `bar_race`, `animated_chart`
- **explainers** — `process_diagram`, `timeline_flow`, `journey_map`, `motion_paths`, `orbit_system`, `hud_scifi`, `shape_choreography`, `split_flap_board`, `bullet_list`, `comparison_wipe`
- **eyeCandy** — `hyperdimensional`, `fractal_3d`, `three_scene`, `shader_scene`, `particle_text`, `flow_field`, `plexus`, `starfield_warp`, `liquid_blobs`, `kaleidoscope`, `shape_choreography`
- **closers** — `outro_cta`, `logo_sting`, `counter_wall`, `hero_statement`
- **backdrops** — halftone, contour, nebula, grid_floor, ribbons, paper_cut, rain, starfield — set visual.backdrop per scene and vary it; add a camera move (push_in, pan_left, orbit) to every static scene.

## Mistakes to avoid

- Opening with a logo or 'Welcome to…' (the hook goes first; the logo goes last).
- A 12-second scene with five bullet points (split it).
- The same kind three scenes in a row (alternate families).
- Music chosen by topic instead of emotion ('corporate' is not an emotion).
- Narration reading the on-screen text word for word (the voice adds what the text does not say).
- SFX on every single word (sound the entrances, the landings and the reveals only).
- A 16:9 video reposted to 9:16 with the sides cropped (render each ratio; the engine re-lays out every scene).
