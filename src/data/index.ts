// Typed access to the Game Design data file. Design edits prototype-data.json;
// this file only reshapes it for the engine.
import raw from './prototype-data.json';
import slice from './slice-battles.json';
import gear from './gear.json';
import greywaterCrossing from './maps/greywaterCrossing.json';
import hollowRoad from './maps/hollowRoad.json';
import desertersWood from './maps/desertersWood.json';
import greywall from './maps/greywall.json';
import type { AbilityDef, Facing, GridMap, GroupDef, ObjectiveDef, Point, Prop, Stats, Tile, TileKind, TwistDef, VowId, WakeTrigger } from '../core/types';

export type Rules = typeof raw.rules;
export const RULES: Rules = raw.rules;
/** Slice battles 2-3 data (Game Design). Its stat classes, gear, abilities and vows extend the prototype's. */
export const SLICE = slice;
export const VOWS = { ...raw.vows, ...slice.vows };

interface RawStats { hp: number; atk: number; mag: number; def: number; res: number; spd: number; move: number; jump: number; eva: number }

// ---------- stats from class, level, attributes and gear (spec §19, v1.6) ----------

export type Attr = 'str' | 'vit' | 'dex' | 'agi' | 'int' | 'wil';
export type Attributes = Record<Attr, number>;
interface StatClass { base: Attributes; growthPerLevel: Attributes; move: number; jump: number; weapon: string; armor: string }
interface Weapon { atk?: number; mag?: number }
interface Armor { def: number; res: number; weight: number }

export const STAT_CLASSES = { ...raw.statClasses, ...slice.statClasses } as Record<string, StatClass>;
export const WEAPONS = { ...raw.weapons, ...slice.weapons } as Record<string, Weapon>;
export const ARMOR = { ...raw.armor, ...slice.armor } as Record<string, Armor>;
const ATTRS = raw.statRules.attributes as Attr[];

/** Attribute at level L = class base + floor(growth × (L − 1)). Growth is fixed, so no random level-ups. */
export function attributesAt(statClass: string, level: number): Attributes {
  const c = STAT_CLASSES[statClass];
  if (!c) throw new Error(`unknown stat class ${statClass}`);
  return Object.fromEntries(ATTRS.map((k) => [k, c.base[k] + Math.floor(c.growthPerLevel[k] * (level - 1))])) as Attributes;
}

// ---------- equipment and consumables (gear spec B, C, F) ----------

export type ItemSlot = 'weapon' | 'armor' | 'accessory' | 'consumable';
export interface ItemDef {
  id: string; name: string; slot: ItemSlot; type?: string; tier?: 'common' | 'fine' | 'masterwork';
  gear?: { atk?: number; mag?: number; def?: number; res?: number; weight?: number };
  attrs?: Partial<Attributes>;
  perk?: { grantsAbility?: string; jump?: number; hit?: number; oathstone?: boolean };
  use?: { range: number[]; target: 'ally' | 'enemy' | 'downedAlly' | 'self'; heal?: number; revivePct?: number; cleanse?: 'debuffs'; applyStatus?: string; thrown?: boolean };
  price: number;
}
/** Worn gear. Missing slots keep the stat class's default weapon and armor; no accessory by default. */
export interface Loadout { weapon?: string; armor?: string; accessory?: string | null }

export const ITEMS: Record<string, ItemDef> = Object.fromEntries((gear.items as ItemDef[]).map((i) => [i.id, i]));
export const CLASS_GEAR = gear.classGear as Record<string, { weapons: string[]; armor: string[] }>;
export const STATUSES = Object.fromEntries(gear.statuses.map((x) => [x.id, x])) as Record<string, (typeof gear.statuses)[number]>;

/** The item in a slot, checked against the slot and (for player classes) the class's allowed types (B2). */
function gearItem(statClass: string, slot: 'weapon' | 'armor' | 'accessory', id: string): ItemDef {
  const it = ITEMS[id];
  if (!it || it.slot !== slot) throw new Error(`${id} is not a ${slot}`);
  const allowed = slot === 'accessory' ? undefined : CLASS_GEAR[statClass]?.[slot === 'weapon' ? 'weapons' : 'armor'];
  if (allowed && !allowed.includes(it.type ?? '')) throw new Error(`${statClass} can't use ${it.name} (${it.type})`);
  return it;
}

