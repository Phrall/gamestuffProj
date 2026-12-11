// Player-facing text, owned by Writing (src/data/strings/*.json; generator in project files).
// Lookups are dotted paths, e.g. t('ui.vows.bulwark.summary', { goal: 1, breakRadius: 3 }).
import en from './strings/millford.en.json';
import gearBattles from './strings/gearBattles.en.json';
import sliceAbilities from './strings/sliceAbilities.en.json';
import sliceBattles from './strings/sliceBattles.en.json';
import { ABILITIES, RULES, SLICE, VOWS } from './index';


type Tree = { [k: string]: string | string[] | Tree | Tree[] };
/** Later files fill in keys the Mill Ford file doesn't have (speakers, ui, scenes); Mill Ford wins any clash. */
function merge(a: Tree, b: Tree): Tree {
  const out: Tree = { ...b };
  for (const [k, v] of Object.entries(a)) {
    const o = out[k];
    out[k] = v && o && typeof v === 'object' && typeof o === 'object' && !Array.isArray(v) && !Array.isArray(o) ? merge(v as Tree, o as Tree) : v;
  }
  return out;
}
const STRINGS = merge(merge(merge(en as unknown as Tree, gearBattles as unknown as Tree), sliceBattles as unknown as Tree), sliceAbilities as unknown as Tree);

