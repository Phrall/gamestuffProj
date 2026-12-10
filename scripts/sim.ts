// Balance sim: AI vs AI over many seeds, on Mill Ford or a slice battle.
// Usage: npm run sim -- --runs 100 --squad scripted|enemy [--traits maren:hardToKill,calla:hedgeLore]
//        [--battle millFord|ashfordGreen|saltmarshChapel|greywaterCrossing|hollowRoad] [--squadLevel n] [--map path/to/field-map.json]
//        [--units maren,tobin,calla,wren,warden] [--deploy wren:flank,warden:main]   (field maps only)
//        [--runnerLeavesWards]   (a Bulwark unit with its own reach objective leaves its wards to run for it)
//        [--route breach|defend]   (Greywall's route block; default breach)
//        [--gear maren:fineSword+oakCharm,wren:fineBow]   (items go to their own slot; any battle)
//        [--pouch all:herbPoultice+herbPoultice,calla:smellingSalts]   (≤ 3 consumables per unit; all = every squad unit)
declare const process: { argv: string[]; env: Record<string, string | undefined> };
import { vowOrder } from '../src/campaign';
// @ts-ignore: the project has no Node types; vite-node resolves this at run time.
import { readFileSync } from 'node:fs';
import { equipUnit, FIELD_MAPS, greywallMap, GREYWALL_ROUTES, type GreywallRoute, FIELD_SQUAD, fieldSetup, ITEMS, millFordSetup, sliceSetup, type FieldMap, type Loadout, type SliceBattleId, type UnitSetup } from '../src/data';
import { planTurn } from '../src/core/ai';
import { createBattle, endTurn, moveUnit, startNextTurn, useAbility, type BattleState } from '../src/core/battle';
import { newSquadMemory, planSquadTurn } from '../src/core/squadAi';
import { swearVow } from '../src/core/vows';
import { battleClassXp } from '../src/core/jobs';

export interface SimSummary {
  /** What the counts are in: avgTurns counts every unit's turns; the field block counts squad rounds. */
  units: { avgTurns: string; field: string };
  runs: number;
  squadWins: number;
  avgTurns: number;
  vows: Record<string, Record<string, number>>;
  /** Vow outcomes split by battle result. */
  vowsByResult: Record<'won' | 'lost', Record<string, Record<string, number>>>;
  abilities: Record<string, number>;
  /** Class XP per battle for each player unit (slice spec §9.1): mean and 10th percentile. */
  classXp: Record<string, { mean: number; p10: number }>;
  /** Trait triggers by unit and trait id (job system §9.4). */
  traits: Record<string, number>;
  /** Squad units: share of runs each was downed at least once, and mean downs per run (Design, Snapped Oath check). */
  downs: Record<string, { runsDowned: number; perRun: number }>;
  /** Slice battles: per-battle averages of villagers escaped, foes yielded and foes fled; the twist's fire turn. */
  slice: { escaped: number; yielded: number; fled: number; twistFired: number; twistTurnAvg: number };
  /**
   * Field metrics (gear spec A5), in squad rounds (one round = one turn for each squad unit).
   * contactMedian: rounds until the first attack between the sides. idleRatio: squad turns with no ability used.
   * lengthMedian: battle length. noContact: runs that never made contact. wakeRound: mean round each group woke
   * (runs where it never woke are left out; wakeCount says how many did). objectives: runs each was done in.
   */
  field: { contactMedian: number; idleRatio: number; lengthMedian: number; noContact: number; wakeRound: Record<string, number>; wakeCount: Record<string, number>; objectives: Record<string, number> };
}

export interface FieldStats { contactRound: number | null; squadTurns: number; idleTurns: number; rounds: number; wakes: Record<string, number> }

/** Contact, idle turns and length for one finished battle (gear spec A5). */
export function fieldStats(s: BattleState): FieldStats {
  const team = (id: string) => s.units.find((u) => u.id === id);
  const isSquad = (id: string) => { const u = team(id); return !!u && u.team === 'player' && !u.civilian; };
  const size = s.units.filter((u) => u.team === 'player' && !u.civilian && !s.twists.some((t) => t.units.some((x) => x.id === u.id))).length || 1;
  let squadTurns = 0, idleTurns = 0, current: string | null = null, acted = false, contactRound: number | null = null;
  const wakes: Record<string, number> = {};
  const close = () => { if (current && !acted) idleTurns++; current = null; };
  for (const e of s.events) {
    if (e.type === 'turnStart') { close(); if (isSquad(e.unitId)) { squadTurns++; current = e.unitId; acted = false; } }
    if (e.type === 'ability' && e.unitId === current) acted = true;
    if (e.type === 'ability' && contactRound === null) {
      const side = team(e.unitId)?.team;
      if (e.preview.victims.some((v) => team(v.unitId)?.team !== side)) contactRound = Math.max(1, Math.ceil(squadTurns / size));
    }
    if (e.type === 'groupWake' && wakes[e.groupId] === undefined) wakes[e.groupId] = Math.max(1, Math.ceil(squadTurns / size));
  }
  close();
  return { contactRound, squadTurns, idleTurns, rounds: Math.ceil(squadTurns / size), wakes };
}