/** Combat stats derived from attributes and gear (§19 table; gear spec F: accessories add attributes, perks add last). */
export function deriveStats(statClass: string, level: number, loadout: Loadout = {}): Stats {
  const c = STAT_CLASSES[statClass]!;
  const acc = loadout.accessory ? gearItem(statClass, 'accessory', loadout.accessory) : undefined;
  const base = attributesAt(statClass, level);
  const a = Object.fromEntries(ATTRS.map((k) => [k, base[k] + (acc?.attrs?.[k] ?? 0)])) as Attributes;
  const wi = loadout.weapon ? gearItem(statClass, 'weapon', loadout.weapon) : undefined;
  const ai = loadout.armor ? gearItem(statClass, 'armor', loadout.armor) : undefined;
  const w: Weapon | undefined = wi ? (wi.gear ?? {}) : WEAPONS[c.weapon];
  const ar: Armor | undefined = ai ? { def: ai.gear?.def ?? 0, res: ai.gear?.res ?? 0, weight: ai.gear?.weight ?? 0 } : ARMOR[c.armor];
  if (!w || !ar) throw new Error(`stat class ${statClass}: unknown gear ${c.weapon}/${c.armor}`);
  const perks = [wi, ai, acc].map((i) => i?.perk ?? {});
  const sum = (k: 'jump' | 'hit') => perks.reduce((n, p) => n + (p[k] ?? 0), 0);
  return {
    hp: 10 + 2 * a.vit,
    atk: a.str + (w.atk ?? 0),
    mag: a.int + (w.mag ?? 0),
    def: ar.def + Math.floor(a.vit / 5),
    res: ar.res + Math.floor(a.wil / 2),
    spd: 2 + Math.floor(a.agi / 2),
    move: c.move,
    jump: c.jump + sum('jump'),
    eva: Math.max(0, a.agi + Math.floor(a.dex / 2) - ar.weight),
    hitBonus: Math.floor(a.dex / 2) + sum('hit'),
  };
}

export type SheetStatKey = 'atk' | 'mag' | 'def' | 'res' | 'spd' | 'move' | 'jump' | 'eva' | 'hit';
/** One derived stat and where it comes from: a short inline source and a full breakdown (gear spec E1). */
export interface StatSource { value: number; short: string; parts: string[] }

/**
 * Where each derived stat comes from, on the same path as deriveStats, so the unit sheet can't drift from the
 * numbers the battle uses (a test checks value === deriveStats for every class, level and loadout).
 */
export function statSources(statClass: string, level: number, loadout: Loadout = {}): Record<SheetStatKey, StatSource> {
  const c = STAT_CLASSES[statClass]!;
  const acc = loadout.accessory ? gearItem(statClass, 'accessory', loadout.accessory) : undefined;
  const a = attributesAt(statClass, level);
  const at = (k: Attr) => a[k] + (acc?.attrs?.[k] ?? 0);
  const attr = (k: Attr) => `${k.toUpperCase()} ${at(k)}`;
  const accNote = (k: Attr) => (acc?.attrs?.[k] ? [`${k.toUpperCase()} ${at(k)} includes +${acc.attrs[k]} ${acc.name}`] : []);
  const wi = loadout.weapon ? gearItem(statClass, 'weapon', loadout.weapon) : undefined;
  const ai = loadout.armor ? gearItem(statClass, 'armor', loadout.armor) : undefined;
  const w: Weapon = wi ? (wi.gear ?? {}) : WEAPONS[c.weapon]!;
  const ar: Armor = ai ? { def: ai.gear?.def ?? 0, res: ai.gear?.res ?? 0, weight: ai.gear?.weight ?? 0 } : ARMOR[c.armor]!;
  const wName = (wi?.name ?? c.weapon).toLowerCase(), aName = (ai?.name ?? c.armor).toLowerCase();
  const perk = (k: 'jump' | 'hit') => [wi, ai, acc].filter((i) => i?.perk?.[k]).map((i) => ({ n: i!.perk![k]!, name: i!.name }));
  const join = (xs: string[]) => xs.filter(Boolean).join(' + ') || '0';
  const half = (k: Attr, d: number) => `${k.toUpperCase()} ${at(k)}/${d} → ${Math.floor(at(k) / d)}`;
  const src = (value: number, short: string, extra: string[] = []): StatSource => ({ value, short, parts: [short, ...extra] });
  const jumpPerks = perk('jump'), hitPerks = perk('hit');
  const evaRaw = at('agi') + Math.floor(at('dex') / 2) - ar.weight;
  return {
    atk: src(at('str') + (w.atk ?? 0), join([w.atk ? `${wName} ${w.atk}` : '', attr('str')]), accNote('str')),
    mag: src(at('int') + (w.mag ?? 0), join([w.mag ? `${wName} ${w.mag}` : '', attr('int')]), accNote('int')),
    def: src(ar.def + Math.floor(at('vit') / 5), join([ar.def ? `${aName} ${ar.def}` : '', half('vit', 5)]), accNote('vit')),
    res: src(ar.res + Math.floor(at('wil') / 2), join([ar.res ? `${aName} ${ar.res}` : '', half('wil', 2)]), accNote('wil')),
    spd: src(2 + Math.floor(at('agi') / 2), `2 + ${half('agi', 2)}`, accNote('agi')),
    move: src(c.move, `class ${c.move}`),
    jump: src(c.jump + jumpPerks.reduce((n, p) => n + p.n, 0), join([`class ${c.jump}`, ...jumpPerks.map((p) => `${p.name} ${p.n}`)])),
    eva: src(Math.max(0, evaRaw), `${attr('agi')} + ${half('dex', 2)}${ar.weight ? ` − ${aName} weight ${ar.weight}` : ''}`, [...accNote('agi'), ...accNote('dex')]),
    hit: src(Math.floor(at('dex') / 2) + hitPerks.reduce((n, p) => n + p.n, 0), join([half('dex', 2), ...hitPerks.map((p) => `${p.name} ${p.n}`)]), accNote('dex')),
  };
}

