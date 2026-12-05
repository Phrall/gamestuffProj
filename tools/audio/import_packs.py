"""Build Oathbound sounds from free third-party packs (CC0 and CC BY).

The source packs are not committed. Download them into one folder, unzip each
zip into a subfolder of the same name, then run:

    python tools/audio/import_packs.py <sources_dir>

Sources (all checked 2026-12-04, licenses in assets/CREDITS.md):
    kenney_interfaceSounds.zip  https://opengameart.org/content/interface-sounds      Kenney, CC0
    RPGsounds_Kenney.zip        https://opengameart.org/content/50-rpg-sound-effects  Kenney, CC0
    jingleSounds_Kenney.zip     https://opengameart.org/content/85-short-music-jingles Kenney, CC0
    rpg_sound_pack.zip          https://opengameart.org/content/rpg-sound-pack        artisticdude, CC0
    swamp.ogg                   https://opengameart.org/node/5041                      LokiF, CC0
    park_ambience_river.wav     https://opengameart.org/content/park-ambiences         Thimras, CC0
    Battle.ogg (Battle_1.ogg)   https://opengameart.org/content/battle-music-0         Peter Eastman, CC BY 3.0

Needs numpy and ffmpeg (libvorbis + libmp3lame). Encoding matches
tools/audio/generate_audio.py: mono SFX at OGG q2 / MP3 64k, music and
ambience stereo at OGG q3 / MP3 96k.
"""
import os
import subprocess
import sys
import tempfile
import wave

import numpy as np

SR = 44100
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "assets", "audio")


def load(path, ch=1):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", str(ch), "-ar", str(SR),
                          "-f", "f32le", "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(np.float64)
    return x if ch == 1 else x.reshape(-1, ch)


def pitch(x, ratio):
    """Resample so playback is `ratio` times higher (and shorter)."""
    n = int(len(x) / ratio)
    t = np.arange(n) * ratio
    return np.interp(t, np.arange(len(x)), x)


def mix(*layers):
    """layers: (signal, offset_seconds, gain_db)."""
    n = max(int(o * SR) + len(s) for s, o, _ in layers)
    out = np.zeros(n)
    for s, o, g in layers:
        i = int(o * SR)
        out[i:i + len(s)] += s * 10 ** (g / 20)
    return out


def trim(x, thresh_db=-50):
    idx = np.where(np.abs(x) > 10 ** (thresh_db / 20))[0]
    return x[idx[0]:idx[-1] + 1] if len(idx) else x


def fade(x, out_ms=15, in_ms=2):
    x = x.copy()
    a, b = int(SR * in_ms / 1000), int(SR * out_ms / 1000)
    x[:a] *= np.linspace(0, 1, a)[:, None] if x.ndim == 2 else np.linspace(0, 1, a)
    x[-b:] *= np.linspace(1, 0, b)[:, None] if x.ndim == 2 else np.linspace(1, 0, b)
    return x


def normalize(x, peak_db):
    return x / (np.max(np.abs(x)) + 1e-9) * 10 ** (peak_db / 20)


def loop(x, start, length, xf):
    """Seamless loop of x[start:start+length]: the last `xf` seconds blend into
    the audio just before `start`, so the wrap back to the head is continuous."""
    a, n, f = int(start * SR), int(length * SR), int(xf * SR)
    assert a >= f, "start must be at least xf seconds in"
    seg = x[a:a + n].copy()
    t = np.linspace(0, np.pi / 2, f)
    fo, fi = np.cos(t), np.sin(t)
    if seg.ndim == 2:
        fo, fi = fo[:, None], fi[:, None]
    seg[-f:] = seg[-f:] * fo + x[a - f:a] * fi
    return seg


