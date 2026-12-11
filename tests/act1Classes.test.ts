import { describe, expect, it } from 'vitest';
import { endTurn, getUnit, startNextTurn, useAbility } from '../src/core/battle';
import { lungeStep, previewAction, targetTiles } from '../src/core/combat';
import { effectiveStats } from '../src/core/stats';
import { ABILITIES, CLASSES, deriveStats, RULES } from '../src/data';
import { battle, flatRows, unit } from './helpers';

// Act 1 shadow classes: engine hooks from Design's act1-classes-kits.md §3.
const dummy = (over = {}) => ({ stats: { hp: 40, atk: 1, mag: 1, def: 0, res: 0, spd: 1, move: 4, jump: 2, eva: 0, ...over } });
const fast = { spd: 12 };
const sure = { hitBonus: 200 };

describe('Act 1 shadow class data', () => {
  it('derives the kits doc stat blocks at level 5', () => {
    expect(deriveStats('forsworn', 5)).toMatchObject({ hp: 34, atk: 12, def: 5, res: 2, spd: 5, eva: 6 });
    expect(deriveStats('reaver', 5)).toMatchObject({ hp: 30, atk: 11, def: 3, res: 3, spd: 8, eva: 17 }); // v1.2: base VIT 8 gives +4 HP and +1 Def
    expect(deriveStats('executioner', 5)).toMatchObject({ hp: 24, mag: 12, def: 1, res: 5, spd: 5, eva: 9 });
  });
  it('has every ability in the three kits', () => {
    for (const c of ['forsworn', 'reaver', 'executioner']) for (const id of CLASSES[c]!.abilities) expect(ABILITIES[id], `${c}:${id}`).toBeDefined();
  });
});

describe('Forsworn', () => {
  it('Blood Price costs 3 HP before the roll and never takes the user below 1', () => {
    const s = battle(flatRows(3, 1), [unit('f', 'player', 'forsworn', 0, 0, 'E', { stats: { ...deriveStats('forsworn', 3), ...fast, ...sure } }), unit('e', 'enemy', 'sellsword', 1, 0, 'W', dummy())]);
    const f = getUnit(s, 'f');
    startNextTurn(s);
    const hp = f.hp;
    useAbility(s, 'f', 'bloodPrice', { x: 1, y: 0 });
    expect(f.hp).toBe(hp - 3);
    endTurn(s);
    f.hp = 2; f.cooldowns = {};
    startNextTurn(s); if (s.activeId !== 'f') { endTurn(s); startNextTurn(s); }
    useAbility(s, 'f', 'bloodPrice', { x: 1, y: 0 });
    expect(f.hp).toBe(1);
  });
  it('Snapped Oath: loses 25% of max HP, then +3 Atk and +1 Move for the battle', () => {
    const s = battle(flatRows(3, 1), [unit('f', 'player', 'forsworn', 0, 0, 'E', { stats: { ...deriveStats('forsworn', 3), ...fast } }), unit('e', 'enemy', 'sellsword', 2, 0, 'W', dummy())]);
    const f = getUnit(s, 'f');
    startNextTurn(s);
    const before = effectiveStats(s, f);
    useAbility(s, 'f', 'bitterOath', f.pos);
    expect(f.hp).toBe(f.base.hp - Math.floor(f.base.hp / 4));
    const after = effectiveStats(s, f);
    expect(after.move).toBe(before.move + 1);
    // +3 from the surge, plus Wrath for any full quarter now missing.
    const wrath = Math.floor(((f.base.hp - f.hp) * 4) / f.base.hp);
    expect(after.atk).toBe(before.atk + 3 + wrath);
    expect(f.modifiers.find((m) => m.source === 'bitterOath')?.endsOn).toBe('battleEnd');
  });
  it('Wrath: +1 Atk per full 25% of max HP missing, up to +3', () => {
    const s = battle(flatRows(2, 1), [unit('f', 'player', 'forsworn', 0, 0, 'E', { stats: { ...deriveStats('forsworn', 3), hp: 40 } })]);
    const f = getUnit(s, 'f');
    const base = effectiveStats(s, f).atk;
    f.hp = 31; expect(effectiveStats(s, f).atk).toBe(base);
    f.hp = 30; expect(effectiveStats(s, f).atk).toBe(base + 1);
    f.hp = 1; expect(effectiveStats(s, f).atk).toBe(base + 3);
  });
  it('Spite: a melee attacker that hits takes 3 back, exactly', () => {
    const s = battle(flatRows(3, 1), [unit('f', 'player', 'forsworn', 0, 0, 'E', { stats: { ...deriveStats('forsworn', 3), spd: 20 } }), unit('e', 'enemy', 'sellsword', 1, 0, 'W', { ...dummy({ atk: 10, spd: 12 }), abilities: ['strike'], stats: { ...dummy({ atk: 10, spd: 12 }).stats, ...sure } })]);
    const f = getUnit(s, 'f'), e = getUnit(s, 'e');
    startNextTurn(s);
    useAbility(s, 'f', 'spite', f.pos);
    endTurn(s);
    expect(startNextTurn(s)!.id).toBe('e');
    useAbility(s, 'e', 'strike', f.pos);
    expect(e.hp).toBe(40 - 3);
    expect(s.events.some((ev) => ev.type === 'thorns' && ev.unitId === 'e' && ev.fromId === 'f' && ev.damage === 3)).toBe(true);
  });
});

