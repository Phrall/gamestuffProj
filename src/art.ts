import Phaser from 'phaser';
import type { Unit } from './core/types';

// Tiny Tactics - Battle Kit I (tiopalada, CC0) and Pixel Bow Pack (Stealthix, CC0), prepared by
// tools/art/build_tiny_tactics.py. Everything is drawn at 2x: a 32x16 art tile top is our 64x32 diamond.
export const ART_SCALE = 2;

const files = import.meta.glob('../assets/art/tiny-tactics/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const url = (name: string): string => {
  const hit = Object.entries(files).find(([p]) => p.endsWith(`/${name}.png`));
  if (!hit) throw new Error(`missing art ${name}`);
  return hit[1];
};

// Ink and bone HUD pieces (UX ui-revamp §2.2), drawn by tools/art/build_ink_ui.py with Art's ui16 icons.
const inkFiles = import.meta.glob('../assets/art/ink-ui/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const inkUrl = (name: string): string => {
  const hit = Object.entries(inkFiles).find(([p]) => p.endsWith(`/${name}.png`));
  if (!hit) throw new Error(`missing HUD art ${name}`);
  return hit[1];
};

// B+C art (Art, 64x32 grid): Yar's Mill Ford terrain atlas (CC-BY 3.0, see assets/CREDITS.md) and the 48x64 units.
const bcFiles = import.meta.glob('../assets/art/bc/*.{png,json}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const bcUrl = (file: string): string => {
  const hit = Object.entries(bcFiles).find(([p]) => p.endsWith(`/${file}`));
  if (!hit) throw new Error(`missing art ${file}`);
  return hit[1];
};
// Art's subtle-anime look, option A (art/anime/README.md): drop-in units, graded tiles, re-cut portraits,
// 96 px busts and sky gradients. Off by default; ?anime=1 turns it on while Jen picks a direction.
export const ANIME = ((): boolean => { try { return new URLSearchParams(globalThis.location?.search ?? '').get('anime') === '1'; } catch { return false; } })();
const animeFiles = import.meta.glob('../assets/art/anime/*.{png,json}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const animeUrl = (file: string): string => {
  const hit = Object.entries(animeFiles).find(([p]) => p.endsWith(`/${file}`));
  if (!hit) throw new Error(`missing art ${file}`);
  return hit[1];
};
/** The anime copy of a B+C file when the flag is on and Art made one. */
const lookUrl = (file: string): string => (ANIME && Object.keys(animeFiles).some((p) => p.endsWith(`/${file}`)) ? animeUrl(file) : bcUrl(file));
/** Anime only: 96 px dialogue busts (por96_<hero>) and the sky behind the board. */
export const BUSTS = 'portraits96';
export type Sky = 'day' | 'dusk' | 'night';
export const skyKey = (s: Sky): string => `sky_${s}`;
export const TERRAIN = 'millford64';
/** Art's height v2 tiles (half steps, ramps, banks, stairs, bridge ramps), placed like millford64 slabs. */
export const HEIGHTS = 'height64';
/** Art's field64 (Dec 3): big-map road, forest floor, mill-ruin rubble and weir caps, placed like height64. */
export const FIELD = 'field64';
export const UNITS48 = 'units48';
export const SIGILS = 'sigils26';
/** Art's ui16 atlas (Dec 1): 16x16 ability, gear, item, status and UI icons, plus 8x8 status minis. */
export const UI16 = 'ui16';
/** Art's portraits (Dec 3): por<size>_<unit key>, sizes 44/40/30/26/22/16, cut from the units48 SE idle pose. */
export const PORTRAITS = 'portraits';
/** Art's camp hub backdrop (Dec 3), 640x360 at 1 art px per lp; the left ~45% is clear for the menu. */
export const CAMP_BACKDROP = 'camp_backdrop';

type Body = 'fighter' | 'fighter_oc' | 'mage' | 'cleric' | 'cleric_oc';
type Weapon = 'IronSword' | 'IronAxe' | 'WoodenStaff' | 'Scepter' | 'bow';
const BODIES: Body[] = ['fighter', 'fighter_oc', 'mage', 'cleric', 'cleric_oc'];
const POSES = ['walking', 'attack', 'dead', 'weak', 'damage', 'release'] as const;
const FACES = ['NE', 'SE'] as const;
const WEAPONS: Exclude<Weapon, 'bow'>[] = ['IronSword', 'IronAxe', 'WoodenStaff', 'Scepter'];