/** The raw value at a dotted path (string, array or subtree), or undefined. */
export function lookup(path: string): unknown {
  let cur: unknown = STRINGS;
  for (const part of path.split('.')) {
    if (cur && typeof cur === 'object' && part in (cur as object)) cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

/** Fill {placeholders}; unknown ones are left as-is so a missing param is visible, not silent. */
export function format(s: string, params: Record<string, string | number> = {}): string {
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** A string at a path, formatted. Falls back to the path itself so missing keys show up in play. */
export function t(path: string, params?: Record<string, string | number>): string {
  const v = lookup(path);
  return typeof v === 'string' ? format(v, params) : path;
}

/** One of a bark's lines, picked with the given random function (pass the battle RNG for replays). */
export function bark(unitId: string, kind: string, rand: () => number): string | null {
  const lines = lookup(`barks.${unitId}.${kind}`);
  if (!Array.isArray(lines) || !lines.length) return null;
  return String(lines[Math.floor(rand() * lines.length) % lines.length]);
}

/** Scene lines (pre-battle, post-battle) in order. */
export function scene(id: string): { id: string; speaker: string; text: string }[] {
  const s = (STRINGS.scenes as Record<string, unknown> | undefined)?.[id];
  return Array.isArray(s) ? (s as { id: string; speaker: string; text: string }[]) : [];
}

export const STRINGS_META = { version: String(en.version), dataVersion: String(en.dataVersion) };

// ---------- params from the data file (Writing's _params map) ----------

type Params = Record<string, string | number>;
const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));

/** Placeholders for ui.vows.<vowId>.* and ui.reckoning.detail.<vowId>.*. */
export function vowParams(vowId: string, n = 0): Params {
  const v = (VOWS as Record<string, Record<string, unknown>>)[vowId] ?? {};
  const kept = (v.kept ?? {}) as { resolve?: number };
  const broken = (v.broken ?? {}) as { shadow?: number; surge?: { atk?: number; move?: number; hit?: number } };
  const ws = (v.whileSworn ?? {}) as { atkWhenAlone?: number; res?: number };
  // Mercy (Writing's _params): the slice Raiders' yield threshold as a percent.
  const yieldBelow = Object.values(SLICE.battles).flatMap((b) => b.enemies as { yieldBelow?: number }[]).find((e) => e.yieldBelow !== undefined)?.yieldBelow ?? 0;
  return {
    n, goal: v.goal as number,
    breakRadius: VOWS.bulwark.breakRadius, guardRadius: VOWS.bulwark.guardRadius,
    resolve: kept.resolve ?? 0, shadow: broken.shadow ?? 0,
    oathClass: String(v.oathClass ?? ''), shadowClass: String(v.shadowClass ?? ''),
    morale: RULES.morale.events.vowFulfilled, moraleBroken: signed(RULES.morale.events.vowBroken),
    surgeAtk: broken.surge?.atk ?? 0, surgeMove: broken.surge?.move ?? 0, surgeHit: broken.surge?.hit ?? 0,
    atkWhenAlone: ws.atkWhenAlone ?? 0,
    res: ws.res ?? 0, yieldPct: Math.round(yieldBelow * 100),
  };
}

/** Placeholders for ui.abilities.<id>.tooltip. `mag` is the caster's Mag, for Mend's heal. */
export function abilityParams(id: string, mag = 0): Params {
  const a = ABILITIES[id] as unknown as Record<string, unknown> | undefined;
  if (!a) return {};
  const range = (a.range as [number, number] | undefined) ?? [0, 0];
  const extra = { ...(a.buff as object), ...(a.debuff as object) } as Record<string, unknown>;
  const out: Params = {
    range: range[0] === range[1] ? String(range[0]) : `${range[0]}-${range[1]}`,
    rangeMax: range[1], cd: (a.cd as number) ?? 0,
    heal: RULES.heal.base + Math.floor(mag / RULES.heal.magDivisor),
  };
  for (const k of ['def', 'res', 'move', 'jump', 'hitBonus', 'push', 'blockedBonus', 'fallMinDrop', 'morale']) {
    const val = (extra[k] ?? a[k]) as number | undefined;
    if (typeof val === 'number') out[k] = id === 'thornsnare' && k === 'move' ? signed(val) : Math.abs(val);
  }
  // Slice abilities (Writing's slice-strings): Ember's burn and Measured Cut's lone-fighter bonus.
  const dot = a.dot as { damage: number; turns: number } | undefined;
  if (dot) { out.dot = dot.damage; out.turns = dot.turns; }
  if (typeof a.hitBonusAlone === 'number') out.hitBonus = a.hitBonusAlone;
  // Act 1 classes (Writing's slice-strings v0.15).
  out.rangeMin = range[0];
  if (typeof a.power === 'number') out.power = a.power;
  for (const k of ['atk', 'hit', 'eva', 'thorns', 'hpCost', 'hpCostPct', 'ctOnKill']) {
    const val = (extra[k] ?? a[k]) as number | undefined;
    if (typeof val === 'number') out[k] = Math.abs(val);
  }
  if (typeof a.ctOnKill === 'number') out.ct = a.ctOnKill;
  if (typeof extra.vulnerable === 'number') out.vuln = extra.vulnerable;
  if (dot) { out.bleed = dot.damage; out.ticks = dot.turns; }
  const surge = a.surge as { atk?: number; move?: number } | undefined;
  if (surge) { out.atk = surge.atk ?? 0; out.move = surge.move ?? 0; }
  const below = a.bonusPowerBelowPct as { pct: number; power: number } | undefined;
  if (below) { out.pct = below.pct; out.bonus = below.power; }
  if (typeof a.executeBelowPct === 'number') out.pct = a.executeBelowPct;
  if (typeof a.healFixed === 'number') out.heal = a.healFixed;
  const step = (a.atkPerMissingHp25 ?? a.atkPerDefeat) as number | undefined;
  if (typeof step === 'number') { out.step = step; out.max = (a.cap as number) ?? step; }
  const near = (a.healOnNearbyDefeat ?? a.slowReviveCountdown) as { radius: number; hp?: number; everyNthTurn?: number } | undefined;
  if (near) { out.radius = near.radius; if (near.hp !== undefined) { out.hp = near.hp; out.heal = near.hp; } if (near.everyNthTurn !== undefined) out.nth = near.everyNthTurn; }
  return out;
}

/** Placeholders for ui.morale.<tier>.tooltip. */
export function moraleParams(tier: string): Params {
  const tt = RULES.morale.tiers.find((x) => x.name.toLowerCase() === tier.toLowerCase());
  return tt ? { hit: signed(tt.hit), move: signed(tt.move), dmgPct: Math.round(tt.dmg * 100) } : {};
}

/** Display names. */
export const unitName = (id: string, fallback = id): string => (lookup(`ui.units.${id}.name`) as string | undefined) ?? fallback;

/** A unit's name in a given battle: the map's named leader or guest (Writing, gear-battles strings), else unitName. */
export function battleUnitName(battle: string, u: { id: string; classId: string | null; name: string }): string {
  const leader = lookup(`battles.${battle}.leader.${u.id}.name`);
  if (typeof leader === 'string') return leader;
  const guests = lookup(`battles.${battle}.guest`) as Record<string, { name: string; classId?: string }> | undefined;
  const g = guests && Object.values(guests).find((x) => x.classId && x.classId === u.classId && u.id === u.classId);
  return g?.name ?? unitName(u.id, u.name);
}

/** An enemy group's display name (wake banner, Next group). */
export const groupName = (battle: string, id: string): string => (lookup(`battles.${battle}.groups.${id}`) as string | undefined) ?? id.replace(/([A-Z])/g, ' $1').toLowerCase().replace(/^./, (c) => c.toUpperCase());

/** A battle string if Writing has one (objective.plate, objective.picker, ...). */
export const battleText = (battle: string, path: string): string | undefined => lookup(`battles.${battle}.${path}`) as string | undefined;
export const unitShort = (id: string, fallback = id): string => (lookup(`ui.units.${id}.shortName`) as string | undefined) ?? fallback;
export const abilityName = (id: string): string => (lookup(`ui.abilities.${id}.name`) as string | undefined) ?? id;
export const abilityShort = (id: string): string => (lookup(`ui.abilities.${id}.shortName`) as string | undefined) ?? abilityName(id);
export const vowName = (id: string): string => (lookup(`ui.vows.${id}.name`) as string | undefined) ?? id;
