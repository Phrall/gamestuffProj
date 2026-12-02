import { describe, expect, it } from 'vitest';
import { ABILITIES, deriveStats, equipUnit, millFordSetup } from '../src/data';
import { endTurn, getUnit, useAbility, type BattleState } from '../src/core/battle';
import { abilityReady, previewAction } from '../src/core/combat';
import { onDowned, swearVow } from '../src/core/vows';
import { kitUnits, parseKit } from '../scripts/sim';
import { battle, flatRows, unit } from './helpers';

/** Gear spec B, C and F: loadouts, accessories, perks, consumables and the Oathstone. */
const act = (s: BattleState, id: string) => { s.activeId = id; s.moved = false; s.acted = false; };

describe('equipment (gear spec B, F)', () => {
  it('Common gear matches the old tables, so the slice does not move', () => {
    expect(deriveStats('sellsword', 3, { weapon: 'sword', armor: 'mail' })).toEqual(deriveStats('sellsword', 3));
    expect(deriveStats('bowhand', 5, { weapon: 'bow', armor: 'leather' })).toEqual(deriveStats('bowhand', 5));
  });
  it('Fine adds +1 over Common; accessories add attributes that flow through the formulas', () => {
    const base = deriveStats('sellsword', 3);
    expect(deriveStats('sellsword', 3, { weapon: 'fineSword' }).atk).toBe(base.atk + 1);
    expect(deriveStats('sellsword', 3, { armor: 'fineMail' }).def).toBe(base.def + 1);
    expect(deriveStats('sellsword', 3, { accessory: 'oakCharm' }).hp).toBe(base.hp + 4);
    expect(deriveStats('sellsword', 3, { accessory: 'ironBangle' }).atk).toBe(base.atk + 1);
  });
  it('Masterwork perks add on top: Oathbrand gives +5 hit', () => {
    const base = deriveStats('sellsword', 3);
    const s = deriveStats('sellsword', 3, { weapon: 'oathbrand' });
    expect(s.atk).toBe(base.atk + 2);
    expect(s.hitBonus).toBe((base.hitBonus ?? 0) + 5);
  });
  it('classes only take their own weapon and armor types (B2)', () => {
    expect(() => deriveStats('bowhand', 3, { weapon: 'sword' })).toThrow(/can't use Sword/);
    expect(() => deriveStats('hedgeMage', 3, { armor: 'mail' })).toThrow(/can't use Mail/);
    expect(() => deriveStats('sellsword', 3, { weapon: 'mail' })).toThrow(/not a weapon/);
  });
  it('equipUnit re-derives a squad unit and fills its pouch', () => {
    const maren = millFordSetup().units.find((u) => u.id === 'maren')!;
    const e = equipUnit(maren, { weapon: 'fineSword' }, ['herbPoultice']);
    expect(e.stats.atk).toBe(maren.stats.atk + 1);
    expect(e.pouch).toEqual(['herbPoultice']);
    expect(() => equipUnit(maren, {}, ['herbPoultice', 'herbPoultice', 'herbPoultice', 'herbPoultice'])).toThrow(/at most 3/);
    expect(() => equipUnit(maren, {}, ['sword'])).toThrow(/not a consumable/);
  });
  it('the sim kit flags put items in their slots', () => {
    const units = kitUnits(millFordSetup().units, parseKit('maren:fineSword+oakCharm', 'gear'), parseKit('all:herbPoultice', 'pouch'));
    const maren = units.find((u) => u.id === 'maren')!;
    expect(maren.loadout).toEqual({ weapon: 'fineSword', accessory: 'oakCharm' });
    expect(units.filter((u) => u.team === 'player').every((u) => u.pouch?.length === 1)).toBe(true);
    expect(() => parseKit('maren:nothing', 'gear')).toThrow(/unknown item/);
  });
});

describe('consumables (gear spec C)', () => {
  const rows = flatRows(8, 8);
  it('a Poultice heals 8, costs the action and leaves the pouch', () => {
    const s = battle(rows, [unit('a', 'player', 'sellsword', 2, 2, 'N', { pouch: ['herbPoultice'] }), unit('b', 'player', 'bowhand', 3, 2), unit('e', 'enemy', 'sellsword', 7, 7)]);
    const b = getUnit(s, 'b');
    b.hp = 5;
    act(s, 'a');
    expect(abilityReady(getUnit(s, 'a'), 'item:herbPoultice')).toBe(true);
    useAbility(s, 'a', 'item:herbPoultice', b.pos);
    expect(b.hp).toBe(13);
    expect(getUnit(s, 'a').pouch).toEqual([]);
    expect(s.acted).toBe(true);
    expect(abilityReady(getUnit(s, 'a'), 'item:herbPoultice')).toBe(false);
  });
  it('Smelling Salts revive a downed adjacent ally at 25% HP, and only a downed one', () => {
    const s = battle(rows, [unit('a', 'player', 'sellsword', 2, 2, 'N', { pouch: ['smellingSalts'] }), unit('b', 'player', 'bowhand', 3, 2), unit('e', 'enemy', 'sellsword', 7, 7)]);
    const b = getUnit(s, 'b');
    act(s, 'a');
    expect(previewAction(s, getUnit(s, 'a'), 'item:smellingSalts', b.pos).victims).toHaveLength(0);
    b.hp = 0; b.status = 'downed';
    useAbility(s, 'a', 'item:smellingSalts', b.pos);
    expect(b.status).toBe('ok');
    expect(b.hp).toBe(Math.floor(b.base.hp / 4));
  });
  it('Grit Tonic strips debuffs but keeps buffs', () => {
    const s = battle(rows, [unit('a', 'player', 'sellsword', 2, 2, 'N', { pouch: ['gritTonic'] }), unit('e', 'enemy', 'sellsword', 7, 7)]);
    const a = getUnit(s, 'a');
    a.modifiers.push({ move: -2, source: 'pinningArrow', endsOn: 'turnEnd', endsWithUnit: 'a' }, { def: 3, source: 'brace', endsOn: 'turnStart', endsWithUnit: 'a' });
    act(s, 'a');
    useAbility(s, 'a', 'item:gritTonic', a.pos);
    expect(a.modifiers.map((m) => m.source)).toEqual(['brace']);
  });
  it('Ember Flask is thrown at range 2-4 with a ranged hit roll, deals no damage and burns', () => {
    const s = battle(rows, [unit('a', 'player', 'bowhand', 2, 2, 'N', { pouch: ['emberFlask'] }), unit('e', 'enemy', 'sellsword', 2, 5)]);
    const a = getUnit(s, 'a'), e = getUnit(s, 'e');
    act(s, 'a');
    const v = previewAction(s, a, 'item:emberFlask', e.pos).victims[0]!;
    expect(v.hit).toBeLessThan(100);
    expect(v.damage).toBe(0);
    expect(previewAction(s, a, 'item:emberFlask', { x: 2, y: 3 }).victims).toHaveLength(0);
    for (let seed = 1; seed < 50; seed++) {
      const t = battle(rows, [unit('a', 'player', 'bowhand', 2, 2, 'N', { pouch: ['emberFlask'] }), unit('e', 'enemy', 'sellsword', 2, 5)], seed);
      act(t, 'a');
      const [r] = useAbility(t, 'a', 'item:emberFlask', { x: 2, y: 5 });
      if (!r!.hit) continue;
      expect(getUnit(t, 'e').hp).toBe(getUnit(t, 'e').base.hp);
      expect(getUnit(t, 'e').modifiers.find((m) => m.dot)?.dot).toMatchObject({ damage: 3, left: 2 });
      return;
    }
    throw new Error('never hit');
  });
  it('Ward Salt gives +2 Def and Res until the target’s next turn starts', () => {
    expect(ABILITIES['item:wardSalt']!.buff).toMatchObject({ def: 2, res: 2, until: 'targetNextTurnStart' });
    const s = battle(rows, [unit('a', 'player', 'sellsword', 2, 2, 'N', { pouch: ['wardSalt'] }), unit('b', 'player', 'bowhand', 3, 2), unit('e', 'enemy', 'sellsword', 7, 7)]);
    act(s, 'a');
    useAbility(s, 'a', 'item:wardSalt', { x: 3, y: 2 });
    expect(getUnit(s, 'b').modifiers[0]).toMatchObject({ def: 2, res: 2, endsOn: 'turnStart', endsWithUnit: 'b' });
    endTurn(s);
  });
});

describe('Oathstone (gear spec B4)', () => {
  it('turns aside the first vow break, then cracks', () => {
    const rows = flatRows(6, 6);
    const setup = [unit('t', 'player', 'sellsword', 2, 2, 'N', { oathstone: true }), unit('m', 'player', 'sellsword', 3, 2), unit('e', 'enemy', 'sellsword', 2, 1), unit('f', 'enemy', 'sellsword', 2, 3)];
    const s = battle(rows, setup);
    swearVow(s, 't', 'loneBlade');
    const t = getUnit(s, 't');
    onDowned(s, getUnit(s, 'e'), t);
    expect(s.vows.t!.status).toBe('intact');
    expect(t.oathstone).toBe('cracked');
    expect(s.events.some((e) => e.type === 'oathstone')).toBe(true);
    onDowned(s, getUnit(s, 'f'), t);
    expect(s.vows.t!.status).toBe('broken');
  });
});