describe('Reaver', () => {
  it('Rend: the hit applies Bleeding, 2 a turn for 2 turns', () => {
    const s = battle(flatRows(3, 1), [unit('r', 'player', 'reaver', 0, 0, 'E', { stats: { ...deriveStats('reaver', 3), ...fast, ...sure } }), unit('e', 'enemy', 'sellsword', 1, 0, 'W', dummy())]);
    startNextTurn(s);
    useAbility(s, 'r', 'rend', { x: 1, y: 0 });
    expect(getUnit(s, 'e').modifiers.find((m) => m.dot)).toMatchObject({ dot: { damage: 2, left: 2 }, status: 'bleeding' });
  });
  it('Pounce: reaches 2-3 tiles in a line, lands next to the target, and needs a clear path', () => {
    const s = battle(flatRows(5, 1), [unit('r', 'player', 'reaver', 0, 0, 'E', { stats: { ...deriveStats('reaver', 3), ...fast, ...sure } }), unit('e', 'enemy', 'sellsword', 3, 0, 'W', dummy())]);
    const r = getUnit(s, 'r');
    expect(lungeStep(s, r, r.pos, { x: 3, y: 0 })).toEqual({ x: 2, y: 0 });
    startNextTurn(s);
    useAbility(s, 'r', 'pounce', { x: 3, y: 0 });
    expect(r.pos).toEqual({ x: 2, y: 0 });
    const blocked = battle(flatRows(5, 1), [unit('r', 'player', 'reaver', 0, 0, 'E'), unit('x', 'enemy', 'sellsword', 1, 0, 'W', dummy()), unit('e', 'enemy', 'sellsword', 3, 0, 'W', dummy())]);
    expect(targetTiles(blocked, getUnit(blocked, 'r'), 'pounce')).not.toContainEqual({ x: 3, y: 0 });
  });
  it('Frenzy: +3 Atk and −5 Eva that last through the Reaver\'s next turn', () => {
    const s = battle(flatRows(3, 1), [unit('r', 'player', 'reaver', 0, 0, 'E', { stats: { ...deriveStats('reaver', 3), ...fast } }), unit('e', 'enemy', 'sellsword', 2, 0, 'W', dummy({ spd: 6 }))]);
    const r = getUnit(s, 'r');
    const before = effectiveStats(s, r);
    startNextTurn(s);
    useAbility(s, 'r', 'frenzy', r.pos);
    endTurn(s);
    expect(startNextTurn(s)!.id).toBe('r');
    expect(effectiveStats(s, r).atk).toBe(before.atk + 3);
    expect(effectiveStats(s, r).eva).toBe(Math.max(0, before.eva - 5));
    endTurn(s);
    expect(effectiveStats(s, r).atk).toBe(before.atk);
  });
  it('Harvest keeps 50 CT after a defeat; Red Tally adds +1 Atk per defeat, up to +3', () => {
    const s = battle(flatRows(3, 1), [unit('r', 'player', 'reaver', 0, 0, 'E', { stats: { ...deriveStats('reaver', 3), ...fast, ...sure } }), unit('e', 'enemy', 'sellsword', 1, 0, 'W', dummy({ hp: 1 })), unit('z', 'enemy', 'sellsword', 2, 0, 'W', dummy())]);
    const r = getUnit(s, 'r');
    const atk = effectiveStats(s, r).atk;
    startNextTurn(s);
    useAbility(s, 'r', 'harvest', { x: 1, y: 0 });
    endTurn(s);
    expect(r.ct).toBe(RULES.ctAfterTurn.oneOnly + 50);
    expect(effectiveStats(s, r).atk).toBe(atk + 1);
    r.defeats = 9;
    expect(effectiveStats(s, r).atk).toBe(atk + 3);
  });
});

