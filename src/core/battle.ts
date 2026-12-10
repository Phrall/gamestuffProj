import { ABILITIES, RULES, SLICE, type BattleSetup, type UnitSetup } from '../data';
import { abilityReady, inRange, lungePath, lungeStep, previewAction, takenDamage } from './combat';
import { facingToward, isPassable, key, manhattan, samePoint, tileAt } from './grid';
import { canEndMove, moveTree, occupant, pathTo } from './pathfinding';
import { nextRandom } from './rng';
import { hasPassive, teamMorale } from './stats';
import { advance } from './timeline';
import type { BattleEvent, Facing, GridMap, GroupDef, Modifier, ObjectiveState, Point, Team, TwistState, Unit, VictimResult, VowId, VowState } from './types';
import { onDowned, onIntercept, onSpared, onStrike, resolveVowsAtEnd } from './vows';

export interface BattleState {
  map: GridMap;
  units: Unit[];
  morale: Record<Team, number>;
  activeId: string | null;
  /** What the active unit has done this turn. */
  moved: boolean;
  acted: boolean;
  /** Move undo (Producer, Dec 18 #6): where the active unit stood before this turn's move, while nothing else has happened since. */
  lastMove?: { unitId: string; from: Point; facing: Facing; events: number } | null;
  turnNumber: number;
  winner: Team | null;
  rngState: number;
  seed: number;
  events: BattleEvent[];
  /** Sworn vows by unit id (§9). */
  vows: Record<string, VowState>;
  /** Per-map vow goal overrides (field maps). */
  vowGoals?: Partial<Record<VowId, number>>;
  /** Scripted twists for this battle (slice spec §10), in data order. */
  twists: (TwistState & { units: UnitSetup[] })[];
  /** Enemy groups by id and whether each is awake (gear spec A2.2). */
  groups: Record<string, { def: GroupDef; awake: boolean }>;
  /** Map objectives (gear spec A2.5). */
  objectives: ObjectiveState[];
  /** Turns started by squad units (not villagers); squadRound() counts rounds from it. */
  squadTurns: number;
  /** Squad units at battle start. */
  squadSize: number;
  /** Harvest: CT the active unit keeps at the end of this turn (act1 kits §2). */
  ctKept?: number;
}

function makeUnit(s: UnitSetup, order: number): Unit {
  return {
    id: s.id,
    name: s.name,
    team: s.team,
    classId: s.classId,
    leader: s.leader,
    base: { ...s.stats },
    abilities: [...s.abilities],
    hp: s.stats.hp,
    pos: { ...s.pos },
    facing: s.facing,
    ct: 0,
    status: 'ok',
    reviveCounter: RULES.reviveCounter,
    cooldowns: {},
    usedOnce: [],
    modifiers: [],
    moraleMove: 0,
    xp: 0,
    defeats: 0,
    order,
    ai: s.ai,
    traits: [...(s.traits ?? [])],
    ...(s.secondary ? { secondary: { ...s.secondary } } : {}),
    yieldBelow: s.yieldBelow,
    yielding: false,
    fled: false,
    civilian: !!s.civilian,
    escapeEdge: s.escapeEdge,
    prefers: s.prefers,
    group: s.group,
    pouch: [...(s.pouch ?? [])],
    ...(s.statClass ? { statClass: s.statClass, level: s.level, loadout: { ...s.loadout } } : {}),
    ...(s.oathstone ? { oathstone: 'ready' as const } : {}),
  };
}

export function createBattle(setup: BattleSetup, seed = 1): BattleState {
  return {
    map: setup.map,
    units: setup.units.map(makeUnit),
    morale: { player: RULES.morale.start, enemy: RULES.morale.start },
    activeId: null,
    moved: false,
    acted: false,
    turnNumber: 0,
    winner: null,
    rngState: seed,
    seed,
    events: [],
    vows: {},
    vowGoals: setup.vowGoals ?? {},
    twists: (setup.twists ?? []).map(({ units, ...def }) => ({ def, units, announced: false, fired: false })),
    groups: Object.fromEntries((setup.groups ?? []).map((g) => [g.id, { def: g, awake: !!g.awake }])),
    objectives: (setup.objectives ?? []).map((def) => ({ def, progress: 0, done: false, failed: false })),
    squadTurns: 0,
    squadSize: setup.units.filter((u) => u.team === 'player' && !u.civilian).length,
  };
}

