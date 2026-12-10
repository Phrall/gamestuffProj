import { describe, expect, it } from 'vitest';
import { ACT1, battleNumber, vowOrder } from '../src/campaign';
import { BATTLES, battleSetup, STAT_CLASSES } from '../src/data';

describe('draft battles 6-7 (Design campaign-maps-plan)', () => {
  it('keeps Act 1 as battles 1-5 and numbers the drafts after it', () => {
    expect(ACT1).toEqual(['millFord', 'ashfordGreen', 'saltmarshChapel', 'greywaterCrossing', 'hollowRoad']);
    expect(battleNumber('desertersWood')).toBe(6);
    expect(battleNumber('ashfordBurns')).toBe(7);
    expect(vowOrder('ashfordBurns')).toContain('mercy');
  });
  it("lists Deserter's Wood as playable and the later drafts greyed, and builds their setups", () => {
    expect(BATTLES.find((b) => b.id === 'desertersWood')?.playable).toBe(true);
    for (const id of ['desertersWood', 'ashfordBurns'] as const) {
      if (id !== 'desertersWood') expect(BATTLES.find((b) => b.id === id)?.playable).toBe(false);
      expect(battleSetup(id).units.length).toBeGreaterThan(0);
    }
  });
  it("brings Hale as the guest Warden in Deserter's Wood, beside the four heroes (Design, Dec 10)", () => {
    const units = battleSetup('desertersWood').units.filter((u) => u.team === 'player');
    expect(units.map((u) => u.id).sort()).toEqual(['calla', 'hale', 'maren', 'tobin', 'wren']);
    expect(units.find((u) => u.id === 'hale')?.classId).toBe('warden');
  });
  it('has the Forsworn and Reaver stat blocks', () => {
    expect(STAT_CLASSES.forsworn?.weapon).toBe('greatsword');
    expect(STAT_CLASSES.reaver?.weapon).toBe('twinAxes');
  });
});

describe('Greywall routes (Design battle 8)', () => {
  it('builds both routes from one terrain', async () => {
    const { greywallMap } = await import('../src/data');
    const b = greywallMap('breach'), d = greywallMap('defend');
    expect(b.rows).toBe(d.rows);
    expect(b.enemies).not.toEqual(d.enemies);
    expect(BATTLES.find((x) => x.id === 'greywall')?.playable).toBe(false);
  });
});
