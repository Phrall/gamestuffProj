// Camera C test (Nov 28): the board drawn as textured 3D blocks while it swings between the 4 rest views.
// At rest the 2D atlas is shown as before; this layer only exists for the ~0.4 s of a turn.
// Faces are textured with Phaser images through a 2x2 affine (SVD into container rotate/scale + image rotate),
// so no 3D library is needed. Non-planar ramp tops are flat-shaded triangles.

import Phaser from 'phaser';
import type { GridMap, Point } from '../core/types';
import { tileAt } from '../core/grid';
import type { Vec } from '../render/iso';
import { cornerHeights, facesViewer, inPoly, isLowSide, screenSide, swingDepth, swingPoint, swingSilhouette, type SwingView } from '../render/swing';

const kitFiles = import.meta.glob('../../assets/art/kit3d/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

export function preloadKit3d(scene: Phaser.Scene): void {
  for (const [p, u] of Object.entries(kitFiles)) {
    const name = p.split('/').pop()!.replace('.png', '');
    scene.load.image(`k3_${name}`, u);
  }
}

/** Art kit3d.json: camera-relative light. Albedo is Yar's left face; the right face is 1.296x brighter. */
const LIGHT_RIGHT = 1.296;
const BASE = -2;
/** The river surface sits one level below the banks (BattleScene.drawH). */
const WATER = -1;
const MUD = 'k3_side_mud_wet_albedo';

/** The ford's top: the river texture with three flat stones cut from top_stone (Art's ford frames show stepping stones). */
function fordTop(scene: Phaser.Scene): string {
  const out = 'k3_top_ford';
  if (scene.textures.exists(out)) return out;
  const water = scene.textures.get('k3_top_water').getSourceImage() as HTMLImageElement;
  const stone = scene.textures.get('k3_top_stone').getSourceImage() as HTMLImageElement;
  const ct = scene.textures.createCanvas(out, 32, 32)!;
  const cx = ct.getContext();
  cx.imageSmoothingEnabled = false;
  cx.drawImage(water, 0, 0, 32, 32);
  for (const [x, y, rx, ry] of [[9, 9, 5, 4], [22, 14, 6, 4], [12, 24, 5, 4]] as const) {
    cx.save();
    cx.beginPath(); cx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); cx.clip();
    cx.drawImage(stone, 0, 0, 32, 32);
    cx.restore();
    cx.strokeStyle = 'rgba(30, 36, 40, 0.6)'; cx.lineWidth = 1;
    cx.beginPath(); cx.ellipse(x, y + 0.5, rx, ry, 0, 0, Math.PI); cx.stroke();
  }
  ct.refresh();
  ct.setFilter(Phaser.Textures.FilterMode.NEAREST);
  return out;
}

/** M = R(phi) diag(sx, sy) R(theta) for M = [[a, b], [c, d]] (x column (a, c), y column (b, d)). */
function svd2(a: number, b: number, c: number, d: number): { phi: number; sx: number; sy: number; theta: number } {
  const E = (a + d) / 2, F = (a - d) / 2, G = (c + b) / 2, H = (c - b) / 2;
  const Q = Math.hypot(E, H), R = Math.hypot(F, G);
  const a1 = Math.atan2(G, F), a2 = Math.atan2(H, E);
  return { phi: (a2 + a1) / 2, sx: Q + R, sy: Q - R, theta: (a2 - a1) / 2 };
}

/** One textured parallelogram: texel (0,0) at A, texel (w,0) at B, texel (0,h) at D. */
class Face {
  readonly outer: Phaser.GameObjects.Container;
  readonly img: Phaser.GameObjects.Image | Phaser.GameObjects.TileSprite;
  /** The source texture key (a TileSprite's own texture is an internal copy, so don't compare against it). */
  key: string;
  constructor(scene: Phaser.Scene, key: string, tile = false, tw = 32, th = 32) {
    this.key = key;
    this.img = tile ? scene.add.tileSprite(0, 0, tw, th, key).setOrigin(0) : scene.add.image(0, 0, key).setOrigin(0);
    this.outer = scene.add.container(0, 0, [this.img]);
  }
  set(A: Vec, B: Vec, D: Vec, w: number, h: number, depth: number): void {
    const s = svd2((B.x - A.x) / w, (D.x - A.x) / h, (B.y - A.y) / w, (D.y - A.y) / h);
    this.outer.setPosition(A.x, A.y).setRotation(s.phi).setScale(s.sx, s.sy).setDepth(depth).setVisible(true);
    this.img.setRotation(s.theta);
  }
  /** Swap the source texture only when it changes (setTexture rebuilds a TileSprite's pattern). */
  use(key: string): void {
    if (key === this.key) return;
    this.key = key;
    this.img.setTexture(key);
  }
  /** Resize a TileSprite face only when its height changes. */
  size(h: number): Phaser.GameObjects.TileSprite {
    const t = this.img as Phaser.GameObjects.TileSprite;
    if (t.height !== h) t.setSize(32, h);
    return t;
  }
  hide(): void { this.outer.setVisible(false); }
  destroy(): void { this.outer.destroy(); }
}