// ---------- enemy groups (gear spec A2.2) ----------

export const WAKE_RADIUS = 6;

/** A unit in a group that hasn't woken yet. Units with no group are always awake. */
export function isAsleep(state: BattleState, u: Unit): boolean {
  return !!u.group && !!state.groups[u.group] && !state.groups[u.group]!.awake;
}

function wakeGroup(state: BattleState, id: string, reason: 'near' | 'damage' | 'turn' | 'tile' | 'groupWiped'): void {
  const g = state.groups[id];
  if (!g || g.awake) return;
  g.awake = true;
  emit(state, { type: 'groupWake', groupId: id, reason });
}

/** The squad round in progress: 1 while each squad unit takes its first turn, and so on (gear spec A2.2 turn triggers). */
export function squadRound(state: BattleState): number {
  return Math.ceil(state.squadTurns / Math.max(1, state.squadSize));
}

const groupMembers = (state: BattleState, id: string) => state.units.filter((u) => u.group === id);

/** A player-side unit ended a move at its tile: wake groups it came near or whose trigger tile it entered. */
function wakeOnMove(state: BattleState, mover: Unit): void {
  if (mover.team !== 'player') return;
  for (const [id, g] of Object.entries(state.groups)) {
    if (g.awake) continue;
    const r = g.def.wakeRadius ?? WAKE_RADIUS;
    if (groupMembers(state, id).some((m) => m.status === 'ok' && manhattan(m.pos, mover.pos) <= r)) wakeGroup(state, id, 'near');
    else if (g.def.triggers?.some((t) => 'tiles' in t && t.tiles.some((p) => samePoint(p, mover.pos)))) wakeGroup(state, id, 'tile');
  }
}

function wakeOnDamage(state: BattleState, t: Unit): void {
  const g = t.group ? state.groups[t.group] : undefined;
  if (g && !g.awake && g.def.wakeOnDamage !== false) wakeGroup(state, t.group!, 'damage');
}

/** Turn triggers count squad rounds (turn 10: when the squad's 10th round starts), and group-wiped triggers. */
function wakeOnTriggers(state: BattleState): void {
  for (const [id, g] of Object.entries(state.groups)) {
    if (g.awake) continue;
    for (const t of g.def.triggers ?? []) {
      if ('turn' in t && squadRound(state) >= t.turn) { wakeGroup(state, id, 'turn'); break; }
      if ('groupWiped' in t && groupMembers(state, t.groupWiped).length && groupMembers(state, t.groupWiped).every((m) => m.status !== 'ok')) { wakeGroup(state, id, 'groupWiped'); break; }
    }
  }
}

// ---------- objectives (gear spec A2.5) ----------

const onTiles = (u: Unit, tiles: Point[]) => tiles.some((p) => samePoint(p, u.pos));
const squad = (state: BattleState) => state.units.filter((u) => u.team === 'player' && !u.civilian && u.status === 'ok');

/** At the end of a player-side unit's turn. */
function updateObjectives(state: BattleState, u: Unit): void {
  for (const o of state.objectives) {
    if (o.done || o.failed) continue;
    const d = o.def;
    if (d.kind === 'reach' || d.kind === 'escort') {
      const who = d.unit ? u.id === d.unit : u.team === 'player' && !u.civilian;
      if (who && u.status === 'ok' && onTiles(u, d.tiles)) o.done = true;
    } else if (d.kind === 'hold' && u.team === 'player' && !u.civilian) {
      o.progress = squad(state).some((m) => onTiles(m, d.tiles)) ? o.progress + 1 : 0;
      if (o.progress >= (d.turns ?? 1)) o.done = true;
    }
    if (o.done) emit(state, { type: 'objective', objectiveId: d.id, done: true, failed: false });
  }
}

/** An escorted unit that is lost fails its objective (a reach for a named unit too); a downed or gone defeat target completes it. */
function failObjectives(state: BattleState): void {
  for (const o of state.objectives) {
    if (o.done || o.failed || !o.def.unit) continue;
    const u = state.units.find((x) => x.id === o.def.unit);
    if (!u) continue;
    if (o.def.kind === 'defeat' && u.status !== 'ok') o.done = true;
    else if (u.status === 'lost' && (o.def.kind === 'escort' || o.def.kind === 'reach')) o.failed = true;
    else continue;
    emit(state, { type: 'objective', objectiveId: o.def.id, done: o.done, failed: o.failed });
  }
}