def encode(name, x, sub, music=False):
    os.makedirs(os.path.join(OUT, sub), exist_ok=True)
    ogg_q, mp3_b = ("3", "96k") if music else ("2", "64k")
    with tempfile.TemporaryDirectory() as tmp:
        master = os.path.join(tmp, name + ".wav")
        x = np.clip(x, -1, 1)
        with wave.open(master, "wb") as w:
            w.setnchannels(1 if x.ndim == 1 else x.shape[1])
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes((x * 32767).astype("<i2").tobytes())
        base = os.path.join(OUT, sub, name)
        for codec, q, ext in (("libvorbis", ["-q:a", ogg_q], ".ogg"), ("libmp3lame", ["-b:a", mp3_b], ".mp3")):
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", master, "-c:a", codec, *q, base + ext],
                           check=True)
    print(f"{sub}/{name}: {len(x) / SR:.2f} s")


def main(src):
    ui = os.path.join(src, "kenney_interfaceSounds", "Audio")
    rpg = os.path.join(src, "RPGsounds_Kenney", "OGG")
    jin = os.path.join(src, "jingleSounds_Kenney", "OGG", "jingles_PIZZA")
    ad = os.path.join(src, "rpg_sound_pack", "RPG Sound Pack")
    swing = load(os.path.join(ad, "battle", "swing.wav"))
    swing2 = load(os.path.join(ad, "battle", "swing2.wav"))
    swing3 = load(os.path.join(ad, "battle", "swing3.wav"))

    # --- UI
    encode("ui_menu_open", fade(normalize(trim(load(os.path.join(ui, "open_002.ogg"))), -4)), "sfx")
    # Camera rotate: artisticdude whoosh, dropped a touch so it reads as a soft turn
    encode("ui_rotate", fade(normalize(pitch(trim(swing), 0.85), -6)), "sfx")

    # --- Combat (layered CC0 pieces)
    slice_ = trim(load(os.path.join(rpg, "knifeSlice.ogg")))
    encode("atk_sword", fade(normalize(mix((trim(swing3), 0, 0), (slice_, 0.05, -2)), -4), 40), "sfx")

    chop = trim(load(os.path.join(rpg, "chop.ogg")))
    # Spear: heavier, lower thrust whoosh then the point/shaft thud
    encode("atk_spear", fade(normalize(mix((pitch(trim(swing2), 0.7), 0, 0), (chop, 0.12, -1)), -4), 40), "sfx")

    latch = trim(load(os.path.join(rpg, "metalLatch.ogg")))
    # Crossbow: trigger latch, then a fast high bolt whoosh
    encode("atk_crossbow", fade(normalize(mix((latch, 0, 0), (pitch(trim(swing3), 1.35), 0.06, -3)), -4), 40),
           "sfx")

    wood = trim(load(os.path.join(ad, "inventory", "wood-small.wav")))
    metal = trim(load(os.path.join(ad, "inventory", "metal-small1.wav")))
    # Block: shield rim knock (wood thunk + chop) with a little metal ring
    encode("atk_block", fade(normalize(mix((chop, 0, 0), (wood, 0, -3), (metal, 0.01, -9)), -4), 60), "sfx")

    # Level up: rising pizzicato arpeggio
    encode("level_up", fade(normalize(trim(load(os.path.join(jin, "jingles_PIZZA02.ogg"))), -3), 60), "sfx")

    # --- Ambience: 60 s seamless stereo loops, quiet like amb_village
    river = load(os.path.join(src, "park_ambience_river.wav"), 2)
    encode("amb_river", normalize(loop(river, 4.0, 60.0, 2.0), -10), "amb", music=True)
    swamp = load(os.path.join(src, "swamp.ogg"), 2)
    encode("amb_marsh", normalize(loop(swamp, 32.0, 60.0, 2.0), -10), "amb", music=True)

    # --- Music: Peter Eastman "Battle". Author's loop: 0:04.6 to 1:28.6
    battle = load(os.path.join(src, "Battle.ogg"), 2)
    encode("mus_battle_tense", normalize(loop(battle, 4.6, 84.0, 0.01), -1), "music", music=True)


if __name__ == "__main__":
    main(sys.argv[1])
