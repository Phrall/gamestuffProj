import { ABILITIES } from '../data';
import { advance, advanceTo, bestAttack, planEscape, type AiPlan } from './ai';
import { isAsleep, type BattleState } from './battle';
import { abilityReady, previewAction, targetTiles } from './combat';
import { facingToward, heightAt, manhattan, samePoint } from './grid';
import { reachableTiles } from './pathfinding';
import { vowOf, adjacentAllies } from './vows';
import type { Point, Unit } from './types';

/**
 * Scripted squad AI for balance sims (Game Design's rules, Nov 20). Not used for the
 * player in the real game; it stands in for a sensible human so the patrol can be tuned.
 *
 * Interpretations:
 * - "6 squad rounds" = 6 turns per squad unit, i.e. squad turns taken ≥ 6 × squad size.
 * - Hold applies to where a unit ends its move; attacks from a held tile are allowed.
 * - Rule 7 (cohesion) applies to melee units other than Tobin-with-intact-Lone-Blade.
 */
export interface SquadMemory {
  squadTurns: number;
  squadSize: number;
  /** Mill Ford's opening hold (rule 3) and Wren's hill. Off for the slice battles. */
  millFord: boolean;
  /** Gear spec G2 experiment: a Bulwark unit with its own reach objective leaves its wards to run for it. */
  runnerLeavesWards: boolean;
}

export function newSquadMemory(state: BattleState, opts: { millFord?: boolean; runnerLeavesWards?: boolean } = {}): SquadMemory {
  return { squadTurns: 0, squadSize: state.units.filter((u) => u.team === 'player' && !u.civilian).length, millFord: opts.millFord ?? true, runnerLeavesWards: opts.runnerLeavesWards ?? false };
}

/** Slice spec §7: a squad unit ends next to a villager when a Raider is within this many tiles. */
export const SCREEN_REACH = 6;

const HILL: Point = { x: 2, y: 7 };
export const TUNE = { braceReach: 4, mendGuardianBelow: 0.9, callaKeepAway: 4 };
const ok = (state: BattleState, team: string) => state.units.filter((u) => u.team === team && u.status === 'ok');
const isMelee = (u: Unit) => u.classId === 'sellsword' || u.classId === 'warden' || u.classId === 'duelist' || u.classId === 'forsworn' || u.classId === 'reaver';
/** Rule 2c keep-away: Calla only. The Executioner's 1-3 range spells need it closer (tried Dec 10: −16 points on Hollow Road). */
const isCaster = (u: Unit) => u.classId === 'hedgeMage' || u.classId === 'pilgrim';

function holding(state: BattleState, mem: SquadMemory): boolean {
  if (!mem.millFord) return false;
  const enemyCrossed = ok(state, 'enemy').some((e) => e.pos.y >= 5);
  return !enemyCrossed && mem.squadTurns < 6 * mem.squadSize;
}

function nearestEnemyDist(state: BattleState, p: Point): number {
  return Math.min(...ok(state, 'enemy').map((e) => manhattan(e.pos, p)));
}