export function preloadArt(scene: Phaser.Scene): void {
  for (const b of BODIES) for (const p of POSES) for (const f of FACES) {
    scene.load.spritesheet(`${b}-${p}${f}`, url(`${b}-${p}${f}`), { frameWidth: 32, frameHeight: 32 });
  }
  for (const w of WEAPONS) for (const f of FACES) scene.load.spritesheet(`weapon-${w}${f}`, url(`weapon-${w}${f}`), { frameWidth: 48, frameHeight: 48 });
  scene.load.spritesheet('tileset', url('tileset'), { frameWidth: 32, frameHeight: 32 });
  scene.load.atlas(TERRAIN, lookUrl('millford64.png'), lookUrl('millford64.json'));
  scene.load.atlas(HEIGHTS, lookUrl('height64.png'), lookUrl('height64.json'));
  scene.load.atlas(FIELD, lookUrl('field64.png'), lookUrl('field64.json'));
  scene.load.atlas(UNITS48, lookUrl('units48.png'), lookUrl('units48.json'));
  scene.load.atlas(SIGILS, bcUrl('sigils26.png'), bcUrl('sigils26.json'));
  scene.load.atlas(UI16, bcUrl('ui16.png'), bcUrl('ui16.json'));
  scene.load.atlas(PORTRAITS, lookUrl('portraits.png'), lookUrl('portraits.json'));
  scene.load.image(CAMP_BACKDROP, bcUrl('camp_backdrop_640x360.png'));
  if (ANIME) {
    scene.load.atlas(BUSTS, animeUrl('portraits96.png'), animeUrl('portraits96.json'));
    for (const k of ['day', 'dusk', 'night'] as const) scene.load.image(skyKey(k), animeUrl(`sky_${k}_2560x1440.png`));
  }
  for (let i = 0; i < 4; i++) scene.load.image(`gui-btn-${i}`, inkUrl(`gui-btn-${i}`));
  scene.load.image('gui-cap', inkUrl('gui-cap'));
  for (const k of ['menu', 'help', 'rotL', 'rotR', 'zoomIn', 'zoomOut', 'centre', 'map', 'nextGroup', 'undo']) scene.load.spritesheet(`gui-ico18-${k}`, inkUrl(`gui-ico18-${k}`), { frameWidth: 18, frameHeight: 18 });
  scene.load.spritesheet('gui-ico18-danger', inkUrl('gui-ico18-danger'), { frameWidth: 18, frameHeight: 20 });
  scene.load.image('bow', url('bow'));
  scene.load.image('gui-panel', inkUrl('gui-panel'));
  for (const s of BUTTON_STATES) scene.load.image(`gui-button-${s}`, inkUrl(`gui-button-${s}`));
  // HUD at 1 lp (UX §8): action tabs, timeline chips, the camera plate and the small round buttons.
  for (let i = 0; i < 4; i++) { scene.load.image(`gui-tab-${i}`, inkUrl(`gui-tab-${i}`)); scene.load.image(`gui-chip-${i}`, inkUrl(`gui-chip-${i}`)); }
  scene.load.image('gui-plate', inkUrl('gui-plate'));
  for (const k of ['gui-less', 'gui-more', 'gui-left', 'gui-right', 'gui-rotl', 'gui-rotr', 'gui-centre']) scene.load.spritesheet(k, inkUrl(k), { frameWidth: 16, frameHeight: 16 });
  for (const k of ['gui-options', 'gui-help']) scene.load.spritesheet(k, inkUrl(k), { frameWidth: 24, frameHeight: 24 });
}

/** Layout units per art pixel: HUD pieces draw at 1 lp (view.ts LP). */
const HUD_SCALE = 2;

/** 9-slice B panel at 1 lp. Position in layout units, size in lp. */
export function hudPanel(scene: Phaser.Scene, x: number, y: number, wLp: number, hLp: number): Phaser.GameObjects.NineSlice | null {
  if (!guiOn(scene)) return null;
  return scene.add.nineslice(x, y, 'gui-panel', undefined, wLp, hLp, PANEL_SLICE, PANEL_SLICE, PANEL_SLICE, PANEL_SLICE).setOrigin(0).setScale(HUD_SCALE);
}