const median = (xs: number[]) => { if (!xs.length) return 0; const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2; };

export type SimBattle = 'millFord' | SliceBattleId | keyof typeof FIELD_MAPS;
export interface SimOptions { traits?: SimTraits; battle?: SimBattle; squadLevel?: number; map?: FieldMap; squad?: string[]; deploy?: Record<string, string>; runnerLeavesWards?: boolean; route?: GreywallRoute; gear?: Record<string, string[]>; pouch?: Record<string, string[]> }

/** "maren:a+b,wren:c" → { maren: ['a', 'b'], wren: ['c'] }. */
export function parseKit(arg: string, flag: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of arg.split(',').filter(Boolean)) {
    const [id, items] = part.split(':');
    if (!id || !items) throw new Error(`bad --${flag} entry "${part}" (want unit:item+item)`);
    for (const it of items.split('+')) {
      if (!ITEMS[it]) throw new Error(`--${flag}: unknown item ${it}`);
      (out[id] ??= []).push(it);
    }
  }
  return out;
}

/** Apply --gear and --pouch to the squad's units. */
export function kitUnits(units: UnitSetup[], gear: Record<string, string[]> = {}, pouch: Record<string, string[]> = {}): UnitSetup[] {
  const squad = units.filter((u) => u.team === 'player' && !u.civilian);
  for (const id of [...Object.keys(gear), ...Object.keys(pouch)]) if (id !== 'all' && !squad.some((u) => u.id === id)) throw new Error(`--gear/--pouch: ${id} is not in the squad`);
  return units.map((u) => {
    if (u.team !== 'player' || u.civilian) return u;
    const g = [...(gear.all ?? []), ...(gear[u.id] ?? [])];
    const p = [...(pouch.all ?? []), ...(pouch[u.id] ?? [])];
    if (!g.length && !p.length) return u;
    const loadout: Loadout = {};
    for (const id of g) {
      const slot = ITEMS[id]!.slot;
      if (slot === 'consumable') throw new Error(`--gear: ${id} is a consumable; use --pouch`);
      if (loadout[slot]) throw new Error(`--gear: ${u.id} has two ${slot} items`);
      loadout[slot] = id;
    }
    return equipUnit(u, loadout, p);
  });
}

/** Trait slots by unit id, e.g. { maren: ['hardToKill'] }. */
export type SimTraits = Record<string, string[]>;

export function parseTraits(arg: string): SimTraits {
  const out: SimTraits = {};
  for (const part of arg.split(',').filter(Boolean)) {
    const [id, trait] = part.split(':');
    if (!id || !trait) throw new Error(`bad --traits entry "${part}" (want unit:trait)`);
    (out[id] ??= []).push(trait);
  }
  return out;
}

