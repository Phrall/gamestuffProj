// One-line battle summaries for the picker and the objective plate (UX big-maps §5-6). Pure, no Phaser.
import type { BattleSetup } from '../data';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** e.g. "Defeat Raider Captain Varek · bonus: get Maren to the marked tiles". Defaults to "Defeat all foes". */
export function objectiveLine(setup: BattleSetup, nameOf: (id: string) => string): string {
  const os = setup.objectives ?? [];
  const say = (o: (typeof os)[number]) => {
    const who = o.unit ? nameOf(o.unit) : 'a unit';
    switch (o.kind) {
      case 'defeat': return o.unit ? `defeat ${who}` : 'defeat all foes';
      case 'reach': return `get ${who} to the marked tiles`;
      case 'escort': return `escort ${who} to the marked tiles`;
      case 'hold': return `hold the marked tiles${o.turns ? ` for ${o.turns} turns` : ''}`;
    }
  };
  const req = os.filter((o) => o.required).map(say);
  const opt = os.filter((o) => !o.required).map(say);
  const main = req.length ? cap(req.join(' and ')) : 'Defeat all foes';
  return opt.length ? `${main} · bonus: ${opt.join(', ')}` : main;
}

/** e.g. "Deploy 5 · Main 4, Flank 1". */
export function deployLine(setup: BattleSetup): string {
  const squad = setup.units.filter((u) => u.team === 'player' && !u.civilian);
  if (!setup.zoneOf || !setup.deployZones || setup.deployZones.length < 2) return `Deploy ${squad.length}`;
  const counts = setup.deployZones.map((z) => [z.id, Object.values(setup.zoneOf!).filter((v) => v === z.id).length] as const).filter(([, n]) => n > 0);
  return counts.length < 2 ? `Deploy ${squad.length}` : `Deploy ${squad.length} · ${counts.map(([id, n]) => `${cap(id)} ${n}`).join(', ')}`;
}
