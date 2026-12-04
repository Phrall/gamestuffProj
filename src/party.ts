// The party between battles (UX ui-revamp §5 and §10, Design gear-acquisition-spec v1): worn gear, pouches,
// shared stock and crowns. Pure functions over a plain object, saved in this browser's localStorage.
import { CLASS_GEAR, deriveStats, equipUnit, ITEMS, STAT_CLASSES, STATUSES, type BattleSetup, type ItemDef, type Loadout } from './data';
import raw from './data/prototype-data.json';
import economy from './data/economy.json';
import { t } from './data/strings';
import type { Stats } from './core/types';
import { escapeReward, type BattleState } from './core/battle';

const KEY = 'oathbound.party.v1';
/** The spent Oathstone (junk): kept in stock, can't be worn. */
export const CRACKED = 'crackedOathstone';

export type GearSlot = 'weapon' | 'armor' | 'accessory';
export const GEAR_SLOTS: GearSlot[] = ['weapon', 'armor', 'accessory'];
export interface Worn { weapon: string; armor: string; accessory: string | null }
export interface Party {
  crowns: number;
  worn: Record<string, Worn>;
  pouches: Record<string, string[]>;
  /** Items owned and not worn or pouched. Common weapons and armour are unlimited and never counted. */
  stock: Record<string, number>;
  /** Battles whose purse and loot have been paid (first win only, so replays can't farm crowns). */
  claimed: string[];
}

export interface RosterUnit { id: string; name: string; statClass: string }
export const ROSTER: RosterUnit[] = raw.playerUnits.map((p) => ({ id: p.id, name: p.name, statClass: p.class }));
export const rosterUnit = (id: string): RosterUnit | undefined => ROSTER.find((r) => r.id === id);

const classDefaults = (statClass: string): Worn => {
  const c = STAT_CLASSES[statClass]!;
  return { weapon: c.weapon, armor: c.armor, accessory: null };
};

export function defaultParty(): Party {
  return {
    crowns: 0,
    worn: Object.fromEntries(ROSTER.map((r) => [r.id, classDefaults(r.statClass)])),
    pouches: Object.fromEntries(ROSTER.map((r) => [r.id, []])),
    stock: {},
    claimed: [],
  };
}

/** A party read back from storage, with unknown items dropped and missing units given their defaults. */
export function cleanParty(x: Partial<Party> | null | undefined): Party {
  const d = defaultParty();
  if (!x || typeof x !== 'object') return d;
  const okWear = (r: RosterUnit, slot: GearSlot, id: unknown): boolean => {
    const it = typeof id === 'string' ? ITEMS[id] : undefined;
    return !!it && it.slot === slot && allowed(r.statClass, it);
  };
  const worn = Object.fromEntries(ROSTER.map((r) => {
    const w = x.worn?.[r.id];
    const def = d.worn[r.id]!;
    return [r.id, {
      weapon: okWear(r, 'weapon', w?.weapon) ? w!.weapon : def.weapon,
      armor: okWear(r, 'armor', w?.armor) ? w!.armor : def.armor,
      accessory: okWear(r, 'accessory', w?.accessory) ? w!.accessory! : null,
    }];
  }));
  const pouches = Object.fromEntries(ROSTER.map((r) => [r.id, (x.pouches?.[r.id] ?? []).filter((id) => ITEMS[id]?.slot === 'consumable').slice(0, 3)]));
  const stock = Object.fromEntries(Object.entries(x.stock ?? {}).filter(([id, n]) => (ITEMS[id] || id === CRACKED) && Number.isInteger(n) && n > 0));
  return { crowns: Math.max(0, Math.floor(Number(x.crowns) || 0)), worn, pouches, stock, claimed: Array.isArray(x.claimed) ? x.claimed.filter((s) => typeof s === 'string') : [] };
}

export function loadParty(): Party {
  try { return cleanParty(JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Party>); } catch { return defaultParty(); }
}

export function saveParty(p: Party): void {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private mode: the party just doesn't persist */ }
}

const clone = (p: Party): Party => JSON.parse(JSON.stringify(p)) as Party;

// ---------- items ----------

/** Common weapons and armour: the squad always has them (gear-acquisition §4), so they're never counted. */
export const unlimited = (it: ItemDef): boolean => (it.slot === 'weapon' || it.slot === 'armor') && (it.tier ?? 'common') === 'common';

export function allowed(statClass: string, it: ItemDef): boolean {
  if (it.slot === 'accessory') return true;
  if (it.slot !== 'weapon' && it.slot !== 'armor') return false;
  const types = CLASS_GEAR[statClass]?.[it.slot === 'weapon' ? 'weapons' : 'armor'];
  return !types || types.includes(it.type ?? '');
}

