// Camera C test (Nov 28): continuous-angle projection for the swing between the 4 rest views.
// Pure maths, no Phaser. At phi = rot * 90° it matches iso.ts tileCenter exactly.

import type { Vec } from './iso';

export interface SwingView {
  /** Screen position of the map centre at height 0. */
  mid: Vec;
  /** Board yaw in radians; rot r rests at r * PI / 2. */
  phi: number;
  /** Map centre in map coordinates. */
  cx: number;
  cy: number;
  tileW: number;
  tileH: number;
  step: number;
}

/** Map point (x, y) in tile units, height h in levels, to screen. */
export function swingPoint(v: SwingView, x: number, y: number, h: number): Vec {
  const dx = x - v.cx, dy = y - v.cy;
  const c = Math.cos(v.phi), s = Math.sin(v.phi);
  const rx = dx * c - dy * s, ry = dx * s + dy * c;
  return { x: v.mid.x + ((rx - ry) * v.tileW) / 2, y: v.mid.y + ((rx + ry) * v.tileH) / 2 - h * v.step };
}

/** Draw order: larger is nearer the viewer (same sense as iso.ts depthOf). */
export function swingDepth(v: SwingView, x: number, y: number): number {
  const dx = x - v.cx, dy = y - v.cy;
  const c = Math.cos(v.phi), s = Math.sin(v.phi);
  // Offset by the centre so the value equals iso.ts depthOf at every rest view.
  return v.cx + v.cy + dx * c - dy * s + (dx * s + dy * c);
}

/** A map direction's facing toward the viewer: > 0 means a wall with this outward normal is visible. */
export function facesViewer(v: SwingView, nx: number, ny: number): number {
  const c = Math.cos(v.phi), s = Math.sin(v.phi);
  return (nx * c - ny * s + (nx * s + ny * c)) / Math.SQRT2;
}

/** -1 = faces screen left, +1 = faces screen right, for a wall with outward normal (nx, ny). */
export function screenSide(v: SwingView, nx: number, ny: number): number {
  const c = Math.cos(v.phi), s = Math.sin(v.phi);
  return (nx * c - ny * s - (nx * s + ny * c)) / Math.SQRT2;
}

/**
 * Corner heights of a tile top: NW (x-, y-), NE (x+, y-), SE (x+, y+), SW (x-, y+) in map space.
 * Art's height64 rule: a side is low when the ground next to it is exactly half a step lower;
 * a corner drops half a step if either side next to it is low. Opposite low sides make a ridge.
 */
export function cornerHeights(h: number, lowN: boolean, lowE: boolean, lowS: boolean, lowW: boolean): { nw: number; ne: number; se: number; sw: number; ridge: boolean } {
  const lo = h - 0.5;
  return {
    nw: lowN || lowW ? lo : h,
    ne: lowN || lowE ? lo : h,
    se: lowS || lowE ? lo : h,
    sw: lowS || lowW ? lo : h,
    ridge: (lowN && lowS) || (lowE && lowW),
  };
}

/**
 * Height v2 low side (checked against Art's legend for all 3 maps): the neighbour is plain ground or the ford,
 * exactly half a step lower. Boulders, walls, water and bridges never make a side low.
 */
export function isLowSide(h: number, n: { kind: string; height: number; bridge?: boolean } | undefined): boolean {
  return !!n && !n.bridge && (n.kind === 'ground' || n.kind === 'ford') && n.height === h - 0.5;
}

/** Point in convex or simple polygon (even-odd). */
export function inPoly(p: Vec, pts: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!, b = pts[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function hull(pts: Vec[]): Vec[] {
  const p = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Vec, a: Vec, b: Vec) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: Vec[] = [], up: Vec[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2]!, lo[lo.length - 1]!, q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cross(up[up.length - 2]!, up[up.length - 1]!, q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/**
 * Pick shape of a tile column at any yaw: the hull of its top corners and the same corners half a level
 * below ground (or below the tile, if it's under 0). At rest this is iso.ts silhouette().
 */
export function swingSilhouette(v: SwingView, x: number, y: number, h: number, c: { nw: number; ne: number; se: number; sw: number }): Vec[] {
  const base = Math.min(h, 0) - 0.5;
  const xy: [number, number, number][] = [[x - 0.5, y - 0.5, c.nw], [x + 0.5, y - 0.5, c.ne], [x + 0.5, y + 0.5, c.se], [x - 0.5, y + 0.5, c.sw]];
  return hull(xy.flatMap(([px, py, ph]) => [swingPoint(v, px, py, ph), swingPoint(v, px, py, base)]));
}