export function planSquadTurn(state: BattleState, unit: Unit, mem: SquadMemory): AiPlan {
  if (unit.civilian) return planEscape(state, unit);
  mem.squadTurns += 1;
  const hold = holding(state, mem);
  const vow = vowOf(state, unit.id);
  const loneBladeIntact = vow?.vowId === 'loneBlade' && vow.status === 'intact' && !vow.frozen;
  const all = reachableTiles(state, unit).sort((a, b) => a.cost - b.cost || a.pos.y - b.pos.y || a.pos.x - b.pos.x).map((n) => n.pos);

  // Rule 3: hold the line below row 6.
  let tiles = hold ? all.filter((p) => p.y >= 6 || samePoint(p, unit.pos)) : all;
  // Rule 7: melee cohesion, within 3 of the nearest ally.
  if (isMelee(unit) && !loneBladeIntact) {
    const allies = ok(state, 'player').filter((a) => a.id !== unit.id);
    const close = tiles.filter((p) => allies.some((a) => manhattan(a.pos, p) <= 3));
    if (close.length) tiles = close;
  }
  // Gear spec G2: a unit with its own reach objective and no awake foe near makes for it, even off its wards.
  const runner = mem.runnerLeavesWards && runnerFree(state, unit);
  // Rule 5: Maren (Bulwark) ends next to Calla or Wren, closest to the enemy.
  if (!runner && vow?.vowId === 'bulwark' && (vow.status === 'intact' || vow.status === 'fulfilled')) {
    const wards = ok(state, 'player').filter((a) => a.classId === 'hedgeMage' || a.classId === 'bowhand');
    const near = tiles.filter((p) => wards.some((w) => manhattan(w.pos, p) === 1));
    if (near.length) tiles = near.sort((a, b) => nearestEnemyDist(state, a) - nearestEnemyDist(state, b));
  }
  // Slice §7: screen a threatened villager nobody is next to yet (not Calla, who keeps her distance).
  if (unit.classId !== 'hedgeMage') {
    const squad = ok(state, 'player').filter((a) => !a.civilian && a.id !== unit.id);
    const exposed = ok(state, 'player')
      .filter((c) => c.civilian && nearestEnemyDist(state, c.pos) <= SCREEN_REACH && !squad.some((a) => manhattan(a.pos, c.pos) === 1))
      .sort((a, b) => nearestEnemyDist(state, a.pos) - nearestEnemyDist(state, b.pos) || a.order - b.order);
    for (const c of exposed) {
      const near = tiles.filter((p) => manhattan(p, c.pos) === 1);
      if (near.length) { tiles = near; break; }
    }
  }
  const stayFacing = () => facingToward(unit.pos, ok(state, 'enemy')[0]?.pos ?? unit.pos, unit.facing);

  // Rule 2: Calla's support priorities.
  if (isCaster(unit)) {
    const support = callaSupport(state, unit, tiles);
    if (support) return support;
    // Rule 2c (Nov 27): Calla attacks only from tiles at least TUNE.callaKeepAway from every foe, if any exist.
    const safe = tiles.filter((p) => nearestEnemyDist(state, p) >= TUNE.callaKeepAway);
    if (safe.length) tiles = safe;
  }

  // Gear spec C: items before anything else when they save a life.
  const item = itemPlan(state, unit, all);
  if (item) return item;

  // Rule 4: Sellsword braces under melee pressure when it can't down anyone.
  // Rule 4b (Nov 27): a Bulwark guardian braces at any HP when a melee foe is within TUNE.braceReach tiles.
  const guarding = vow?.vowId === 'bulwark' && vow.status === 'intact';
  if (isMelee(unit) && unit.abilities.includes('brace') && abilityReady(unit, 'brace') && (guarding || unit.hp < unit.base.hp * 0.6)) {
    const reach = guarding ? TUNE.braceReach : 1;
    const meleeAdjacent = ok(state, 'enemy').some((e) => manhattan(e.pos, unit.pos) <= reach && e.abilities.some((a) => a === 'strike' || a === 'thrust' || a === 'cleave'));
    const canDown = bestAttack(state, unit, tiles, (p, s) => (p.victims.some((v) => v.downs) ? s : 0));
    if (meleeAdjacent && !canDown) {
      return { unitId: unit.id, moveTo: unit.pos, action: { abilityId: 'brace', target: unit.pos }, facing: stayFacing(), score: 1, reason: 'brace' };
    }
  }

  // Rule 3 (Wren): take the hill, then shoot from it.
  if (unit.classId === 'bowhand' && hold) {
    const high = tiles.filter((p) => heightAt(state.map, p) >= 2).sort((a, b) => manhattan(a, HILL) - manhattan(b, HILL));
    const spot = high.find((p) => samePoint(p, HILL)) ?? high[0];
    if (spot) {
      const shot = bestAttack(state, unit, [spot], (_p, s) => s);
      return shot ?? { unitId: unit.id, moveTo: spot, action: null, facing: facingToward(spot, ok(state, 'enemy')[0]?.pos ?? spot, unit.facing), score: 0, reason: 'take the hill' };
    }
  }

  // Rule 6: Tobin's Lone Blade scoring.
  const mercyLive = vow?.vowId === 'mercy' && vow.status === 'intact' && !vow.frozen;
  // GD (Mercy on the big maps): while any squad Mercy vow is intact, the others go easy on yielders too.
  const squadMercy = Object.values(state.vows).some((v) => v.vowId === 'mercy' && v.status === 'intact' && !v.frozen);
  const adjust = (p: ReturnType<typeof previewAction>, s: number) => {
    // Final Word: only on a target nothing else ready could finish from that tile (Design, Dec 10).
    if (ABILITIES[p.abilityId]?.executeBelowPct && finishedOtherwise(state, unit, p)) return 0;
    const hitsYielder = p.victims.some((v) => state.units.find((u) => u.id === v.unitId)?.yielding);
    // Slice §7: a Mercy-sworn unit never targets a yielding foe.
    if (mercyLive && hitsYielder) return 0;
    if (squadMercy && hitsYielder) s *= 0.1;
    if (!loneBladeIntact) return s;
    const downs = p.victims.some((v) => v.downs);
    if (!downs) return s;
    return adjacentAllies(state, unit, p.from).length === 0 ? s * 1.5 : 0;
  };
  const attack = bestAttack(state, unit, tiles, adjust);
  // Ember Flask: throw it when its expected burn beats the best attack.
  const flask = throwPlan(state, unit, tiles, 'item:emberFlask', EMBER_TOTAL);
  if (flask && flask.score > (attack?.score ?? 0)) return flask;
  // Act 1 kits: Mark, and self-buffs on turns with nothing better to do.
  const mark = markPlan(state, unit, tiles);
  if (mark && mark.score > (attack?.score ?? 0)) return mark;
  if (attack && attack.score >= SELF_TUNE.attackFloor) return attack;
  const self = hold ? null : selfPlan(state, unit, tiles, attack);
  if (self) return self;
  if (attack) return attack;

  if (hold) {
    return { unitId: unit.id, moveTo: unit.pos, action: null, facing: stayFacing(), score: 0, reason: 'holding the line' };
  }
  const plan = fieldGoal(state, unit, tiles) ?? advance(state, unit, tiles);
  // Bulwark: if advancing would leave her wards, prefer the best ward-adjacent tile instead.
  if (!runner && vow?.vowId === 'bulwark' && tiles.length && !tiles.some((t) => samePoint(t, plan.moveTo))) {
    return { ...plan, moveTo: tiles[0]!, reason: 'guard' };
  }
  return plan;
}