/** Placeholders for the Writer's item strings (gearBattles _params "items.*"). */
export function itemParams(it: ItemDef): Record<string, number> {
  const p: Record<string, number> = { price: it.price, sell: Math.floor(it.price * economy.sellRate) };
  for (const [k, v] of Object.entries(it.gear ?? {})) p[k] = v;
  for (const [k, v] of Object.entries(it.attrs ?? {})) p[k] = v;
  if (it.perk?.hit) p.hit = it.perk.hit;
  if (it.perk?.jump) p.jump = it.perk.jump;
  if (it.use?.heal) p.heal = it.use.heal;
  if (it.use?.revivePct) p.revivePct = it.use.revivePct;
  if (it.use?.range) { p.rangeMin = it.use.range[0]!; p.rangeMax = it.use.range[1]!; }
  // Status-based items read the status (Writing's _params): Ward Salt's mods, Ember Flask's burn, Bramble Seed's snare.
  const st = it.use?.applyStatus ? STATUSES[it.use.applyStatus] as { mods?: Record<string, number>; tick?: { hp?: number }; duration?: { ticks?: number } } | undefined : undefined;
  if (st?.mods) for (const [k, v] of Object.entries(st.mods)) p[k] = Math.abs(v);
  if (st?.tick?.hp) p.burn = -st.tick.hp;
  if (st?.duration?.ticks) p.burnTicks = st.duration.ticks;
  // Accessory tooltips cite the derived-stat rules (2, 5, 2, 2, 2).
  Object.assign(p, { hpPerVit: 2, defVitDiv: 5, hitDexDiv: 2, spdAgiDiv: 2, resWilDiv: 2 }, p);
  return p;
}

const str = (path: string, fallback: string, params?: Record<string, string | number>): string => {
  const s = t(path, params);
  return s === path ? fallback : s;
};
export const itemName = (id: string): string => str(`items.${id}.name`, ITEMS[id]?.name ?? id);
export const itemEffect = (id: string): string => (ITEMS[id] ? str(`items.${id}.effect`, '', itemParams(ITEMS[id]!)) : str(`items.${id}.effect`, ''));
export const itemTooltip = (id: string): string => (ITEMS[id] ? str(`items.${id}.tooltip`, '', itemParams(ITEMS[id]!)) : str(`items.${id}.tooltip`, '', { sell: 0 }));

const TIER_RANK: Record<string, number> = { masterwork: 0, fine: 1, common: 2 };

// ---------- equipment ----------

export interface EquipRow {
  id: string; item: ItemDef; equipped: boolean;
  /** Other units wearing it. */
  wornBy: string[];
  /** Unworn copies in stock; null for unlimited commons. */
  count: number | null;
}

/** The list for a slot: allowed items the party has, the equipped one first, then Masterwork, Fine, Common, then name. */
export function equipRows(p: Party, unitId: string, slot: GearSlot): EquipRow[] {
  const r = rosterUnit(unitId)!;
  const mine = p.worn[unitId]?.[slot] ?? null;
  const rows: EquipRow[] = [];
  for (const it of Object.values(ITEMS)) {
    if (it.slot !== slot || !allowed(r.statClass, it)) continue;
    const wornBy = ROSTER.filter((o) => o.id !== unitId && p.worn[o.id]?.[slot] === it.id).map((o) => o.id);
    const count = unlimited(it) ? null : p.stock[it.id] ?? 0;
    const equipped = mine === it.id;
    if (!equipped && count === 0 && !wornBy.length) continue;
    rows.push({ id: it.id, item: it, equipped, wornBy, count });
  }
  return rows.sort((a, b) => Number(b.equipped) - Number(a.equipped) || TIER_RANK[a.item.tier ?? 'common']! - TIER_RANK[b.item.tier ?? 'common']! || itemName(a.id).localeCompare(itemName(b.id)));
}

/** The unit an item would be taken from (no copy in stock, worn by someone else), or null. */
export function takesFrom(p: Party, unitId: string, slot: GearSlot, id: string | null): string | null {
  if (!id || p.worn[unitId]?.[slot] === id) return null;
  const it = ITEMS[id]!;
  if (unlimited(it) || (p.stock[id] ?? 0) > 0) return null;
  return ROSTER.find((o) => o.id !== unitId && p.worn[o.id]?.[slot] === id)?.id ?? null;
}