interface Col {
  x: number; y: number; h: number; kind: string;
  top: Face | null; topKey: string;
  /** Non-planar tops: four textured triangles (N, E, S, W quarters) meeting at the centre. */
  quads: Face[];
  walls: Face[]; side: string;
  /** Wall textures: top-level lip, levels below, and wet mud for bank sides (normals as "nx,ny"). */
  lipKey: string; bodyKey: string; mud: Set<string>;
  /** Bridge deck: planks turned to the walking axis, the river under it, beam edges along its sides. */
  bridge: boolean; alongX: boolean; under: Face | null;
  /** Edge normals of water tiles that meet land, for the foam line. */
  foam: [number, number][];
  gfx: Phaser.GameObjects.Graphics;
  over: Phaser.GameObjects.Graphics;
  corners: { nw: number; ne: number; se: number; sw: number; ridge: boolean };
  planar: boolean;
  colour: number;
}

export interface SwingHost {
  map: GridMap;
  drawH(p: Point): number;
  variant(x: number, y: number, n: number): number;
  /** Tiles to tint as danger, or null when the zone is off. */
  danger(): Point[] | null;
  hover(): Point | null;
  units(): { pos: Point; down: boolean; place(p: Vec, depth: number): void }[];
  /** Stone steps and stairs (Art: top_stone, side_stone). */
  stone(p: Point): boolean;
  /** Logical sides of a muddy bank (Art: side_mud_wet). */
  banks(p: Point): Point[];
  /** Props stand on the tile's raw height (not drawH), as the 2D layer places them. */
  props(): { img: Phaser.GameObjects.Image; tile: Point; h: number; dy: number }[];
}

const avgCache = new Map<string, number>();
function avgColour(scene: Phaser.Scene, key: string): number {
  const hit = avgCache.get(key);
  if (hit !== undefined) return hit;
  const src = scene.textures.get(key).getSourceImage() as HTMLImageElement;
  const cv = document.createElement('canvas');
  cv.width = src.width; cv.height = src.height;
  const cx = cv.getContext('2d')!;
  cx.drawImage(src, 0, 0);
  const d = cx.getImageData(0, 0, cv.width, cv.height).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 0) { r += d[i]!; g += d[i + 1]!; b += d[i + 2]!; n++; }
  const c = n ? (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n) : 0x808080;
  avgCache.set(key, c);
  return c;
}

/** A bright copy of a side albedo (x1.296), so the camera-relative factor can be applied as a tint <= 1. */
function brightSide(scene: Phaser.Scene, key: string): string {
  const out = `${key}_b`;
  if (scene.textures.exists(out)) return out;
  const src = scene.textures.get(key).getSourceImage() as HTMLImageElement;
  const ct = scene.textures.createCanvas(out, src.width, src.height)!;
  const cx = ct.getContext();
  cx.drawImage(src, 0, 0);
  const img = cx.getImageData(0, 0, src.width, src.height);
  for (let i = 0; i < img.data.length; i += 4) for (let k = 0; k < 3; k++) img.data[i + k] = Math.min(255, Math.round(img.data[i + k]! * LIGHT_RIGHT));
  cx.putImageData(img, 0, 0);
  ct.refresh();
  ct.setFilter(Phaser.Textures.FilterMode.NEAREST);
  return out;
}

/**
 * Quarter q (0 N, 1 E, 2 S, 3 W) of a 32x32 top as its own texture, turned so that quarter's outer edge runs
 * along texel row 0 from texel (0,0) to (32,0) and its apex sits at (16,16). Everything else is transparent.
 */
