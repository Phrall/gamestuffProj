// Saves (Design jobs-camp-save-rules Part C, UX jobs-camp-save-ui §6). Browser localStorage, as JSON.
// Every save carries saveVersion from day one; older versions migrate on load, newer ones are never read or overwritten.
import type { BattleState } from './core/battle';
import { cleanParty, loadParty, saveParty, type Party } from './party';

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

// ---------- campaign saves (C1-C2): 3 manual slots and 1 autosave ----------


/** C2, as far as the game tracks it so far: progress and the party. Class state joins it with the Classes tab (step 4). */
export interface CampaignSave {
  saveVersion: number;
  kind: 'campaign';
  savedAt: number;
  /** Seconds played. */
  playtime: number;
  act: number;
  /** Where loading puts you: camp, or the deploy screen of nextBattle (written when deploy is confirmed). */
  where: 'camp' | 'deploy';
  nextBattle: string;
  lastWon: string | null;
  party: Party;
}

export const SLOTS = [1, 2, 3] as const;
const slotKey = (n: number) => `oathbound.slot.${n}`;
const AUTO_KEY = 'oathbound.autosave';
const PLAY_KEY = 'oathbound.playtime';

const isCampaign = (x: unknown): x is CampaignSave => {
  const s = x as Partial<CampaignSave> | null;
  return !!s && s.kind === 'campaign' && typeof s.savedAt === 'number' && typeof s.nextBattle === 'string' && (s.where === 'camp' || s.where === 'deploy') && !!s.party && typeof s.party === 'object';
};

/** Seconds played on this browser, counted while the page is visible (main.ts ticks it). */
export function playtime(): number { return Math.max(0, Math.floor(Number(get(PLAY_KEY)) || 0)); }
export function addPlaytime(sec: number): void { put(PLAY_KEY, String(playtime() + sec)); }
const setPlaytime = (sec: number) => put(PLAY_KEY, String(Math.max(0, Math.floor(sec))));

export function snapshot(where: 'camp' | 'deploy', nextBattle: string, lastWon: string | null, now = Date.now()): CampaignSave {
  return { saveVersion: SAVE_VERSION, kind: 'campaign', savedAt: now, playtime: playtime(), act: 1, where, nextBattle, lastWon, party: loadParty() };
}

export function readSlot(n: number): Read<CampaignSave> { return readVersioned(get(slotKey(n)), isCampaign); }
export function readAutosave(): Read<CampaignSave> { return readVersioned(get(AUTO_KEY), isCampaign); }

/** A manual slot. A newer-version save in the slot is never overwritten (C3). */
export function writeSlot(n: number, save: CampaignSave): boolean {
  const old = readSlot(n);
  if (!old.ok && old.reason === 'tooNew') return false;
  return put(slotKey(n), JSON.stringify(save));
}
export function writeAutosave(save: CampaignSave): boolean { return put(AUTO_KEY, JSON.stringify(save)); }

/** Make a save the live game: its party and playtime. */
export function applyCampaign(save: CampaignSave): void {
  saveParty(cleanParty(save.party));
  setPlaytime(save.playtime);
  // QA on #79: a bookmark from before belongs to another game state.
  clearSuspend();
}

/** UX §6.2: Continue is the newest of the suspend save and the autosave. */
export function continueTarget(): { kind: 'suspend'; save: SuspendSave } | { kind: 'auto'; save: CampaignSave } | null {
  const s = readSuspend(), a = readAutosave();
  if (s.ok && (!a.ok || s.save.savedAt >= a.save.savedAt)) return { kind: 'suspend', save: s.save };
  if (a.ok) return { kind: 'auto', save: a.save };
  return null;
}

/** Export file name: oathbound-slot2-2026-12-04.json. */
export function exportName(n: number, at: number): string {
  return `oathbound-slot${n}-${new Date(at).toISOString().slice(0, 10)}.json`;
}

/** An imported file, checked like a stored save. */
export function parseImport(text: string): Read<CampaignSave> { return readVersioned(text, isCampaign); }

/** "1:05" (h:mm) or "12m". */
export function formatPlaytime(sec: number): string {
  const m = Math.floor(sec / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
