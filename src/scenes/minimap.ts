// Minimap (UX big-maps §3): the board as a flat-colour diamond in the current rotation. Used by the
// battle picker and the battle HUD.
import type Phaser from 'phaser';
import { tileCenter, type IsoConfig, type Vec } from '../render/iso';
import type { GridMap, Point, Tile } from '../core/types';

export interface MinimapDot { pos: Point; kind: 'squad' | 'foe' | 'sleeping' }
export interface Box { x: number; y: number; w: number; h: number }

const TERRAIN_COLOR = {
  grass: 0x5f8a3a, dirt: 0x7a5a3a, rock: 0x6b6a66, water: 0x2b4c6f, ford: 0x557189, road: 0xa89a7a, trees: 0x45692b,
} as const;
export const MINI = { squad: 0x3b82c4, foe: 0xc0533f, bone: 0xede6d3, danger: 0xd0453a } as const;

/** Flat colour of a tile: its terrain, lightened 8% per height step. */
export function minimapColor(t: Tile): number {
  const terr = t.terrain ?? '';
  const base = t.kind === 'water' ? TERRAIN_COLOR.water
    : t.kind === 'ford' ? TERRAIN_COLOR.ford
    : t.kind === 'wall' || t.kind === 'boulder' || /rock|ruin|wall|weir/i.test(terr) ? TERRAIN_COLOR.rock
    : t.road || /road|bridge/i.test(terr) ? TERRAIN_COLOR.road
    : /tree/i.test(terr) || (t.cost ?? 1) > 1 && t.kind === 'ground' ? TERRAIN_COLOR.trees
    : t.kind === 'marsh' || /bank|mud|dirt/i.test(terr) ? TERRAIN_COLOR.dirt
    : TERRAIN_COLOR.grass;
  const k = Math.min(0.5, Math.max(0, t.height) * 0.08);
  const ch = (s: number) => { const v = (base >> s) & 0xff; return Math.round(v + (255 - v) * k) << s; };
  return ch(16) | ch(8) | ch(0);
}

/** The projection that fits the map inside the box: 5 × 2.5 lp a tile (times `unit` px per lp), smaller if the map is too big. */
export function minimapIso(map: GridMap, rot: number, box: Box, unit = 1, maxTile = 5): IsoConfig {
  const span = map.width + map.height;
  const fit = Math.min(maxTile * unit, (box.w - 4 * unit) / (span / 2), (box.h - 4 * unit) / (span / 4));
  // A bigger cap (the briefing) snaps to whole even lp so tile tops stay crisp.
  const tw = maxTile > 5 ? Math.max(2 * unit, Math.floor(fit / (2 * unit)) * 2 * unit) : fit;
  const iso: IsoConfig = { originX: 0, originY: 0, tileW: tw, tileH: tw / 2, step: 0, rot, mapW: map.width, mapH: map.height };
  // Centre the diamond: find its extents at origin 0, then shift.
  const pts = [[0, 0], [map.width - 1, 0], [0, map.height - 1], [map.width - 1, map.height - 1]].map(([x, y]) => tileCenter(iso, x!, y!, 0));
  const l = Math.min(...pts.map((p) => p.x)), r = Math.max(...pts.map((p) => p.x));
  const t = Math.min(...pts.map((p) => p.y)), b = Math.max(...pts.map((p) => p.y));
  return { ...iso, originX: box.x + box.w / 2 - (l + r) / 2, originY: box.y + box.h / 2 - (t + b) / 2 };
}

/** The tile under a point on the minimap, or null. */
export function minimapPick(iso: IsoConfig, map: GridMap, p: Vec): Point | null {
  let best: Point | null = null, bd = Infinity;
  for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
    const c = tileCenter(iso, x, y, 0);
    const d = Math.abs(p.x - c.x) / (iso.tileW / 2) + Math.abs(p.y - c.y) / (iso.tileH / 2);
    if (d < bd) { bd = d; best = { x, y }; }
  }
  return bd <= 1.6 ? best : null;
}

export interface MinimapDraw { dots?: MinimapDot[]; objective?: Point[]; danger?: Point[]; view?: Vec[]; /** px per lp (dot and line sizes are in lp). */ scale?: number }

/** Draw the minimap into g (cleared first). `view` is the camera's quad, already in minimap coordinates. */
export function drawMinimap(g: Phaser.GameObjects.Graphics, map: GridMap, iso: IsoConfig, d: MinimapDraw = {}): void {
  g.clear();
  const k = d.scale ?? 1;
  const hw = iso.tileW / 2, hh = iso.tileH / 2;
  for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
    const c = tileCenter(iso, x, y, 0);
    g.fillStyle(minimapColor(map.tiles[y * map.width + x]!), 1);
    g.fillPoints([{ x: c.x, y: c.y - hh }, { x: c.x + hw, y: c.y }, { x: c.x, y: c.y + hh }, { x: c.x - hw, y: c.y }], true);
  }
  for (const p of d.danger ?? []) {
    const c = tileCenter(iso, p.x, p.y, 0);
    g.fillStyle(MINI.danger, 1).fillRect(c.x - 0.5 * k, c.y - 0.5 * k, k, k);
  }
  for (const p of d.objective ?? []) {
    const c = tileCenter(iso, p.x, p.y, 0);
    const r1 = 2.5 * k, r2 = 1.5 * k;
    g.fillStyle(0x1f1e1b, 1).fillPoints([{ x: c.x, y: c.y - r1 }, { x: c.x + r1, y: c.y }, { x: c.x, y: c.y + r1 }, { x: c.x - r1, y: c.y }], true);
    g.fillStyle(MINI.bone, 1).fillPoints([{ x: c.x, y: c.y - r2 }, { x: c.x + r2, y: c.y }, { x: c.x, y: c.y + r2 }, { x: c.x - r2, y: c.y }], true);
  }
  for (const dot of d.dots ?? []) {
    const c = tileCenter(iso, dot.pos.x, dot.pos.y, 0);
    if (dot.kind === 'sleeping') g.lineStyle(0.75 * k, MINI.foe, 1).strokeRect(c.x - 0.9 * k, c.y - 0.9 * k, 1.8 * k, 1.8 * k);
    else g.fillStyle(dot.kind === 'squad' ? MINI.squad : MINI.foe, 1).fillRect(c.x - k, c.y - k, 2 * k, 2 * k);
  }
  if (d.view && d.view.length === 4) g.lineStyle(0.5 * k, MINI.bone, 1).strokePoints(d.view, true);
}
