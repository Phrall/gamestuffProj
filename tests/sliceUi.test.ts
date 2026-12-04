import { describe, expect, it } from 'vitest';
import { createBattle, getUnit } from '../src/core/battle';
import { escapeRoute } from '../src/core/ai';
import { previewAction } from '../src/core/combat';
import { swearVow } from '../src/core/vows';
import { sliceSetup } from '../src/data';
import { t } from '../src/data/strings';
import { afterBattle, defaultParty } from '../src/party';
import { foesLine, slicePlate, sliceRule, twistLine, villagerName, villagerRows } from '../src/scenes/sliceUi';
import { sheetStatuses } from '../src/scenes/sheetModel';

/** UX slice-battles-2-3-ui v1, with Writing's slice-strings v0.10. */
describe('Battles 2 and 3: HUD and Reckoning words', () => {
  it('Ashford: the plate counts escapes and losses; villagers have their names and Reckoning rows', () => {
    const s = createBattle(sliceSetup('ashfordGreen'), 1);
    expect(slicePlate(s, 'ashfordGreen')).toBe('Defeat all raiders · Escaped 0 / 4');
    expect(sliceRule('ashfordGreen')).toBe('Defeat the raiders. Each villager who escapes south: +5 morale, +10 Crowns.');
    const [a, b] = s.units.filter((u) => u.civilian);
    expect([villagerName(s, a!), villagerName(s, b!)]).toEqual(['Ma Fenn', 'Tam']);
    a!.status = 'lost'; a!.fled = true;
    b!.status = 'lost';
    expect(slicePlate(s, 'ashfordGreen')).toBe('Defeat all raiders · Escaped 1 / 4 · 1 lost');
    expect(villagerRows(s).slice(0, 2)).toEqual(['Ma Fenn escaped · +5 morale · +10 Crowns', 'Tam fell']);
    expect(foesLine(s)).toBeNull();
  });

  it('Ashford: a first win pays 10 crowns per escaped villager', () => {
    const s = createBattle(sliceSetup('ashfordGreen'), 1);
    for (const v of s.units.filter((u) => u.civilian).slice(0, 3)) { v.status = 'lost'; v.fled = true; }
    s.winner = 'player';
    const { party, award } = afterBattle(defaultParty(), 'ashfordGreen', s);
    expect(award).toMatchObject({ purse: 40, escapes: 30, first: true });
    expect(party.crowns).toBe(70);
  });

  it('Saltmarsh: the plate follows the wave; the Reckoning counts spared, routed and defeated', () => {
    const s = createBattle(sliceSetup('saltmarshChapel'), 1);
    expect(slicePlate(s, 'saltmarshChapel')).toBe('Rout the raiders · Wave 2: turn 30');
    s.twists[0]!.announced = true;
    expect(slicePlate(s, 'saltmarshChapel')).toBe('Rout the raiders · Wave 2 next turn');
    s.twists[0]!.fired = true;
    expect(slicePlate(s, 'saltmarshChapel')).toBe('Defeat or rout all raiders');
    expect(twistLine('secondWave', 'warn')).toBe('Next turn: horns from the marsh');
    expect(twistLine('secondWave', 'hover', { n: 2 })).toBe('2 Raiders arrive at the south edge');
    const [r1, r2, r3] = s.units.filter((u) => u.team === 'enemy');
    r1!.yielding = true; r1!.status = 'lost'; r1!.fled = true;
    r2!.yielding = true;
    r3!.status = 'lost';
    expect(foesLine(s)).toEqual({ line: 'Spared 2 · Defeated 1', hover: 'Fled 1 · Left standing 1' });
  });

  it('a yielding foe shows the Yielding status, and a flee path to the edge', () => {
    const s = createBattle(sliceSetup('saltmarshChapel'), 1);
    const r = s.units.find((u) => u.id === 'raiderA')!;
    r.yielding = true;
    r.pos = { x: 2, y: 3 };
    expect(s.units.filter((u) => u.pos.x === 2 && u.pos.y === 3).length).toBe(1);
    expect(sheetStatuses(s, r)).toContainEqual(expect.objectContaining({ id: 'yielding', name: 'Yielding', icon: 'status_yielding', effect: t('ui.yield.effect'), left: 'until it flees' }));
    const route = escapeRoute(s, r);
    const end = route[route.length - 1]!;
    expect(end.x === 0 || end.y === 0 || end.x === s.map.width - 1 || end.y === s.map.height - 1).toBe(true);
  });

  it('Calla sworn to Mercy: hitting a yielding foe is flagged as breaking her vow', () => {
    const s = createBattle(sliceSetup('saltmarshChapel'), 1);
    swearVow(s, 'calla', 'mercy');
    const calla = getUnit(s, 'calla');
    const r = s.units.find((u) => u.id === 'raiderA')!;
    r.yielding = true;
    r.pos = { x: calla.pos.x + 1, y: calla.pos.y };
    const a = calla.abilities.find((id) => previewAction(s, calla, id, r.pos).victims.some((v) => v.damage > 0));
    expect(a).toBeDefined();
    expect(previewAction(s, calla, a!, r.pos).breaksVow).toBe(true);
    r.yielding = false;
    expect(previewAction(s, calla, a!, r.pos).breaksVow).toBe(false);
  });

  it('a Shove into a fence names what stopped it (+3 fence)', () => {
    const s = createBattle(sliceSetup('ashfordGreen'), 1);
    // Fence at (4,2): a target at (4,3) pushed north from (4,4) hits it.
    const maren = getUnit(s, 'maren');
    const foe = s.units.find((u) => u.team === 'enemy')!;
    for (const u of s.units) if (u !== maren && u !== foe) u.pos = { x: 9, y: u.pos.y };
    foe.pos = { x: 4, y: 3 };
    maren.pos = { x: 4, y: 4 };
    const shove = maren.abilities.find((id) => id === 'shove');
    expect(shove).toBeDefined();
    const v = previewAction(s, maren, shove!, foe.pos).victims[0]!;
    expect(v.blocked).toEqual({ bonus: 3, by: 'fence' });
  });
});