function callaSupport(state: BattleState, unit: Unit, tiles: Point[]): AiPlan | null {
  const allies = state.units.filter((u) => u.team === unit.team && u.status !== 'lost');
  const canTarget = (abilityId: string, who: Unit): Point | null => {
    if (!abilityReady(unit, abilityId)) return null;
    for (const t of tiles) {
      if (targetTiles(state, unit, abilityId, t).some((p) => samePoint(p, who.pos))) return t;
    }
    return null;
  };
  const act = (abilityId: string, who: Unit, from: Point, reason: string): AiPlan =>
    ({ unitId: unit.id, moveTo: from, action: { abilityId, target: who.pos }, facing: facingToward(from, who.pos, unit.facing), score: 1, reason });

  // The Pilgrim's kit plays the same rules: its own Mend, Sanctuary for Ward, and Absolve for a debuffed ally.
  const mend = unit.abilities.includes('mendPilgrim') ? 'mendPilgrim' : 'mend';
  const ward = unit.abilities.includes('sanctuary') ? 'sanctuary' : 'ward';
  // Rule 2b (Nov 27): the Bulwark guardian comes first for revives and Mends.
  const guardian = (a: Unit) => (vowOf(state, a.id)?.vowId === 'bulwark' ? 0 : 1);
  const downed = allies.filter((a) => a.status === 'downed').sort((a, b) => guardian(a) - guardian(b) || a.reviveCounter - b.reviveCounter || a.order - b.order);
  for (const d of downed) {
    const from = canTarget(mend, d);
    if (from) return act(mend, d, from, `revive ${d.id}`);
  }
  const hurt = allies.filter((a) => a.status === 'ok' && a.hp < a.base.hp * (guardian(a) === 0 ? TUNE.mendGuardianBelow : 0.5)).sort((a, b) => guardian(a) - guardian(b) || a.hp - b.hp || a.order - b.order);
  for (const h of hurt) {
    const from = canTarget(mend, h);
    if (from) return act(mend, h, from, `mend ${h.id}`);
  }
  if (unit.abilities.includes('absolve')) {
    const fouled = allies.filter((a) => a.status === 'ok' && a.id !== unit.id && a.modifiers.some((m) => m.dot || (m.move ?? 0) < 0 || m.vulnerable));
    for (const f of fouled) {
      const from = canTarget('absolve', f);
      if (from) return act('absolve', f, from, `absolve ${f.id}`);
    }
    // Absolve as a small heal while Mend is cooling down (Design, Dec 10).
    if (!abilityReady(unit, mend)) {
      const low = allies.filter((a) => a.status === 'ok' && a.id !== unit.id && a.base.hp - a.hp >= SELF_TUNE.absolveMissing).sort((a, b) => a.hp / a.base.hp - b.hp / b.base.hp);
      for (const l of low) {
        const from = canTarget('absolve', l);
        if (from) return act('absolve', l, from, `absolve-heal ${l.id}`);
      }
    }
  }
  const pressed = allies.filter((a) => a.status === 'ok' && ok(state, 'enemy').some((e) => manhattan(e.pos, a.pos) === 1));
  for (const p of pressed) {
    const from = canTarget(ward, p);
    if (from) return act(ward, p, from, `${ward} ${p.id}`);
  }
  return null;
}