/** Abilities granted by gear perks. */
export function gearAbilities(loadout: Loadout = {}): string[] {
  return [loadout.weapon, loadout.armor, loadout.accessory].flatMap((id) => (id && ITEMS[id]?.perk?.grantsAbility ? [ITEMS[id]!.perk!.grantsAbility!] : []));
}

/** Re-derive a squad unit's stats for a loadout and give it a pouch (≤ 3 consumables, gear spec C1). */
export function equipUnit(u: UnitSetup, loadout: Loadout = {}, pouch: string[] = []): UnitSetup {
  if (!u.statClass || u.level === undefined) throw new Error(`${u.id} has no stat class and level to equip`);
  if (pouch.length > 3) throw new Error(`${u.id}: a pouch holds at most 3 items`);
  for (const id of pouch) if (ITEMS[id]?.slot !== 'consumable') throw new Error(`${id} is not a consumable`);
  const extra = gearAbilities(loadout).filter((a) => !u.abilities.includes(a));
  return {
    ...u, loadout, pouch: [...pouch], stats: deriveStats(u.statClass, u.level, loadout), abilities: [...u.abilities, ...extra],
    ...(loadout.accessory && ITEMS[loadout.accessory]?.perk?.oathstone ? { oathstone: true } : {}),
  };
}

/** A consumable as an ability, so preview, targeting, hit rolls and the AI share one path. Id: `item:<itemId>`. */
function itemAbility(it: ItemDef): AbilityDef {
  const u = it.use!;
  const st = u.applyStatus ? STATUSES[u.applyStatus] : undefined;
  const mods = (st?.mods ?? {}) as { def?: number; res?: number; move?: number };
  const tick = (st as { tick?: { hp: number }; duration?: { ticks?: number } } | undefined);
  const base: AbilityDef = { id: `item:${it.id}`, type: 'buff', range: u.range as [number, number], item: it.id };
  if (u.target === 'downedAlly') return { ...base, type: 'heal', revives: true, downedOnly: true, revivePct: u.revivePct };
  if (u.heal) return { ...base, type: 'heal', healFixed: u.heal };
  if (u.cleanse) return { ...base, type: 'buff', cleanse: u.cleanse };
  if (u.target === 'enemy') {
    return {
      ...base, type: 'debuff', thrown: !!u.thrown, melee: false,
      ...(tick?.tick ? { dot: { damage: -tick.tick.hp, turns: tick.duration?.ticks ?? 1 } } : {}),
      ...(mods.move ? { debuff: { move: mods.move, until: 'targetNextTurnEnd' as const } } : {}),
    };
  }
  return { ...base, type: 'buff', buff: { def: mods.def, res: mods.res, until: 'targetNextTurnStart' } };
}
export const ITEM_ABILITIES: Record<string, AbilityDef> = Object.fromEntries(
  Object.values(ITEMS).filter((i) => i.slot === 'consumable').map((i) => [`item:${i.id}`, itemAbility(i)]),
);

/** The raw data file, for tests that check derived stats against Design's written blocks. */
export const RAW_DATA = raw;

/** Design ruling on #83: these need a bow (or the Bowhand's sling), so a secondary can't fire them from a sword. */
const BOW_ABILITIES = new Set(['shoot', 'aimedShot', 'pinningArrow', 'volley', 'pointBlank']);
export const ABILITIES: Record<string, AbilityDef> = {
  ...Object.fromEntries(Object.entries({ ...raw.abilities, ...slice.abilities }).map(([id, a]) => [id, { id, ...(a as Omit<AbilityDef, 'id'>), ...(BOW_ABILITIES.has(id) ? { requiresWeapon: ['bow', 'sling'] } : {}) }])),
  ...ITEM_ABILITIES,
};

/** Classes with engine kits for the sim but no UI, art or player unlock yet (QA on PR 96). hasKit() keeps them off the class screen. Empty since the Act 1 classes went live. */
export const SIM_ONLY_CLASSES = new Set<string>([]);

export interface ClassData { id: string; name: string; stats: Stats; abilities: string[] }

export const CLASSES: Record<string, ClassData> = Object.fromEntries([
  ...Object.entries(raw.classes).map(([id, c]) => [id, { id, name: c.name, stats: { ...(c.stats as RawStats) }, abilities: c.abilities }]),
  // Slice oath classes: stats derive from the class and level like every unit (§19).
  ...Object.entries(slice.classes).map(([id, c]) => [id, { id, name: c.name, stats: deriveStats(id, c.level), abilities: c.abilities }]),
]);

