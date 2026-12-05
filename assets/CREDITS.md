# Credits

Prototype art is from free packs, downloaded 2026-11-26. Each license was checked on the download page and in the pack's own license file.

| Asset pack | Used for | Source | Author | License |
|---|---|---|---|---|
| Tiny Tactics - Battle Kit I (v1.0) | Iso terrain (grass, dirt, water, bridge, pavement, heights, slopes, stairs), trees, rocks, logs, fences; Fighter, Mage and Cleric units and weapons, recoloured for all party and enemy units | https://tiopalada.itch.io/tiny-tactics-battle-kit-i | Gabriel "tiopalada" Lima | CC0 1.0 |
| Tiny RPG - Dragon Regalia GUI (v1.0) | Target cursor colours only. The HUD frames and buttons were retired on 2026-12-01 for code-drawn panels (tools/art/build_ink_ui.py) | https://tiopalada.itch.io/tiny-rpg-dragon-regalia-gui | Gabriel "tiopalada" Lima | CC0 1.0 |
| Isometric 64x64 Outside Tileset | Mill Ford terrain at 64x32 (B+C art): ground slabs, water, ford, bridge, boulders, pines, bushes, reeds, pebbles, log | https://opengameart.org/content/isometric-64x64-outside-tileset | Yar | CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/) |
| Pixel Bow Pack | Bows for the Bowhand and Court Archer | https://stealthix.itch.io/pixel-bow-pack | Stealthix | CC0 1.0 |

Notes
- **Required credit (CC BY 3.0)**, shown on the title screen next to the license link: Terrain tiles: "Isometric 64x64 Outside Tileset" by Yar (opengameart.org), CC BY 3.0. Modified: water recoloured, foam, edge pieces, slopes and banks added, colour-graded, and textures for the 3D camera turn derived. License: https://creativecommons.org/licenses/by/3.0/
- We don't use Yar's "Medieval Building" set.
- CC0 needs no attribution and no on-screen credit. We credit anyway, here and in the game's credits screen.
- tiopalada asks (outside the license) that the assets not be used to train AI models or in crypto projects. We honour this: the assets are used only in the game.
- Recoloured or edited versions are our own changes to CC0 art.


In the repo: `assets/art/bc/` holds Art's B+C atlases: `millford64` (Yar's tiles, recoloured and extended), `units48` (our own 48x64 units), `sigils26` (our own vow sigils) and `field64` (big-map road, forest floor, rubble and weir: Yar's grass and dirt, CC-BY 3.0, with our own stone, mud and edge shapes). `assets/art/tiny-tactics/` holds the files the game uses, copied and recoloured by `tools/art/build_tiny_tactics.py` (the Oathcourt pale grey and gold variants are our edits). `assets/art/pixel-v1/` is Art's own draft art, kept as a fallback. `assets/audio/` is original, made by `tools/audio/generate_audio.py`.

## Audio

| Asset | Used for | Source | Author | License |
|---|---|---|---|---|
| Oathbound SFX, music and ambience | All sounds in `assets/audio/` except `mus_title` (UI, combat, vow cues, battle and camp music, stings, `atk_sling`, `amb_village`) | `tools/audio/generate_audio.py` (synthesized in code, no samples) | Oathbound team | Ours (original) |
| "Medieval Melancholy" | Title theme (`assets/audio/music/mus_title.ogg/.mp3`). Modified: cut to a 52.4 s seamless loop (8.45 s to 60.8 s, 2 s crossfade, fade-out ending removed), loudness-matched to our camp loop, re-encoded from the author's WAV | https://fatalexit.itch.io/medieval-melancholy-free-royalty-free-music-epic-fantasy-music | Fatal Exit (soundcloud.com/fatalexit) | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) |

- **Required credit (CC BY 4.0)**, shown on the in-game Credits screen (`src/credits.ts`): Title music: "Medieval Melancholy" by Fatal Exit (soundcloud.com/fatalexit), CC BY 4.0. The author also asks (outside the license) for a link to their itch.io and SoundCloud pages in the game's store description.
- The Fatal Exit itch page states no generative AI was used. Downloaded 2026-12-04; licence read from the page's licence field and description.

Third-party audio from the shortlist (`/mnt/project-files/oathbound/audio/audio-shortlist.md`) gets a row here when it's added.

## Fonts

- **Tiny5** by Stefan Schmidt, SIL Open Font License 1.1 (via `@fontsource/tiny5`). Body and stat text at 8 px.
- **Pixelify Sans** by Stefie Justprince, SIL Open Font License 1.1 (via `@fontsource/pixelify-sans`). Headers and banners at 16 px.
- **OathGlyphs** (`assets/fonts/OathGlyphs.woff2`): our own 17 pixel symbols on Tiny5's grid, built by `tools/fonts/build_glyphs.py`.

`assets/art/anime/` holds Art's subtle-anime look, option A (behind `?anime=1`, off by default). It has graded copies of the `bc` atlases (the same licenses apply: Yar's tiles are still CC BY 3.0, modified), our own re-ramped units48, re-cut portraits, the 96 px hero busts, and the sky gradients.