/** Gear spec G2: a unit with its own reach objective heads for it only while every awake foe is this far away. */
export const RUNNER_CLEARANCE = 4;

/** The unit has an open reach objective of its own and every awake foe is at least RUNNER_CLEARANCE away. */
function runnerFree(state: BattleState, unit: Unit): boolean {
  if (!state.objectives.some((o) => !o.done && !o.failed && o.def.unit === unit.id && o.def.tiles.length)) return false;
  return ok(state, 'enemy').filter((e) => !isAsleep(state, e)).every((e) => manhattan(e.pos, unit.pos) >= RUNNER_CLEARANCE);
}

/**
 * Big maps (gear spec A5): with groups or objectives, head for the nearest awake foe; with none awake, an open
 * objective; then the nearest sleeping group, to wake it. A unit with its own objective heads for it first,
 * once no awake foe is within RUNNER_CLEARANCE tiles (otherwise it fights with the rest).
 */
function fieldGoal(state: BattleState, unit: Unit, tiles: Point[]): AiPlan | null {
  if (!Object.keys(state.groups).length && !state.objectives.length) return null;
  const adj = (p: Point) => [{ x: p.x + 1, y: p.y }, { x: p.x - 1, y: p.y }, { x: p.x, y: p.y + 1 }, { x: p.x, y: p.y - 1 }];
  const open = state.objectives.filter((o) => !o.done && !o.failed);
  const foes = ok(state, 'enemy');
  const awake = foes.filter((e) => !isAsleep(state, e));
  const mine = runnerFree(state, unit) ? open.find((o) => o.def.unit === unit.id && o.def.tiles.length) : undefined;
  if (mine) return advanceTo(state, unit, tiles, mine.def.tiles, `objective ${mine.def.id}`);
  if (awake.length) return advanceTo(state, unit, tiles, awake.flatMap((e) => adj(e.pos)), 'engage');
  const goal = open.find((o) => o.def.required && !o.def.unit) ?? open.find((o) => !o.def.unit);
  if (goal) return advanceTo(state, unit, tiles, goal.def.tiles, `objective ${goal.def.id}`);
  return foes.length ? advanceTo(state, unit, tiles, foes.flatMap((e) => adj(e.pos)), 'find') : null;
}