export interface LegendEntry { kind: Tile['kind']; height: number; terrain?: string; road?: boolean }

/** Road codes (gear spec A2.4): R is a road at height 0; R1, R1.5 and so on give the height. */
function roadTile(c: string): Tile {
  return { kind: 'ground', height: c.length > 1 ? Number(c.slice(1)) : 0, road: true };
}

/** Parse a map. Mill Ford's codes (W water, X boulder, F ford, B bridge) apply unless `codes` gives a map's own legend. */
export function parseMap(m: { id: string; name: string; width: number; height: number; rows: string[]; codes?: Record<string, LegendEntry> }): GridMap {
  const tiles: Tile[] = [];
  if (m.rows.length !== m.height) throw new Error(`map ${m.id}: expected ${m.height} rows`);
  for (const row of m.rows) {
    const cells = row.trim().split(/\s+/);
    if (cells.length !== m.width) throw new Error(`map ${m.id}: row "${row}" is not ${m.width} wide`);
    for (const c of cells) {
      const l = m.codes?.[c];
      if (m.codes) {
        if (l) tiles.push({ kind: l.kind, height: l.height, ...(l.terrain && l.terrain !== l.kind ? { terrain: l.terrain } : {}), ...(l.road ? { road: true } : {}) });
        else if (/^R\d*(\.5)?$/.test(c)) tiles.push(roadTile(c));
        else if (Number.isInteger(Number(c) * 2)) tiles.push({ kind: 'ground', height: Number(c) });
        else throw new Error(`map ${m.id}: bad cell "${c}"`);
        continue;
      }
      if (c === 'W') tiles.push({ kind: 'water', height: 0 });
      else if (c === 'X') tiles.push({ kind: 'boulder', height: 0 });
      else if (c === 'F') tiles.push({ kind: 'ford', height: 0 });
      else if (c === 'B') tiles.push({ kind: 'ground', height: 1, bridge: true });
      else if (/^R\d*(\.5)?$/.test(c)) tiles.push(roadTile(c));
      else {
        const h = Number(c);
        if (!Number.isInteger(h * 2)) throw new Error(`map ${m.id}: bad cell "${c}"`);
        tiles.push({ kind: 'ground', height: h });
      }
    }
  }
  return { id: m.id, name: m.name, width: m.width, height: m.height, tiles };
}

export interface UnitSetup {
  id: string;
  name: string;
  team: 'player' | 'enemy';
  classId: string | null;
  leader: boolean;
  stats: Stats;
  abilities: string[];
  pos: { x: number; y: number };
  facing: Facing;
  ai?: { holdUntilWithin?: number; prefersHeight?: number; healBelow?: number };
  suggestedVow?: 'bulwark' | 'loneBlade' | null;
  /** Trait slot (job system §9.4). */
  traits?: string[];
  yieldBelow?: number;
  civilian?: boolean;
  escapeEdge?: Facing;
  prefers?: ('civilian' | 'backLine')[];
  /** Enemy group id (gear spec A2.2). */
  group?: string;
  /** Squad units: stat class and level, so gear can re-derive stats (gear spec F). */
  statClass?: string;
  level?: number;
  loadout?: Loadout;
  /** Consumables carried into battle (≤ 3). */
  pouch?: string[];
  /** Wearing an Oathstone (B4): the first vow break is prevented. */
  oathstone?: boolean;
  /** Job system A4: where the secondary class's actives start in the ability list (the action bar divider). */
  secondary?: { classId: string; from: number };
}

/** A spawn twist carries the units it brings in. */
export interface TwistSetup extends TwistDef { units: UnitSetup[] }

export interface BattleSetup {
  map: GridMap; units: UnitSetup[]; twists?: TwistSetup[]; groups?: GroupDef[]; objectives?: ObjectiveDef[]; vowGoals?: Partial<Record<VowId, number>>;
  /** Field maps: the deploy zones, and which zone each squad unit started in. */
  deployZones?: { id: string; tiles: Point[] }[];
  zoneOf?: Record<string, string>;
  /** Field maps: guest unit ids (always fielded, no vow choice). */
  guests?: string[];
}

