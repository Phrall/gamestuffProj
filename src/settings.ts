// Settings (UX jobs-camp-save-ui §7, Design C2): one global local setting, never saved per slot.
// Older single keys (volume, edge scroll, auto-face, fast enemies) are read once as defaults.

export const VOLUMES = [1, 0.6, 0.3, 0] as const;
export interface Settings {
  music: number;
  sfx: number;
  edgeScroll: boolean;
  /** Danger zone on at the start of a session. */
  dangerDefault: boolean;
  /** No camera eases and no pulsing. */
  reduceMotion: boolean;
  damageNumbers: boolean;
  autoFace: boolean;
  enemyFast: boolean;
}

const KEY = 'oathbound.settings';
const get = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };

export function defaultSettings(): Settings {
  return {
    music: 1, sfx: 1,
    edgeScroll: get('oathbound.edgeScroll') !== 'off',
    dangerDefault: false, reduceMotion: false, damageNumbers: true,
    autoFace: get('oathbound.autoFace') !== 'off',
    enemyFast: get('oathbound.fastEnemy') === 'on',
  };
}

const vol = (v: unknown, d: number): number => (VOLUMES as readonly number[]).includes(v as number) ? (v as number) : d;
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

export function cleanSettings(x: unknown): Settings {
  const d = defaultSettings();
  const s = (x && typeof x === 'object' ? x : {}) as Partial<Record<keyof Settings, unknown>>;
  return {
    music: vol(s.music, d.music), sfx: vol(s.sfx, d.sfx),
    edgeScroll: bool(s.edgeScroll, d.edgeScroll), dangerDefault: bool(s.dangerDefault, d.dangerDefault),
    reduceMotion: bool(s.reduceMotion, d.reduceMotion), damageNumbers: bool(s.damageNumbers, d.damageNumbers),
    autoFace: bool(s.autoFace, d.autoFace), enemyFast: bool(s.enemyFast, d.enemyFast),
  };
}

let cache: Settings | null = null;
export function settings(): Settings {
  if (!cache) { let raw: unknown = null; try { raw = JSON.parse(get(KEY) ?? 'null'); } catch { /* bad JSON: defaults */ } cache = cleanSettings(raw); }
  return cache;
}

const listeners = new Set<(s: Settings) => void>();
/** Called on every change (audio picks up the volumes this way). Returns an unsubscribe. */
export function onSettings(fn: (s: Settings) => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }

export function setSetting<K extends keyof Settings>(k: K, v: Settings[K]): Settings {
  cache = cleanSettings({ ...settings(), [k]: v });
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* private mode: kept for this session */ }
  for (const fn of listeners) fn(cache);
  return cache;
}

/** Next volume step: 100% → 60% → 30% → off → 100%. */
export const nextVolume = (v: number): number => VOLUMES[(VOLUMES.indexOf(v as (typeof VOLUMES)[number]) + 1) % VOLUMES.length]!;
export const volumeText = (v: number): string => (v === 0 ? 'Off' : `${Math.round(v * 100)}%`);

/** For tests. */
export function resetSettingsCache(): void { cache = null; }