/** Required objectives as win conditions: each anyOf set is one condition, every other objective its own. */
function requiredSets(state: BattleState): { done: boolean; failed: boolean }[] {
  const sets = new Map<string, ObjectiveState[]>();
  for (const o of state.objectives) if (o.def.required) sets.set(o.def.anyOf ?? `#${o.def.id}`, [...(sets.get(o.def.anyOf ?? `#${o.def.id}`) ?? []), o]);
  return [...sets.values()].map((os) => ({ done: os.some((o) => o.done), failed: os.every((o) => o.failed) }));
}

export function getUnit(state: BattleState, id: string): Unit {
  const u = state.units.find((x) => x.id === id);
  if (!u) throw new Error(`no unit ${id}`);
  return u;
}

export function activeUnit(state: BattleState): Unit | null {
  return state.activeId ? getUnit(state, state.activeId) : null;
}

const enemyOf = (t: Team): Team => (t === 'player' ? 'enemy' : 'player');

export function emit(state: BattleState, e: BattleEvent): void {
  state.events.push(e);
}

export function changeMorale(state: BattleState, team: Team, delta: number, reason: string): void {
  const m = RULES.morale;
  const value = Math.max(m.min, Math.min(m.max, state.morale[team] + delta));
  if (value === state.morale[team]) return;
  state.morale[team] = value;
  emit(state, { type: 'morale', team, delta, value, reason });
}

function expireModifiers(state: BattleState, unitId: string, when: 'turnStart' | 'turnEnd'): void {
  for (const u of state.units) {
    u.modifiers = u.modifiers.filter((m) => {
      if (!(m.endsOn === when && m.endsWithUnit === unitId)) return true;
      if (m.skip) { m.skip -= 1; return true; }
      return false;
    });
  }
}

/** Ashford Green (Design slice rules §1): what each escaped villager is worth, or null on other maps. */
export function escapeReward(state: BattleState): { morale: number; crowns: number } | null {
  const b = (SLICE.battles as Record<string, { escapeReward?: { morale: number; crowns: number } }>)[state.map.id];
  return b?.escapeReward ?? null;
}

function endBattle(state: BattleState, winner: Team): void {
  state.winner = winner;
  state.activeId = null;
  // +morale per escaped villager, paid at the end (it changes no fighting).
  const reward = escapeReward(state);
  const escaped = state.units.filter((u) => u.civilian && u.fled).length;
  if (reward && escaped) changeMorale(state, 'player', reward.morale * escaped, 'villagers escaped');
  resolveVowsAtEnd(state);
  emit(state, { type: 'battleEnd', winner });
}

function checkWinner(state: BattleState): void {
  if (state.winner) return;
  // Required objectives (gear spec A2.5): all done wins; a failed one loses. Wiping either side still ends it.
  failObjectives(state);
  const required = requiredSets(state);
  if (required.some((o) => o.failed)) return endBattle(state, 'enemy');
  if (required.length && required.every((o) => o.done)) return endBattle(state, 'player');
  for (const team of ['enemy', 'player'] as Team[]) {
    // Civilians (villagers) are not needed for the win or the loss (slice spec §5).
    const wiped = state.units.filter((u) => u.team === team && !u.civilian).every((u) => u.status !== 'ok');
    // Units a spawn twist has yet to bring in count toward the win condition (slice spec §10).
    // If the side is cleared early, the wave is pulled forward: announced next turn, arriving the turn after.
    const pending = state.twists.filter((t) => !t.fired && t.def.effect === 'spawn' && t.units.some((s) => s.team === team));
    if (wiped) for (const t of pending) t.def.firesAtTurn = Math.min(t.def.firesAtTurn, state.turnNumber + 1 + t.def.announceTurnsAhead);
    if (!pending.length && wiped) return endBattle(state, enemyOf(team));
  }
}

/**
 * Advance the timeline to the next unit that can act and start its turn (§2).
 * Downed units reaching the threshold tick their revive counter instead.
 * Returns null when the battle is over.
 */