export function millFordSetup(): BattleSetup {
  const units: UnitSetup[] = [];
  for (const p of raw.playerUnits) {
    const cls = CLASSES[p.class];
    if (!cls) throw new Error(`unknown class ${p.class}`);
    units.push({
      id: p.id, name: p.name, team: 'player', classId: p.class, leader: false,
      // §19: stats come from class + level + attributes + gear, derived at battle start.
      stats: deriveStats(p.class, p.level), abilities: [...cls.abilities], statClass: p.class, level: p.level,
      pos: { x: p.pos[0]!, y: p.pos[1]! }, facing: p.facing as Facing,
      suggestedVow: (p.suggestedVow ?? null) as UnitSetup['suggestedVow'],
    });
  }
  for (const e of raw.enemyUnits) {
    const ex = e as typeof e & { leader?: boolean; holdUntilWithin?: number; prefersHeight?: number; healBelow?: number };
    units.push({
      id: e.id, name: e.name, team: 'enemy', classId: null, leader: !!ex.leader,
      stats: deriveStats(e.statClass, e.level), abilities: [...e.abilities], statClass: e.statClass, level: e.level,
      pos: { x: e.pos[0]!, y: e.pos[1]! }, facing: e.facing as Facing,
      ai: { holdUntilWithin: ex.holdUntilWithin, prefersHeight: ex.prefersHeight, healBelow: ex.healBelow },
    });
  }
  return { map: parseMap(raw.map), units };
}

// ---------- slice battles 2-3 (vertical-slice-spec §5-6) ----------

export type SliceBattleId = keyof typeof slice.battles;
type SliceUnit = { id: string; name: string; statClass: string; level: number; pos: number[]; facing: string; abilities?: string[]; leader?: boolean; yieldBelow?: number; prefers?: string[]; escapeEdge?: string };

function sliceUnit(u: SliceUnit, team: 'player' | 'enemy', civilian = false): UnitSetup {
  return {
    id: u.id, name: u.name, team, classId: null, leader: !!u.leader,
    stats: deriveStats(u.statClass, u.level), abilities: [...(u.abilities ?? [])], statClass: u.statClass, level: u.level,
    pos: { x: u.pos[0]!, y: u.pos[1]! }, facing: u.facing as Facing,
    ...(u.yieldBelow !== undefined ? { yieldBelow: u.yieldBelow } : {}),
    ...(u.prefers ? { prefers: u.prefers as UnitSetup['prefers'] } : {}),
    ...(civilian ? { civilian: true, escapeEdge: u.escapeEdge as Facing } : {}),
  };
}

/** Battle 2 or 3 at the spec's squad level. The squad is the Mill Ford four in their prototype classes. */
export function sliceSetup(id: SliceBattleId, opts: { squadLevel?: number } = {}): BattleSetup {
  const b = slice.battles[id] as (typeof slice.battles)[SliceBattleId] & { overrides?: { pos: number[]; terrain: string }[] };
  const map = parseMap({ id, name: b.name, width: b.rows[0]!.split(' ').length, height: b.rows.length, rows: b.rows, codes: b.legend as Record<string, LegendEntry> });
  for (const o of b.overrides ?? []) map.tiles[o.pos[1]! * map.width + o.pos[0]!]!.terrain = o.terrain;
  const level = opts.squadLevel ?? b.squadLevel;
  const units: UnitSetup[] = b.squad.map((s) => {
    const p = raw.playerUnits.find((x) => x.id === s.id)!;
    const cls = CLASSES[p.class]!;
    return {
      id: p.id, name: p.name, team: 'player' as const, classId: p.class, leader: false,
      stats: deriveStats(p.class, level), abilities: [...cls.abilities], statClass: p.class, level,
      pos: { x: s.pos[0]!, y: s.pos[1]! }, facing: s.facing as Facing,
    };
  });
  for (const e of b.enemies as SliceUnit[]) units.push(sliceUnit(e, 'enemy'));
  for (const c of b.civilians as SliceUnit[]) units.push(sliceUnit(c, 'player', true));
  const twists = (b.twists as { id: string; firesAtTurn: number; announceTurnsAhead: number; effect: 'spawn'; units: SliceUnit[] }[])
    .map((t) => ({ ...t, units: t.units.map((u) => sliceUnit(u, 'enemy')) }));
  return { map, units, twists };
}

// ---------- field maps (gear spec A2-A3): Game Design's map JSON ----------

/** A legend entry in a field map. Codes take a height suffix (T1, Q1.5, F0); kind road is ground with road rules. */
interface FieldLegend { kind: TileKind | 'road'; terrain?: string; cost?: number; impassable?: boolean }
type Trigger = { turn: number } | { groupWiped: string } | { tile: { rows?: number[]; cols?: number[] } | number[][]; team?: string };
export interface FieldMap {
  name: string;
  squadLevel: number;
  size: number[];
  legend: Record<string, FieldLegend>;
  rows: string[];
  deployZones: { id: string; tiles: number[][] }[];
  deployMax?: number;
  groups: { id: string; awake?: boolean; wake?: { radius?: number; onDamage?: boolean; trigger?: Trigger[] } }[];
  enemies: (SliceUnit & { group?: string })[];
  props?: { id: string; pos: number[]; blocks: 'move' | 'none'; height: number }[];
  objectives?: { id: string; kind: ObjectiveDef['kind']; unit?: string; tiles?: number[][]; turns?: number; required?: boolean; anyOf?: string }[];
  /** Squad unit ids to field (default: the Mill Ford four), capped by deployMax. */
  squad?: string[];
  /** Deploy zone per unit id (default: main). */
  deploy?: Record<string, string>;
  /** Units always fielded on this map (e.g. a fifth unit), after the squad and within deployMax. */
  /** A class id ("warden"), or a named guest with its own id (Writer, Dec 3): {id: "hale", class: "warden", name: "Hale"}. */
  guests?: (string | { id: string; class: string; name?: string })[];
  /** Per-map vow goals, e.g. {"loneBlade": 2}. */
  vowGoals?: Partial<Record<VowId, number>>;
}