export function runOne(seed: number, squad: 'scripted' | 'enemy', opts: SimOptions = {}): BattleState {
  const battle = opts.battle ?? 'millFord';
  // A field battle id (greywaterCrossing, hollowRoad) runs its map with the squad the game gives it.
  const fieldId = !opts.map && battle in FIELD_MAPS ? battle as keyof typeof FIELD_MAPS : null;
  const map = opts.map ?? (fieldId === 'greywall' ? greywallMap(opts.route ?? 'breach') : fieldId ? FIELD_MAPS[fieldId] : undefined);
  // Design: where the game's fifth slot is the player's own recruit, the sim stands in a Warden.
  const SIM_RECRUIT: Partial<Record<string, string[]>> = { desertersWood: [...(FIELD_SQUAD.desertersWood ?? []), 'warden'] };
  const squadIds = opts.squad ?? (fieldId ? SIM_RECRUIT[fieldId] ?? FIELD_SQUAD[fieldId] : undefined);
  const setup = map ? fieldSetup(map, { squadLevel: opts.squadLevel, squad: squadIds, deploy: opts.deploy }) : battle === 'millFord' ? millFordSetup() : sliceSetup(battle as SliceBattleId, { squadLevel: opts.squadLevel });
  if (opts.gear || opts.pouch) setup.units = kitUnits(setup.units, opts.gear, opts.pouch);
  for (const u of setup.units) if (opts.traits?.[u.id]) u.traits = [...opts.traits[u.id]!];
  const s = createBattle(setup, seed);
  const mem = newSquadMemory(s, { millFord: !map && battle === 'millFord', runnerLeavesWards: opts.runnerLeavesWards });
  if (squad === 'scripted') {
    swearVow(s, 'maren', 'bulwark');
    swearVow(s, 'tobin', 'loneBlade');
    // Slice §8: Calla swears Mercy in battle 3.
    // Design A6: Mercy is on offer from battle 3 on, so the scripted squad swears it wherever Calla deploys.
    // A --map run is a big-map draft (battle 4 on), so Calla swears it there too (Design, battle 6).
    if ((opts.map || vowOrder(battle).includes('mercy')) && s.units.some((u) => u.id === 'calla' && u.team === 'player')) swearVow(s, 'calla', 'mercy');
  }
  for (let guard = 0; !s.winner && guard < 1000; guard++) {
    const u = startNextTurn(s);
    if (!u) break;
    const plan = u.team === 'player' && squad === 'scripted' && !u.civilian ? planSquadTurn(s, u, mem) : planTurn(s, u);
    moveUnit(s, u.id, plan.moveTo);
    if (plan.action) useAbility(s, u.id, plan.action.abilityId, plan.action.target);
    endTurn(s, plan.facing);
  }
  return s;
}

export function simulate(runs: number, squad: 'scripted' | 'enemy', opts: SimOptions = {}): SimSummary {
  const out: SimSummary = { units: { avgTurns: 'battle turns (every unit)', field: 'squad rounds (one turn per squad unit)' }, runs, squadWins: 0, avgTurns: 0, vows: {}, vowsByResult: { won: {}, lost: {} }, abilities: {}, classXp: {}, traits: {}, downs: {}, slice: { escaped: 0, yielded: 0, fled: 0, twistFired: 0, twistTurnAvg: 0 }, field: { contactMedian: 0, idleRatio: 0, lengthMedian: 0, noContact: 0, wakeRound: {}, wakeCount: {}, objectives: {} } };
  const xp: Record<string, number[]> = {};
  const contacts: number[] = [], lengths: number[] = [];
  let squadTurns = 0, idleTurns = 0;
  let twistTurns = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const s = runOne(seed, squad, opts);
    for (const u of s.units) if (u.team === 'player' && !u.civilian) (xp[u.id] ??= []).push(battleClassXp(s, u.id).total);
    let turn = 0;
    for (const e of s.events) {
      if (e.type === 'turnStart') turn++;
      if (e.type === 'fled' && e.civilian) out.slice.escaped += 1 / runs;
      if (e.type === 'fled' && !e.civilian) out.slice.fled += 1 / runs;
      if (e.type === 'yield') out.slice.yielded += 1 / runs;
      if (e.type === 'twist') { out.slice.twistFired++; twistTurns += turn + 1; } // it fires just before its turn's turnStart
    }
    if (s.winner === 'player') out.squadWins++;
    const f = fieldStats(s);
    if (f.contactRound === null) out.field.noContact++; else contacts.push(f.contactRound);
    lengths.push(f.rounds);
    squadTurns += f.squadTurns; idleTurns += f.idleTurns;
    for (const [g, r] of Object.entries(f.wakes)) { out.field.wakeRound[g] = (out.field.wakeRound[g] ?? 0) + r; out.field.wakeCount[g] = (out.field.wakeCount[g] ?? 0) + 1; }
    for (const o of s.objectives) if (o.done) out.field.objectives[o.def.id] = (out.field.objectives[o.def.id] ?? 0) + 1;
    out.avgTurns += s.turnNumber / runs;
    for (const [id, v] of Object.entries(s.vows)) {
      const k = `${id}:${v.vowId}`;
      out.vows[k] ??= {};
      out.vows[k]![v.status] = (out.vows[k]![v.status] ?? 0) + 1;
      const r = out.vowsByResult[s.winner === 'player' ? 'won' : 'lost'];
      r[k] ??= {};
      r[k]![v.status] = (r[k]![v.status] ?? 0) + 1;
    }
    const squadIds = new Set(s.units.filter((u) => u.team === 'player' && !u.civilian).map((u) => u.id));
    const downedHere: Record<string, number> = {};
    for (const e of s.events) if (e.type === 'downed' && squadIds.has(e.unitId)) downedHere[e.unitId] = (downedHere[e.unitId] ?? 0) + 1;
    for (const id of squadIds) {
      const d = (out.downs[id] ??= { runsDowned: 0, perRun: 0 });
      if (downedHere[id]) d.runsDowned += 1 / runs;
      d.perRun += (downedHere[id] ?? 0) / runs;
    }
    for (const e of s.events) {
      if (e.type === 'ability' && s.units.find((u) => u.id === e.unitId)?.team === 'player') out.abilities[e.abilityId] = (out.abilities[e.abilityId] ?? 0) + 1;
      if (e.type === 'oathstone') out.traits[`${e.unitId}:oathstone`] = (out.traits[`${e.unitId}:oathstone`] ?? 0) + 1;
      if (e.type === 'trait') out.traits[`${e.unitId}:${e.traitId}`] = (out.traits[`${e.unitId}:${e.traitId}`] ?? 0) + 1;
    }
  }
  out.avgTurns = Math.round(out.avgTurns * 10) / 10;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  for (const d of Object.values(out.downs)) { d.runsDowned = r2(d.runsDowned); d.perRun = r2(d.perRun); }
  out.slice = { escaped: r2(out.slice.escaped), yielded: r2(out.slice.yielded), fled: r2(out.slice.fled), twistFired: out.slice.twistFired, twistTurnAvg: out.slice.twistFired ? r2(twistTurns / out.slice.twistFired) : 0 };
  out.field.contactMedian = median(contacts);
  out.field.lengthMedian = median(lengths);
  out.field.idleRatio = squadTurns ? r2(idleTurns / squadTurns) : 0;
  for (const g of Object.keys(out.field.wakeRound)) out.field.wakeRound[g] = r2(out.field.wakeRound[g]! / out.field.wakeCount[g]!);
  for (const [id, xs] of Object.entries(xp)) {
    const sorted = [...xs].sort((a, b) => a - b);
    out.classXp[id] = { mean: Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10, p10: sorted[Math.floor(sorted.length * 0.1)]! };
  }
  return out;
}