function quarter(scene: Phaser.Scene, key: string, q: number): string {
  const out = `${key}_q${q}`;
  if (scene.textures.exists(out)) return out;
  const src = scene.textures.get(key).getSourceImage() as HTMLImageElement;
  const ct = scene.textures.createCanvas(out, 32, 32)!;
  const cx = ct.getContext();
  const tmp = document.createElement('canvas');
  tmp.width = 32; tmp.height = 32;
  const tc = tmp.getContext('2d')!;
  tc.drawImage(src, 0, 0);
  const sd = tc.getImageData(0, 0, 32, 32).data;
  const img = cx.createImageData(32, 32);
  // Map texel (i, j) in the output to the source texel of the same point on the tile: rotate by q quarter turns.
  for (let j = 0; j < 32; j++) for (let i = 0; i < 32; i++) {
    if (j > i || j > 31 - i) continue; // outside the triangle (edge on row 0, apex at the centre)
    let u = i, w = j;
    for (let r = 0; r < q; r++) { const t = u; u = 31 - w; w = t; }
    const si = (w * 32 + u) * 4, di = (j * 32 + i) * 4;
    for (let k = 0; k < 4; k++) img.data[di + k] = sd[si + k]!;
  }
  cx.putImageData(img, 0, 0);
  ct.refresh();
  return out;
}