const pt = (p: number[]): Point => ({ x: p[0]!, y: p[1]! });

function fieldTile(code: string, legend: Record<string, FieldLegend>, where: string): Tile {
  const m = /^([A-Z]?)(\d+(?:\.5)?)?$/.exec(code);
  if (!m || (!m[1] && !m[2])) throw new Error(`${where}: bad cell "${code}"`);
  const height = m[2] ? Number(m[2]) : 0;
  if (!m[1]) return { kind: 'ground', height };
  const l = legend[m[1]];
  if (!l) throw new Error(`${where}: no legend entry for "${m[1]}"`);
  const kind: TileKind = l.kind === 'road' ? 'ground' : l.kind;
  return {
    kind, height,
    ...(l.terrain && l.terrain !== kind ? { terrain: l.terrain } : {}),
    ...(l.kind === 'road' ? { road: true } : {}),
    ...(l.terrain === 'bridge' ? { bridge: true } : {}),
    ...(l.cost && kind === 'ground' ? { cost: l.cost } : {}),
  };
}

/** Wake triggers: a tile trigger may name whole rows or columns ({rows: [from, to]}) instead of tiles. */
function fieldTrigger(t: Trigger, w: number, h: number): WakeTrigger {
  if (!('tile' in t)) return t;
  if (Array.isArray(t.tile)) return { tiles: t.tile.map(pt) };
  const [y0, y1] = t.tile.rows ?? [0, h - 1];
  const [x0, x1] = t.tile.cols ?? [0, w - 1];
  const tiles: Point[] = [];
  for (let y = y0!; y <= y1!; y++) for (let x = x0!; x <= x1!; x++) tiles.push({ x, y });
  return { tiles };
}

/**
 * A squad unit by id: one of the Mill Ford four in their prototype class, or an oath-class recruit by class id
 * (warden, duelist), all at the squad level.
 */
function squadUnit(id: string, level: number, pos: Point, guest?: { class: string; name?: string }): UnitSetup {
  if (guest) {
    const g = squadUnit(guest.class, level, pos);
    return { ...g, id, ...(guest.name ? { name: guest.name } : {}) };
  }
  const p = raw.playerUnits.find((x) => x.id === id);
  if (p) {
    const cls = CLASSES[p.class]!;
    return { id: p.id, name: p.name, team: 'player', classId: p.class, leader: false, stats: deriveStats(p.class, level), abilities: [...cls.abilities], pos, facing: 'N', statClass: p.class, level };
  }
  // A class id stands in for a unit of that class: the slice classes, and the base classes (sellsword, bowhand, hedgeMage).
  const c = (slice.classes as Record<string, { name: string; abilities: string[] }>)[id] ?? (raw.classes as Record<string, { name: string; abilities: string[] }>)[id];
  if (!c) throw new Error(`unknown squad unit ${id}`);
  return { id, name: c.name, team: 'player', classId: id, leader: false, stats: deriveStats(id, level), abilities: [...c.abilities], pos, facing: 'N', statClass: id, level };
}

type DeployRole = 'front' | 'ranged' | 'back';
/** Deploy role by class: melee front, bows ranged, mages (healers) back. */
export function deployRole(id: string): DeployRole {
  const cls = raw.playerUnits.find((x) => x.id === id)?.class ?? id;
  return cls === 'bowhand' ? 'ranged' : cls === 'hedgeMage' ? 'back' : 'front';
}

/** depth: how far a tile sits behind the zone's front line (along the axis pointing at the foes); off: how far from the zone's centre line. */
function deployAxes(zone: Point[], foes: Point[]): { depth: (t: Point) => number; off: (t: Point) => number } {
  const c = (ps: Point[], k: 'x' | 'y') => ps.reduce((a, p) => a + p[k], 0) / ps.length;
  const cx = c(zone, 'x'), cy = c(zone, 'y');
  const dx = foes.length ? c(foes, 'x') - cx : 0, dy = foes.length ? c(foes, 'y') - cy : -1;
  return Math.abs(dy) >= Math.abs(dx)
    ? { depth: (t) => (dy < 0 ? t.y : -t.y), off: (t) => Math.abs(t.x - cx) }
    : { depth: (t) => (dx < 0 ? t.x : -t.x), off: (t) => Math.abs(t.y - cy) };
}

/**
 * A field map battle. Each squad unit (default order: Maren, Tobin, Calla, Wren) takes the next free tile of
 * its deploy zone (main unless `deploy` says otherwise), front row first. At most deployMax units deploy.
 */
