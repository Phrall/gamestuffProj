import { describe, expect, it } from 'vitest';
import { createBattle, endTurn, isAsleep, moveUnit, squadRound, startNextTurn, useAbility, type BattleState } from '../src/core/battle';
import { planTurn } from '../src/core/ai';
import { canEndMove, moveTree, reachableTiles } from '../src/core/pathfinding';
import { key } from '../src/core/grid';
import { fieldSetup, parseMap, type BattleSetup, type FieldMap } from '../src/data';
import { fieldStats } from '../scripts/sim';
import { swearVow, vowDef } from '../src/core/vows';
import { flatRows, unit } from './helpers';

/** Gear spec A2: roads, sleeping groups and objectives. */
const act = (s: BattleState, id: string) => { s.activeId = id; s.moved = false; s.acted = false; };
function setup(rows: string[], units: BattleSetup['units'], extra: Partial<BattleSetup> = {}): BattleState {
  return createBattle({ map: parseMap({ id: 't', name: 't', width: rows[0]!.split(' ').length, height: rows.length, rows }), units, ...extra }, 1);
}

describe('roads (A2.4)', () => {
  it('parses R codes with a height suffix', () => {
    const m = parseMap({ id: 't', name: 't', width: 3, height: 1, rows: ['R R1 R1.5'] });
    expect(m.tiles.map((t) => [t.road, t.height])).toEqual([[true, 0], [true, 1], [true, 1.5]]);
  });
  it('a turn that starts and ends on road gets +1 Move', () => {
    const rows = ['R R R R R R R R R R', ...flatRows(10, 1)];
    const s = setup(rows, [unit('a', 'player', 'sellsword', 0, 0), unit('b', 'player', 'sellsword', 0, 1)]);
    const a = s.units[0]!, move = a.base.move;
    const far = moveTree(s, a).get(key({ x: move + 1, y: 0 }))!;
    expect(canEndMove(s, a, far)).toBe(true);
    // Leaving the road at the same cost is not allowed.
    const off = moveTree(s, a).get(key({ x: move, y: 1 }))!;
    expect(off.cost).toBe(move + 1);
    expect(canEndMove(s, a, off)).toBe(false);
    expect(reachableTiles(s, a).some((n) => n.pos.x === move && n.pos.y === 1)).toBe(false);
    // Starting off the road gives nothing.
    const b = s.units[1]!;
    expect(reachableTiles(s, b).some((n) => n.pos.x === move + 1)).toBe(false);
    act(s, 'a');
    moveUnit(s, 'a', { x: move + 1, y: 0 });
    expect(a.pos.x).toBe(move + 1);
  });
});