/** Wear an item (null takes the accessory off). The old item goes back to stock; one worn by another unit is taken off them. */
export function equip(p: Party, unitId: string, slot: GearSlot, id: string | null): Party {
  const r = rosterUnit(unitId);
  if (!r) throw new Error(`${unitId} isn't in the party`);
  const cur = p.worn[unitId]![slot];
  if (cur === id) return p;
  if (id === null && slot !== 'accessory') throw new Error(`a ${slot} can't be left empty`);
  const it = id ? ITEMS[id] : undefined;
  if (id && (!it || it.slot !== slot || !allowed(r.statClass, it))) throw new Error(`${r.name} can't wear ${id} as ${slot}`);
  const q = clone(p);
  if (it && !unlimited(it)) {
    if ((q.stock[it.id] ?? 0) > 0) q.stock[it.id]! -= 1;
    else {
      const from = takesFrom(p, unitId, slot, it.id);
      if (!from) throw new Error(`the party has no ${it.id}`);
      const def = classDefaults(rosterUnit(from)!.statClass);
      (q.worn[from] as unknown as Record<GearSlot, string | null>)[slot] = slot === 'accessory' ? null : def[slot];
    }
    if (q.stock[it.id] === 0) delete q.stock[it.id];
  }
  if (cur && !unlimited(ITEMS[cur]!)) q.stock[cur] = (q.stock[cur] ?? 0) + 1;
  (q.worn[unitId] as unknown as Record<GearSlot, string | null>)[slot] = id;
  return q;
}

const MAIN_STAT: Record<string, string> = { sellsword: 'str', warden: 'str', duelist: 'str', bowhand: 'dex', hedgeMage: 'int' };

/** UX §10 Best for slot: weapon by Atk (Mag for the Hedge Mage), armour by Def + Res − weight, accessory by the class's main stat. Never the Oathstone; ties go to an item nobody else wears. */
export function bestFor(p: Party, unitId: string, slot: GearSlot): string | null {
  const r = rosterUnit(unitId)!;
  const score = (it: ItemDef): number => {
    if (slot === 'weapon') return r.statClass === 'hedgeMage' ? it.gear?.mag ?? 0 : it.gear?.atk ?? 0;
    if (slot === 'armor') return (it.gear?.def ?? 0) + (it.gear?.res ?? 0) - (it.gear?.weight ?? 0);
    return (it.attrs as Record<string, number> | undefined)?.[MAIN_STAT[r.statClass] ?? 'str'] ?? 0;
  };
  const rows = equipRows(p, unitId, slot).filter((x) => !x.item.perk?.oathstone);
  const free = (x: EquipRow) => x.equipped || x.count === null || x.count > 0;
  rows.sort((a, b) => score(b.item) - score(a.item) || Number(free(b)) - Number(free(a)) || Number(b.equipped) - Number(a.equipped));
  const best = rows[0];
  if (!best) return p.worn[unitId]![slot];
  // An accessory that adds nothing to the main stat isn't "best": keep what's worn.
  if (slot === 'accessory' && score(best.item) <= 0) return p.worn[unitId]!.accessory;
  return best.id;
}

// ---------- stat preview ----------

export const PREVIEW_KEYS = ['hp', 'atk', 'mag', 'def', 'res', 'spd', 'eva', 'hit', 'move', 'jump'] as const;
export type PreviewKey = (typeof PREVIEW_KEYS)[number];
export const STAT_LABEL: Record<PreviewKey, string> = { hp: 'HP', atk: 'Atk', mag: 'Mag', def: 'Def', res: 'Res', spd: 'Spd', eva: 'Eva', hit: 'Hit', move: 'Move', jump: 'Jump' };
export interface PreviewRow { key: PreviewKey; label: string; cur: number; next: number }

const loadoutOf = (w: Worn): Loadout => ({ weapon: w.weapon, armor: w.armor, accessory: w.accessory });
const val = (s: Stats, k: PreviewKey): number => (k === 'hit' ? s.hitBonus ?? 0 : (s as unknown as Record<string, number>)[k]!);

/** `IF YOU EQUIP`: every stat from the same stats.ts path the battle uses; Move and Jump only when they change. */
export function previewStats(statClass: string, level: number, cur: Worn, next: Worn): PreviewRow[] {
  const a = deriveStats(statClass, level, loadoutOf(cur)), b = deriveStats(statClass, level, loadoutOf(next));
  return PREVIEW_KEYS.map((k) => ({ key: k, label: STAT_LABEL[k], cur: val(a, k), next: val(b, k) }))
    .filter((r) => (r.key !== 'move' && r.key !== 'jump') || r.cur !== r.next);
}

