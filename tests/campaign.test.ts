import { describe, expect, it } from 'vitest';
import { ACT1, briefing, lastWon, nextBattle, shopOpen, vowOrder, vowsOnOffer } from '../src/campaign';
import { defaultParty } from '../src/party';

/** Design jobs-camp-save B1-B2 and A6; UX jobs-camp-save §2 and §4. */
describe('Camp and briefing', () => {
  it('Act 1 is the five battles in order; next is the first not yet won', () => {
    expect(ACT1).toEqual(['millFord', 'ashfordGreen', 'saltmarshChapel', 'greywaterCrossing', 'hollowRoad']);
    const p = defaultParty();
    expect(lastWon(p)).toBeNull();
    expect(nextBattle(p)).toBe('millFord');
    p.claimed = ['millFord', 'ashfordGreen'];
    expect(lastWon(p)).toBe('ashfordGreen');
    expect(nextBattle(p)).toBe('saltmarshChapel');
    expect(shopOpen(p)).toBe(false);
    p.claimed.push('saltmarshChapel');
    expect(shopOpen(p)).toBe(true);
    p.claimed = [...ACT1];
    expect(nextBattle(p)).toBe('hollowRoad');
  });

  it('vows on offer: Bulwark and Lone Blade from battle 1, Mercy from battle 3 (A6)', () => {
    expect(vowOrder('millFord')).toEqual([null, 'bulwark', 'loneBlade']);
    expect(vowOrder('saltmarshChapel')).toEqual([null, 'bulwark', 'loneBlade', 'mercy']);
    expect(vowsOnOffer('saltmarshChapel')).toEqual([{ unit: 'maren', vow: 'bulwark' }, { unit: 'tobin', vow: 'loneBlade' }, { unit: 'calla', vow: 'mercy' }]);
    expect(vowsOnOffer('ashfordGreen').map((v) => v.vow)).not.toContain('mercy');
  });

  it('the briefing names the battle, its number and size, and the squad level', () => {
    const b = briefing('saltmarshChapel');
    expect(b).toMatchObject({ name: 'Saltmarsh Chapel', number: 3, tier: 'Skirmish 10×10' });
    expect(b.squadLevel).toBeGreaterThan(0);
  });
});
