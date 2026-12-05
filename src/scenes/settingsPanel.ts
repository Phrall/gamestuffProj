// Settings panel (UX jobs-camp-save-ui §7): 300×200, opened from camp, title or pause. Global, not per save.
import Phaser from 'phaser';
import { t } from '../data/strings';
import { LP, screenLp } from '../view';
import { sfx } from '../audio';
import { nextVolume, setSetting, settings, volumeText, type Settings } from '../settings';
import { INK } from './theme';

const X = (v: number) => v * LP;
const W = 300, H = 200, ROW = 16;

type Row = { key: keyof Settings; label: string; value: (s: Settings) => string; next: (s: Settings) => Settings[keyof Settings]; prev?: (s: Settings) => Settings[keyof Settings] };
const onOff = (v: boolean) => t(v ? 'ui.settings.on' : 'ui.settings.off');
const flip = (k: keyof Settings): Pick<Row, 'value' | 'next'> => ({ value: (s) => onOff(s[k] as boolean), next: (s) => !s[k] });
const prevVolume = (v: number) => { let p = v; for (let i = 0; i < 3; i++) p = nextVolume(p); return p; };

export function settingsRows(): Row[] {
  return [
    { key: 'music', label: t('ui.settings.music'), value: (s) => volumeText(s.music), next: (s) => nextVolume(s.music), prev: (s) => prevVolume(s.music) },
    { key: 'sfx', label: t('ui.settings.sfx'), value: (s) => volumeText(s.sfx), next: (s) => nextVolume(s.sfx), prev: (s) => prevVolume(s.sfx) },
    { key: 'edgeScroll', label: t('ui.settings.edgeScroll'), ...flip('edgeScroll') },
    { key: 'dangerDefault', label: t('ui.settings.dangerDefault'), ...flip('dangerDefault') },
    { key: 'reduceMotion', label: t('ui.settings.reduceMotion'), ...flip('reduceMotion') },
    { key: 'damageNumbers', label: t('ui.settings.damageNumbers'), ...flip('damageNumbers') },
    { key: 'autoFace', label: t('ui.settings.autoFace'), ...flip('autoFace') },
    { key: 'enemyFast', label: t('ui.settings.enemySpeed'), value: (s) => t(s.enemyFast ? 'ui.settings.fast' : 'ui.settings.normal'), next: (s) => !s.enemyFast },
  ];
}

export class SettingsPanel {
  open = true;
  private objs: Phaser.GameObjects.GameObject[] = [];
  private focus = 0;
  private readonly onKey = (e: KeyboardEvent) => this.key(e);

  constructor(private scene: Phaser.Scene, private o: { onClose: () => void; onChange?: (s: Settings) => void; depth?: number }) {
    scene.input.keyboard?.on('keydown', this.onKey);
    this.draw();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.scene.input.keyboard?.off('keydown', this.onKey);
    for (const x of this.objs) x.destroy();
    this.objs = [];
    // Next tick, so the Esc that closed the panel doesn't reach the scene below.
    this.scene.time.delayedCall(0, () => this.o.onClose());
  }

  private change(i: number, back = false): void {
    const r = settingsRows()[i]!;
    const s = settings();
    const v = back && r.prev ? r.prev(s) : r.next(s);
    // Not inside onChange?.(…): an optional call skips its arguments when there is no handler.
    const next = setSetting(r.key, v as never);
    this.o.onChange?.(next);
    sfx(this.scene, 'ui_click');
    this.draw();
  }

  private key(e: KeyboardEvent): void {
    if (!this.open) return;
    const n = settingsRows().length;
    if (e.key === 'Escape' || e.key === 'Backspace') { sfx(this.scene, 'ui_back'); this.close(); }
    else if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') { this.focus = (this.focus + n - 1) % n; sfx(this.scene, 'ui_hover'); this.draw(); }
    else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') { this.focus = (this.focus + 1) % n; sfx(this.scene, 'ui_hover'); this.draw(); }
    else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { e.preventDefault(); this.change(this.focus); }
    else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') this.change(this.focus, true);
  }

  private draw(): void {
    for (const x of this.objs) x.destroy();
    this.objs = [];
    const d = this.o.depth ?? 3200;
    const keep = <T extends Phaser.GameObjects.GameObject>(x: T) => { this.objs.push(x); return x; };
    const txt = (x: number, y: number, s: string, size: number, color: string) =>
      keep(this.scene.add.text(X(x), X(y), s, { fontSize: `${size}px`, color }).setDepth(d + 2));
    const { w: SW, h: SH } = screenLp();
    const px = Math.round(SW / 2 - W / 2), py = Math.round(SH / 2 - H / 2);
    keep(this.scene.add.rectangle(0, 0, X(SW), X(SH), 0x000000, 0.4).setOrigin(0).setDepth(d).setInteractive()).on('pointerdown', () => this.close());
    keep(this.scene.add.rectangle(X(px), X(py), X(W), X(H), INK.ink, 0.98).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(d + 1).setInteractive());
    txt(px + 12, py + 8, t('ui.settings.title'), 24, INK.boneHex);
    settingsRows().forEach((r, i) => {
      const y = py + 34 + i * ROW;
      const on = i === this.focus;
      const bg = keep(this.scene.add.rectangle(X(px + 8), X(y), X(W - 16), X(ROW - 2), on ? INK.ink3 : INK.ink2, 1).setOrigin(0).setDepth(d + 1).setInteractive({ useHandCursor: true }));
      if (on) bg.setStrokeStyle(X(1), INK.bone);
      bg.on('pointerover', () => { if (this.focus !== i) { this.focus = i; this.draw(); } });
      bg.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); this.focus = i; this.change(i); });
      txt(px + 14, y + 3, r.label, 14, on ? INK.boneHex : INK.dimHex);
      txt(px + W - 14, y + 3, `‹ ${r.value(settings())} ›`, 14, on ? INK.boneHex : INK.dimHex).setOrigin(1, 0);
    });
    txt(px + 12, py + H - 14, t('ui.settings.foot'), 14, INK.muteHex);
  }
}