export function startNextTurn(state: BattleState): Unit | null {
  if (state.activeId) throw new Error('end the current turn first');
  for (;;) {
    checkWinner(state);
    if (state.winner) return null;
    const u = advance(state.units);
    if (!u) return null;
    if (u.status === 'downed') {
      u.ct = 0;
      // Vigil: under a Pilgrim's watch the countdown only moves every Nth downed turn.
      const vigil = watchedBy(state, u);
      if (vigil) {
        u.vigilTurns = (u.vigilTurns ?? 0) + 1;
        if (u.vigilTurns % vigil.everyNthTurn !== 0) {
          emit(state, { type: 'trait', unitId: u.id, traitId: 'vigil' });
          continue;
        }
      }
      u.reviveCounter -= 1;
      emit(state, { type: 'reviveTick', unitId: u.id, counter: u.reviveCounter });
      if (u.reviveCounter <= 0) {
        u.status = 'lost';
        emit(state, { type: 'lost', unitId: u.id });
      }
      continue;
    }
    state.activeId = u.id;
    state.moved = false;
    state.acted = false;
    state.lastMove = null;
    state.ctKept = 0;
    state.turnNumber += 1;
    if (u.team === 'player' && !u.civilian) state.squadTurns += 1;
    runTwists(state);
    wakeOnTriggers(state);
    for (const id of Object.keys(u.cooldowns)) u.cooldowns[id] = Math.max(0, (u.cooldowns[id] ?? 0) - 1);
    expireModifiers(state, u.id, 'turnStart');
    u.moraleMove = teamMorale(state, u.team).move;
    emit(state, { type: 'turnStart', unitId: u.id });
    // Ember ticks first; a unit it downs loses its turn.
    if (!tickDots(state, u)) {
      u.ct = 0;
      emit(state, { type: 'turnEnd', unitId: u.id, facing: u.facing, ct: 0 });
      state.activeId = null;
      checkWinner(state);
      continue;
    }
    turnStartTraits(state, u);
    // Yield (slice spec §4): checked at the start of the unit's turn.
    if (u.yieldBelow !== undefined && !u.yielding && u.hp <= Math.floor(u.base.hp * u.yieldBelow)) {
      u.yielding = true;
      // Ember ends when its target starts Yielding, so a burn can't break Mercy on its own (Game Design, Nov 27).
      u.modifiers = u.modifiers.filter((m) => !m.dot);
      emit(state, { type: 'yield', unitId: u.id });
    }
    return u;
  }
}

/** The Vigil rule covering a downed unit, if a standing ally with it is within reach. */
function watchedBy(state: BattleState, u: Unit): { radius: number; everyNthTurn: number } | null {
  for (const w of state.units) {
    if (w.status !== 'ok' || w.team !== u.team || w.id === u.id) continue;
    for (const id of new Set([...w.abilities, ...w.traits])) {
      const v = ABILITIES[id]?.slowReviveCountdown;
      if (v && manhattan(w.pos, u.pos) <= v.radius) return v;
    }
  }
  return null;
}

function requireActive(state: BattleState, unitId: string): Unit {
  if (state.activeId !== unitId) throw new Error(`it is not ${unitId}'s turn`);
  return getUnit(state, unitId);
}

/** Move the active unit. Must come before acting (§2). Returns the path taken. */
export function moveUnit(state: BattleState, unitId: string, dest: Point): Point[] {
  const u = requireActive(state, unitId);
  if (state.moved || state.acted) throw new Error('already moved or acted');
  if (samePoint(u.pos, dest)) return [];
  const tree = moveTree(state, u);
  const node = tree.get(key(dest));
  if (!node || !canEndMove(state, u, node)) throw new Error('destination out of reach');
  const occ = occupant(state, dest);
  if (occ && occ.id !== u.id) throw new Error('destination occupied');
  const path = pathTo(tree, dest);
  const before = path.length > 1 ? path[path.length - 2]! : u.pos;
  const from = { ...u.pos }, facing = u.facing;
  u.facing = facingToward(before, dest, u.facing);
  u.pos = { ...dest };
  state.moved = true;
  emit(state, { type: 'move', unitId, path });
  const events = state.events.length;
  wakeOnMove(state, u);
  // A move that woke a group revealed something, so it can't be taken back.
  state.lastMove = state.events.length === events ? { unitId, from, facing, events } : null;
  return path;
}

