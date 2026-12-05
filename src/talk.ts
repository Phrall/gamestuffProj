// Talk at camp (UX jobs-camp-save §2, Design A6/B2): Writer's camp scenes, one per battle won, never required.
// Each scene has four variants picked by how its focus unit's vow ended in that battle.
import { lookup, t, unitName, vowName } from './data/strings';
import type { Line } from './scenes/dialogue';
import type { Party, VowOutcome } from './party';

interface CampScene { participants: string[]; focus: { unit: string; vow: string }; title: string; variants: Record<VowOutcome, Line[]> }

const scenes = (): Record<string, CampScene> => (lookup('camp') as Record<string, CampScene> | undefined) ?? {};

export interface TalkEntry { battle: string; title: string; reason: string; outcome: VowOutcome; fresh: boolean; lines: Line[] }

/** The variant for a scene: the focus unit's outcome, or "none" if it swore a different vow than the scene is about. */
export function talkOutcome(p: Party, battle: string, focus: CampScene['focus']): { outcome: VowOutcome; vow: string | null; other?: boolean } {
  const e = p.vowLog[battle]?.[focus.unit];
  if (!e || e.outcome === 'none') return { outcome: 'none', vow: null };
  // QA on #86: swore a different vow than the scene is about: the "none" variant, but the reason says so truthfully.
  if (focus.vow !== 'any' && e.vow !== focus.vow) return { outcome: 'none', vow: focus.vow, other: true };
  return { outcome: e.outcome, vow: e.vow };
}

/** Scenes for battles won, in campaign order (newest first), each with its variant. */
export function talkList(p: Party): TalkEntry[] {
  const all = scenes();
  return p.claimed.filter((b) => all[b]).reverse().map((battle) => {
    const sc = all[battle]!;
    const { outcome, vow, other } = talkOutcome(p, battle, sc.focus);
    const unit = (lookup(`speakers.${sc.focus.unit}`) as string | undefined) ?? unitName(sc.focus.unit, sc.focus.unit.replace(/^./, (c) => c.toUpperCase()));
    const reason = t(`ui.camp.reason.${other ? 'otherVow' : outcome}`, { unit, vow: vow ? vowName(vow) : '' });
    return { battle, title: sc.title, reason, outcome, fresh: !p.talkSeen.includes(battle), lines: sc.variants[outcome] ?? [] };
  }).filter((e) => e.lines.length);
}

export const talkNew = (p: Party): number => talkList(p).filter((e) => e.fresh).length;

export function markHeard(p: Party, battle: string): Party {
  return p.talkSeen.includes(battle) ? p : { ...p, talkSeen: [...p.talkSeen, battle] };
}
