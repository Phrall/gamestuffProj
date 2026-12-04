// Battles 2 and 3 (UX slice-battles-2-3-ui v1): the words the HUD and the Reckoning show. Pure, so tests can check them.
import type { BattleState } from '../core/battle';
import { escapeReward } from '../core/battle';
import type { Unit } from '../core/types';
import { SLICE } from '../data';
import { lookup, t } from '../data/strings';

/** Villagers in data order: Ma Fenn, Tam, Bess and Cobb (Writing). */
export function villagers(state: BattleState): Unit[] {
  return state.units.filter((u) => u.civilian);
}

/** A villager's own name, by their place in the data. */
export function villagerName(state: BattleState, u: Unit): string {
  const names = (lookup('ui.villagers.names') as string[] | undefined) ?? [];
  return names[villagers(state).indexOf(u)] ?? u.name;
}

/** The objective plate (§1-2): live on these maps for the whole battle. Null on other maps. */
export function slicePlate(state: BattleState, battleId: string): string | null {
  if (battleId === 'ashfordGreen') {
    const vs = villagers(state);
    const escaped = vs.filter((u) => u.fled).length;
    const lost = vs.filter((u) => !u.fled && u.status !== 'ok').length;
    return t('ui.objectivePlate.ashfordGreen', { n: escaped, max: vs.length }) + (lost ? t('ui.objectivePlate.ashfordGreenLost', { n: lost }) : '');
  }
  if (battleId === 'saltmarshChapel') {
    const tw = state.twists[0];
    if (!tw || tw.fired) return t('ui.objectivePlate.saltmarshAfter');
    if (tw.announced) return t('ui.objectivePlate.saltmarshWaveNext');
    return t('ui.objectivePlate.saltmarshWave', { turn: tw.def.firesAtTurn });
  }
  return null;
}

/** The full rule, for the plate's hover. */
export function sliceRule(battleId: string): string | null {
  const s = lookup(`ui.objective.${battleId}`);
  if (typeof s !== 'string') return null;
  const r = (SLICE.battles as Record<string, { escapeReward?: { morale: number; crowns: number } }>)[battleId]?.escapeReward ?? { morale: 0, crowns: 0 };
  return t(`ui.objective.${battleId}`, r);
}

/** Reckoning rows for the villagers (§1): who escaped and what it paid, or who fell. */
export function villagerRows(state: BattleState): string[] {
  const reward = escapeReward(state) ?? { morale: 0, crowns: 0 };
  return villagers(state).map((u) => u.fled
    ? t('ui.villagers.reckoningEscaped', { name: villagerName(state, u), morale: reward.morale, crowns: reward.crowns })
    : u.status === 'ok' ? `${villagerName(state, u)} · ${t('ui.reckoning.status.standing')}` : t('ui.villagers.reckoningFell', { name: villagerName(state, u) }));
}

/** "Spared 2 · Defeated 5" (UX on #76): spared = a yielding foe that fled or was left standing, as Mercy counts it. */
export function foesLine(state: BattleState): { line: string; hover: string } | null {
  const foes = state.units.filter((u) => u.team === 'enemy');
  if (!foes.some((u) => u.yieldBelow !== undefined)) return null;
  const fled = foes.filter((u) => u.fled).length;
  const standing = foes.filter((u) => u.yielding && !u.fled && u.status === 'ok').length;
  const defeated = foes.filter((u) => !u.fled && u.status !== 'ok').length;
  return { line: t('ui.reckoning.foes', { spared: fled + standing, defeated }), hover: t('ui.reckoning.foesHover', { fled, standing }) };
}

/** A twist's line (warn, fire, hover). Writing keys the Saltmarsh wave as saltmarshWave2; the data calls it secondWave. */
export function twistLine(twistId: string, kind: 'warn' | 'fire' | 'hover', params: Record<string, string | number> = {}): string {
  const all = (lookup('ui.battle.twist') as Record<string, unknown> | undefined) ?? {};
  const key = twistId in all ? twistId : Object.keys(all).find((k) => typeof all[k] === 'object' && all[k] && kind in (all[k] as object));
  return key ? t(`ui.battle.twist.${key}.${kind}`, params) : twistId;
}