/** Whether the active unit can take back this turn's move: it moved, hasn't acted, and nothing has happened since. */
export function canUndoMove(state: BattleState): boolean {
  const m = state.lastMove;
  return !!m && state.moved && !state.acted && m.unitId === state.activeId && state.events.length === m.events;
}

/** Take back this turn's move (Producer, Dec 18 #6). Returns the restored tile. */
export function undoMove(state: BattleState): Point {
  if (!canUndoMove(state)) throw new Error('no move to undo');
  const m = state.lastMove!;
  const u = requireActive(state, m.unitId);
  u.pos = { ...m.from };
  u.facing = m.facing;
  state.moved = false;
  state.events.pop(); // the move event, which is still the last one
  state.lastMove = null;
  return u.pos;
}

/** Use an ability on a target tile. Ends the action phase; the turn ends with endTurn. */
export function useAbility(state: BattleState, unitId: string, abilityId: string, target: Point): VictimResult[] {
  const u = requireActive(state, unitId);
  if (state.acted) throw new Error('already acted');
  const a = ABILITIES[abilityId];
  if (!a || !(a.item ? u.pouch.includes(a.item) : u.abilities.includes(abilityId))) throw new Error(`${unitId} has no ability ${abilityId}`);
  if (!abilityReady(u, abilityId)) throw new Error(`${abilityId} is not ready`);
  if (a.type !== 'self' && !inRange(state, a, u.pos, target)) throw new Error('target out of range');
  const preview = previewAction(state, u, abilityId, target);
  if (!preview.victims.length) throw new Error('no valid target');

  // Blood Price, Break Ranks, Snapped Oath: HP paid up front; it never takes the user below 1 (act1 kits §2).
  const cost = a.hpCostPct ? Math.floor((u.base.hp * a.hpCostPct) / 100) : a.hpCost ?? 0;
  if (cost > 0) {
    const paid = Math.min(cost, u.hp - 1);
    u.hp -= paid;
    emit(state, { type: 'hpCost', unitId, abilityId, damage: paid, hpAfter: u.hp });
  }
  if (a.surge) u.modifiers.push({ atk: a.surge.atk, move: a.surge.move, source: abilityId, endsOn: 'battleEnd', endsWithUnit: u.id });

  // Lunge: move to the tile next to the target first (slice spec §3).
  if (a.lunge) {
    const step = lungeStep(state, u, u.pos, target)!;
    emit(state, { type: 'move', unitId, path: lungePath(u.pos, step) });
    u.pos = { ...step };
    wakeOnMove(state, u);
  }
  if (a.type !== 'self' && !samePoint(u.pos, target)) u.facing = facingToward(u.pos, target, u.facing);
  const results: VictimResult[] = [];
  for (const v of preview.victims) {
    const t = getUnit(state, v.unitId);
    const hit = v.hit >= 100 || Math.floor(nextRandom(state) * 100) < v.hit;
    const r: VictimResult = { unitId: t.id, hit, damage: 0, heal: 0, hpAfter: t.hp };
    if (hit) {
      if (v.damage > 0) {
        t.hp = Math.max(0, t.hp - v.damage);
        r.damage = v.damage;
        wakeOnDamage(state, t);
        if (v.survives) {
          t.usedOnce.push(`trait:${v.survives}`);
          emit(state, { type: 'trait', unitId: t.id, traitId: v.survives });
        }
        if (v.pushedTo) t.pos = { ...v.pushedTo };
        r.pushedTo = v.pushedTo;
      }
      if (a.type === 'heal') {
        const wasDowned = t.status === 'downed';
        t.hp = Math.min(t.base.hp, t.hp + v.heal);
        r.heal = v.heal;
        if (wasDowned) {
          t.status = 'ok';
          t.reviveCounter = RULES.reviveCounter;
          t.vigilTurns = 0;
          emit(state, { type: 'revived', unitId: t.id, by: u.id });
          changeMorale(state, t.team, RULES.morale.events.allyRevived, 'ally revived');
        }
      }
      const buff = a.buff;
      if (buff) {
        // ownNextTurnEnd (Frenzy): lasts through the end of the caster's next turn, so this turn's end passes first.
        // A buff that ends at its target's turn end, cast on yourself (Blessing), also outlasts this turn.
        const carries = buff.until === 'ownNextTurnEnd' || (buff.until === 'targetNextTurnEnd' && t.id === u.id);
        t.modifiers.push({
          def: buff.def, res: buff.res, atk: buff.atk, eva: buff.eva, hit: buff.hit, thorns: buff.thorns, damageTakenMult: buff.damageTakenMult, allFront: buff.allFront, guardReach: buff.guardReach, source: abilityId,
          ...(a.status ? { status: a.status } : {}),
          endsOn: carries || buff.until === 'targetNextTurnEnd' ? 'turnEnd' : 'turnStart',
          endsWithUnit: buff.until === 'targetNextTurnEnd' || buff.until === 'targetNextTurnStart' ? t.id : u.id,
          ...(carries ? { skip: 1 } : {}),
        });
      }
      // Grit Tonic: strip every debuff (move penalties, Torch, Challenge, burns).
      if (a.cleanse) t.modifiers = t.modifiers.filter((m) => !(a.cleanse === 'debuffs' ? isDebuff(m) : cleansedBy(m, a.cleanse!)));
      if (a.debuff && t.hp > 0) {
        if (a.debuff.vulnerable) t.modifiers = t.modifiers.filter((m) => m.source !== abilityId);
        t.modifiers.push({ move: a.debuff.move, noWaitBonus: a.debuff.noWaitBonus, tauntBy: a.debuff.taunt ? u.id : undefined, vulnerable: a.debuff.vulnerable, ...(a.status ? { status: a.status } : {}), source: abilityId, endsOn: 'turnEnd', endsWithUnit: t.id });
      }
      // Ember: ticks at the start of the target's next turns (a new cast replaces the old one).
      if (a.dot && t.hp > 0 && !t.yielding) {
        t.modifiers = t.modifiers.filter((m) => m.source !== abilityId || !m.dot);
        t.modifiers.push({ dot: { damage: a.dot.damage, left: a.dot.turns, by: u.id }, ...(a.status ? { status: a.status } : {}), source: abilityId, endsOn: 'battleEnd', endsWithUnit: t.id });
      }
      // Feint: the target turns its back to the attacker.
      if (a.turnsTarget && t.hp > 0) t.facing = facingToward(u.pos, t.pos, t.facing);
    }
    r.hpAfter = t.hp;
    results.push(r);
  }
  // Collect: heal the user for the damage dealt.
  if (a.drain) {
    const dealt = results.reduce((n, r) => n + r.damage, 0);
    const heal = Math.min(dealt, u.base.hp - u.hp);
    if (heal > 0) { u.hp += heal; emit(state, { type: 'trait', unitId: u.id, traitId: abilityId, heal }); }
  }
  if (a.morale) changeMorale(state, u.team, a.morale, a.id);
  if (a.item) u.pouch.splice(u.pouch.indexOf(a.item), 1);
  if (a.cd) u.cooldowns[abilityId] = a.cd;
  if (a.oncePerBattle) u.usedOnce.push(abilityId);
  u.xp += 10;
  state.acted = true;
  emit(state, { type: 'ability', unitId, abilityId, target, preview, results });
  if (preview.interceptedBy) onIntercept(state, preview.interceptedBy, preview.victims[0]?.unitId ?? '', u.id, target);
  onStrike(state, u, results);

  // Spite: a melee hit on a unit with thorns hurts the attacker back, exactly.
  let thornsBy: Unit | null = null;
  if (a.melee) {
    for (const r of results) {
      const t = getUnit(state, r.unitId);
      const thorns = r.hit && r.damage > 0 && t.team !== u.team ? t.modifiers.reduce((n, m) => n + (m.thorns ?? 0), 0) : 0;
      if (thorns > 0 && u.hp > 0) {
        const dmg = Math.min(u.hp, takenDamage(u, thorns));
        u.hp -= dmg;
        emit(state, { type: 'thorns', unitId: u.id, fromId: t.id, damage: dmg, hpAfter: u.hp });
        if (u.hp === 0) thornsBy = t;
      }
    }
  }

  // Downs after the event so listeners see cause then effect.
  let kills = 0;
  for (const r of results) {
    const t = getUnit(state, r.unitId);
    if (t.hp === 0 && t.status === 'ok') { downUnit(state, t, u); if (t.team !== u.team) kills++; }
  }
  if (u.hp === 0 && u.status === 'ok') downUnit(state, u, thornsBy);
  // Harvest: a defeat keeps CT for the user.
  if (a.ctOnKill && kills > 0) state.ctKept = a.ctOnKill;
  checkWinner(state);
  return results;
}