describe('sleeping groups (A2.2)', () => {
  const units = () => [unit('p', 'player', 'sellsword', 0, 9), unit('q', 'player', 'bowhand', 1, 9), unit('e', 'enemy', 'sellsword', 9, 0, 'S', { group: 'g' }), unit('f', 'enemy', 'sellsword', 8, 0, 'S', { group: 'h' })];
  it('a sleeping unit holds; a player ending a move within the radius wakes its group only', () => {
    const s = setup(flatRows(10, 10), units(), { groups: [{ id: 'g', wakeRadius: 6 }, { id: 'h', wakeRadius: 2 }] });
    const e = s.units.find((u) => u.id === 'e')!;
    expect(isAsleep(s, e)).toBe(true);
    act(s, 'e');
    expect(planTurn(s, e).reason).toBe('asleep');
    act(s, 'p');
    const p = s.units[0]!;
    const dest = reachableTiles(s, p).map((n) => n.pos).sort((a, b) => (b.x - b.y) - (a.x - a.y))[0]!;
    moveUnit(s, 'p', dest);
    const d = Math.abs(dest.x - 9) + dest.y;
    expect(s.groups.g!.awake).toBe(d <= 6);
    expect(s.groups.h!.awake).toBe(false);
  });
  it('damage to a member wakes its group', () => {
    const s = setup(flatRows(10, 10), [unit('p', 'player', 'bowhand', 9, 4), unit('e', 'enemy', 'sellsword', 9, 0, 'S', { group: 'g' })], { groups: [{ id: 'g', wakeRadius: 1 }] });
    act(s, 'p');
    useAbility(s, 'p', 'shoot', { x: 9, y: 0 });
    expect(s.groups.g!.awake).toBe(true);
    expect(s.events.some((e) => e.type === 'groupWake' && e.reason === 'damage')).toBe(true);
  });
  it('turn triggers count squad rounds, not battle turns', () => {
    const s = setup(flatRows(10, 10), units(), { groups: [{ id: 'g', triggers: [{ turn: 3 }] }, { id: 'h', wakeRadius: 0 }] });
    let guard = 0;
    while (squadRound(s) < 3 && guard++ < 100) { const u = startNextTurn(s)!; if (!s.groups.g!.awake) expect(squadRound(s)).toBeLessThan(3); endTurn(s); void u; }
    expect(s.groups.g!.awake).toBe(true);
    expect(s.turnNumber).toBeGreaterThan(4);
  });
  it('a group-wiped trigger wakes the next group', () => {
    const s = setup(flatRows(10, 10), units(), { groups: [{ id: 'g', wakeRadius: 0 }, { id: 'h', wakeRadius: 0, triggers: [{ groupWiped: 'g' }] }] });
    s.units.find((u) => u.id === 'e')!.status = 'lost';
    startNextTurn(s);
    expect(s.groups.h!.awake).toBe(true);
  });
});

describe('objectives (A2.5)', () => {
  it('reach by a named unit wins; defeat in the same anyOf set also wins', () => {
    const units = [unit('p', 'player', 'sellsword', 0, 1), unit('q', 'player', 'sellsword', 5, 5), unit('e', 'enemy', 'sellsword', 9, 9)];
    const objectives = [
      { id: 'reach', kind: 'reach' as const, unit: 'p', tiles: [{ x: 0, y: 0 }], required: true, anyOf: 'win' },
      { id: 'kill', kind: 'defeat' as const, unit: 'e', tiles: [], required: true, anyOf: 'win' },
    ];
    const s = setup(flatRows(10, 10), units, { objectives });
    act(s, 'q');
    moveUnit(s, 'q', { x: 5, y: 4 });
    endTurn(s);
    startNextTurn(s);
    expect(s.winner).toBeNull();
    s.activeId = null;
    act(s, 'p');
    moveUnit(s, 'p', { x: 0, y: 0 });
    endTurn(s);
    startNextTurn(s);
    expect(s.winner).toBe('player');

    const t = setup(flatRows(10, 10), units, { objectives });
    t.units.find((u) => u.id === 'e')!.status = 'downed';
    t.units.push({ ...t.units.find((u) => u.id === 'e')!, id: 'e2', status: 'ok', pos: { x: 9, y: 0 } });
    startNextTurn(t);
    expect(t.winner).toBe('player');
  });
  it('a required reach fails when its unit is lost, unless another win in its set remains', () => {
    const units = [unit('p', 'player', 'sellsword', 0, 1), unit('q', 'player', 'sellsword', 5, 5), unit('e', 'enemy', 'sellsword', 9, 9)];
    const alone = setup(flatRows(10, 10), units, { objectives: [{ id: 'reach', kind: 'reach', unit: 'p', tiles: [{ x: 0, y: 0 }], required: true }] });
    alone.units[0]!.status = 'lost';
    startNextTurn(alone);
    expect(alone.winner).toBe('enemy');
    const set = setup(flatRows(10, 10), units, { objectives: [
      { id: 'reach', kind: 'reach', unit: 'p', tiles: [{ x: 0, y: 0 }], required: true, anyOf: 'win' },
      { id: 'kill', kind: 'defeat', unit: 'e', tiles: [], required: true, anyOf: 'win' },
    ] });
    set.units[0]!.status = 'lost';
    startNextTurn(set);
    expect(set.winner).toBeNull();
  });
  it('hold needs a squad unit on the tiles for N squad turns in a row', () => {
    const units = [unit('p', 'player', 'sellsword', 0, 0), unit('e', 'enemy', 'sellsword', 9, 9)];
    const s = setup(flatRows(10, 10), units, { objectives: [{ id: 'h', kind: 'hold', tiles: [{ x: 0, y: 0 }], turns: 2, required: true }] });
    act(s, 'p'); endTurn(s);
    expect(s.objectives[0]!.progress).toBe(1);
    act(s, 'p'); endTurn(s);
    expect(s.objectives[0]!.done).toBe(true);
  });
});