/** Item rules for squad bots (gear spec C; Programming's first pass, Design to tune). */
export const ITEM_TUNE = { poulticeBelow: 0.4 };
const EMBER_TOTAL = 6;

/** The first (tile, target) from which `abilityId` reaches `who`, scanning tiles in cost order. */
function reachWith(state: BattleState, unit: Unit, tiles: Point[], abilityId: string, who: Unit): Point | null {
  for (const t of tiles) if (targetTiles(state, unit, abilityId, t).some((p) => samePoint(p, who.pos))) return t;
  return null;
}

/**
 * Smelling Salts on a downed ally; a Poultice on the most hurt ally (self included) below ITEM_TUNE.poulticeBelow
 * of max HP; Grit Tonic on a pinned or snared ally. Bramble Seed and Pass aren't used by bots yet.
 */
function itemPlan(state: BattleState, unit: Unit, tiles: Point[]): AiPlan | null {
  if (!unit.pouch.length) return null;
  const allies = state.units.filter((u) => u.team === 'player' && !u.civilian && u.status !== 'lost');
  const use = (abilityId: string, who: Unit[], why: string): AiPlan | null => {
    if (!abilityReady(unit, abilityId)) return null;
    for (const w of who) {
      const t = reachWith(state, unit, tiles, abilityId, w);
      if (t) return { unitId: unit.id, moveTo: t, action: { abilityId, target: w.pos }, facing: unit.facing, score: 1, reason: `${why} ${w.id}` };
    }
    return null;
  };
  const hurt = (f: number) => allies.filter((u) => u.status === 'ok' && u.hp < u.base.hp * f).sort((a, b) => a.hp / a.base.hp - b.hp / b.base.hp);
  return (
    use('item:smellingSalts', allies.filter((u) => u.status === 'downed').sort((a, b) => a.reviveCounter - b.reviveCounter), 'salts on') ??
    use('item:herbPoultice', hurt(ITEM_TUNE.poulticeBelow), 'poultice on') ??
    use('item:gritTonic', allies.filter((u) => u.status === 'ok' && u.modifiers.some((m) => (m.move ?? 0) < 0)), 'tonic on')
  );
}

/** Best throw of a no-damage item: hit chance × the value it brings. */
function throwPlan(state: BattleState, unit: Unit, tiles: Point[], abilityId: string, value: number): AiPlan | null {
  if (!abilityReady(unit, abilityId)) return null;
  let best: AiPlan | null = null;
  for (const t of tiles) {
    for (const target of targetTiles(state, unit, abilityId, t)) {
      const v = previewAction(state, unit, abilityId, target, t).victims[0];
      const foe = v && state.units.find((u) => u.id === v.unitId);
      if (!v || !foe || foe.modifiers.some((m) => m.dot)) continue;
      const score = (v.hit / 100) * Math.min(value, foe.hp);
      if (!best || score > best.score) best = { unitId: unit.id, moveTo: t, action: { abilityId, target }, facing: facingToward(t, target, unit.facing), score, reason: `throw ${abilityId} for ${score.toFixed(1)}` };
    }
  }
  return best;
}

/** When the squad AI reaches for a self ability (Programming's first guess; Design tunes). */
export const SELF_TUNE = { attackFloor: 4, oathAbove: 0.6, markHit: 0.85, absolveMissing: 6 };

