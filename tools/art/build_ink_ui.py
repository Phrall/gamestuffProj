"""Draw the "ink and bone" HUD pieces (UX ui-revamp.md §2.2) in place of the Dragon Regalia, TabC and
teal camera sheets. Same file names, sizes and frame layouts as before, so the game code is unchanged.
Camera and menu button icons come from Art's ui16 atlas.

Usage: python3 -I tools/art/build_ink_ui.py <ui16 dir> <out dir>
"""
import json
import os
import sys

from PIL import Image

ui16_dir, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)


def rgba(h, a=1.0):
    h = h.lstrip('#')
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), round(255 * a))


INK = rgba('#16130F', 0.92)
INK2 = rgba('#221D17')
INK3 = rgba('#2D261E')
LINE = rgba('#5A5144')
HI = rgba('#8C8272', 0.45)
BONE = rgba('#EDE6D3')
SHADOW = (0, 0, 0, round(255 * 0.45))
CLEAR = (0, 0, 0, 0)


def box(w, h, fill, border, hi=True, shadow=0, bar=False, alpha=1.0):
    """A panel w x h (the shadow rows sit inside h): fill, 1 px border, cut corners, inner top highlight."""
    im = Image.new('RGBA', (w, h), CLEAR)
    px = im.load()
    ph = h - shadow
    for y in range(ph):
        for x in range(w):
            corner = (x in (0, w - 1)) and (y in (0, ph - 1))
            if corner:
                continue
            edge = x in (0, w - 1) or y in (0, ph - 1)
            px[x, y] = border if edge else fill
    if hi:
        for x in range(2, w - 2):
            px[x, 1] = blend(px[x, 1], HI)
    if bar:
        for y in range(1, ph - 1):
            for x in (1, 2):
                px[x, y] = BONE
    for y in range(ph, h):
        for x in range(2, w):
            px[x, y] = SHADOW
    if alpha < 1:
        for y in range(h):
            for x in range(w):
                r, g, b, a = px[x, y]
                px[x, y] = (r, g, b, round(a * alpha))
    return im


def blend(dst, src):
    a = src[3] / 255
    return tuple(round(src[i] * a + dst[i] * (1 - a)) for i in range(3)) + (max(dst[3], src[3]),)


# Panels: B (72x72, 16 px slices) and C plate (48x48, 6 px slices). 2 px drop shadow under each.
box(72, 72, INK, LINE, shadow=2).save(os.path.join(out, 'gui-panel.png'))
box(48, 48, INK, LINE, shadow=2).save(os.path.join(out, 'gui-plate.png'))

# Buttons, 100x35 nine-sliced: rest, hover, selected (armed), disabled, primary, primary-hover.
BUTTONS = {
    'rest': dict(fill=INK2, border=LINE),
    'hover': dict(fill=INK3, border=BONE),
    'selected': dict(fill=INK3, border=BONE, bar=True),
    'disabled': dict(fill=INK2, border=LINE, alpha=0.5),
    'primary': dict(fill=INK3, border=BONE),
    'primary-hover': dict(fill=rgba('#3A3127'), border=BONE),
}
for state, o in BUTTONS.items():
    box(100, 35, hi=True, **o).save(os.path.join(out, f'gui-button-{state}.png'))

# Action tabs, 42x22, 3-sliced: rest, hover, pressed (armed), disabled and cooldown.
for i, o in enumerate([dict(fill=INK2, border=LINE), dict(fill=INK3, border=BONE),
                       dict(fill=INK3, border=BONE), dict(fill=INK2, border=LINE, alpha=0.5)]):
    box(42, 22, **o).save(os.path.join(out, f'gui-tab-{i}.png'))

# Timeline chips, 32x32: 0 rest, 1 hover, 2 lit (active), 3 out.
for i, o in enumerate([dict(fill=INK2, border=LINE), dict(fill=INK3, border=BONE),
                       dict(fill=INK3, border=BONE), dict(fill=INK2, border=LINE, alpha=0.5)]):
    box(32, 32, **o).save(os.path.join(out, f'gui-chip-{i}.png'))

