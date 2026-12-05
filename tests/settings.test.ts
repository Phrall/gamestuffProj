import { beforeEach, describe, expect, it } from 'vitest';
import { cleanSettings, nextVolume, resetSettingsCache, setSetting, settings, volumeText } from '../src/settings';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  };
  resetSettingsCache();
});

describe('settings (UX jobs-camp-save §7, Design C2)', () => {
  it('defaults: full volume, edge scroll and auto-face on, danger off, normal enemy speed', () => {
    expect(settings()).toEqual({ music: 1, sfx: 1, edgeScroll: true, dangerDefault: false, reduceMotion: false, damageNumbers: true, autoFace: true, enemyFast: false });
  });

  it('reads the older single keys once as defaults', () => {
    store.set('oathbound.edgeScroll', 'off'); store.set('oathbound.autoFace', 'off'); store.set('oathbound.fastEnemy', 'on');
    expect(settings()).toMatchObject({ edgeScroll: false, autoFace: false, enemyFast: true });
  });

  it('saves one global record and keeps it across reloads', () => {
    setSetting('music', 0.3);
    setSetting('reduceMotion', true);
    resetSettingsCache();
    expect(settings()).toMatchObject({ music: 0.3, reduceMotion: true });
    expect(JSON.parse(store.get('oathbound.settings')!)).toMatchObject({ music: 0.3 });
  });

  it('cleans bad values back to defaults', () => {
    expect(cleanSettings({ music: 0.42, sfx: 'loud', edgeScroll: 'yes', enemyFast: true })).toMatchObject({ music: 1, sfx: 1, edgeScroll: true, enemyFast: true });
    store.set('oathbound.settings', '{not json');
    expect(settings().music).toBe(1);
  });

  it('volume steps 100 → 60 → 30 → off → 100', () => {
    expect([1, 0.6, 0.3, 0].map(nextVolume)).toEqual([0.6, 0.3, 0, 1]);
    expect(volumeText(0.6)).toBe('60%');
    expect(volumeText(0)).toBe('Off');
  });
});