export function fieldSetup(f: FieldMap, opts: { squadLevel?: number; squad?: string[]; deploy?: Record<string, string> } = {}): BattleSetup {
  const [w, h] = f.size as [number, number];
  const tiles = f.rows.flatMap((row, y) => {
    const cells = row.trim().split(/\s+/);
    if (cells.length !== w) throw new Error(`${f.name} row ${y} is not ${w} wide`);
    return cells.map((c, x) => fieldTile(c, f.legend, `${f.name} (${x},${y})`));
  });
  if (f.rows.length !== h) throw new Error(`${f.name}: expected ${h} rows`);
  const props: Prop[] = (f.props ?? []).map((p) => ({ id: p.id, pos: pt(p.pos), blocks: p.blocks, height: p.height }));
  for (const p of props) {
    const t = tiles[p.pos.y * w + p.pos.x]!;
    if (p.blocks === 'move' && (t.kind === 'ground' || t.kind === 'ford' || t.kind === 'marsh')) tiles[p.pos.y * w + p.pos.x] = { ...t, kind: 'boulder' };
  }
  const map: GridMap = { id: f.name.replace(/\W+/g, '-').toLowerCase(), name: f.name, width: w, height: h, tiles, props };
  const level = opts.squadLevel ?? f.squadLevel;
  const zones = new Map(f.deployZones.map((z) => [z.id, z.tiles.map(pt).sort((a, b) => a.y - b.y || a.x - b.x)]));
  const mainId = zones.has('main') ? 'main' : f.deployZones[0]!.id;
  const deploy = { ...f.deploy, ...opts.deploy };
  for (const [id, zone] of Object.entries(deploy)) if (!zones.has(zone)) throw new Error(`${f.name}: unknown deploy zone ${zone} for ${id}`);
  const squad = opts.squad ?? f.squad ?? raw.playerUnits.map((p) => p.id);
  const guestDefs = new Map((f.guests ?? []).map((g) => (typeof g === 'string' ? [g, undefined] : [g.id, { class: g.class, name: g.name }])));
  const guests = [...guestDefs.keys()];
  const roleOf = (id: string) => deployRole(guestDefs.get(id)?.class ?? id);
  for (const [i, id] of [...squad, ...guests].entries()) if ([...squad, ...guests].indexOf(id) !== i) throw new Error(`${f.name}: unit ${id} is listed twice`);
  for (const id of [...squad, ...guests]) {
    const cls = guestDefs.get(id)?.class ?? id;
    if (!raw.playerUnits.some((p) => p.id === cls) && !(cls in slice.classes) && !(cls in raw.classes)) throw new Error(`unknown squad unit ${id}`);
  }
  const room = Math.max(0, (f.deployMax ?? Infinity) - guests.length);
  const ids = [...squad.slice(0, room), ...guests];
  // Role-based auto-deploy: within each zone, melee take the front row from the centre out, ranged the front
  // row from the edges in, healers the back row from the centre; anyone left takes the nearest free tile.
  const foes = f.enemies.map((e) => pt(e.pos));
  const spots = new Map<string, Point>();
  for (const [zone, free] of zones) {
    const members = ids.filter((id) => (deploy[id] ?? mainId) === zone);
    const { depth, off } = deployAxes(free, foes);
    const front = Math.min(...free.map(depth));
    const order: Record<DeployRole, (a: Point, b: Point) => number> = {
      front: (a, b) => depth(a) - depth(b) || off(a) - off(b),
      ranged: (a, b) => (depth(a) === front ? 0 : 1) - (depth(b) === front ? 0 : 1) || off(b) - off(a) || depth(a) - depth(b),
      back: (a, b) => depth(b) - depth(a) || off(a) - off(b),
    };
    const rank: DeployRole[] = ['front', 'ranged', 'back'];
    for (const id of [...members].sort((a, b) => rank.indexOf(roleOf(a)) - rank.indexOf(roleOf(b)))) {
      const spot = [...free].sort(order[roleOf(id)])[0];
      if (!spot) throw new Error(`${f.name}: no free tile in deploy zone ${zone} for ${id}`);
      free.splice(free.indexOf(spot), 1);
      spots.set(id, spot);
    }
  }
  const units: UnitSetup[] = ids.map((id) => squadUnit(id, level, spots.get(id)!, guestDefs.get(id)));
  for (const e of f.enemies) units.push({ ...sliceUnit(e, 'enemy'), ...(e.group ? { group: e.group } : {}) });
  const groups: GroupDef[] = f.groups.map((g) => ({
    id: g.id, awake: g.awake,
    wakeRadius: g.wake?.radius, wakeOnDamage: g.wake?.onDamage,
    triggers: (g.wake?.trigger ?? []).map((t) => fieldTrigger(t, w, h)),
  }));
  const objectives: ObjectiveDef[] = (f.objectives ?? []).map((o) => ({
    id: o.id, kind: o.kind, tiles: (o.tiles ?? []).map(pt), required: o.required ?? false,
    ...(o.unit ? { unit: o.unit } : {}), ...(o.turns ? { turns: o.turns } : {}), ...(o.anyOf ? { anyOf: o.anyOf } : {}),
  }));
  const deployZones = f.deployZones.map((z) => ({ id: z.id, tiles: z.tiles.map(pt) }));
  const zoneOf = Object.fromEntries(ids.map((id) => [id, deploy[id] ?? mainId]));
  return { map, units, groups, objectives, deployZones, zoneOf, guests, ...(f.vowGoals ? { vowGoals: f.vowGoals } : {}) };
}