/** 9-slice C plate at 1 lp (camera cluster, round-button backs). */
export function hudPlate(scene: Phaser.Scene, x: number, y: number, wLp: number, hLp: number): Phaser.GameObjects.NineSlice | null {
  if (!guiOn(scene)) return null;
  return scene.add.nineslice(x, y, 'gui-plate', undefined, wLp, hLp, PANEL_SLICE, PANEL_SLICE, PANEL_SLICE, PANEL_SLICE).setOrigin(0).setScale(HUD_SCALE);
}

/** TabC frames: 0 rest, 1 hover, 2 pressed, 3 disabled and cooldown. */
export type TabFrame = 0 | 1 | 2 | 3;
const TAB_SLICE = { l: 4, r: 4 };

/** Action button: the TabC sheet 3-sliced to wLp x 22 lp. */
export function hudTab(scene: Phaser.Scene, x: number, y: number, wLp: number): Phaser.GameObjects.NineSlice | null {
  if (!guiOn(scene)) return null;
  const b = scene.add.nineslice(x, y, 'gui-tab-0', undefined, wLp, 22, TAB_SLICE.l, TAB_SLICE.r, 0, 0).setOrigin(0).setScale(HUD_SCALE);
  b.setData('frame', 0);
  return b;
}

export function setTabFrame(b: Phaser.GameObjects.NineSlice, f: TabFrame): void {
  if (b.getData('frame') === f) return;
  b.setData('frame', f);
  const { width, height } = b;
  b.setTexture(`gui-tab-${f}`);
  b.setSlices(width, height, TAB_SLICE.l, TAB_SLICE.r, 0, 0);
}

/** Box frames for any button, chip or slot (UX ui-revamp §2.2): 0 rest, 1 hover, 2 armed, 3 disabled. */
export type BoxFrame = 0 | 1 | 2 | 3;

/** A nine-sliced ink box at 1 lp per texel, size in lp; restyle with setBoxFrame. */
export function hudBoxSkin(scene: Phaser.Scene, x: number, y: number, wLp: number, hLp: number, f: BoxFrame = 0): Phaser.GameObjects.NineSlice | null {
  if (!guiOn(scene)) return null;
  const b = scene.add.nineslice(x, y, `gui-btn-${f}`, undefined, wLp, hLp, 4, 4, 4, 4).setOrigin(0).setScale(HUD_SCALE);
  b.setData('frame', f);
  return b;
}

export function setBoxFrame(b: Phaser.GameObjects.NineSlice, f: BoxFrame): void {
  if (b.getData('frame') === f) return;
  b.setData('frame', f);
  const { width, height } = b;
  b.setTexture(`gui-btn-${f}`);
  b.setSlices(width, height, 4, 4, 4, 4);
}

/** A 1 lp image from the HUD sheets (chips, round buttons, arrows), top-left origin. */
export function hudImage(scene: Phaser.Scene, x: number, y: number, key: string, frame = 0): Phaser.GameObjects.Image | null {
  if (!guiOn(scene) || !scene.textures.exists(key)) return null;
  return scene.add.image(x, y, key, frame).setOrigin(0).setScale(HUD_SCALE);
}

// ---------- panels and buttons: one code-drawn look at 1 lp per texel (UX ui-revamp §2.2) ----------
export const BUTTON_STATES = ['rest', 'hover', 'selected', 'disabled', 'primary', 'primary-hover'] as const;
export type ButtonState = (typeof BUTTON_STATES)[number];
const PANEL_SLICE = 4;
const BUTTON_SLICE = { x: 4, y: 4 };

/** NineSlice only renders under WebGL; on the canvas renderer the HUD keeps its plain rectangles. */
const guiOn = (scene: Phaser.Scene) => scene.game.renderer.type === Phaser.WEBGL && scene.textures.exists('gui-panel');

/** A framed HUD panel (top-left origin, size in layout units), or null when the GUI art can't draw. */
export function guiPanel(scene: Phaser.Scene, x: number, y: number, w: number, h: number): Phaser.GameObjects.NineSlice | null {
  if (!guiOn(scene)) return null;
  return scene.add.nineslice(x, y, 'gui-panel', undefined, w / HUD_SCALE, h / HUD_SCALE, PANEL_SLICE, PANEL_SLICE, PANEL_SLICE, PANEL_SLICE).setOrigin(0).setScale(HUD_SCALE);
}

