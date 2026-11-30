import { describe, expect, it } from 'vitest';
import { depthOf, tileCenter } from '../src/render/iso';
import { cornerHeights, swingDepth, swingPoint } from '../src/render/swing';

describe('camera C swing projection', () => {
  it('matches the 4 rest views exactly', () => {
    const W = 10, H = 12;
    for (let rot = 0; rot < 4; rot++) {
      const iso = { originX: 640, originY: 150, tileW: 64, tileH: 32, step: 16, rot, mapW: W, mapH: H };
      const mid = tileCenter(iso, (W - 1) / 2, (H - 1) / 2, 0);
      const v = { mid, phi: (rot * Math.PI) / 2, cx: (W - 1) / 2, cy: (H - 1) / 2, tileW: 64, tileH: 32, step: 16 };
      for (const [x, y, h] of [[0, 0, 0], [9, 0, 1], [3, 11, 2.5], [9, 11, -1]] as const) {
        const a = tileCenter(iso, x, y, h), b = swingPoint(v, x, y, h);
        expect(b.x).toBeCloseTo(a.x, 6);
        expect(b.y).toBeCloseTo(a.y, 6);
        expect(swingDepth(v, x, y)).toBeCloseTo(depthOf(iso, x, y), 6);
      }
    }
  });

  it('drops corners next to low sides (Art height64 rule)', () => {
    expect(cornerHeights(1, false, false, true, false)).toEqual({ nw: 1, ne: 1, se: 0.5, sw: 0.5, ridge: false });
    expect(cornerHeights(1, true, false, true, false).ridge).toBe(true);
  });
});

describe('camera C picking', () => {
  it('picks the same tile as the 2D renderer at every rest view', async () => {
    const { pickTile } = await import('../src/render/iso');
    const { swingSilhouette, swingDepth, inPoly } = await import('../src/render/swing');
    const W = 6, H = 5;
    const hts = [0, 1, 2.5, 0.5, 3, 1.5, 0, 2, 1, 0.5, 2, 0, 1.5, 3, 0.5, 1, 0, 2.5, 1, 2, 0.5, 0, 1, 3, 1.5, 2, 0, 1, 0.5, 2.5];
    const hOf = (x: number, y: number) => hts[y * W + x]!;
    let checked = 0;
    for (let rot = 0; rot < 4; rot++) {
      const iso = { originX: 400, originY: 150, tileW: 64, tileH: 32, step: 16, rot, mapW: W, mapH: H };
      const mid = tileCenter(iso, (W - 1) / 2, (H - 1) / 2, 0);
      const v = { mid, phi: (rot * Math.PI) / 2, cx: (W - 1) / 2, cy: (H - 1) / 2, tileW: 64, tileH: 32, step: 16 };
      const tiles: { x: number; y: number }[] = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) tiles.push({ x, y });
      tiles.sort((a, b) => swingDepth(v, b.x, b.y) - swingDepth(v, a.x, a.y));
      for (let sy = 60; sy < 420; sy += 7) for (let sx = 180; sx < 640; sx += 7) {
        const p = { x: sx + 0.31, y: sy + 0.17 };
        const want = pickTile(iso, W, H, hOf, p);
        const h = (t: { x: number; y: number }) => hOf(t.x, t.y);
        const got = tiles.find((t) => inPoly(p, swingSilhouette(v, t.x, t.y, h(t), { nw: h(t), ne: h(t), se: h(t), sw: h(t) }))) ?? null;
        expect(got).toEqual(want);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(10000);
  });
});

describe('height v2 low sides', () => {
  it('only ground or ford exactly half a step lower makes a side low', async () => {
    const { isLowSide } = await import('../src/render/swing');
    expect(isLowSide(1, { kind: 'ground', height: 0.5 })).toBe(true);
    expect(isLowSide(0.5, { kind: 'ford', height: 0 })).toBe(true);
    expect(isLowSide(1, { kind: 'ground', height: 0 })).toBe(false);
    expect(isLowSide(1, { kind: 'boulder', height: 0.5 })).toBe(false);
    expect(isLowSide(1, { kind: 'water', height: 0.5 })).toBe(false);
    expect(isLowSide(1.5, { kind: 'ground', height: 1, bridge: true })).toBe(false);
  });
});