/**
 * Self abilities (Act 1 kits): used on a turn with no attack worth at least SELF_TUNE.attackFloor.
 * Snapped Oath while healthy with a foe in reach next turn; Frenzy before closing in; Spite when a melee foe is close.
 */
function selfPlan(state: BattleState, unit: Unit, tiles: Point[], attack: AiPlan | null): AiPlan | null {
  const foes = ok(state, 'enemy').filter((e) => !isAsleep(state, e));
  if (!foes.length) return null;
  const step = attack ?? advance(state, unit, tiles);
  const at = step.moveTo;
  const dist = Math.min(...foes.map((e) => manhattan(e.pos, at)));
  const reach = unit.base.move + 1;
  const pick = (id: string, why: string): AiPlan => ({ unitId: unit.id, moveTo: at, action: { abilityId: id, target: at }, facing: facingToward(at, foes.sort((a, b) => manhattan(a.pos, at) - manhattan(b.pos, at))[0]!.pos, unit.facing), score: 1, reason: why });
  const has = (id: string) => unit.abilities.includes(id) && abilityReady(unit, id);
  if (has('bitterOath') && unit.hp > unit.base.hp * SELF_TUNE.oathAbove && dist <= reach * 2) return pick('bitterOath', 'snapped oath');
  if (has('frenzy') && dist <= reach) return pick('frenzy', 'frenzy');
  if (has('blessing')) {
    // Blessing: on the hardest hitter (self included) that has a foe within reach next turn.
    const squad = ok(state, 'player').filter((a) => !a.civilian && manhattan(a.pos, at) <= 3);
    const ready = squad.filter((a) => foes.some((e) => manhattan(e.pos, a.pos) <= a.base.move + 1)).sort((a, b) => b.base.atk - a.base.atk || a.order - b.order)[0];
    if (ready) return { ...pick('blessing', `bless ${ready.id}`), action: { abilityId: 'blessing', target: { ...ready.pos } } };
  }
  if (has('spite') && foes.some((e) => manhattan(e.pos, at) <= e.base.move + 1 && e.abilities.some((id) => ABILITIES[id]?.melee))) return pick('spite', 'spite');
  return null;
}

/** Mark: worth the extra damage it enables over the next turn: +vulnerable per likely hit, from allies in reach and the caster. */
function markPlan(state: BattleState, unit: Unit, tiles: Point[]): AiPlan | null {
  if (!unit.abilities.includes('mark') || !abilityReady(unit, 'mark')) return null;
  const allies = ok(state, 'player').filter((a) => a.id !== unit.id && !a.civilian);
  let best: AiPlan | null = null;
  for (const t of tiles) {
    for (const target of targetTiles(state, unit, 'mark', t)) {
      const foe = state.units.find((u) => u.status === 'ok' && samePoint(u.pos, target));
      if (!foe || foe.yielding || foe.modifiers.some((m) => m.vulnerable)) continue;
      const near = allies.filter((a) => manhattan(a.pos, foe.pos) <= a.base.move + 1).length;
      const score = (near + 1) * (ABILITIES.mark?.debuff?.vulnerable ?? 2) * SELF_TUNE.markHit;
      if (score > 0 && (!best || score > best.score)) best = { unitId: unit.id, moveTo: t, action: { abilityId: 'mark', target }, facing: facingToward(t, target, unit.facing), score, reason: `mark for ${score.toFixed(1)}` };
    }
  }
  return best;
}

/** Some other ready offensive ability of the unit would down the same target from the same tile. */
function finishedOtherwise(state: BattleState, unit: Unit, p: ReturnType<typeof previewAction>): boolean {
  return unit.abilities.some((id) => {
    const a = ABILITIES[id];
    if (id === p.abilityId || !a || (a.type !== 'phys' && a.type !== 'magic') || !abilityReady(unit, id)) return false;
    if (!targetTiles(state, unit, id, p.from).some((t) => samePoint(t, p.target))) return false;
    return previewAction(state, unit, id, p.target, p.from).victims.some((v) => v.downs);
  });
}