// ---------- battle picker (UX big-maps §6) ----------

/** Game Design's field maps, as shipped in the game. */
/** Greywall (Design battle 8): one terrain, two route blocks picked before the battle. */
export type GreywallRoute = 'breach' | 'defend';
export const GREYWALL_ROUTES: GreywallRoute[] = ['breach', 'defend'];
export function greywallMap(route: GreywallRoute): FieldMap {
  const { routes, ...shared } = greywall as unknown as { routes: Record<GreywallRoute, Partial<FieldMap>> } & Partial<FieldMap>;
  return { ...shared, ...routes[route] } as FieldMap;
}

export const FIELD_MAPS = { greywaterCrossing: greywaterCrossing as unknown as FieldMap, hollowRoad: hollowRoad as unknown as FieldMap, desertersWood: desertersWood as unknown as FieldMap, greywall: greywallMap('breach') };
export type BattleId = 'millFord' | SliceBattleId | keyof typeof FIELD_MAPS;

export interface BattleInfo {
  id: BattleId;
  name: string;
  /** Size tier as the picker shows it, e.g. "Field 16×16". */
  tier: string;
  /** Enemy level. */
  level: number;
  /** Playable in the game yet. */
  playable: boolean;
}

const tierOf = (w: number) => (w >= 20 ? `Set piece ${w}×${w}` : w >= 16 ? `Field ${w}×${w}` : `Skirmish ${w}×${w}`);

/** Squad per field map: Hollow Road was balanced with the Warden as a fifth (Design, Dec 2). */
export const FIELD_SQUAD: Partial<Record<keyof typeof FIELD_MAPS, string[]>> = {
  hollowRoad: ['maren', 'tobin', 'calla', 'wren'],
  // Design (Dec 10): battle 6 has Hale as guest Warden, like battles 4 and 5, until a recruit system exists.
  desertersWood: ['maren', 'tobin', 'calla', 'wren'],
  greywall: ['maren', 'tobin', 'calla', 'wren', 'warden'],
};

/** Campaign order (campaign-maps-plan.md); the slice JSON and FIELD_MAPS key order doesn't decide it. */
export const BATTLE_ORDER: BattleId[] = ['millFord', 'ashfordGreen', 'saltmarshChapel', 'greywaterCrossing', 'hollowRoad', 'desertersWood', 'ashfordBurns', 'greywall'];
/** Battles with data for the sims and tuning but no art or campaign hook-up yet: greyed in the picker. */
const DRAFT = new Set(['ashfordBurns', 'greywall']);

export const BATTLES: BattleInfo[] = ([
  { id: 'millFord', name: raw.map.name, tier: tierOf(raw.map.width), level: Math.max(...raw.enemyUnits.map((e) => e.level)), playable: true },
  ...(Object.keys(slice.battles) as SliceBattleId[]).map((id) => {
    const b = slice.battles[id];
    return { id, name: b.name, tier: tierOf(b.rows[0]!.split(' ').length), level: Math.max(...(b.enemies as SliceUnit[]).map((e) => e.level)), playable: !DRAFT.has(id) };
  }),
  ...(Object.keys(FIELD_MAPS) as (keyof typeof FIELD_MAPS)[]).map((id) => {
    const f = FIELD_MAPS[id];
    return { id, name: f.name, tier: tierOf(f.size[0]!), level: Math.max(...f.enemies.map((e) => e.level)), playable: !DRAFT.has(id) };
  }),
] as BattleInfo[]).sort((a, b) => BATTLE_ORDER.indexOf(a.id) - BATTLE_ORDER.indexOf(b.id));

export function isBattleId(id: string | null | undefined): id is BattleId {
  return !!id && BATTLES.some((b) => b.id === id);
}

/** The setup for a battle by id. */
export function battleSetup(id: BattleId, opts: { deploy?: Record<string, string> } = {}): BattleSetup {
  if (id === 'millFord') return millFordSetup();
  if (id in FIELD_MAPS) {
    const k = id as keyof typeof FIELD_MAPS;
    return fieldSetup(FIELD_MAPS[k], { ...(FIELD_SQUAD[k] ? { squad: FIELD_SQUAD[k] } : {}), ...(opts.deploy ? { deploy: opts.deploy } : {}) });
  }
  return sliceSetup(id as SliceBattleId);
}