/** A debuff modifier (gear spec D2: Pinned, Snared, Burning, Smoked, Taunted). Vow surges are not debuffs. */
export function isDebuff(m: Modifier): boolean {
  return (m.move ?? 0) < 0 || !!m.noWaitBonus || !!m.tauntBy || !!m.dot || !!m.vulnerable;
}

/** Absolve's list (Design's status names): Move penalties are Pinned, Hamstrung and Snared (Thornsnare); burns and bleeds are dots; Marked is vulnerable. */
function cleansedBy(m: Modifier, names: readonly string[]): boolean {
  const has = (...n: string[]) => n.some((x) => names.includes(x));
  return ((m.move ?? 0) < 0 && has('pinned', 'hamstrung', 'snared')) || (!!m.dot && has('burning', 'bleeding')) || (!!m.vulnerable && has('marked'));
}

function downUnit(state: BattleState, t: Unit, by: Unit | null): void {
  t.status = 'downed';
  t.reviveCounter = RULES.reviveCounter;
  t.vigilTurns = 0;
  t.modifiers = t.modifiers.filter((m) => m.endsOn === 'battleEnd');
  emit(state, { type: 'downed', unitId: t.id, by: by?.id ?? null });
  const ev = RULES.morale.events;
  // Civilians move no morale either way (Programming's call; Game Design to confirm).
  if (!t.civilian) changeMorale(state, t.team, ev.allyDowned, 'ally downed');
  if (t.leader) changeMorale(state, t.team, ev.leaderDefeated, 'leader defeated');
  if (by && by.team !== t.team) {
    by.defeats += 1;
    by.xp += 10;
    if (!t.civilian) changeMorale(state, by.team, ev.enemyDefeated, 'enemy defeated');
  }
  onDowned(state, t, by);
  // Grim Toll: units with it heal when a foe of theirs is defeated within reach.
  for (const w of state.units) {
    if (w.status !== 'ok' || w.team === t.team || w.hp >= w.base.hp) continue;
    for (const id of new Set([...w.abilities, ...w.traits])) {
      const g = ABILITIES[id]?.healOnNearbyDefeat;
      if (!g || manhattan(w.pos, t.pos) > g.radius) continue;
      const heal = Math.min(g.hp, w.base.hp - w.hp);
      w.hp += heal;
      emit(state, { type: 'trait', unitId: w.id, traitId: id, heal });
    }
  }
  // Defeated enemies and civilians leave the board at once; only squad units get a revive window (§8).
  if (t.team === 'enemy' || t.civilian) {
    t.status = 'lost';
    emit(state, { type: 'lost', unitId: t.id });
  }
}

