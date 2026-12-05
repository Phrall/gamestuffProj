// Act 1 between battles (Design jobs-camp-save-rules B1-B2, A6; UX jobs-camp-save-ui §2 and §4). Pure, so tests can check it.
import { BATTLES, battleSetup, type BattleId } from './data';
import type { VowId } from './core/types';
import type { Party } from './party';

/** Act 1 is battles 1-5, in BATTLES order (Producer, Dec 2). */
export const ACT1: BattleId[] = BATTLES.slice(0, 5).map((b) => b.id as BattleId);

/** The last Act 1 battle won, or null before the first win (no camp before battle 1, A1). */
export function lastWon(p: Party): BattleId | null {
  const won = ACT1.filter((id) => p.claimed.includes(id));
  return won.length ? won[won.length - 1]! : null;
}

/** The next battle: the first Act 1 battle not yet won. With all five won, the last one stays on the table. */
export function nextBattle(p: Party): BattleId {
  return ACT1.find((id) => !p.claimed.includes(id)) ?? ACT1[ACT1.length - 1]!;
}

/** 1-based number of a battle in the campaign (Act 1 is 1-5; drafts past it count on, e.g. Ashford Burns is 7). */
export const battleNumber = (id: string): number => BATTLES.findIndex((b) => b.id === id) + 1;

/** Shop opens after battle 3 (gear-acquisition §4, B2). */
export const shopOpen = (p: Party): boolean => p.claimed.includes(ACT1[2]!);

/** A6: the story vows on offer, by unit. Mercy from battle 3 on. */
export const STORY_VOWS: { unit: string; vow: VowId; from: number }[] = [
  { unit: 'maren', vow: 'bulwark', from: 1 },
  { unit: 'tobin', vow: 'loneBlade', from: 1 },
  { unit: 'calla', vow: 'mercy', from: 3 },
];

/** The deploy vow card's order: no vow, then the vows taught by this battle. */
export function vowOrder(battleId: string): (VowId | null)[] {
  const n = battleNumber(battleId) || 1;
  return [null, ...STORY_VOWS.filter((v) => n >= v.from).map((v) => v.vow)];
}

/** Vows on offer for the squad that deploys here (UX §4 briefing row). */
export function vowsOnOffer(battleId: BattleId): { unit: string; vow: VowId }[] {
  const n = battleNumber(battleId) || 1;
  const setup = battleSetup(battleId);
  const squad = new Set(setup.units.filter((u) => u.team === 'player' && !u.civilian && !(setup.guests ?? []).includes(u.id)).map((u) => u.id));
  return STORY_VOWS.filter((v) => n >= v.from && squad.has(v.unit)).map(({ unit, vow }) => ({ unit, vow }));
}

/** The briefing's facts (UX §4). */
export function briefing(battleId: BattleId): { name: string; number: number; tier: string; squadLevel: number; guests: string[] } {
  const b = BATTLES.find((x) => x.id === battleId)!;
  const setup = battleSetup(battleId);
  const squad = setup.units.filter((u) => u.team === 'player' && !u.civilian);
  return { name: b.name, number: battleNumber(battleId), tier: b.tier, squadLevel: Math.max(0, ...squad.map((u) => u.level ?? 0)), guests: [...(setup.guests ?? [])] };
}