/** The one-line reason under the table: the biggest change and the item that causes it. */
export function previewWhy(rows: PreviewRow[], unitName: string, oldItem: string | null, newItem: string | null): string {
  const changed = rows.filter((r) => r.next !== r.cur);
  if (!changed.length) return t('ui.party.noChange', { unit: unitName });
  const top = changed.reduce((m, r) => (Math.abs(r.next - r.cur) > Math.abs(m.next - m.cur) || (Math.abs(r.next - r.cur) === Math.abs(m.next - m.cur) && r.next > r.cur && m.next < m.cur) ? r : m));
  const up = top.next > top.cur;
  const names = changed.filter((r) => (r.next > r.cur) === up).map((r) => r.label);
  const stats = names.length > 1 ? `${names.slice(0, -1).join(', ')}${t('ui.party.and')}${names[names.length - 1]}` : names[0]!;
  const cause = up ? newItem ?? oldItem : oldItem ?? newItem;
  if (!cause) return t('ui.party.noChange', { unit: unitName });
  return t(up && newItem ? 'ui.party.whyUp' : 'ui.party.whyDown', { stats, item: itemName(cause), bonus: itemEffect(cause) });
}

// ---------- pouches ----------

export const inPouches = (p: Party, id: string): number => Object.values(p.pouches).reduce((n, xs) => n + xs.filter((x) => x === id).length, 0);

export function addToPouch(p: Party, unitId: string, id: string): Party {
  if ((p.stock[id] ?? 0) < 1 || ITEMS[id]?.slot !== 'consumable' || (p.pouches[unitId]?.length ?? 3) >= 3) return p;
  const q = clone(p);
  q.stock[id]! -= 1;
  if (!q.stock[id]) delete q.stock[id];
  q.pouches[unitId]!.push(id);
  return q;
}

export function removeFromPouch(p: Party, unitId: string, i: number): Party {
  const id = p.pouches[unitId]?.[i];
  if (!id) return p;
  const q = clone(p);
  q.pouches[unitId]!.splice(i, 1);
  q.stock[id] = (q.stock[id] ?? 0) + 1;
  return q;
}

/** UX §10 Fill pouches: each empty slot gets a Herb Poultice while stock lasts, then a Grit Tonic, in roster order. */
export function fillPouches(p: Party, order: string[] = ROSTER.map((r) => r.id)): Party {
  let q = p;
  for (const id of order) {
    while ((q.pouches[id]?.length ?? 3) < 3) {
      const pick = ['herbPoultice', 'gritTonic'].find((x) => (q.stock[x] ?? 0) > 0);
      if (!pick) return q;
      q = addToPouch(q, id, pick);
    }
  }
  return q;
}

// ---------- battles ----------

/** Squad units wear the party's gear and carry its pouches. Guests and non-roster units keep their own. */
export function applyParty(setup: BattleSetup, p: Party): BattleSetup {
  const guests = new Set(setup.guests ?? []);
  return {
    ...setup,
    units: setup.units.map((u) => {
      const r = rosterUnit(u.id);
      if (u.team !== 'player' || !r || guests.has(u.id) || u.statClass !== r.statClass || u.level === undefined) return u;
      return equipUnit(u, loadoutOf(p.worn[u.id]!), p.pouches[u.id] ?? []);
    }),
  };
}

export interface WinAward { purse: number; vowBonus: number; loot: string[]; first: boolean; /** Crowns for escaped villagers (Ashford Green). */ escapes?: number }

/**
 * After a battle (gear-acquisition §1, §2 and §8). A loss or a replay of a won battle changes nothing: used items come
 * back. A first win keeps what's left in each pouch, cracks a used Oathstone, and pays the purse, the vow bonus and the loot.
 */
export function afterBattle(p: Party, battleId: string, state: BattleState): { party: Party; award: WinAward | null } {
  if (state.winner !== 'player') return { party: p, award: null };
  // Design gear-acquisition §8: a replay of a battle already won pays nothing and gives used items back.
  if (p.claimed.includes(battleId)) return { party: p, award: { purse: 0, vowBonus: 0, loot: [], first: false } };
  const q = clone(p);
  for (const u of state.units) {
    if (!q.worn[u.id] || u.team !== 'player') continue;
    q.pouches[u.id] = [...u.pouch];
    if (u.oathstone === 'cracked' && q.worn[u.id]!.accessory === 'oathstone') {
      q.worn[u.id]!.accessory = null;
      q.stock[CRACKED] = (q.stock[CRACKED] ?? 0) + 1;
    }
  }
  const e = (economy.battles as Record<string, { purse: number; loot: string[] }>)[battleId] ?? { purse: 0, loot: [] };
  const kept = Object.values(state.vows).filter((v) => v.status === 'fulfilled').length;
  const vowBonus = kept * economy.vowKeptBonus;
  const reward = escapeReward(state);
  const escapes = reward ? reward.crowns * state.units.filter((u) => u.civilian && u.fled).length : 0;
  q.crowns += e.purse + vowBonus + escapes;
  for (const id of e.loot) if (ITEMS[id]) q.stock[id] = (q.stock[id] ?? 0) + 1;
  q.claimed.push(battleId);
  return { party: q, award: { purse: e.purse, vowBonus, loot: [...e.loot], first: true, ...(reward ? { escapes } : {}) } };
}
