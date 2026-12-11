// The party between battles (UX ui-revamp §5 and §10, Design gear-acquisition-spec v1): worn gear, pouches,
// shared stock and crowns. Pure functions over a plain object, saved in this browser's localStorage.
import { ABILITIES, CLASS_GEAR, CLASSES, deriveStats, SIM_ONLY_CLASSES, equipUnit, ITEMS, STAT_CLASSES, STATUSES, type BattleSetup, type ItemDef, type Loadout, type UnitSetup } from './data';
import { abilitiesAtRank, battleClassXp, JOB_DATA, rankFor, unlockedClasses } from './core/jobs';
import { reckonVows } from './core/vows';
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
  /** Job system per unit (Design jobs-camp-save Part A): classes, class XP, Resolve and Shadow. */
  jobs: Record<string, Job>;
  /** How each unit's vow ended on a battle's first win, for Talk (Writer's camp scenes pick a variant by it). */
  vowLog: Record<string, Record<string, VowLogEntry>>;
  /** Talk scenes already heard (by battle id). */
  talkSeen: string[];
  /** Shop stages already browsed, so newer stock carries a "New stock" tag. */
  shopSeen: number;
}

export type VowOutcome = 'kept' | 'broken' | 'lapsed' | 'none';
export interface VowLogEntry { vow: string | null; outcome: VowOutcome }
const OUTCOMES: VowOutcome[] = ['kept', 'broken', 'lapsed', 'none'];

/** A unit's classes and progress (A2-A4, C2). */
export interface Job {
  primary: string;
  secondary: string | null;
  trait: string | null;
  /** Class XP per class; only the primary earns it (A4). */
  classXp: Record<string, number>;
  /** Per vow path. */
  resolve: Record<string, number>;
  shadow: Record<string, number>;
  /** Unlocked classes already viewed at camp; an unlocked class not in here shows Ready (A3). */
  seen: string[];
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
    jobs: Object.fromEntries(ROSTER.map((r) => [r.id, defaultJob(r.statClass)])),
    vowLog: {},
    talkSeen: [],
    shopSeen: 0,
  };
}

const defaultJob = (base: string): Job => ({ primary: base, secondary: null, trait: null, classXp: { [base]: 0 }, resolve: {}, shadow: {}, seen: [] });

/** A party read back from storage, with unknown items dropped and missing units given their defaults. */
export function cleanParty(x: Partial<Party> | null | undefined): Party {
  const d = defaultParty();
  if (!x || typeof x !== 'object') return d;
  const jobs = Object.fromEntries(ROSTER.map((r) => [r.id, cleanJob(r, x.jobs?.[r.id])]));
  const okWear = (r: RosterUnit, slot: GearSlot, id: unknown): boolean => {
    const it = typeof id === 'string' ? ITEMS[id] : undefined;
    return !!it && it.slot === slot && allowed(jobs[r.id]!.primary, it);
  };
  const worn = Object.fromEntries(ROSTER.map((r) => {
    const w = x.worn?.[r.id];
    const def = classDefaults(jobs[r.id]!.primary);
    return [r.id, {
      weapon: okWear(r, 'weapon', w?.weapon) ? w!.weapon : def.weapon,
      armor: okWear(r, 'armor', w?.armor) ? w!.armor : def.armor,
      accessory: okWear(r, 'accessory', w?.accessory) ? w!.accessory! : null,
    }];
  }));
  const pouches = Object.fromEntries(ROSTER.map((r) => [r.id, (x.pouches?.[r.id] ?? []).filter((id) => ITEMS[id]?.slot === 'consumable').slice(0, 3)]));
  const stock = Object.fromEntries(Object.entries(x.stock ?? {}).filter(([id, n]) => (ITEMS[id] || id === CRACKED) && Number.isInteger(n) && n > 0));
  const vowLog = Object.fromEntries(Object.entries((x.vowLog && typeof x.vowLog === 'object' ? x.vowLog : {}) as Record<string, unknown>)
    .map(([b, m]) => [b, Object.fromEntries(Object.entries((m && typeof m === 'object' ? m : {}) as Record<string, unknown>).filter(([, o]) => !!o && typeof o === 'object' && OUTCOMES.includes((o as VowLogEntry).outcome))
      .map(([u, o]) => [u, { vow: typeof (o as VowLogEntry).vow === 'string' ? (o as VowLogEntry).vow : null, outcome: (o as VowLogEntry).outcome }]))] as const)) as Party['vowLog'];
  return {
    crowns: Math.max(0, Math.floor(Number(x.crowns) || 0)), worn, pouches, stock, claimed: Array.isArray(x.claimed) ? x.claimed.filter((s) => typeof s === 'string') : [], jobs,
    vowLog, talkSeen: Array.isArray(x.talkSeen) ? x.talkSeen.filter((s) => typeof s === 'string') : [], shopSeen: Math.max(0, Math.floor(Number(x.shopSeen) || 0)),
  };
}

