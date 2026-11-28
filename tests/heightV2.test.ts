import { describe, expect, it } from 'vitest';
import { parseMap } from '../src/data';
import { inRange } from '../src/core/combat';
import { stepCost } from '../src/core/pathfinding';
import { ABILITIES } from '../src/data';
import { battle, unit } from './helpers';

// Height v2 (prototype-spec §26): half steps, free half-step climbs, melee vertical reach 2.
describe('height v2', () => {
  it('parses half-step heights and rejects other fractions', () => {
    const m = parseMap({ id: 't', name: 't', width: 3, height: 1, rows: ['0 0.5 1.5'] });
    expect(m.tiles.map((t) => t.height)).toEqual([0, 0.5, 1.5]);
    expect(() => parseMap({ id: 't', name: 't', width: 2, height: 1, rows: ['0 0.25'] })).toThrow();
  });

  it('a half-step climb is free; each full level climbed costs 1', () => {
    const s = battle(['0 0.5 1.5 2.5'], [unit('a', 'player', 'sellsword', 0, 0, 'E')]);
    const a = s.units[0]!;
    expect(stepCost(s, a, { x: 0, y: 0 }, { x: 1, y: 0 })).toBe(1);
    expect(stepCost(s, a, { x: 1, y: 0 }, { x: 2, y: 0 })).toBe(2);
    expect(stepCost(s, a, { x: 2, y: 0 }, { x: 1, y: 0 })).toBe(1);
  });

  it('melee cannot reach more than 2 levels up or down', () => {
    const s = battle(['0 2', '0 2.5'], [unit('a', 'player', 'sellsword', 0, 0, 'E')]);
    const strike = ABILITIES.strike!;
    expect(inRange(s, strike, { x: 0, y: 0 }, { x: 1, y: 0 })).toBe(true);
    expect(inRange(s, strike, { x: 0, y: 1 }, { x: 1, y: 1 })).toBe(false);
  });
});
