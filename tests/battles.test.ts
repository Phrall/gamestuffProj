import { describe, expect, it } from 'vitest';
import { BATTLES, FIELD_MAPS, battleSetup, fieldSetup, isBattleId } from '../src/data';
import { createBattle, isAsleep } from '../src/core/battle';
import { battleUnitName, groupName } from '../src/data/strings';
import { deployLine, objectiveLine } from '../src/scenes/battleInfo';
import { minimapColor, minimapIso, minimapPick } from '../src/scenes/minimap';
import { tileCenter } from '../src/render/iso';

/** UX big-maps §6: the picker lists every battle; all five are playable. */
describe('battle picker', () => {
  it('every battle builds, and the field maps start with sleeping groups', () => {
    for (const b of BATTLES) {
      const s = createBattle(battleSetup(b.id), 1);
      expect(s.units.length, b.id).toBeGreaterThan(4);
    }
    expect(BATTLES.filter((b) => b.playable).map((b) => b.id)).toEqual(['millFord', 'ashfordGreen', 'saltmarshChapel', 'greywaterCrossing', 'hollowRoad', 'desertersWood']);
    expect(BATTLES.find((b) => b.id === 'hollowRoad')!.tier).toBe('Set piece 20×20');
    const gw = createBattle(battleSetup('greywaterCrossing'), 1);
    expect(gw.units.filter((u) => u.team === 'enemy' && isAsleep(gw, u)).length).toBeGreaterThan(0);
    expect(isBattleId('hollowRoad')).toBe(true);
    expect(isBattleId('nowhere')).toBe(false);
  });

  it('Hollow Road and Greywater field Hale, the guest Warden, as a fifth', () => {
    const hr = battleSetup('hollowRoad').units.filter((u) => u.team === 'player').map((u) => u.id);
    expect(hr).toEqual(['maren', 'tobin', 'calla', 'wren', 'hale']);
    expect(battleSetup('hollowRoad').guests).toEqual(['hale']);
    expect(battleSetup('greywaterCrossing').units.filter((u) => u.team === 'player')).toHaveLength(5);
  });

  it('guests can carry their own id and name (Writer, Dec 3)', () => {
    const f = { ...FIELD_MAPS.greywaterCrossing, guests: [{ id: 'hale', class: 'warden', name: 'Hale' }] };
    const hale = fieldSetup(f).units.find((u) => u.id === 'hale')!;
    expect(hale).toMatchObject({ classId: 'warden', statClass: 'warden', name: 'Hale' });
  });

  it('names, objective and deploy lines read from the data and Writing', () => {
    const gw = battleSetup('greywaterCrossing');
    const varek = gw.units.find((u) => u.id === 'varek')!;
    expect(battleUnitName('greywaterCrossing', varek)).toBe('Captain Varek');
    expect(battleUnitName('greywaterCrossing', gw.units.find((u) => u.id === 'hale')!)).toBe('Hale');
    expect(groupName('greywaterCrossing', 'bridgeGuard')).toBe('Bridge guard');
    expect(groupName('nowhere', 'gateGuard')).toBe('Gate guard');
    expect(objectiveLine(gw, (id) => id)).toBe('Defeat varek · bonus: get maren to the marked tiles');
    expect(deployLine(gw)).toBe('Deploy 5');
    expect(deployLine({ ...gw, zoneOf: { ...gw.zoneOf, wren: 'flank' } })).toBe('Deploy 5 · Main 4, Flank 1');
    expect(objectiveLine(battleSetup('millFord'), (id) => id)).toBe('Defeat all foes');
  });

  it('the minimap fits 20×20 in 104×64 and picks tiles back', () => {
    const map = battleSetup('hollowRoad').map;
    const iso = minimapIso(map, 1, { x: 0, y: 0, w: 104, h: 64 });
    expect(iso.tileW).toBe(5);
    for (const t of [{ x: 0, y: 0 }, { x: 19, y: 7 }, { x: 10, y: 19 }]) expect(minimapPick(iso, map, tileCenter(iso, t.x, t.y, 0))).toEqual(t);
    expect(minimapColor({ kind: 'water', height: 0 })).toBe(0x2b4c6f);
    expect(minimapColor({ kind: 'ground', height: 0 })).toBe(0x5f8a3a);
    expect(minimapColor({ kind: 'ground', height: 2 })).toBeGreaterThan(0x5f8a3a);
    expect(minimapPick(iso, map, { x: -50, y: -50 })).toBeNull();
  });
});