const nums = (o: unknown): Record<string, number> => Object.fromEntries(Object.entries((o && typeof o === 'object' ? o : {}) as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v) && v >= 0).map(([k, v]) => [k, Math.floor(v as number)]));

function cleanJob(r: RosterUnit, j: Partial<Job> | undefined): Job {
  const base = defaultJob(r.statClass);
  if (!j || typeof j !== 'object') return base;
  const out: Job = { ...base, classXp: { ...base.classXp, ...nums(j.classXp) }, resolve: nums(j.resolve), shadow: nums(j.shadow), seen: Array.isArray(j.seen) ? j.seen.filter((c) => typeof c === 'string') : [] };
  if (typeof j.primary === 'string' && canBePrimary(out, j.primary, r.statClass)) out.primary = j.primary;
  if (typeof j.secondary === 'string' && j.secondary !== out.primary && classState(out, j.secondary, r.statClass) === 'unlocked' && CLASSES[j.secondary]) out.secondary = j.secondary;
  if (typeof j.trait === 'string' && traitOptions(out).includes(j.trait)) out.trait = j.trait;
  return out;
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
  const mine = p.worn[unitId]?.[slot] ?? null;
  const rows: EquipRow[] = [];
  for (const it of Object.values(ITEMS)) {
    if (it.slot !== slot || !allowed(classOf(p, unitId), it)) continue;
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
  if (id && (!it || it.slot !== slot || !allowed(classOf(p, unitId), it))) throw new Error(`${r.name} can't wear ${id} as ${slot}`);
  const q = clone(p);
  if (it && !unlimited(it)) {
    if ((q.stock[it.id] ?? 0) > 0) q.stock[it.id]! -= 1;
    else {
      const from = takesFrom(p, unitId, slot, it.id);
      if (!from) throw new Error(`the party has no ${it.id}`);
      const def = classDefaults(classOf(p, from));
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
  const cls = classOf(p, unitId);
  const score = (it: ItemDef): number => {
    if (slot === 'weapon') return cls === 'hedgeMage' ? it.gear?.mag ?? 0 : it.gear?.atk ?? 0;
    if (slot === 'armor') return (it.gear?.def ?? 0) + (it.gear?.res ?? 0) - (it.gear?.weight ?? 0);
    return (it.attrs as Record<string, number> | undefined)?.[MAIN_STAT[cls] ?? 'str'] ?? 0;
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
      return equipUnit(wearJob(u, p.jobs[u.id] ?? defaultJob(r.statClass), r.statClass), loadoutOf(p.worn[u.id]!), p.pouches[u.id] ?? []);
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
  // A2-A4: class XP goes to the primary; Resolve and Shadow to each vow path.
  const reck = new Map(reckonVows(state).map((v) => [v.unitId, v]));
  for (const u of state.units) {
    const job = q.jobs[u.id];
    if (!job || u.team !== 'player' || u.civilian) continue;
    job.classXp[job.primary] = (job.classXp[job.primary] ?? 0) + battleClassXp(state, u.id).total;
    const v = reck.get(u.id);
    if (v?.resolve) job.resolve[v.vowId] = (job.resolve[v.vowId] ?? 0) + v.resolve;
    if (v?.shadow) job.shadow[v.vowId] = (job.shadow[v.vowId] ?? 0) + v.shadow;
  }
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
  // Talk (UX §2): how each squad unit's vow ended, for the camp scene's variant.
  q.vowLog[battleId] = Object.fromEntries(state.units.filter((u) => u.team === 'player' && !u.civilian && q.jobs[u.id]).map((u) => {
    const v = state.vows[u.id];
    const outcome: VowOutcome = v?.status === 'fulfilled' ? 'kept' : v?.status === 'broken' ? 'broken' : v ? 'lapsed' : 'none';
    return [u.id, { vow: v?.vowId ?? null, outcome }];
  }));
  return { party: q, award: { purse: e.purse, vowBonus, loot: [...e.loot], first: true, ...(reward ? { escapes } : {}) } };
}

// ---------- jobs (Design jobs-camp-save Part A) ----------

export const CLASS_SECTIONS: { id: 'base' | 'oath' | 'shadow'; classes: string[] }[] = [
  { id: 'base', classes: ['sellsword', 'bowhand', 'hedgeMage'] },
  { id: 'oath', classes: ['warden', 'duelist', 'pilgrim'] },
  { id: 'shadow', classes: ['forsworn', 'reaver', 'executioner'] },
];
const BASE_CLASSES = new Set(CLASS_SECTIONS[0]!.classes);
type JobClass = { tier: string; vow?: string; ranks: Record<string, string[]>; passive: string };
const JOB_CLASSES = JOB_DATA.classes as Record<string, JobClass>;
type UnlockRule = { resolve?: { vow: string; min: number }; shadow?: { vow: string; min: number }; anyOf: { class: string; rank: number }[] };
const UNLOCK_RULES = JOB_DATA.unlocks as unknown as Record<string, UnlockRule>;

/** The unit's primary class (its stat class in battle), or its base class. */
export function classOf(p: Party, unitId: string): string {
  return p.jobs?.[unitId]?.primary ?? rosterUnit(unitId)?.statClass ?? 'sellsword';
}

/** Rank in a class, capped at the act cap (A2: rank 3 in Act 1). */
export const classRank = (job: Job, cls: string): number => rankFor(job.classXp[cls] ?? 0);
/** Rank the XP would give without the cap, for "Rank 4 · ready when Act 2 opens". */
export const uncappedRank = (job: Job, cls: string): number => rankFor(job.classXp[cls] ?? 0, 5);
/** Whether a class has a playable kit yet (pilgrim and the shadow classes arrive later). */
export const hasKit = (cls: string): boolean => !!CLASSES[cls] && !SIM_ONLY_CLASSES.has(cls);

/** A3 card state. Base classes are always unlocked; others are Ready until first viewed at camp. */
export function classState(job: Job, cls: string, base?: string): 'locked' | 'ready' | 'unlocked' {
  if (BASE_CLASSES.has(cls) || cls === base) return 'unlocked';
  if (!unlockedClasses(job, true).includes(cls)) return 'locked';
  return job.seen.includes(cls) ? 'unlocked' : 'ready';
}

export function canBePrimary(job: Job, cls: string, base?: string): boolean {
  return classState(job, cls, base) !== 'locked' && hasKit(cls);
}

export interface Requirement { kind: 'resolve' | 'shadow' | 'rank'; label: string; have: number; need: number; met: boolean }

/** A3 requirement rows for one unit: the vow path, then the closest base-class rank. */
export function requirements(job: Job, cls: string): Requirement[] {
  const u = UNLOCK_RULES[cls];
  if (!u) return [];
  const out: Requirement[] = [];
  const gate = u.resolve ?? u.shadow;
  if (gate) {
    const kind = u.resolve ? 'resolve' : 'shadow';
    const have = (kind === 'resolve' ? job.resolve : job.shadow)[gate.vow] ?? 0;
    out.push({ kind, label: `${kind === 'resolve' ? 'Resolve' : 'Shadow'} (${t(`ui.vows.${gate.vow}.name`)})`, have, need: gate.min, met: have >= gate.min });
  }
  const opts = u.anyOf.map((o) => ({ ...o, have: rankFor(job.classXp[o.class] ?? 0) })).sort((a, b) => Number(b.have >= b.rank) - Number(a.have >= a.rank) || b.have - a.have);
  const o = opts[0];
  if (o) out.push({ kind: 'rank', label: `${className(o.class)} rank`, have: o.have, need: o.rank, met: o.have >= o.rank });
  return out;
}

/** The actives a class gives at a rank (A4: the secondary brings actives only). */
export function classActives(cls: string, rank: number): string[] {
  return abilitiesAtRank(cls, rank).filter((id) => ABILITIES[id] && ABILITIES[id]!.type !== 'passive');
}

/** A4 trait options: the passive of a class at rank 3, other than the primary. */
export function traitOptions(job: Job): string[] {
  return Object.entries(job.classXp).filter(([cls, xp]) => cls !== job.primary && JOB_CLASSES[cls] && rankFor(xp) >= 3).map(([cls]) => JOB_CLASSES[cls]!.passive);
}

const className = (cls: string): string => {
  const v = t(`ui.jobs.classes.${cls}.name`);
  return v === `ui.jobs.classes.${cls}.name` ? cls.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()) : v;
};
export { className as jobClassName };

/** Abilities in battle order (A4): primary first, then the secondary's actives not already there. */
export function battleAbilities(job: Job, base: string, baseKit: string[]): { abilities: string[]; secondaryFrom: number | null } {
  const learned = abilitiesAtRank(job.primary, classRank(job, job.primary)).filter((id) => ABILITIES[id]);
  // Pilgrim's Mend (Act 1, revives) replaces the slice Mend in the base kit.
  const kit = learned.includes('mendPilgrim') ? baseKit.filter((id) => id !== 'mend') : baseKit;
  const prim = job.primary === base ? [...kit, ...learned.filter((id) => !kit.includes(id))] : learned;
  if (!job.secondary) return { abilities: prim, secondaryFrom: null };
  const sec = classActives(job.secondary, classRank(job, job.secondary)).filter((id) => !prim.includes(id));
  return { abilities: [...prim, ...sec], secondaryFrom: sec.length ? prim.length : null };
}

/** A unit setup wearing its job: the primary's stat class and kit, the secondary's actives, the primary passive at rank 3 and the trait. */
function wearJob(u: UnitSetup, job: Job, base: string): UnitSetup {
  const { abilities, secondaryFrom } = battleAbilities(job, base, u.abilities);
  const traits = [...(u.traits ?? [])];
  const passive = JOB_CLASSES[job.primary]?.passive;
  if (passive && classRank(job, job.primary) >= 3 && !ABILITIES[passive] && !traits.includes(passive)) traits.push(passive);
  if (job.trait && !traits.includes(job.trait)) traits.push(job.trait);
  return {
    ...u, statClass: job.primary, classId: CLASSES[job.primary] ? job.primary : u.classId, abilities, traits,
    ...(secondaryFrom !== null && job.secondary ? { secondary: { classId: job.secondary, from: secondaryFrom } } : {}),
  };
}

const gearTypes = (cls: string, kind: 'weapons' | 'armor'): string => {
  const types = CLASS_GEAR[cls]?.[kind] ?? [];
  return types.map((x) => t(`ui.party.types.${x}.many`)).join(' and ').toLowerCase();
};

/**
 * A4-A5: set the primary. The old primary's gear that the new class can't use goes back to stock, and the slot takes the
 * best allowed item in stock (the class's Common default as a last resort). Returns the toasts to show.
 */
export function setPrimary(p: Party, unitId: string, cls: string): { party: Party; notes: string[] } {
  const r = rosterUnit(unitId)!;
  const job0 = p.jobs[unitId] ?? defaultJob(r.statClass);
  if (job0.primary === cls || !canBePrimary(job0, cls, r.statClass)) return { party: p, notes: [] };
  let q = clone(p);
  const job = q.jobs[unitId] = { ...clone(p).jobs[unitId] ?? defaultJob(r.statClass) };
  const notes: string[] = [];
  job.primary = cls;
  job.classXp[cls] ??= 0;
  if (job.secondary === cls) { notes.push(t('ui.jobs.screen.secondaryCleared', { className: className(cls) })); job.secondary = null; }
  if (job.trait && job.trait === JOB_CLASSES[cls]?.passive) job.trait = null;
  for (const slot of ['weapon', 'armor'] as const) {
    const cur = q.worn[unitId]![slot];
    if (allowed(cls, ITEMS[cur]!)) continue;
    if (!unlimited(ITEMS[cur]!)) q.stock[cur] = (q.stock[cur] ?? 0) + 1;
    q.worn[unitId]![slot] = classDefaults(cls)[slot];
    const best = bestFor(q, unitId, slot);
    if (best && best !== q.worn[unitId]![slot]) q = equip(q, unitId, slot, best);
    notes.push(t('ui.jobs.screen.gearSwapped', { item: itemName(cur), className: className(cls), types: gearTypes(cls, slot === 'weapon' ? 'weapons' : 'armor') }));
  }
  return { party: q, notes };
}

/** A4: the secondary (another unlocked class with a kit, or none). */
export function setSecondary(p: Party, unitId: string, cls: string | null): Party {
  const job = p.jobs[unitId];
  if (!job) return p;
  if (cls && (cls === job.primary || classState(job, cls) === 'locked' || !hasKit(cls))) return p;
  const q = clone(p);
  q.jobs[unitId]!.secondary = cls;
  return q;
}

export function setTrait(p: Party, unitId: string, trait: string | null): Party {
  const job = p.jobs[unitId];
  if (!job || (trait && !traitOptions(job).includes(trait))) return p;
  const q = clone(p);
  q.jobs[unitId]!.trait = trait;
  return q;
}

/** A3: viewing a Ready class at camp flips it to Unlocked. */
export function markSeen(p: Party, unitId: string, cls: string): Party {
  const job = p.jobs[unitId];
  if (!job || job.seen.includes(cls) || classState(job, cls) !== 'ready') return p;
  const q = clone(p);
  q.jobs[unitId]!.seen.push(cls);
  return q;
}

/** Units with a Ready class waiting to be viewed (the camp card's Ready chip). */
export const readyClasses = (p: Party, unitId: string): string[] => CLASS_SECTIONS.flatMap((s) => s.classes).filter((c) => p.jobs[unitId] && classState(p.jobs[unitId]!, c) === 'ready');