/** End the active unit's turn, optionally choosing a facing (§2, §4). */
export function endTurn(state: BattleState, facing?: Facing): void {
  if (!state.activeId) return;
  const u = getUnit(state, state.activeId);
  if (facing) u.facing = facing;
  const c = RULES.ctAfterTurn;
  // Torch: a Wait gives only the one-action CT.
  const waited = u.modifiers.some((m) => m.noWaitBonus) ? c.oneOnly : c.waited;
  u.ct = (state.moved && state.acted ? c.movedAndActed : state.moved || state.acted ? c.oneOnly : waited) + (state.ctKept ?? 0);
  state.ctKept = 0;
  expireModifiers(state, u.id, 'turnEnd');
  emit(state, { type: 'turnEnd', unitId: u.id, facing: u.facing, ct: u.ct });
  state.activeId = null;
  if (u.team === 'player') updateObjectives(state, u);
  // A yielding foe or a civilian that ends its turn on its edge leaves the map (slice spec §4-5).
  if ((u.yielding || u.civilian) && onEscapeEdge(state, u)) flee(state, u);
  checkWinner(state);
}

// ---------- twists (slice spec §10) ----------

/** Where a spawn lands: its own tile, or the nearest free, walkable map-edge tile. */
function spawnTile(state: BattleState, want: Point, taken: Point[]): Point {
  const free = (p: Point) => {
    const t = tileAt(state.map, p);
    return isPassable(t) && !occupant(state, p) && !taken.some((q) => samePoint(p, q));
  };
  if (free(want)) return want;
  const { width: w, height: h } = state.map;
  const edge: Point[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge.push({ x, y });
  const best = edge.filter(free).sort((a, b) => manhattan(a, want) - manhattan(b, want) || a.y - b.y || a.x - b.x)[0];
  if (!best) throw new Error(`no free edge tile for a spawn near ${want.x},${want.y}`);
  return best;
}

/** Tiles a spawn twist will use if it fired now (for the announce marks). */
export function twistTiles(state: BattleState, t: BattleState['twists'][number]): Point[] {
  const taken: Point[] = [];
  for (const s of t.units) taken.push(spawnTile(state, s.pos, taken));
  return taken;
}

/** Runs at the start of every turn, after the turn number advances. */
function runTwists(state: BattleState): void {
  for (const t of state.twists) {
    const n = state.turnNumber;
    if (!t.announced && n >= t.def.firesAtTurn - t.def.announceTurnsAhead && n < t.def.firesAtTurn) {
      t.announced = true;
      emit(state, { type: 'twistAnnounce', twistId: t.def.id, firesAtTurn: t.def.firesAtTurn, tiles: twistTiles(state, t) });
    }
    if (t.fired || n < t.def.firesAtTurn) continue;
    t.fired = true;
    t.announced = true;
    const tiles = twistTiles(state, t);
    const spawned = t.units.map((s, i) => {
      const u = makeUnit({ ...s, pos: tiles[i]! }, state.units.length);
      state.units.push(u);
      return u.id;
    });
    emit(state, { type: 'twist', twistId: t.def.id, spawned });
  }
}

// ---------- traits (job system §9.4) ----------

function turnStartTraits(state: BattleState, u: Unit): void {
  // Hedge Lore: heal 2 at turn start if no foe is adjacent.
  if (hasPassive(u, 'hedgeLore') && u.hp < u.base.hp) {
    const foeAdjacent = state.units.some((e) => e.team !== u.team && e.status === 'ok' && manhattan(e.pos, u.pos) === 1);
    if (!foeAdjacent) {
      const heal = Math.min(2, u.base.hp - u.hp);
      u.hp += heal;
      emit(state, { type: 'trait', unitId: u.id, traitId: 'hedgeLore', heal });
    }
  }
}

// ---------- Yield and escapes (slice spec §4-5) ----------

/** Edge tiles a unit leaves by: civilians use their escape edge, yielding foes any edge. */
export function escapeTiles(state: BattleState, u: Unit): Point[] {
  const { width: w, height: h } = state.map;
  const out: Point[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const edge = u.civilian && u.escapeEdge
        ? (u.escapeEdge === 'N' && y === 0) || (u.escapeEdge === 'S' && y === h - 1) || (u.escapeEdge === 'W' && x === 0) || (u.escapeEdge === 'E' && x === w - 1)
        : x === 0 || y === 0 || x === w - 1 || y === h - 1;
      if (edge && isPassable(tileAt(state.map, { x, y }))) out.push({ x, y });
    }
  }
  return out;
}

