# Oathbound audio (prototype)

Original folk-style audio for the prototype battle: sparse plucked and bowed strings, low frame drums and choir hums, synthesized in code by `tools/audio/generate_audio.py`. A second set (`ui_menu_open`, `ui_rotate`, `atk_sword`, `atk_spear`, `atk_crossbow`, `atk_block`, `level_up`, `amb_river`, `amb_marsh`, `mus_battle_tense`) is built from free CC0 and CC BY packs by `tools/audio/import_packs.py`; sources and licenses are in `assets/CREDITS.md`.

- `music/`: battle loop (57.6 s, 100 BPM, loops seamlessly), camp loop (37.9 s, 76 BPM, 3/4), victory and defeat stings (4.5 s), and `mus_battle_tense` (84 s orchestral loop by Peter Eastman, CC BY 3.0, credit required).
- `sfx/`: 25 sounds for UI, selection, movement, attacks (sword, spear, crossbow, sling, block), abilities, level up, the vow cycle and unit down.
- `amb/`: looping ambience beds (`amb_river`, `amb_marsh`, 60 s each; `amb_village`, 32 s). Play on their own channel under the music at about 0.4 volume.
- `audio_manifest.json`: keys, loop flags, suggested volumes and when to play each sound.

Every sound ships as `.ogg` (load first) with an `.mp3` fallback for older Safari. One format of everything is about 1.3 MB.

Browsers block audio until the first click, so start music from the title screen's Start button. Duck music by about 6 dB for 2 s under `vow_kept` and `vow_broken`.

To change a sound, edit its function in the generator and run `python tools/audio/generate_audio.py` (needs numpy, scipy and ffmpeg).

To rebuild the pack-based sounds, download the sources listed at the top of `tools/audio/import_packs.py` and run `python tools/audio/import_packs.py <sources_dir>` (needs numpy and ffmpeg).