function shade(c: number, f: number): number {
  const ch = (s: number) => Math.min(255, Math.round(((c >> s) & 255) * f));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

export class SwingLayer {
  private cols: Col[] = [];
  private view!: SwingView;
  private overlay: Phaser.GameObjects.Graphics;

  constructor(scene: Phaser.Scene, private host: SwingHost) {
    const { map } = host;
    for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
      const t = tileAt(map, { x, y })!;
      const h = host.drawH({ x, y });
      const water = (t.kind === 'water' || t.kind === 'ford') && !t.bridge;
      const wet = (n: ReturnType<typeof tileAt>) => !!n && (n.kind === 'water' || n.kind === 'ford' || !!n.bridge);
      const rock = t.kind === 'wall';
      const stone = host.stone({ x, y });
      const grass = `k3_top_grass_${String(host.variant(x, y, 19)).padStart(2, '0')}`;
      const topKey = t.bridge ? 'k3_top_wood_planks' : t.kind === 'ford' ? fordTop(scene) : water ? 'k3_top_water' : stone ? 'k3_top_stone' : rock ? `k3_top_rock_${String(host.variant(x, y, 9)).padStart(2, '0')}` : grass;
      // Art kit v2: the lip (grass edge) texture on the top level only, the plain albedo on every level below.
      const sideKey = rock ? `k3_side_rock_${String(host.variant(x, y, 9)).padStart(2, '0')}` : 'k3_side_dirt';
      const side = brightSide(scene, t.bridge ? 'k3_side_wood_beam_albedo' : stone ? 'k3_side_stone_albedo' : `${sideKey}_albedo`);
      const lip = t.bridge || stone ? side : brightSide(scene, `${sideKey}_lip_albedo`);
      brightSide(scene, MUD);
      const mud = new Set(host.banks({ x, y }).map((d) => `${d.x},${d.y}`));
      // Art: boards run along texture u, so a deck that walks along grid x turns them 90 degrees.
      // The deck walks toward the land it touches; a deck wider than one tile has bridge beside it, not land.
      const land = (dx: number, dy: number) => { const n = tileAt(map, { x: x + dx, y: y + dy }); return !!n && !wet(n); };
      const alongX = !!t.bridge && (land(-1, 0) || land(1, 0)) && !(land(0, -1) || land(0, 1));
      const foam: [number, number][] = water || t.bridge
        ? ([[0, -1], [1, 0], [0, 1], [-1, 0]] as [number, number][]).filter(([dx, dy]) => { const n = tileAt(map, { x: x + dx, y: y + dy }); return !!n && !wet(n); })
        : [];
      const low = (dx: number, dy: number) => !water && isLowSide(t.height, tileAt(map, { x: x + dx, y: y + dy }));
      const corners = water || t.bridge ? cornerHeights(h, false, false, false, false) : cornerHeights(h, low(0, -1), low(1, 0), low(0, 1), low(-1, 0));
      const lows = [corners.nw, corners.ne, corners.se, corners.sw].filter((c) => c < h).length;
      // One low side (two low corners on one edge) is a plane; anything else is drawn as triangles.
      const planar = !corners.ridge && (lows === 0 || lows === 2);
      const top = topKey && planar ? new Face(scene, topKey) : null;
      const quads = topKey && !planar ? [0, 1, 2, 3].map((q) => new Face(scene, quarter(scene, topKey, q))) : [];
      this.cols.push({
        x, y, h, kind: t.kind, top, topKey, quads, walls: [lip, side, lip, side].map((key) => new Face(scene, key, true, 32, 16)), side,
        lipKey: lip, bodyKey: side, mud, bridge: !!t.bridge, alongX, under: t.bridge ? new Face(scene, 'k3_top_water') : null, foam,
        gfx: scene.add.graphics(), over: scene.add.graphics(), corners, planar,
        colour: topKey ? avgColour(scene, topKey) : 0x8a6a44,
      });
    }
    this.overlay = scene.add.graphics();
  }

  /** Board yaw and the map-centre anchor for this frame. */
  draw(view: SwingView): void {
    this.view = view;
    const v = view;
    const { map } = this.host;
    const danger = this.host.danger();
    const dz = new Set((danger ?? []).map((p) => `${p.x},${p.y}`));
    const hov = this.host.hover();
    this.overlay.clear();
    const at = (x: number, y: number, h: number) => swingPoint(v, x, y, h);
    for (const c of this.cols) {
      const d = swingDepth(v, c.x, c.y) * 10;
      const { nw, ne, se, sw } = c.corners;
      const NW = at(c.x - 0.5, c.y - 0.5, nw), NE = at(c.x + 0.5, c.y - 0.5, ne), SE = at(c.x + 0.5, c.y + 0.5, se), SW = at(c.x - 0.5, c.y + 0.5, sw);
      const g = c.gfx.clear().setDepth(d + 0.05).setVisible(true);
      // Walls: the two edges whose outward normal faces the viewer, from the ground below up to the lower top corner.
      const x0 = c.x - 0.5, x1 = c.x + 0.5, y0 = c.y - 0.5, y1 = c.y + 0.5;
      // [normal x, normal y, end 1 (x, y, corner height), end 2 (x, y, corner height)]
      const edges: [number, number, number, number, number, number, number, number][] = [
        [0, -1, x0, y0, nw, x1, y0, ne],
        [1, 0, x1, y0, ne, x1, y1, se],
        [0, 1, x1, y1, se, x0, y1, sw],
        [-1, 0, x0, y1, sw, x0, y0, nw],
      ];
      let wi = 0;
      if (c.bridge) {
        // The river under the deck, then beam edges along the deck's sides and flat posts down to the water.
        c.under!.set(at(x0, y0, WATER), at(x1, y0, WATER), at(x0, y1, WATER), 32, 32, d);
        for (const [nx, ny, ax, ay, , bx, by] of edges) {
          if (facesViewer(v, nx, ny) <= 1e-3 || wi > 1 || (c.alongX ? nx !== 0 : ny !== 0)) continue;
          if (tileAt(map, { x: c.x + nx, y: c.y + ny })?.bridge) continue; // inner seam of a wide deck
          const f = c.walls[2 * wi]!;
          c.walls[2 * wi + 1]!.hide();
          wi++;
          const k = (1 + ((screenSide(v, nx, ny) + 1) / 2) * (LIGHT_RIGHT - 1)) / LIGHT_RIGHT;
          const gv = Math.round(255 * k);
          f.size(8).setTint((gv << 16) | (gv << 8) | gv);
          f.set(at(ax, ay, c.h), at(bx, by, c.h), at(ax, ay, c.h - 0.5), 32, 8, d + 0.06);
          for (const [px, py] of [[ax, ay], [bx, by]] as const) {
            const P = at(px, py, c.h - 0.5), Q = at(px, py, WATER);
            g.fillStyle(0x553c27, 1).fillRect(Math.round(P.x - 1), P.y, 2, Math.max(0, Q.y - P.y));
          }
        }
        for (; wi < 2; wi++) { c.walls[2 * wi]!.hide(); c.walls[2 * wi + 1]!.hide(); }
      }
      for (const [nx, ny, ax, ay, ha, bx, by, hb] of edges) {
        if (facesViewer(v, nx, ny) <= 1e-3 || wi > 1) continue;
        const f = c.walls[2 * wi]!, body = c.walls[2 * wi + 1]!;
        wi++;
        const nb = tileAt(map, { x: c.x + nx, y: c.y + ny });
        const bottom = nb ? Math.max(BASE, this.host.drawH({ x: c.x + nx, y: c.y + ny }) - 0.5) : BASE;
        const wallTop = Math.min(ha, hb);
        if (wallTop <= bottom || c.kind === 'water' || c.kind === 'ford') { f.hide(); body.hide(); continue; }
        // Camera-relative light (Art kit3d.json): left face 1.0, right face 1.296, blended by yaw.
        const k = (1 + ((screenSide(v, nx, ny) + 1) / 2) * (LIGHT_RIGHT - 1)) / LIGHT_RIGHT;
        const gv = Math.round(255 * k);
        const levels = wallTop - bottom;
        const isMud = c.mud.has(`${nx},${ny}`);
        const lk = isMud ? `${MUD}_b` : c.lipKey, bk = isMud ? `${MUD}_b` : c.bodyKey;
        f.use(lk);
        body.use(bk);
        f.size(Math.max(1, Math.round(Math.min(1, levels) * 16))).setTint((gv << 16) | (gv << 8) | gv);
        f.set(at(ax, ay, wallTop), at(bx, by, wallTop), at(ax, ay, wallTop - 1), 32, 16, d);
        if (levels > 1) {
          body.size(Math.max(1, Math.round((levels - 1) * 16))).setTint((gv << 16) | (gv << 8) | gv);
          body.set(at(ax, ay, wallTop - 1), at(bx, by, wallTop - 1), at(ax, ay, wallTop - 2), 32, 16, d);
        } else body.hide();
        const A = at(ax, ay, wallTop), B = at(bx, by, wallTop);
        // Sloped top edge: fill the wedge between the wall top and the higher corner.
        if (ha !== hb) {
          const P = ha > hb ? at(ax, ay, ha) : at(bx, by, hb);
          g.fillStyle(shade(0x5a3e26, k * LIGHT_RIGHT), 1).fillTriangle(A.x, A.y, B.x, B.y, P.x, P.y);
        }
      }
      for (; wi < 2; wi++) { c.walls[2 * wi]!.hide(); c.walls[2 * wi + 1]!.hide(); }
      // Top.
      if (c.top) {
        if (c.bridge && c.alongX) c.top.set(NW, SW, NE, 32, 32, d + 0.1);
        else c.top.set(NW, NE, SW, 32, 32, d + 0.1);
      } else if (c.quads.length) {
        // Each quarter is a plane, so it's an affine image of its texture triangle: texel (0,0), (32,0) and (16,16).
        const ctr = at(c.x, c.y, c.corners.ridge ? c.h : (nw + ne + se + sw) / 4);
        // Quarter q's texture is the top rotated so its edge sits on texel row 0.
        const ends: [Vec, Vec, number, number][] = [[NW, NE, 0, -1], [NE, SE, 1, 0], [SE, SW, 0, 1], [SW, NW, -1, 0]];
        ends.forEach(([P, Q, nx, ny], q) => {
          const mu = { x: (Q.x - P.x) / 32, y: (Q.y - P.y) / 32 };
          const mv = { x: (ctr.x - P.x - 16 * mu.x) / 16, y: (ctr.y - P.y - 16 * mu.y) / 16 };
          const f = c.quads[q]!;
          f.set(P, { x: P.x + 32 * mu.x, y: P.y + 32 * mu.y }, { x: P.x + 32 * mv.x, y: P.y + 32 * mv.y }, 32, 32, d + 0.1);
          // Camera-relative slope light: a quarter tilted toward screen left is a little darker.
          const cornerH = [[nw, ne], [ne, se], [se, sw], [sw, nw]][q]!;
          const tilted = Math.max(...cornerH) < (c.corners.ridge ? c.h : (nw + ne + se + sw) / 4) || cornerH[0] !== cornerH[1];
          const gv = Math.round(255 * (tilted ? 0.9 + 0.1 * ((screenSide(v, nx, ny) + 1) / 2) : 1));
          (f.img as Phaser.GameObjects.Image).setTint((gv << 16) | (gv << 8) | gv);
        });
      } else {
        const ctr = at(c.x, c.y, c.corners.ridge ? c.h : (nw + ne + se + sw) / 4);
        const tri = (P: Vec, Q: Vec, f: number) => g.fillStyle(shade(c.colour, f), 1).fillTriangle(P.x, P.y, Q.x, Q.y, ctr.x, ctr.y);
        tri(NW, NE, 0.95); tri(NE, SE, 1.05); tri(SE, SW, 1.0); tri(SW, NW, 0.9);
        g.setDepth(d + 0.1);
      }
      const k = `${c.x},${c.y}`;
      // Overlays sit on the tile's own top, under anything nearer the viewer (same layer order as at rest).
      const o = c.over.clear().setDepth(d + 0.2).setVisible(true);
      // Foam where the river meets land (the 2D water frames' foam mask), at the water line.
      for (const [nx, ny] of c.foam) {
        const ex = c.x + nx / 2, ey = c.y + ny / 2;
        const wl = c.bridge ? WATER : c.h;
        const P = at(ex - ny / 2, ey + nx / 2, wl), Q = at(ex + ny / 2, ey - nx / 2, wl);
        o.lineStyle(2, 0xe4f1ee, 0.85).lineBetween(P.x, P.y, Q.x, Q.y);
      }
      if (dz.has(k)) {
        // Danger hatch (same idea as the 2D layer): diagonal strokes across the top, so it doesn't read as a terrain colour.
        o.fillStyle(0xc0392b, 0.12).fillPoints([NW, NE, SE, SW], true).lineStyle(1, 0xc0392b, 0.85);
        const lerp = (P: Vec, Q: Vec, t: number) => ({ x: P.x + (Q.x - P.x) * t, y: P.y + (Q.y - P.y) * t });
        for (let i = 1; i < 6; i++) {
          const t = i / 6;
          const P = t <= 0.5 ? lerp(NW, NE, t * 2) : lerp(NE, SE, t * 2 - 1);
          const Q = t <= 0.5 ? lerp(NW, SW, t * 2) : lerp(SW, SE, t * 2 - 1);
          o.lineBetween(P.x, P.y, Q.x, Q.y);
        }
      }
      if (hov && hov.x === c.x && hov.y === c.y) o.lineStyle(2, 0xf2d16b, 1).strokePoints([NW, NE, SE, SW], true);
    }
    // Overlays sit above every top in this test; the real build would interleave them per tile.
    this.overlay.setDepth(890);
    for (const pr of this.host.props()) {
      const p = at(pr.tile.x, pr.tile.y, pr.h);
      pr.img.setPosition(p.x, p.y + pr.dy).setDepth(swingDepth(v, pr.tile.x, pr.tile.y) * 10 + 0.5);
    }
    for (const u of this.host.units()) {
      const c = this.cols[u.pos.y * map.width + u.pos.x]!;
      const { nw, ne, se, sw } = c.corners;
      const feet = c.corners.ridge ? c.h : Math.min(c.h, (nw + ne + se + sw) / 4);
      u.place(at(u.pos.x, u.pos.y, feet), swingDepth(v, u.pos.x, u.pos.y) * 10 + 5);
    }
  }

  /** Tile under a world point while swinging: units first (32x56 box), then tops, nearest first. */
  pick(p: Vec): Point | null {
    const v = this.view;
    if (!v) return null;
    const at = (x: number, y: number, h: number) => swingPoint(v, x, y, h);
    const units = this.host.units().slice().sort((a, b) => swingDepth(v, b.pos.x, b.pos.y) - swingDepth(v, a.pos.x, a.pos.y));
    for (const u of units) {
      const c = at(u.pos.x, u.pos.y, this.host.drawH(u.pos));
      const top = u.down ? c.y - 14 : c.y - 54;
      if (Math.abs(p.x - c.x) <= 16 && p.y >= top && p.y <= c.y + 2) return { ...u.pos };
    }
    const cols = this.cols.slice().sort((a, b) => swingDepth(v, b.x, b.y) - swingDepth(v, a.x, a.y));
    for (const c of cols) {
      if (inPoly(p, swingSilhouette(v, c.x, c.y, c.h, c.corners))) return { x: c.x, y: c.y };
    }
    return null;
  }

  /** Hide everything but keep the objects, so the next swing starts without a build hitch. */
  hide(): void {
    for (const c of this.cols) { c.top?.hide(); c.under?.hide(); for (const w of [...c.walls, ...c.quads]) w.hide(); c.gfx.setVisible(false); c.over.setVisible(false); }
  }

  destroy(): void {
    for (const c of this.cols) { c.top?.destroy(); c.under?.destroy(); for (const w of [...c.walls, ...c.quads]) w.destroy(); c.gfx.destroy(); c.over.destroy(); }
    this.overlay.destroy();
    this.cols = [];
  }
}