const argv = process.argv.slice(2);
function parseRoute(r: string): GreywallRoute {
  if (!(GREYWALL_ROUTES as string[]).includes(r)) throw new Error(`--route: unknown route "${r}" (want ${GREYWALL_ROUTES.join(' or ')})`);
  return r as GreywallRoute;
}
const arg = (name: string, def: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1]! : def; };
if (argv.length || process.env.SIM_MAIN) {
  // --units and friends apply to --map and to the field battles (battle 4 on); the small slice battles ignore them.
  if (!argv.includes('--map') && !(arg('battle', 'millFord') in FIELD_MAPS) && ['--units', '--deploy', '--runnerLeavesWards'].some((f) => argv.includes(f))) console.error('warning: --units, --deploy and --runnerLeavesWards only apply with --map or a field battle; ignored');
  if (argv.includes('--map') && argv.includes('--units')) {
    const m = JSON.parse((readFileSync as (p: string, e: string) => string)(arg('map', ''), 'utf8')) as FieldMap;
    const room = (m.deployMax ?? Infinity) - (m.guests?.length ?? 0);
    const n = arg('units', '').split(',').filter(Boolean).length;
    if (n > room) console.error(`warning: ${n} units listed but ${m.name} fields only ${room} besides its guests; the rest stay home`);
  }
  console.log(JSON.stringify(simulate(Number(arg('runs', '100')), arg('squad', 'scripted') as 'scripted' | 'enemy', { traits: parseTraits(arg('traits', '')), battle: arg('battle', 'millFord') as SimBattle, squadLevel: argv.includes('--squadLevel') ? Number(arg('squadLevel', '0')) : undefined, map: argv.includes('--map') ? (JSON.parse((readFileSync as (p: string, e: string) => string)(arg('map', ''), 'utf8')) as FieldMap) : undefined,
    squad: argv.includes('--units') ? arg('units', '').split(',').filter(Boolean) : undefined,
    runnerLeavesWards: argv.includes('--runnerLeavesWards'),
    route: argv.includes('--route') ? parseRoute(arg('route', 'breach')) : undefined,
    gear: argv.includes('--gear') ? parseKit(arg('gear', ''), 'gear') : undefined,
    pouch: argv.includes('--pouch') ? parseKit(arg('pouch', ''), 'pouch') : undefined,
    deploy: argv.includes('--deploy') ? Object.fromEntries(arg('deploy', '').split(',').filter(Boolean).map((kv) => kv.split(':') as [string, string])) : undefined }), null, 2));
}
