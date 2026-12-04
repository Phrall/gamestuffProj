import { beforeEach, describe, expect, it } from 'vitest';
import { createBattle, endTurn, moveUnit, startNextTurn, useAbility, type BattleState } from '../src/core/battle';
import { planTurn } from '../src/core/ai';
import { sliceSetup } from '../src/data';
import { applyCampaign, continueTarget, exportName, formatPlaytime, parseImport, readSlot, readSuspend, readVersioned, SAVE_VERSION, snapshot, takeSuspend, writeAutosave, writeSlot, writeSuspend } from '../src/save';
import { defaultParty, loadParty, saveParty } from '../src/party';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
});

const play = (s: BattleState, turns: number): void => {
  for (let i = 0; i < turns && !s.winner; i++) {
    const u = startNextTurn(s);
    if (!u) break;
    const plan = planTurn(s, u);
    moveUnit(s, u.id, plan.moveTo);
    if (plan.action) useAbility(s, u.id, plan.action.abilityId, plan.action.target);
    endTurn(s, plan.facing);
  }
};
const outcome = (s: BattleState) => ({ winner: s.winner, turn: s.turnNumber, rng: s.rngState, hp: s.units.map((u) => [u.id, u.hp, u.status, u.pos.x, u.pos.y]) });

/** Design jobs-camp-save Part C, UX §6.2-6.3. */
describe('Suspend save', () => {
  it('a suspended battle resumes with the same rolls: no reroll by reload (C3)', () => {
    const s = createBattle(sliceSetup('saltmarshChapel'), 7);
    play(s, 25);
    expect(writeSuspend('saltmarshChapel', s)).toBe(true);
    const back = takeSuspend()!;
    expect(back.battleId).toBe('saltmarshChapel');
    expect(back.saveVersion).toBe(SAVE_VERSION);
    play(s, 400);
    play(back.state, 400);
    expect(outcome(back.state)).toEqual(outcome(s));
  });

  it('the bookmark is deleted when loaded (C1)', () => {
    writeSuspend('ashfordGreen', createBattle(sliceSetup('ashfordGreen'), 1));
    expect(readSuspend().ok).toBe(true);
    expect(takeSuspend()).not.toBeNull();
    expect(readSuspend()).toEqual({ ok: false, reason: 'none' });
    expect(takeSuspend()).toBeNull();
  });

  it('a save from a newer version is refused, and junk is not a save', () => {
    const ok = (x: unknown): x is { saveVersion: number } => !!x;
    expect(readVersioned(JSON.stringify({ saveVersion: SAVE_VERSION + 1 }), ok)).toEqual({ ok: false, reason: 'tooNew' });
    expect(readVersioned('{nope', ok)).toEqual({ ok: false, reason: 'bad' });
    expect(readVersioned(JSON.stringify({ hello: 1 }), ok)).toEqual({ ok: false, reason: 'bad' });
  });
});

describe('Campaign saves (C1-C2)', () => {
  it('a slot keeps the party and progress, and loading it makes them live', () => {
    const p = defaultParty(); p.crowns = 70; p.claimed = ['millFord', 'ashfordGreen'];
    saveParty(p);
    const snap = snapshot('camp', 'saltmarshChapel', 'ashfordGreen', 1000);
    expect(writeSlot(2, snap)).toBe(true);
    saveParty(defaultParty());
    const r = readSlot(2);
    expect(r.ok).toBe(true);
    if (r.ok) applyCampaign(r.save);
    expect(loadParty()).toMatchObject({ crowns: 70, claimed: ['millFord', 'ashfordGreen'] });
    expect(readSlot(1)).toEqual({ ok: false, reason: 'none' });
  });

  it('a newer-version save in a slot is never overwritten (C3)', () => {
    store.set('oathbound.slot.3', JSON.stringify({ saveVersion: SAVE_VERSION + 1, kind: 'campaign' }));
    expect(writeSlot(3, snapshot('camp', 'millFord', null))).toBe(false);
    expect(readSlot(3)).toEqual({ ok: false, reason: 'tooNew' });
  });

  it('Continue is the newest of the suspend save and the autosave (UX §6.2)', () => {
    expect(continueTarget()).toBeNull();
    writeAutosave(snapshot('camp', 'ashfordGreen', 'millFord', 2000));
    expect(continueTarget()?.kind).toBe('auto');
    writeSuspend('ashfordGreen', createBattle(sliceSetup('ashfordGreen'), 1), 3000);
    expect(continueTarget()?.kind).toBe('suspend');
    writeAutosave(snapshot('deploy', 'saltmarshChapel', 'ashfordGreen', 4000));
    expect(continueTarget()?.kind).toBe('auto');
  });

  it('export and import round-trip, and junk files are refused', () => {
    const snap = snapshot('camp', 'saltmarshChapel', 'ashfordGreen', Date.UTC(2026, 11, 4));
    expect(exportName(2, snap.savedAt)).toBe('oathbound-slot2-2026-12-04.json');
    expect(parseImport(JSON.stringify(snap))).toEqual({ ok: true, save: snap, migrated: false });
    expect(parseImport('{"hello":1}')).toEqual({ ok: false, reason: 'bad' });
    expect(formatPlaytime(3900)).toBe('1:05');
    expect(formatPlaytime(600)).toBe('10m');
  });
});