describe('Executioner', () => {
  it('Sentence: +6 power at or below half HP', () => {
    const s = battle(flatRows(4, 1), [unit('x', 'player', 'executioner', 0, 0, 'E'), unit('e', 'enemy', 'sellsword', 2, 0, 'W', dummy())]);
    const e = getUnit(s, 'e');
    const full = previewAction(s, getUnit(s, 'x'), 'sentence', e.pos).victims[0]!.damage;
    e.hp = 20;
    expect(previewAction(s, getUnit(s, 'x'), 'sentence', e.pos).victims[0]!.damage).toBe(full + 6);
  });
  it('Mark: +2 damage from every source until the end of the target\'s next turn, Bleeding ticks too', () => {
    const s = battle(flatRows(4, 1), [unit('x', 'player', 'executioner', 0, 0, 'E', { stats: { ...deriveStats('executioner', 3), ...fast } }), unit('e', 'enemy', 'sellsword', 2, 0, 'W', dummy())]);
    const x = getUnit(s, 'x'), e = getUnit(s, 'e');
    const plain = previewAction(s, x, 'hex', e.pos).victims[0]!.damage;
    startNextTurn(s);
    useAbility(s, 'x', 'mark', e.pos);
    expect(e.modifiers.find((m) => m.source === 'mark')).toMatchObject({ vulnerable: 2, status: 'marked', endsOn: 'turnEnd', endsWithUnit: 'e' });
    expect(previewAction(s, x, 'hex', e.pos).victims[0]!.damage).toBe(plain + 2);
  });
  it('Collect heals the Executioner for the damage dealt', () => {
    const s = battle(flatRows(3, 1), [unit('x', 'player', 'executioner', 0, 0, 'E', { stats: { ...deriveStats('executioner', 3), ...fast } }), unit('e', 'enemy', 'sellsword', 1, 0, 'W', dummy())]);
    const x = getUnit(s, 'x');
    x.hp = 5;
    startNextTurn(s);
    const [r] = useAbility(s, 'x', 'drain', { x: 1, y: 0 });
    expect(x.hp).toBe(Math.min(x.base.hp, 5 + r!.damage));
  });
  it('Final Word defeats a target at 25% HP or less outright, but never a leader', () => {
    const s = battle(flatRows(4, 1), [unit('x', 'player', 'executioner', 0, 0, 'E'), unit('e', 'enemy', 'sellsword', 2, 0, 'W', dummy({ res: 30 })), unit('l', 'enemy', 'sellsword', 0, 0, 'W', { ...dummy({ res: 30 }), leader: true, pos: { x: 3, y: 0 } })]);
    const x = getUnit(s, 'x'), e = getUnit(s, 'e'), l = getUnit(s, 'l');
    e.hp = 10; l.hp = 10;
    expect(previewAction(s, x, 'finalWord', e.pos).victims[0]).toMatchObject({ downs: true, hpAfter: 0 });
    expect(previewAction(s, x, 'finalWord', l.pos).victims[0]!.downs).toBe(false);
    e.hp = 11;
    expect(previewAction(s, x, 'finalWord', e.pos).victims[0]!.downs).toBe(false);
  });
  it('Grim Toll heals 3 when a foe within 3 tiles is defeated', () => {
    const s = battle(flatRows(5, 1), [unit('w', 'player', 'sellsword', 0, 0, 'E', { stats: { ...deriveStats('sellsword', 3), ...fast, ...sure } }), unit('e', 'enemy', 'sellsword', 1, 0, 'W', dummy({ hp: 1 })), unit('x', 'player', 'executioner', 3, 0, 'W')]);
    const x = getUnit(s, 'x');
    x.hp = 5;
    startNextTurn(s);
    useAbility(s, 'w', 'strike', { x: 1, y: 0 });
    expect(x.hp).toBe(8);
  });
});