const onEscapeEdge = (state: BattleState, u: Unit) => escapeTiles(state, u).some((p) => samePoint(p, u.pos));

function flee(state: BattleState, u: Unit): void {
  u.status = 'lost';
  u.fled = true;
  emit(state, { type: 'fled', unitId: u.id, civilian: u.civilian });
  if (u.yielding) {
    changeMorale(state, u.team, SLICE.yield.moraleOnFlee, 'foe fled');
    onSpared(state, u);
  }
  checkWinner(state);
}

/** Damage-over-time ticks at turn start. Returns false if the unit went down. */
function tickDots(state: BattleState, u: Unit): boolean {
  for (const m of u.modifiers.filter((x) => x.dot)) {
    const dot = m.dot!;
    const damage = Math.min(u.hp, takenDamage(u, dot.damage));
    u.hp -= damage;
    dot.left -= 1;
    emit(state, { type: 'dot', unitId: u.id, damage, hpAfter: u.hp });
    if (damage > 0) wakeOnDamage(state, u);
    if (dot.left <= 0) u.modifiers = u.modifiers.filter((x) => x !== m);
    if (u.hp === 0) {
      const by = state.units.find((x) => x.id === dot.by) ?? null;
      u.modifiers = u.modifiers.filter((x) => !x.dot);
      downUnit(state, u, by);
      return false;
    }
  }
  return true;
}