/** A framed button background (top-left origin); switch its look with setButtonState. */
export function guiButton(scene: Phaser.Scene, x: number, y: number, w: number, h: number): Phaser.GameObjects.NineSlice | null {
  if (!guiOn(scene)) return null;
  const b = scene.add.nineslice(x, y, 'gui-button-rest', undefined, w / HUD_SCALE, h / HUD_SCALE, BUTTON_SLICE.x, BUTTON_SLICE.x, BUTTON_SLICE.y, BUTTON_SLICE.y).setOrigin(0).setScale(HUD_SCALE);
  b.setData('state', 'rest');
  return b;
}

export function setButtonState(b: Phaser.GameObjects.NineSlice, s: ButtonState): void {
  if (b.getData('state') === s) return;
  b.setData('state', s);
  const { width, height } = b;
  b.setTexture(`gui-button-${s}`);
  b.setSlices(width, height, BUTTON_SLICE.x, BUTTON_SLICE.x, BUTTON_SLICE.y, BUTTON_SLICE.y);
}

const ART_KEYS = [TERRAIN, UNITS48];

/** Crisp pixels for the art only (text and vector UI stay smooth), plus the walk and attack animations. */
export function setupArt(scene: Phaser.Scene): void {
  for (const k of scene.textures.getTextureKeys()) {
    if (k === 'tileset' || k === TERRAIN || k === UNITS48 || k === SIGILS || k === UI16 || k === 'bow' || k.startsWith('gui-') || k.startsWith('weapon-') || BODIES.some((b) => k.startsWith(`${b}-`))) {
      scene.textures.get(k).setFilter(Phaser.Textures.FilterMode.NEAREST);
    }
  }
  // Every sprite in the atlas gets its animations, named characters and hero class sprites included
  // (QA: hale_ne_idle, varek_se_idle and calla_pilgrim_ne_idle were missing).
  const sprites = scene.textures.exists(UNITS48) ? [...new Set(scene.textures.get(UNITS48).getFrameNames().map((f) => f.replace(/_(se|ne)_.*$/, '')))] : [];
  for (const n of sprites) for (const f of ['se', 'ne']) for (const [a, count, fps, repeat] of UNIT48_ANIMS) {
    const key = `${n}_${f}_${a}`;
    if (!scene.anims.exists(key)) scene.anims.create({ key, frames: Array.from({ length: count }, (_, i) => ({ key: UNITS48, frame: `${key}${i}` })), frameRate: fps, repeat });
  }
  for (const b of BODIES) for (const f of FACES) {
    const walk = `${b}-walking${f}`;
    if (scene.textures.exists(walk) && !scene.anims.exists(walk)) {
      scene.anims.create({ key: walk, frames: scene.anims.generateFrameNumbers(walk, { start: 0, end: 7 }), frameRate: 12, repeat: -1 });
    }
    const atk = `${b}-attack${f}`;
    if (scene.textures.exists(atk) && !scene.anims.exists(atk)) {
      scene.anims.create({ key: atk, frames: scene.anims.generateFrameNumbers(atk, { start: 0, end: 3 }), frameRate: 12 });
    }
  }
  for (const w of WEAPONS) for (const f of FACES) {
    const k = `weapon-${w}${f}`;
    if (scene.textures.exists(k) && !scene.anims.exists(k)) {
      scene.anims.create({ key: k, frames: scene.anims.generateFrameNumbers(k, { start: 0, end: 3 }), frameRate: 12 });
    }
  }
}

export const hasArt = (scene: Phaser.Scene): boolean => ART_KEYS.every((k) => scene.textures.exists(k));

/** Art's unit mapping (packs/README.md): body, weapon, and the Oathcourt recolour for enemies. */
export function unitLook(u: Unit): { body: Body; weapon: Weapon } {
  const enemy = u.team === 'enemy';
  if (enemy) {
    if (u.id === 'binder') return { body: 'cleric_oc', weapon: 'Scepter' };
    if (u.id.startsWith('archer')) return { body: 'fighter_oc', weapon: 'bow' };
    if (u.id.startsWith('spear')) return { body: 'fighter_oc', weapon: 'IronAxe' };
    return { body: 'fighter_oc', weapon: 'IronSword' };
  }
  if (u.classId === 'bowhand') return { body: 'fighter', weapon: 'bow' };
  if (u.classId === 'hedgeMage') return { body: 'mage', weapon: 'WoodenStaff' };
  return { body: 'fighter', weapon: 'IronSword' };
}

