import { describe, expect, it } from 'vitest';
import { afterBattle, applyParty, battleAbilities, classState, cleanParty, defaultParty, equip, readyClasses, setPrimary, setSecondary, type Party } from '../src/party';
import { battleSetup } from '../src/data';
import { createBattle } from '../src/core/battle';

/** Maren at Sellsword R2 with 4 Bulwark Resolve: Warden is unlocked and not yet viewed. */
const wardenReady = (): Party => {
  const p = defaultParty();
  p.jobs.maren!.classXp.sellsword = 130;
  p.jobs.maren!.resolve.bulwark = 4;
  return p;
};

describe('jobs (Design jobs-camp-save Part A, UX §3-5)', () => {
  it('every roster unit starts in its base class with no secondary or trait', () => {
    const p = defaultParty();
    expect(p.jobs.maren).toEqual({ primary: 'sellsword', secondary: null, trait: null, classXp: { sellsword: 0 }, resolve: {}, shadow: {}, seen: [] });
    expect(p.jobs.calla!.primary).toBe('hedgeMage');
  });

  it('a class unlocks as Ready, and stays locked without the Resolve', () => {
    const p = wardenReady();
    expect(classState(p.jobs.maren!, 'warden', 'sellsword')).toBe('ready');
    expect(readyClasses(p, 'maren')).toEqual(['warden']);
    expect(classState(defaultParty().jobs.maren!, 'warden', 'sellsword')).toBe('locked');
  });

  it('setting a primary swaps gear the new class cannot use, and keeps gear it can', () => {
    const hatchet = setPrimary(equip({ ...wardenReady(), stock: { fineSword: 1 } }, 'maren', 'weapon', 'hatchet'), 'maren', 'warden');
    expect(hatchet.party.jobs.maren!.primary).toBe('warden');
    expect(hatchet.party.worn.maren!.weapon).toBe('fineSword');
    expect(hatchet.notes).toEqual(['Hatchet unequipped: Warden uses spears and swords.']);
    const spear = setPrimary(equip(wardenReady(), 'maren', 'weapon', 'spear'), 'maren', 'warden');
    expect(spear.party.worn.maren!.weapon).toBe('spear');
    expect(spear.notes).toEqual([]);
  });

  it('a locked class cannot be primary; a secondary equal to the new primary is cleared', () => {
    const locked = defaultParty();
    expect(setPrimary(locked, 'maren', 'warden').party).toBe(locked);
    const p = setSecondary(setPrimary(wardenReady(), 'maren', 'warden').party, 'maren', 'sellsword');
    expect(p.jobs.maren!.secondary).toBe('sellsword');
    const back = setPrimary(p, 'maren', 'sellsword');
    expect(back.party.jobs.maren!.secondary).toBeNull();
    expect(back.notes[0]).toMatch(/Secondary cleared/);
  });

  it('battle abilities: the primary kit first, then the secondary actives after a marked index', () => {
    const job = { ...setPrimary(wardenReady(), 'maren', 'warden').party.jobs.maren!, secondary: 'sellsword' };
    const { abilities, secondaryFrom } = battleAbilities(job, 'sellsword', ['strike']);
    expect(secondaryFrom).toBe(3);
    expect(abilities.slice(0, 3)).toEqual(['strike', 'shieldBash', 'holdTheLine']);
    expect(abilities.slice(3)).toContain('cleave');
    expect(battleAbilities({ ...job, secondary: null }, 'sellsword', ['strike']).secondaryFrom).toBeNull();
  });

  it('applyParty dresses the unit in its job', () => {
    const p = setSecondary(setPrimary(wardenReady(), 'maren', 'warden').party, 'maren', 'sellsword');
    const m = applyParty(battleSetup('millFord'), p).units.find((u) => u.id === 'maren')!;
    expect(m.classId).toBe('warden');
    expect(m.statClass).toBe('warden');
    expect(m.secondary).toEqual({ classId: 'sellsword', from: 3 });
  });

  it('a first win gives class XP to the primary only; a replay gives none', () => {
    const s = createBattle(battleSetup('greywaterCrossing'), 1);
    s.winner = 'player';
    const once = afterBattle(defaultParty(), 'greywaterCrossing', s).party;
    expect(once.jobs.maren!.classXp).toEqual({ sellsword: 30 });
    expect(once.jobs.wren!.classXp).toEqual({ bowhand: 30 });
    expect(afterBattle(once, 'greywaterCrossing', s).party.jobs.maren!.classXp).toEqual({ sellsword: 30 });
  });

  it('cleans a bad job back to the base class', () => {
    const p = cleanParty({ ...defaultParty(), jobs: { maren: { primary: 'nope', secondary: 'x', trait: 5, classXp: { a: 'b' } } } } as unknown as Party);
    expect(p.jobs.maren).toEqual({ primary: 'sellsword', secondary: null, trait: null, classXp: { sellsword: 0 }, resolve: {}, shadow: {}, seen: [] });
    expect(p.jobs.wren!.primary).toBe('bowhand');
  });
});

describe('weapon-bound abilities (Design ruling on #83)', () => {
  it('bow abilities need a bow or sling; units with no loadout always pass', async () => {
    const { weaponOk } = await import('../src/core/combat');
    expect(weaponOk({ loadout: { weapon: 'sword' } }, 'shoot')).toBe(false);
    expect(weaponOk({ loadout: { weapon: 'fineBow' } }, 'volley')).toBe(true);
    expect(weaponOk({ loadout: { weapon: 'sling' } }, 'shoot')).toBe(true);
    expect(weaponOk({ loadout: { weapon: 'sword' } }, 'cleave')).toBe(true);
    expect(weaponOk({}, 'shoot')).toBe(true);
  });
});

describe('move preview with weapon-bound abilities (QA on #83)', () => {
  it('leaves out a bow ability the unit cannot use instead of calling it used', async () => {
    const { movePreview } = await import('../src/core/movePreview');
    const p = setSecondary(setPrimary(wardenReady(), 'maren', 'warden').party, 'maren', 'bowhand');
    p.jobs.maren!.classXp.bowhand = 50;
    const s = createBattle(applyParty(battleSetup('millFord'), p), 1);
    const m = s.units.find((u) => u.id === 'maren')!;
    expect(m.abilities).toContain('shoot');
    const pv = movePreview(s, m, m.pos);
    expect(pv.excluded.map((e) => e.abilityId)).not.toContain('shoot');
  });
});
