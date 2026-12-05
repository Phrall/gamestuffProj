import { describe, expect, it } from 'vitest';
import { afterBattle, cleanParty, defaultParty, type Party } from '../src/party';
import { buy, sell, sellList, shopIsOpen, shopKeeper, shopStock } from '../src/shop';
import { markHeard, talkList, talkNew } from '../src/talk';
import { battleSetup } from '../src/data';
import { createBattle } from '../src/core/battle';

const won = (claimed: string[], extra: Partial<Party> = {}): Party => ({ ...defaultParty(), claimed, ...extra });

describe('camp shop (gear-acquisition §1, §4)', () => {
  it('opens after Saltmarsh Chapel and grows by stage', () => {
    expect(shopIsOpen(won(['millFord', 'ashfordGreen']))).toBe(false);
    const s3 = shopStock(won(['millFord', 'ashfordGreen', 'saltmarshChapel']));
    expect(s3.map((r) => r.id)).toEqual(['herbPoultice', 'gritTonic', 'oakCharm', 'hawkEyeRing', 'fleetBand', 'ironBangle', 'sagesKnot', 'witchBead']);
    expect(shopStock(won(['millFord', 'ashfordGreen', 'saltmarshChapel', 'greywaterCrossing'])).map((r) => r.id)).toContain('fineSword');
  });

  it('marks stock from stages not browsed yet as new', () => {
    const p = won(['saltmarshChapel', 'greywaterCrossing'], { shopSeen: 1 });
    const rows = shopStock(p);
    expect(rows.find((r) => r.id === 'herbPoultice')!.fresh).toBe(false);
    expect(rows.find((r) => r.id === 'fineBow')!.fresh).toBe(true);
  });

  it('buys with crowns and refuses when short', () => {
    const p = won(['saltmarshChapel'], { crowns: 30 });
    const r = buy(p, 'herbPoultice');
    expect(r.ok && r.party.crowns).toBe(10);
    expect(r.ok && r.party.stock.herbPoultice).toBe(1);
    expect(buy(p, 'oakCharm')).toEqual({ ok: false, reason: 'cantAfford' });
    expect(buy(p, 'fineSword')).toEqual({ ok: false, reason: 'notStocked' });
  });

  it('sells at half price, rounded down; Masterwork stays; the Spent Oathstone sells for 10', () => {
    const p = won(['saltmarshChapel'], { stock: { gritTonic: 2, oathstone: 1, crackedOathstone: 1 } });
    const r = sell(p, 'gritTonic');
    expect(r.ok && r.party.crowns).toBe(12);
    expect(r.ok && r.party.stock.gritTonic).toBe(1);
    expect(sell(p, 'oathstone')).toEqual({ ok: false, reason: 'cantSell' });
    expect(sellList(p).find((x) => x.id === 'crackedOathstone')).toMatchObject({ ok: true, price: 10 });
    const spent = sell(p, 'crackedOathstone');
    expect(spent.ok && [spent.party.crowns, spent.party.stock.crackedOathstone]).toEqual([10, undefined]);
  });

  it('the sutler keeps shop until The Hollow Road is won, then Rafe', () => {
    expect(shopKeeper(won(['saltmarshChapel']))).toBe('sutler');
    expect(shopKeeper(won(['saltmarshChapel', 'hollowRoad']))).toBe('rafe');
  });
});

describe('talk (UX §2)', () => {
  it('a first win logs how each vow ended; Talk picks the focus unit variant', () => {
    const s = createBattle(battleSetup('ashfordGreen'), 1);
    s.winner = 'player';
    s.vows.tobin = { vowId: 'loneBlade', status: 'fulfilled', progress: 1, goal: 1, frozen: false };
    const { party } = afterBattle(defaultParty(), 'ashfordGreen', s);
    expect(party.vowLog.ashfordGreen!.tobin).toEqual({ vow: 'loneBlade', outcome: 'kept' });
    expect(party.vowLog.ashfordGreen!.maren).toEqual({ vow: null, outcome: 'none' });
    const list = talkList(party);
    expect(list.map((e) => [e.battle, e.outcome, e.fresh])).toEqual([['ashfordGreen', 'kept', true]]);
    expect(list[0]!.lines[0]!.id).toBe('A1_C02_KEPT_001');
    expect(talkNew(markHeard(party, 'ashfordGreen'))).toBe(0);
  });

  it('a Mercy scene uses "none" when the focus unit swore another vow', () => {
    const p = won(['saltmarshChapel'], { vowLog: { saltmarshChapel: { calla: { vow: 'bulwark', outcome: 'kept' } } } });
    expect(talkList(p)[0]!.outcome).toBe('none');
    expect(talkList(p)[0]!.reason).toBe("Because Calla didn't swear Mercy");
  });

  it('cleans a bad log', () => {
    const p = cleanParty({ ...defaultParty(), vowLog: { x: { maren: { vow: 3, outcome: 'kept' }, tobin: 'junk' } }, talkSeen: [1, 'x'], shopSeen: -2 } as unknown as Party);
    expect(p.vowLog).toEqual({ x: { maren: { vow: null, outcome: 'kept' } } });
    expect(p.talkSeen).toEqual(['x']);
    expect(p.shopSeen).toBe(0);
  });
});