describe('field map loader', () => {
  const map: FieldMap = {
    name: 'Test Field', squadLevel: 5, size: [4, 4],
    legend: { W: { kind: 'water', impassable: true }, R: { kind: 'road', terrain: 'road' }, T: { kind: 'ground', cost: 2, terrain: 'trees' }, F: { kind: 'ford', terrain: 'ford' } },
    rows: ['1 R1.5 T1 0', 'W F0 0.5 0', '0 R0 0 0', '0 R0 0 0'],
    deployZones: [{ id: 'main', tiles: [[1, 3], [2, 3], [1, 2]] }], deployMax: 2,
    groups: [{ id: 'g', wake: { radius: 3, onDamage: true, trigger: [{ tile: { rows: [0, 1] }, team: 'player' }, { turn: 4 }] } }],
    enemies: [{ id: 'r', name: 'Raider', statClass: 'raider', level: 5, pos: [3, 0], facing: 'S', abilities: ['hack'], group: 'g' }],
    props: [{ id: 'wheel', pos: [3, 1], blocks: 'move', height: 2 }],
    objectives: [{ id: 'kill', kind: 'defeat', unit: 'r', required: true, anyOf: 'win' }],
  };
  it('reads tiles, props, deploy, groups and objectives', () => {
    const s = fieldSetup(map);
    const t = (x: number, y: number) => s.map.tiles[y * 4 + x]!;
    expect(t(1, 0)).toMatchObject({ kind: 'ground', height: 1.5, road: true });
    expect(t(2, 0)).toMatchObject({ kind: 'ground', height: 1, cost: 2, terrain: 'trees' });
    expect(t(0, 1).kind).toBe('water');
    expect(t(1, 1).kind).toBe('ford');
    expect(t(3, 1).kind).toBe('boulder');
    expect(s.map.props).toHaveLength(1);
    const squad = s.units.filter((u) => u.team === 'player');
    expect(squad.map((u) => u.pos)).toEqual([{ x: 1, y: 2 }, { x: 1, y: 3 }]);
    expect(s.units.find((u) => u.id === 'r')!.group).toBe('g');
    expect(s.groups![0]!.triggers![0]).toEqual({ tiles: [0, 1].flatMap((y) => [0, 1, 2, 3].map((x) => ({ x, y }))) });
    expect(s.groups![0]!.triggers![1]).toEqual({ turn: 4 });
    expect(s.objectives![0]).toMatchObject({ kind: 'defeat', unit: 'r', anyOf: 'win', required: true });
  });
  it('fields recruits by class id and puts units in their deploy zones, capped by deployMax', () => {
    const m: FieldMap = { ...map, size: [4, 4], deployZones: [{ id: 'main', tiles: [[1, 3], [2, 3]] }, { id: 'flank', tiles: [[0, 2]] }], deployMax: 3 };
    const s = fieldSetup(m, { squad: ['maren', 'warden', 'wren', 'tobin'], deploy: { wren: 'flank' } });
    const squad = s.units.filter((u) => u.team === 'player');
    expect(squad.map((u) => [u.id, u.pos.x, u.pos.y])).toEqual([['maren', 1, 3], ['warden', 2, 3], ['wren', 0, 2]]);
    expect(squad[1]).toMatchObject({ classId: 'warden', name: 'Warden' });
    expect(squad[1]!.abilities).toContain('shieldBash');
    expect(() => fieldSetup(m, { squad: ['maren', 'tobin', 'wren'] , deploy: { tobin: 'flank', wren: 'flank' } })).toThrow(/no free tile/);
  });
  it('rejects unknown deploy zones and units listed twice', () => {
    expect(() => fieldSetup(map, { deploy: { wren: 'nowhere' } })).toThrow(/unknown deploy zone nowhere/);
    expect(() => fieldSetup(map, { squad: ['maren', 'maren'] })).toThrow(/maren is listed twice/);
    expect(() => fieldSetup({ ...map, guests: ['maren'] }, { squad: ['maren', 'tobin'] })).toThrow(/listed twice/);
    expect(() => fieldSetup(map, { squad: ['maren', 'tobin', 'ash'] })).toThrow(/unknown squad unit ash/);
  });
  it('always fields guests, within deployMax, and passes per-map vow goals on', () => {
    const m: FieldMap = { ...map, deployMax: 3, guests: ['warden'], vowGoals: { loneBlade: 2 } };
    const s = fieldSetup(m, { squad: ['maren', 'tobin', 'wren', 'calla'] });
    expect(s.units.filter((u) => u.team === 'player').map((u) => u.id)).toEqual(['maren', 'tobin', 'warden']);
    const b = createBattle(s, 1);
    swearVow(b, 'maren', 'loneBlade');
    swearVow(b, 'tobin', 'bulwark');
    expect(b.vows.maren!.goal).toBe(2);
    expect(b.vows.tobin!.goal).toBe(vowDef('bulwark').goal);
  });
  it('auto-deploys by role: melee front centre, ranged front edge, healers back', () => {
    const zone = [0, 1, 2, 3].flatMap((x) => [[x, 2], [x, 3]]);
    const m: FieldMap = { ...map, rows: ['0 0 0 0', '0 0 0 0', '0 0 0 0', '0 0 0 0'], props: [], deployZones: [{ id: 'main', tiles: zone }], deployMax: 5, guests: ['warden'] };
    const s = fieldSetup(m, { squad: ['calla', 'wren', 'maren', 'tobin'] });
    const at = Object.fromEntries(s.units.filter((u) => u.team === 'player').map((u) => [u.id, [u.pos.x, u.pos.y]]));
    expect(at).toEqual({ maren: [1, 2], tobin: [2, 2], warden: [0, 2], wren: [3, 2], calla: [1, 3] });
  });
  it('trees cost 2 to enter', () => {
    const s = createBattle(fieldSetup(map), 1);
    const a = s.units[0]!;
    a.pos = { x: 2, y: 1 };
    expect(moveTree(s, a).get(key({ x: 2, y: 0 }))!.cost).toBe(2);
  });
  it('the sim counts contact, idle turns and length in squad rounds', () => {
    const s = createBattle(fieldSetup(map), 1);
    const f = fieldStats(s);
    expect(f).toMatchObject({ contactRound: null, squadTurns: 0, idleTurns: 0 });
  });
});

describe('squad bots on field maps (gear spec G2)', () => {
  it('a unit with its own reach objective runs for it only with no awake foe within 4', async () => {
    const { newSquadMemory, planSquadTurn } = await import('../src/core/squadAi');
    const objectives = [{ id: 'exit', kind: 'reach' as const, unit: 'p', tiles: [{ x: 0, y: 0 }], required: true }];
    const near = setup(flatRows(10, 10), [unit('p', 'player', 'bowhand', 5, 9), unit('e', 'enemy', 'sellsword', 8, 9)], { objectives, groups: [{ id: 'g', awake: true }] });
    near.units[1]!.group = 'g';
    act(near, 'p');
    expect(planSquadTurn(near, near.units[0]!, newSquadMemory(near, { millFord: false })).reason).not.toMatch(/^objective exit/);
    const far = setup(flatRows(10, 10), [unit('p', 'player', 'bowhand', 5, 9), unit('e', 'enemy', 'sellsword', 9, 0)], { objectives, groups: [{ id: 'g', awake: true }] });
    far.units[1]!.group = 'g';
    act(far, 'p');
    expect(planSquadTurn(far, far.units[0]!, newSquadMemory(far, { millFord: false })).reason).toMatch(/^objective exit/);
  });
});
