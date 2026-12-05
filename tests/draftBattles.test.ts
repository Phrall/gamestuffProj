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
  it('lists the drafts greyed in the picker but builds their setups', () => {
    for (const id of ['desertersWood', 'ashfordBurns'] as const) {
      expect(BATTLES.find((b) => b.id === id)?.playable).toBe(false);
      expect(battleSetup(id).units.length).toBeGreaterThan(0);
    }
  });
  it('has the Forsworn and Reaver stat blocks', () => {
    expect(STAT_CLASSES.forsworn?.weapon).toBe('greatsword');
    expect(STAT_CLASSES.reaver?.weapon).toBe('twinAxes');
  });
});