# Icon buttons: 4 frames (rest, hover, pressed, disabled) of a state square with a ui16 icon on top.
atlas = Image.open(os.path.join(ui16_dir, 'ui16.png')).convert('RGBA')
frames = json.load(open(os.path.join(ui16_dir, 'ui16.json')))['frames']


def icon(name):
    f = frames[name]['frame']
    return atlas.crop((f['x'], f['y'], f['x'] + f['w'], f['y'] + f['h']))


def arrow(left):
    """A small bone chevron (ui16 has no plain arrows)."""
    im = Image.new('RGBA', (16, 16), CLEAR)
    px = im.load()
    for i in range(4):
        for y in (7 - i, 8 + i):
            x = 6 + i if left else 9 - i
            for dx in (-1, 0, 1):
                px[x + dx, y] = (31, 26, 23, 255) if dx else BONE
    return im


STATES = [dict(fill=INK2, border=LINE), dict(fill=INK3, border=BONE), dict(fill=rgba('#3A3127'), border=BONE),
          dict(fill=INK2, border=LINE, alpha=0.5)]
ICON_BUTTONS = {'gui-rotl': 'rotL', 'gui-rotr': 'rotR', 'gui-less': 'zoomOut', 'gui-more': 'zoomIn',
                'gui-centre': 'centre', 'gui-left': None, 'gui-right': None, 'gui-options': 'menu', 'gui-help': 'help'}
for key, name in ICON_BUTTONS.items():
    size = 24 if key in ('gui-options', 'gui-help') else 16
    ic = icon(name) if name else arrow(key == 'gui-left')
    sheet = Image.new('RGBA', (size * 4, size), CLEAR)
    for i, st in enumerate(STATES):
        f = box(size, size, hi=size > 16, **st)
        g = ic.copy()
        if i == 3:
            g.putalpha(g.getchannel('A').point(lambda a: a // 2))
        off = (size - 16) // 2
        f.alpha_composite(g, (off, off + (1 if i == 2 else 0)) if i == 2 and size > 16 else (off, off))
        sheet.alpha_composite(f, (i * size, 0))
    sheet.save(os.path.join(out, f'{key}.png'))

# Stage 2 (§3): small boxes for nine-slicing any button, chip or slot (12x12, 4 px slices, no shadow):
# 0 rest, 1 hover or focus, 2 armed or selected, 3 disabled.
for i, o in enumerate(STATES):
    box(12, 12, hi=True, **o).save(os.path.join(out, f'gui-btn-{i}.png'))
box(12, 12, hi=False, fill=INK3, border=LINE).save(os.path.join(out, 'gui-cap.png'))

# 18 lp icon buttons for the top-left pair and the camera strip: 4 frames as above.
for name in ['menu', 'help', 'rotL', 'rotR', 'zoomIn', 'zoomOut', 'centre', 'map', 'nextGroup', 'undo']:
    sheet = Image.new('RGBA', (18 * 4, 18), CLEAR)
    for i, st in enumerate(STATES):
        f = box(18, 18, hi=True, **st)
        g = icon(name).copy()
        if i == 3:
            g.putalpha(g.getchannel('A').point(lambda a: a // 2))
        f.alpha_composite(g, (1, 1))
        sheet.alpha_composite(f, (i * 18, 0))
    sheet.save(os.path.join(out, f'gui-ico18-{name}.png'))

# Danger toggle, 18x20: rest, hover, pressed, disabled, then on (court red fill, bone border).
DANGER_ON = dict(fill=rgba('#A33A26'), border=BONE)
sheet = Image.new('RGBA', (18 * 5, 20), CLEAR)
for i, st in enumerate(STATES + [DANGER_ON]):
    f = box(18, 20, hi=True, **st)
    f.alpha_composite(icon('danger'), (1, 2))
    sheet.alpha_composite(f, (i * 18, 0))
sheet.save(os.path.join(out, 'gui-ico18-danger.png'))
print('wrote', len(os.listdir(out)), 'files to', out)