describe('AI pass for the Act 1 kits', () => {
  it('values Rend\'s bleed, so it beats Strike on a healthy foe', async () => {
    const { expectedScore } = await import('../src/core/ai');
    const s = battle(flatRows(3, 1), [unit('r', 'player', 'reaver', 0, 0, 'E', { stats: { ...deriveStats('reaver', 3), ...sure } }), unit('e', 'enemy', 'sellsword', 1, 0, 'W', dummy())]);
    const r = getUnit(s, 'r');
    const score = (id: string) => expectedScore(s, r, previewAction(s, r, id, { x: 1, y: 0 }));
    expect(score('rend')).toBeGreaterThan(score('strike'));
  });
  it('the squad AI swears Snapped Oath when no foe is in reach yet', async () => {
    const { newSquadMemory, planSquadTurn } = await import('../src/core/squadAi');
    const s = battle(flatRows(12, 1), [unit('f', 'player', 'forsworn', 0, 0, 'E', { stats: { ...deriveStats('forsworn', 3), ...fast } }), unit('e', 'enemy', 'sellsword', 9, 0, 'W', dummy())]);
    startNextTurn(s);
    const plan = planSquadTurn(s, getUnit(s, 'f'), newSquadMemory(s, { millFord: false }));
    expect(plan.action?.abilityId).toBe('bitterOath');
  });
});

