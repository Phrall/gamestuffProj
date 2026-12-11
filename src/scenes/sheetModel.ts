// Unit sheet content (gear spec E1, UX ui-revamp §4): pure, no Phaser, so tests can check it against the engine.
import { ABILITIES, ITEMS, STATUSES, VOWS, statSources, type SheetStatKey } from '../data';
import type { BattleState } from '../core/battle';
import { effectiveStats } from '../core/stats';
import type { Modifier, Unit } from '../core/types';
import { abilityName, t, vowName } from '../data/strings';

/** Which named status (gear spec D2) a modifier is, by the ability or item that applied it. */
const SOURCE_STATUS: Record<string, string> = {
  pinningArrow: 'pinned', hamstring: 'pinned',
  thornsnare: 'snared', 'item:brambleSeed': 'snared',
  kindle: 'burning', 'item:emberFlask': 'burning',
  torch: 'smoked', challenge: 'taunted',
  ward: 'warded', 'item:wardSalt': 'wardedSalt',
  brace: 'braced', holdTheLine: 'holdingLine',
  rend: 'bleeding', mark: 'marked', frenzy: 'frenzied', spite: 'spite', sanctuary: 'sanctuary', blessing: 'blessed',
};
/** ui16 icon frame per status id. */
const STATUS_ICON: Record<string, string> = { wardedSalt: 'status_warded', holdingLine: 'status_holdTheLine', blessed: 'status_rallied' };

export interface SheetStatus { id: string; name: string; kind: 'buff' | 'debuff'; icon: string | null; effect: string; left: string }
export interface SheetStatDelta { amount: number; cause: string; left: string }
export interface SheetStat { key: SheetStatKey; label: string; value: number; text: string; short: string; parts: string[]; deltas: SheetStatDelta[] }

const LABELS: Record<SheetStatKey, string> = { atk: 'Atk', mag: 'Mag', def: 'Def', res: 'Res', spd: 'Spd', move: 'Move', jump: 'Jump', eva: 'Eva', hit: 'Hit' };
const sign = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);

function statusId(m: Modifier): string | null {
  if (m.source.endsWith('Surge')) return m.source;
  if (m.status && STATUSES[m.status]) return m.status;
  return SOURCE_STATUS[m.source] ?? null;
}

/** The status's display name. Vow surges are named for the broken vow. */
export function modifierName(m: Modifier): string {
  if (m.source.endsWith('Surge')) return `${vowName(m.source.replace(/Surge$/, '') as keyof typeof VOWS)} surge`;
  const id = statusId(m);
  return id ? STATUSES[id]?.name ?? id : abilityName(m.source);
}

/** How long a modifier lasts, from the bearer's point of view. */
export function modifierLeft(state: BattleState, u: Unit, m: Modifier): string {
  if (m.dot) return `${m.dot.left} tick${m.dot.left === 1 ? '' : 's'}`;
  if (m.endsOn === 'battleEnd') return 'this battle';
  if (m.endsWithUnit !== u.id) {
    const by = state.units.find((x) => x.id === m.endsWithUnit);
    return `until ${by?.name ?? 'its caster'}'s turn`;
  }
  if (m.endsOn === 'turnEnd' && state.activeId === u.id) return 'ends this turn';
  return '1 turn';
}

function effectLine(state: BattleState, m: Modifier): string {
  const parts: string[] = [];
  if (m.dot) parts.push(`${sign(-m.dot.damage)} HP at turn start`);
  if (m.atk) parts.push(`Atk ${sign(m.atk)}`);
  if (m.hit) parts.push(`Hit ${sign(m.hit)}`);
  if (m.def) parts.push(`Def ${sign(m.def)}`);
  if (m.res) parts.push(`Res ${sign(m.res)}`);
  if (m.move) parts.push(`Move ${sign(m.move)}`);
  if (m.eva) parts.push(`Eva ${sign(m.eva)}`);
  if (m.vulnerable) parts.push(`takes +${m.vulnerable} damage`);
  if (m.thorns) parts.push(`melee attackers take ${m.thorns}`);
  if (m.damageTakenMult !== undefined && m.damageTakenMult < 1) parts.push(m.damageTakenMult === 0.5 ? 'takes half damage' : `takes ${Math.round(m.damageTakenMult * 100)}% damage`);
  if (m.allFront) parts.push('all sides count as front');
  if (m.guardReach) parts.push(`Guard reach ${sign(m.guardReach)}`);
  if (m.noWaitBonus) parts.push('next Wait gives no bonus CT');
  if (m.tauntBy) parts.push(`must attack ${state.units.find((x) => x.id === m.tauntBy)?.name ?? 'the challenger'}`);
  return parts.join(', ');
}

