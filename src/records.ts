// Per-battle results for the battle picker (UX big-maps §6): won, and the fewest turns. Local to this browser.
const KEY = 'oathbound.battles.v1';

export interface BattleRecord { won: boolean; best?: number }

export function loadRecords(): Record<string, BattleRecord> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, BattleRecord>; } catch { return {}; }
}

export function saveResult(id: string, won: boolean, turns: number): void {
  const all = loadRecords();
  const r = all[id] ?? { won: false };
  all[id] = { won: r.won || won, ...(won ? { best: Math.min(r.best ?? Infinity, turns) } : r.best !== undefined ? { best: r.best } : {}) };
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* private mode: records just don't persist */ }
}