describe('Pilgrim', () => {
  it('Absolve heals 4 and strips only the listed statuses', () => {
    const s = battle(flatRows(5, 1), [unit('p', 'player', 'pilgrim', 0, 0, 'E', { stats: { ...deriveStats('pilgrim', 3), ...fast } }), unit('a', 'player', 'sellsword', 2, 0, 'E', { stats: { ...deriveStats('sellsword', 3), spd: 1 } }), unit('e', 'enemy', 'sellsword', 4, 0, 'W', dummy())]);
    const a = getUnit(s, 'a');
    a.hp -= 10;
    a.modifiers.push({ move: -2, source: 'pinningArrow', endsOn: 'turnEnd', endsWithUnit: 'a' }, { dot: { damage: 2, left: 2, by: 'x' }, source: 'rend', endsOn: 'battleEnd', endsWithUnit: 'a' }, { vulnerable: 2, source: 'mark', endsOn: 'turnEnd', endsWithUnit: 'a' }, { tauntBy: 'x', source: 'challenge', endsOn: 'turnEnd', endsWithUnit: 'a' });
    const hp = a.hp;
    startNextTurn(s);
    useAbility(s, 'p', 'absolve', a.pos);
    expect(a.hp).toBe(hp + 4);
    expect(a.modifiers.map((m) => m.source)).toEqual(['challenge']);
  });
  it('Sanctuary halves damage taken, rounding down, until the Pilgrim\'s next turn', async () => {
    const s = battle(flatRows(4, 1), [unit('p', 'player', 'pilgrim', 0, 0, 'E', { stats: { ...deriveStats('pilgrim', 3), ...fast } }), unit('a', 'player', 'sellsword', 1, 0, 'E'), unit('e', 'enemy', 'sellsword', 2, 0, 'W')]);
    const a = getUnit(s, 'a'), e = getUnit(s, 'e');
    const before = previewAction(s, e, 'strike', a.pos).victims[0]!.damage;
    startNextTurn(s);
    useAbility(s, 'p', 'sanctuary', a.pos);
    expect(previewAction(s, e, 'strike', a.pos).victims[0]!.damage).toBe(Math.floor(before / 2));
    expect(a.modifiers.find((m) => m.source === 'sanctuary')).toMatchObject({ endsOn: 'turnStart', endsWithUnit: 'p', status: 'sanctuary' });
    // A 1-damage hit still does the minimum after halving.
    const { takenDamage } = await import('../src/core/combat');
    expect(takenDamage(a, 1)).toBe(RULES.damage.min);
  });
  it('Blessing: +2 Atk and +5 hit through the target\'s next turn, on the Pilgrim too', () => {
    const s = battle(flatRows(3, 1), [unit('p', 'player', 'pilgrim', 0, 0, 'E', { stats: { ...deriveStats('pilgrim', 3), ...fast } }), unit('e', 'enemy', 'sellsword', 2, 0, 'W', dummy({ spd: 6 }))]);
    const p = getUnit(s, 'p');
    const before = effectiveStats(s, p);
    startNextTurn(s);
    useAbility(s, 'p', 'blessing', p.pos);
    endTurn(s);
    expect(startNextTurn(s)!.id).toBe('p');
    expect(effectiveStats(s, p)).toMatchObject({ atk: before.atk + 2, hit: before.hit + 5 });
  });
  it('Vigil: a downed ally within 3 tiles counts down only every 2nd turn', () => {
    const s = battle(flatRows(5, 1), [unit('p', 'player', 'pilgrim', 0, 0, 'E', { stats: { ...deriveStats('pilgrim', 3), spd: 1 } }), unit('a', 'player', 'sellsword', 2, 0, 'E', { stats: { ...deriveStats('sellsword', 3), spd: 50 } }), unit('e', 'enemy', 'sellsword', 4, 0, 'W', dummy({ spd: 1 }))]);
    const a = getUnit(s, 'a');
    a.status = 'downed'; a.hp = 0;
    const start = a.reviveCounter;
    s.units.find((u) => u.id === 'p')!.ct = -1000; s.units.find((u) => u.id === 'e')!.ct = -1000;
    a.ct = 100;
    startNextTurn(s); // a's 1st downed turn is skipped, then a's 2nd ticks; the loop returns on a living unit
    const ticks = s.events.filter((ev) => ev.type === 'reviveTick' && ev.unitId === 'a').length;
    const skips = s.events.filter((ev) => ev.type === 'trait' && ev.unitId === 'a' && ev.traitId === 'vigil').length;
    expect(skips).toBeGreaterThanOrEqual(ticks);
    expect(a.reviveCounter).toBe(start - ticks);
  });
});

describe('player-facing since Dec 11', () => {
  it('all four classes have kits, job ranks, class gear and Common weapons', async () => {
    const { hasKit } = await import('../src/party');
    const { abilitiesAtRank } = await import('../src/core/jobs');
    const { CLASS_GEAR, ITEMS, STAT_CLASSES } = await import('../src/data');
    for (const c of ['forsworn', 'reaver', 'executioner', 'pilgrim']) {
      expect(hasKit(c), c).toBe(true);
      expect(abilitiesAtRank(c, 3).length, c).toBe(6);
      for (const id of abilitiesAtRank(c, 3)) expect(ABILITIES[id], `${c}:${id}`).toBeDefined();
      expect(CLASS_GEAR[c]?.weapons).toContain(STAT_CLASSES[c]!.weapon);
      expect(ITEMS[STAT_CLASSES[c]!.weapon]?.tier, c).toBe('common');
    }
    expect(abilitiesAtRank('pilgrim', 1)).toContain('mendPilgrim');
  });
});

describe('sim conveniences (Design, Dec 10)', () => {
  it('a base class id stands in for a squad unit on a field map', async () => {
    const { FIELD_MAPS, fieldSetup } = await import('../src/data');
    const setup = fieldSetup(FIELD_MAPS.greywaterCrossing, { squad: ['maren', 'sellsword', 'wren', 'hedgeMage'] });
    expect(setup.units.find((u) => u.id === 'sellsword')).toMatchObject({ classId: 'sellsword', statClass: 'sellsword', team: 'player' });
    expect(setup.units.find((u) => u.id === 'hedgeMage')?.abilities).toEqual(CLASSES.hedgeMage!.abilities);
  });
});