/** Pack facing for a screen-space direction: SE/NE art, mirrored for the left-hand facings. */
/** Art's 48x64 unit atlas: frame names are `<who>_<se|ne>_<anim><n>`; sw and nw mirror se and ne. */
// warden, duelist and pilgrim are the class sprites (Art); a unit uses one when its class id matches.
// raider, slinger, chief and villager are later slice units: a unit whose id starts with one of these names uses it.
// Art, Dec 3: a hero in an oath class is <hero>_<class> (maren_warden); anyone else in one is guest_<class>.
const UNIT48_NAMES = ['maren', 'tobin', 'wren', 'calla', 'captain', 'spearman', 'archer', 'binder', 'warden', 'duelist', 'pilgrim', 'raider', 'slinger', 'chief', 'villager'] as const;
const HEROES = ['maren', 'tobin', 'wren', 'calla'] as const;
const OATH_SPRITES = new Set(['maren_warden', 'tobin_warden', 'maren_duelist', 'tobin_duelist', 'wren_duelist', 'calla_pilgrim', 'guest_warden', 'guest_duelist',
  // Act 1 classes (Art, units48): who can reach each one (Design kits §5).
  'calla_executioner', 'maren_forsworn', 'tobin_forsworn', 'maren_reaver', 'tobin_reaver', 'wren_reaver']);
/** Classes drawn per hero; a combo with no sprite falls back to the class's own sprite, or the hero's base one. */
const CLASS_SPRITES = new Set(['warden', 'duelist', 'pilgrim', 'executioner', 'forsworn', 'reaver']);
const CLASS_BASE_SPRITE = new Set(['warden', 'duelist', 'pilgrim']);
export function unit48(u: Unit): string {
  // Named characters with their own sprites (Art, Dec 3): Captain Varek, Warlord Brannoc and Hale the guest Warden.
  if (['varek', 'brannoc', 'hale'].includes(u.id)) return u.id;
  if (u.classId && CLASS_SPRITES.has(u.classId)) {
    const hero = HEROES.find((h) => u.id.startsWith(h));
    const key = hero ? `${hero}_${u.classId}` : `guest_${u.classId}`;
    if (OATH_SPRITES.has(key)) return key;
    if (CLASS_BASE_SPRITE.has(u.classId)) return u.classId;
    if (hero) return hero;
  }
  // Slice and field-map foes: by stat class (raider, raiderSlinger, raiderChief), whatever their id.
  const byClass: Record<string, string> = { raider: 'raider', raiderSlinger: 'slinger', raiderChief: 'chief' };
  if (u.statClass && byClass[u.statClass]) return byClass[u.statClass]!;
  if (u.id.startsWith('spear')) return 'spearman';
  if (u.id.startsWith('archer')) return 'archer';
  return UNIT48_NAMES.find((n) => u.id.startsWith(n)) ?? (u.team === 'enemy' ? 'spearman' : 'maren');
}
/** Feet at (24, 60) in a 48x64 frame (Art): the pivot every unit frame carries. */
export const UNIT48_ORIGIN = { x: 0.5, y: 60 / 64 } as const;
const UNIT48_ANIMS: [string, number, number, number][] = [['idle', 2, 2, -1], ['walk', 4, 8, -1], ['attack', 3, 10, 0], ['death', 3, 8, 0]];

export function face(screen: { x: number; y: number }): { f: 'NE' | 'SE'; flip: boolean } {
  return { f: screen.y >= 0 ? 'SE' : 'NE', flip: screen.x < 0 };
}

/** Tileset cells (32x32, 16 per row). Full blocks have 16 px sides (2 height levels), half blocks 8 px. */
export const TILE = {
  grassFull: 0, grassHalf: 1,
  dirtFull: 11, dirtHalf: 12,
  waterFull: 32, waterHalf: 33,
  bridgeHalf: 85,
  rock: 64,
  stones: 81, // (1,5): small warm-pink rock, the ford's stepping stone (Art: grey read as blocked, QA #46)
} as const;

/**
 * River half-blocks with foam on the screen-space edges that touch land (Art, measured from the tileset).
 * Key: which of NW, NE, SE, SW border land. Opposite pairs have no tile; the nearer-camera side is used.
 */
export const WATER_FOAM: Record<string, number> = {
  '': 33, NW: 53, NE: 38, SE: 55, SW: 70,
  'NW+NE': 37, 'NE+SE': 39, 'SE+SW': 71, 'NW+SW': 69,
};