/** Named statuses on a unit, buffs first (UX §4: one 20 lp row each). */
export function sheetStatuses(state: BattleState, u: Unit): SheetStatus[] {
  const out = u.modifiers.map((m): SheetStatus => {
    const id = statusId(m) ?? m.source;
    const def = STATUSES[id];
    const debuff = def ? def.kind === 'debuff' : (m.move ?? 0) < 0 || !!m.vulnerable || !!m.dot || !!m.tauntBy || !!m.noWaitBonus;
    const iconId = STATUS_ICON[id] ?? (def ? `status_${id}` : null);
    return { id, name: modifierName(m), kind: debuff ? 'debuff' : 'buff', icon: iconId, effect: effectLine(state, m), left: modifierLeft(state, u, m) };
  });
  // UX slice battles §2: Yielding is a status too, until it flees.
  if (u.yielding && u.status === 'ok') out.push({ id: 'yielding', name: t('ui.yield.status'), kind: 'debuff', icon: 'status_yielding', effect: t('ui.yield.effect'), left: t('ui.yield.duration') });
  return [...out.filter((s) => s.kind === 'buff'), ...out.filter((s) => s.kind === 'debuff')];
}

/**
 * The nine derived stats with their sources and status deltas. The value is what the battle uses
 * (effectiveStats); the breakdown comes from statSources, the same path as deriveStats.
 */
export function sheetStats(state: BattleState, u: Unit): SheetStat[] {
  const eff = effectiveStats(state, u);
  const src = u.statClass && u.level !== undefined ? statSources(u.statClass, u.level, u.loadout ?? {}) : null;
  const deltas: Record<SheetStatKey, SheetStatDelta[]> = { atk: [], mag: [], def: [], res: [], spd: [], move: [], jump: [], eva: [], hit: [] };
  for (const m of u.modifiers) {
    for (const k of ['atk', 'hit', 'def', 'res', 'move'] as const) {
      if (m[k]) deltas[k].push({ amount: m[k]!, cause: modifierName(m), left: modifierLeft(state, u, m) });
    }
  }
  for (const id of new Set([...u.abilities, ...u.traits])) {
    const a = ABILITIES[id];
    if (a?.type === 'passive' && a.jump) deltas.jump.push({ amount: a.jump, cause: abilityName(id), left: 'passive' });
  }
  const vow = state.vows[u.id];
  if (vow?.vowId === 'mercy' && (vow.status === 'intact' || vow.status === 'fulfilled')) deltas.res.push({ amount: VOWS.mercy.whileSworn.res, cause: vowName('mercy'), left: 'while sworn' });
  if (u.moraleMove) deltas.move.push({ amount: u.moraleMove, cause: 'Morale', left: 'while it lasts' });
  const value: Record<SheetStatKey, number> = {
    atk: eff.atk, mag: eff.mag, def: eff.def, res: eff.res, spd: eff.spd, move: eff.move, jump: eff.jump, eva: eff.eva,
    hit: (u.base.hitBonus ?? 0) + eff.hit,
  };
  return (Object.keys(LABELS) as SheetStatKey[]).map((key) => {
    const s = src?.[key];
    const base = key === 'hit' ? u.base.hitBonus ?? 0 : u.base[key];
    // Gear and class values come first; when there's no breakdown (hand-written stats), just the base.
    const parts = s ? [...s.parts] : [`base ${base}`];
    return {
      key, label: LABELS[key], value: value[key], text: key === 'hit' ? sign(value[key]).replace('−', '-') : String(value[key]),
      short: s?.short ?? '', parts, deltas: deltas[key],
    };
  });
}

export interface SheetGear { slot: 'weapon' | 'armor' | 'accessory'; icon: string; name: string; note: string }

/** Equipment rows: worn items, or the class defaults when the unit has no loadout. */
export function sheetGear(u: Unit, defaults: { weapon: string; armor: string } | null): SheetGear[] {
  const row = (slot: SheetGear['slot'], id: string | null | undefined, fallback?: string): SheetGear | null => {
    const it = id ? ITEMS[id] : undefined;
    if (it) {
      const note = it.attrs ? Object.entries(it.attrs).map(([k, v]) => `+${v} ${k.toUpperCase()}`).join(' ') : it.perk?.oathstone ? 'saves a vow once' : (it.tier ?? 'common').replace(/^./, (c) => c.toUpperCase());
      return { slot, icon: slot === 'accessory' ? (it.perk?.oathstone ? 'oathstone' : 'accessory') : it.type ?? slot, name: it.name, note };
    }
    if (!fallback || fallback === 'none') return null;
    return { slot, icon: fallback, name: fallback.replace(/^./, (c) => c.toUpperCase()), note: 'Common' };
  };
  return [row('weapon', u.loadout?.weapon, defaults?.weapon), row('armor', u.loadout?.armor, defaults?.armor), row('accessory', u.loadout?.accessory)].filter((r): r is SheetGear => !!r);
}

/** ui16 icon per consumable. */
export const ITEM_ICON: Record<string, string> = { herbPoultice: 'poultice', smellingSalts: 'salts', gritTonic: 'gritTonic', emberFlask: 'emberFlask', wardSalt: 'wardSalt', brambleSeed: 'brambleSeed' };

/** Pouch slots, stacked by item: up to 3, with counts. */
export function sheetPouch(u: Unit): { id: string; name: string; icon: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const id of u.pouch) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].map(([id, count]) => ({ id, name: ITEMS[id]?.name ?? id, icon: ITEM_ICON[id] ?? 'item', count }));
}
