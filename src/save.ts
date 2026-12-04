// Saves (Design jobs-camp-save-rules Part C, UX jobs-camp-save-ui §6). Browser localStorage, as JSON.
// Every save carries saveVersion from day one; older versions migrate on load, newer ones are never read or overwritten.
import type { BattleState } from './core/battle';

export const SAVE_VERSION = 1;
const SUSPEND_KEY = 'oathbound.suspend';

/** C1: the bookmark written on Quit mid-battle. It holds the full battle state, RNG included (C3), and is deleted when loaded. */
export interface SuspendSave {
  saveVersion: number;
  kind: 'suspend';
  battleId: string;
  savedAt: number;
  state: BattleState;
}

export type Read<T> = { ok: true; save: T; migrated: boolean } | { ok: false; reason: 'none' | 'bad' | 'tooNew' };

/** Version check and migration. v1 is the first version, so there is nothing to migrate yet. */
export function readVersioned<T extends { saveVersion: number }>(raw: string | null, valid: (x: unknown) => x is T): Read<T> {
  if (raw === null) return { ok: false, reason: 'none' };
  let x: unknown;
  try { x = JSON.parse(raw); } catch { return { ok: false, reason: 'bad' }; }
  const v = (x as { saveVersion?: unknown } | null)?.saveVersion;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return { ok: false, reason: 'bad' };
  if (v > SAVE_VERSION) return { ok: false, reason: 'tooNew' };
  if (!valid(x)) return { ok: false, reason: 'bad' };
  return { ok: true, save: x, migrated: v < SAVE_VERSION };
}

const isSuspend = (x: unknown): x is SuspendSave => {
  const s = x as Partial<SuspendSave> | null;
  return !!s && s.kind === 'suspend' && typeof s.battleId === 'string' && typeof s.savedAt === 'number' && !!s.state && Array.isArray(s.state.units) && !!s.state.map;
};

const get = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const put = (k: string, v: string): boolean => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
const drop = (k: string): void => { try { localStorage.removeItem(k); } catch { /* private mode */ } };

/** Write the suspend save. Returns false if storage is full or blocked. */
export function writeSuspend(battleId: string, state: BattleState, now = Date.now()): boolean {
  const save: SuspendSave = { saveVersion: SAVE_VERSION, kind: 'suspend', battleId, savedAt: now, state };
  return put(SUSPEND_KEY, JSON.stringify(save));
}

export function readSuspend(): Read<SuspendSave> {
  return readVersioned(get(SUSPEND_KEY), isSuspend);
}

export function clearSuspend(): void { drop(SUSPEND_KEY); }

/** C1: loading the bookmark deletes it, so a reload can't be used to try again. Null if there is none to load. */
export function takeSuspend(): SuspendSave | null {
  const r = readSuspend();
  if (!r.ok) return null;
  clearSuspend();
  return r.save;
}
