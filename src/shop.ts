// Camp shop (Design gear-acquisition-spec §1 and §4, UX jobs-camp-save §2). Opens after battle 3, stock grows by stage.
import economy from './data/economy.json';
import { ITEMS } from './data';
import { CRACKED, type Party } from './party';

interface Stage { after: string; add: string[] }
const STAGES = (economy as unknown as { shop: Stage[] }).shop;

/** Shop stages unlocked by the battles won so far. */
export function shopStages(p: Party): number { return STAGES.filter((s) => p.claimed.includes(s.after)).length; }
export const shopIsOpen = (p: Party): boolean => shopStages(p) > 0;

/** Items for sale, in stage order; `fresh` marks stock from stages not browsed yet. */
export function shopStock(p: Party): { id: string; price: number; fresh: boolean }[] {
  return STAGES.slice(0, shopStages(p)).flatMap((s, i) => s.add.filter((id) => ITEMS[id]).map((id) => ({ id, price: ITEMS[id]!.price, fresh: i >= p.shopSeen })));
}

/** Design equipment-items: the Spent Oathstone is junk priced 20, so it sells for 10 (UX ui-revamp §10). */
const SPENT_PRICE = 20;
const priceOf = (id: string): number => (id === CRACKED ? SPENT_PRICE : ITEMS[id]?.price ?? 0);
/** Masterwork and unpriced things can't be sold (§1). */
export const sellable = (id: string): boolean => id === CRACKED || (!!ITEMS[id] && ITEMS[id]!.tier !== 'masterwork' && ITEMS[id]!.price > 0);
export const sellPrice = (id: string): number => Math.floor(priceOf(id) * economy.sellRate);

/** Stock the player can sell: counted items only (common weapons and armour are unlimited and never listed). */
export function sellList(p: Party): { id: string; count: number; price: number; ok: boolean }[] {
  return Object.entries(p.stock).filter(([id, n]) => n > 0 && (ITEMS[id] || id === CRACKED))
    .map(([id, count]) => ({ id, count, price: sellPrice(id), ok: sellable(id) }));
}

const clone = (p: Party): Party => JSON.parse(JSON.stringify(p)) as Party;

export type ShopResult = { ok: true; party: Party } | { ok: false; reason: 'cantAfford' | 'cantSell' | 'notStocked' | 'none' };

export function buy(p: Party, id: string): ShopResult {
  const row = shopStock(p).find((r) => r.id === id);
  if (!row) return { ok: false, reason: 'notStocked' };
  if (p.crowns < row.price) return { ok: false, reason: 'cantAfford' };
  const q = clone(p);
  q.crowns -= row.price;
  q.stock[id] = (q.stock[id] ?? 0) + 1;
  return { ok: true, party: q };
}

export function sell(p: Party, id: string): ShopResult {
  if (!(p.stock[id] ?? 0)) return { ok: false, reason: 'none' };
  if (!sellable(id)) return { ok: false, reason: 'cantSell' };
  const q = clone(p);
  q.crowns += sellPrice(id);
  q.stock[id]! -= 1;
  if (!q.stock[id]) delete q.stock[id];
  return { ok: true, party: q };
}

/** Writer: the sutler until The Hollow Road is won, then Rafe. */
export const shopKeeper = (p: Party): 'sutler' | 'rafe' => (p.claimed.includes('hollowRoad') ? 'rafe' : 'sutler');
