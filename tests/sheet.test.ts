import { describe, expect, it } from 'vitest';
import { CLASS_GEAR, ITEMS, STAT_CLASSES, deriveStats, equipUnit, millFordSetup, statSources, type Loadout } from '../src/data';
import { createBattle, getUnit } from '../src/core/battle';
import { effectiveStats } from '../src/core/stats';
import { sheetGear, sheetPouch, sheetStats, sheetStatuses } from '../src/scenes/sheetModel';

/** Unit sheet (gear spec E1, UX §4): the breakdown can't drift from the numbers the battle uses. */
describe('unit sheet model', () => {
  it('statSources gives the same values as deriveStats for every class, level and legal loadout', () => {
    const accs = [undefined, ...Object.values(ITEMS).filter((i) => i.slot === 'accessory').map((i) => i.id)];
    for (const cls of Object.keys(STAT_CLASSES)) {
      const g = CLASS_GEAR[cls];
      const weapons = [undefined, ...(g ? Object.values(ITEMS).filter((i) => i.slot === 'weapon' && g.weapons.includes(i.type!)).map((i) => i.id) : [])];
      const armors = [undefined, ...(g ? Object.values(ITEMS).filter((i) => i.slot === 'armor' && g.armor.includes(i.type!)).map((i) => i.id) : [])];
      for (const level of [1, 3, 7]) {
        for (const weapon of weapons) for (const armor of armors) for (const accessory of accs) {
          const lo: Loadout = { weapon, armor, accessory };
          const d = deriveStats(cls, level, lo), s = statSources(cls, level, lo);
          const got = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.value]));
          expect(got, `${cls} L${level} ${JSON.stringify(lo)}`).toEqual({ atk: d.atk, mag: d.mag, def: d.def, res: d.res, spd: d.spd, move: d.move, jump: d.jump, eva: d.eva, hit: d.hitBonus });
        }
      }
    }
  });

  it('shows sources inline and in the breakdown, e.g. "mail 2 + VIT n/5 → k"', () => {
    const s = statSources('sellsword', 3, { accessory: 'oakCharm' });
    expect(s.atk.short).toMatch(/^sword 2 \+ STR \d+$/);
    expect(s.def.short).toMatch(/^mail 2 \+ VIT \d+\/5 → \d+$/);
    expect(s.def.parts.some((p) => /includes \+2 Oak Charm/.test(p))).toBe(true);
    expect(statSources('sellsword', 3, { weapon: 'oathbrand' }).hit.short).toMatch(/Oathbrand 5$/);
  });

  it('sheet values equal effectiveStats, with each status shown as a delta on its stat', () => {
    const setup = millFordSetup();
    setup.units = setup.units.map((u) => (u.id === 'maren' ? equipUnit(u, { accessory: 'oakCharm' }, ['herbPoultice', 'herbPoultice', 'gritTonic']) : u));
    const s = createBattle(setup, 1);
    const m = getUnit(s, 'maren');
    m.modifiers.push(
      { def: 3, res: 3, source: 'ward', endsOn: 'turnStart', endsWithUnit: 'calla' },
      { move: -2, source: 'pinningArrow', endsOn: 'turnEnd', endsWithUnit: 'maren' },
      { dot: { damage: 3, left: 2, by: 'x' }, source: 'kindle', endsOn: 'battleEnd', endsWithUnit: 'maren' },
    );
    const rows = Object.fromEntries(sheetStats(s, m).map((r) => [r.key, r]));
    const eff = effectiveStats(s, m);
    expect(rows.def!.value).toBe(eff.def);
    expect(rows.move!.value).toBe(eff.move);
    expect(rows.def!.deltas).toEqual([{ amount: 3, cause: 'Warded', left: "until Calla's turn" }]);
    expect(rows.move!.deltas[0]).toMatchObject({ amount: -2, cause: 'Pinned' });

    const st = sheetStatuses(s, m);
    expect(st.map((x) => [x.name, x.kind, x.icon])).toEqual([['Warded', 'buff', 'status_warded'], ['Pinned', 'debuff', 'status_pinned'], ['Burning', 'debuff', 'status_burning']]);
    expect(st[1]!.effect).toBe('Move −2');
    expect(st[2]!).toMatchObject({ effect: '−3 HP at turn start', left: '2 ticks' });
    s.activeId = 'maren';
    expect(sheetStatuses(s, m)[1]!.left).toBe('ends this turn');

    expect(sheetGear(m, { weapon: 'sword', armor: 'mail' }).map((g) => [g.name, g.note])).toEqual([['Sword', 'Common'], ['Mail', 'Common'], ['Oak Charm', '+2 VIT']]);
    expect(sheetPouch(m)).toEqual([{ id: 'herbPoultice', name: 'Herb Poultice', icon: 'poultice', count: 2 }, { id: 'gritTonic', name: 'Grit Tonic', icon: 'gritTonic', count: 1 }]);
  });
});
