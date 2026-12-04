import { describe, expect, it } from 'vitest';
import { addToPouch, afterBattle, applyParty, bestFor, cleanParty, defaultParty, equip, equipRows, fillPouches, inPouches, itemEffect, previewStats, previewWhy, removeFromPouch, takesFrom, type Party } from '../src/party';
import { battleSetup, deriveStats } from '../src/data';
import { createBattle } from '../src/core/battle';

const withStock = (stock: Record<string, number>, crowns = 0): Party => ({ ...defaultParty(), stock, crowns });

describe('party model (UX ui-revamp §10, gear-acquisition v1)', () => {
  it('starts in class gear, empty pouches, no crowns', () => {
    const p = defaultParty();
    expect(p.worn.maren).toEqual({ weapon: 'sword', armor: 'mail', accessory: null });
    expect(p.worn.wren).toEqual({ weapon: 'bow', armor: 'leather', accessory: null });
    expect(p.worn.calla).toEqual({ weapon: 'staff', armor: 'robe', accessory: null });
    expect(p.crowns).toBe(0);
  });

  it('lists only allowed items the party has: equipped first, then tier, then name', () => {
    const p = withStock({ fineSword: 1, fineBow: 1, oakCharm: 2 });
    expect(equipRows(p, 'maren', 'weapon').map((r) => r.id)).toEqual(['sword', 'fineSword', 'hatchet', 'spear']);
    expect(equipRows(p, 'wren', 'weapon').map((r) => r.id)).toEqual(['bow', 'fineBow', 'sling']);
    expect(equipRows(p, 'maren', 'accessory').map((r) => [r.id, r.count])).toEqual([['oakCharm', 2]]);
  });

  it('equipping moves items between stock and units, and can take one from another unit', () => {
    let p = withStock({ fineSword: 1 });
    p = equip(p, 'maren', 'weapon', 'fineSword');
    expect(p.worn.maren!.weapon).toBe('fineSword');
    expect(p.stock.fineSword).toBeUndefined();
    expect(takesFrom(p, 'tobin', 'weapon', 'fineSword')).toBe('maren');
    p = equip(p, 'tobin', 'weapon', 'fineSword');
    expect(p.worn.tobin!.weapon).toBe('fineSword');
    expect(p.worn.maren!.weapon).toBe('sword');
    p = equip(p, 'tobin', 'weapon', 'spear');
    expect(p.stock.fineSword).toBe(1);
    expect(() => equip(p, 'wren', 'weapon', 'sword')).toThrow();
    expect(() => equip(p, 'maren', 'weapon', null)).toThrow();
  });

  it('Best for slot follows the class rule and never takes the Oathstone', () => {
    const p = withStock({ fineSword: 1, oakCharm: 1, ironBangle: 1, hawkEyeRing: 1, oathstone: 1 });
    expect(bestFor(p, 'maren', 'weapon')).toBe('fineSword');
    expect(bestFor(p, 'wren', 'accessory')).toBe('hawkEyeRing');
    const acc = bestFor(p, 'maren', 'accessory');
    expect(acc).not.toBe('oathstone');
    expect(acc).toBe('ironBangle');
  });

  it('the preview uses the battle formulas and explains the biggest change', () => {
    const p = withStock({ oakCharm: 1 });
    const cur = p.worn.maren!, next = { ...cur, accessory: 'oakCharm' };
    const rows = previewStats('sellsword', 4, cur, next);
    const hp = rows.find((r) => r.key === 'hp')!;
    expect(hp.cur).toBe(deriveStats('sellsword', 4, {}).hp);
    expect(hp.next).toBe(deriveStats('sellsword', 4, { accessory: 'oakCharm' }).hp);
    expect(rows.some((r) => r.key === 'move')).toBe(false);
    expect(previewWhy(rows, 'Maren', null, 'oakCharm')).toMatch(/HP.*rise with the Oak Charm's \+2 VIT/);
    const back = previewStats('sellsword', 4, next, cur);
    expect(previewWhy(back, 'Maren', 'oakCharm', null)).toMatch(/drop because the Oak Charm's \+2 VIT comes off/);
    expect(previewWhy(previewStats('sellsword', 4, cur, cur), 'Maren', 'sword', 'sword')).toBe('No change for Maren.');
    expect(itemEffect('fineMail')).toMatch(/Def/);
  });

  it('pouches hold 3, fill with Poultices then Tonics, and give items back', () => {
    let p = withStock({ herbPoultice: 4, gritTonic: 2, smellingSalts: 1 });
    p = fillPouches(p);
    expect(p.pouches.maren).toEqual(['herbPoultice', 'herbPoultice', 'herbPoultice']);
    expect(p.pouches.tobin).toEqual(['herbPoultice', 'gritTonic', 'gritTonic']);
    expect(p.stock.smellingSalts).toBe(1);
    expect(inPouches(p, 'herbPoultice')).toBe(4);
    expect(addToPouch(p, 'maren', 'smellingSalts')).toBe(p);
    p = removeFromPouch(p, 'maren', 0);
    expect(p.stock.herbPoultice).toBe(1);
    p = addToPouch(p, 'maren', 'smellingSalts');
    expect(p.pouches.maren).toEqual(['herbPoultice', 'herbPoultice', 'smellingSalts']);
  });

  it('squad units wear party gear in battle; guests keep theirs', () => {
    let p = withStock({ fineSword: 1, herbPoultice: 1 });
    p = equip(p, 'maren', 'weapon', 'fineSword');
    p = addToPouch(p, 'maren', 'herbPoultice');
    const s = applyParty(battleSetup('greywaterCrossing'), p);
    const maren = s.units.find((u) => u.id === 'maren')!;
    expect(maren.loadout?.weapon).toBe('fineSword');
    expect(maren.pouch).toEqual(['herbPoultice']);
    expect(maren.stats.atk).toBe(deriveStats('sellsword', maren.level!, { weapon: 'fineSword' }).atk);
    expect(s.units.find((u) => u.id === 'hale')!.loadout).toBeUndefined();
  });

  it('a first win pays purse, vow bonus and loot once; a loss changes nothing', () => {
    const p = defaultParty();
    const s = createBattle(battleSetup('greywaterCrossing'), 1);
    s.winner = 'enemy';
    expect(afterBattle(p, 'greywaterCrossing', s).party).toBe(p);
    s.winner = 'player';
    const { party, award } = afterBattle(p, 'greywaterCrossing', s);
    expect(award).toEqual({ purse: 70, vowBonus: 0, loot: ['fineSword', 'herbPoultice', 'herbPoultice'], first: true });
    expect(party.crowns).toBe(70);
    expect(party.stock).toEqual({ fineSword: 1, herbPoultice: 2 });
    // §8: a replay pays nothing and gives used items back.
    const stocked = addToPouch({ ...party, stock: { ...party.stock } }, 'maren', 'herbPoultice');
    s.units.find((u) => u.id === 'maren')!.pouch = [];
    const again = afterBattle(stocked, 'greywaterCrossing', s);
    expect(again.party).toBe(stocked);
    expect(again.party.pouches.maren).toEqual(['herbPoultice']);
    expect(again.award!.first).toBe(false);
  });

  it('cleans bad saves', () => {
    const p = cleanParty({ crowns: -5, worn: { maren: { weapon: 'bow', armor: 'mail', accessory: 'nope' } }, stock: { fineSword: 2, junk: 3, herbPoultice: 0 } } as unknown as Party);
    expect(p.crowns).toBe(0);
    expect(p.worn.maren).toEqual({ weapon: 'sword', armor: 'mail', accessory: null });
    expect(p.stock).toEqual({ fineSword: 2 });
  });
});

describe('item strings fill from data (Writing _params)', () => {
  it('every item effect and tooltip has no raw {placeholders}', async () => {
    const { ITEMS } = await import('../src/data');
    const { itemEffect, itemTooltip } = await import('../src/party');
    for (const id of Object.keys(ITEMS)) {
      expect(itemEffect(id), id).not.toMatch(/\{\w+\}/);
      expect(itemTooltip(id), id).not.toMatch(/\{\w+\}/);
    }
  });
});
