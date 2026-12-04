// Save and Load lists (UX jobs-camp-save-ui §6.1-6.2, boards 8-10 restyled). One panel, two modes:
// Save (camp only): 3 manual slots, inline overwrite confirm, Export and Import. Load (title): Continue, Autosave, slots.
import Phaser from 'phaser';
import { BATTLES } from '../data';
import { t } from '../data/strings';
import { LP, screenLp } from '../view';
import { PORTRAITS } from '../art';
import { sfx } from '../audio';
import { ROSTER } from '../party';
import { battleNumber } from '../campaign';
import {
  continueTarget, exportName, formatPlaytime, parseImport, readAutosave, readSlot, SLOTS, writeSlot,
  type CampaignSave, type Read, type SuspendSave,
} from '../save';
import { INK } from './theme';

const X = (v: number) => v * LP;
const nameOf = (id: string | null) => BATTLES.find((b) => b.id === id)?.name ?? id ?? '';

export type LoadPick = { kind: 'suspend'; save: SuspendSave } | { kind: 'campaign'; save: CampaignSave };
type Entry = { label: string; slot?: number; read: Read<CampaignSave> | { ok: true; save: SuspendSave; migrated: false } };

export class SlotsPanel {
  open = true;
  private objs: Phaser.GameObjects.GameObject[] = [];
  private focus = 0;
  private confirm: { slot: number; save: CampaignSave; imported: boolean } | null = null;
  private toast = '';
  private toastTimer?: Phaser.Time.TimerEvent;
  private readonly onKey = (e: KeyboardEvent) => this.key(e);

  constructor(
    private scene: Phaser.Scene,
    private mode: 'save' | 'load',
    private o: { onClose: () => void; onLoad?: (p: LoadPick) => void; snapshot?: () => CampaignSave },
  ) {
    scene.input.keyboard?.on('keydown', this.onKey);
    this.draw();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.scene.input.keyboard?.off('keydown', this.onKey);
    this.toastTimer?.remove();
    for (const x of this.objs) x.destroy();
    this.objs = [];
    // Next tick, so the key that closed the panel doesn't reach the scene below.
    this.scene.time.delayedCall(0, () => this.o.onClose());
  }

  private entries(): Entry[] {
    const slots: Entry[] = SLOTS.map((n) => ({ label: t('ui.save.slot', { n }), slot: n, read: readSlot(n) }));
    if (this.mode === 'save') return slots;
    const out: Entry[] = [];
    const c = continueTarget();
    if (c) out.push({ label: t('ui.save.continue'), read: { ok: true, save: c.save as never, migrated: false } });
    const auto = readAutosave();
    if (auto.ok && c?.save !== auto.save && !(c?.kind === 'auto')) out.push({ label: t('ui.save.autosave'), read: auto });
    return [...out, ...slots];
  }

  private say(s: string): void {
    this.toast = s;
    this.toastTimer?.remove();
    this.toastTimer = this.scene.time.delayedCall(2200, () => { this.toast = ''; if (this.open) this.draw(); });
    this.draw();
  }

  private key(e: KeyboardEvent): void {
    if (!this.open) return;
    const list = this.entries();
    if (this.confirm) {
      if (e.key === 'Enter') this.write(this.confirm.slot, this.confirm.save, this.confirm.imported);
      else if (e.key === 'Escape') { this.confirm = null; sfx(this.scene, 'ui_back'); this.draw(); }
      return;
    }
    if (e.key === 'Escape') { sfx(this.scene, 'ui_back'); this.close(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      this.focus = (this.focus + (e.key === 'ArrowUp' ? list.length - 1 : 1)) % list.length;
      sfx(this.scene, 'ui_hover');
      this.draw();
    } else if (e.key === 'Enter') this.press(this.focus);
    else if (this.mode === 'save' && (e.key === 'x' || e.key === 'X')) this.exportFocused();
    else if (this.mode === 'save' && (e.key === 'i' || e.key === 'I')) this.importFile();
  }

  private press(i: number): void {
    const en = this.entries()[i];
    if (!en) return;
    this.focus = i;
    if (this.mode === 'save') {
      if (!en.slot || !this.o.snapshot) return;
      if (!en.read.ok && en.read.reason === 'tooNew') { sfx(this.scene, 'ui_back'); this.say(t('ui.save.tooNew')); return; }
      const save = this.o.snapshot();
      if (en.read.ok) { this.confirm = { slot: en.slot, save, imported: false }; this.toast = ''; sfx(this.scene, 'ui_click'); this.draw(); return; }
      this.write(en.slot, save, false);
      return;
    }
    if (!en.read.ok) { sfx(this.scene, 'ui_back'); if (en.read.reason === 'tooNew') this.say(t('ui.save.tooNew')); return; }
    sfx(this.scene, 'ui_click');
    const s = en.read.save;
    const pick: LoadPick = s.kind === 'suspend' ? { kind: 'suspend', save: s } : { kind: 'campaign', save: s };
    this.open = false;
    this.scene.input.keyboard?.off('keydown', this.onKey);
    this.o.onLoad?.(pick);
  }

  private write(slot: number, save: CampaignSave, imported: boolean): void {
    this.confirm = null;
    const ok = writeSlot(slot, save);
    sfx(this.scene, ok ? 'ui_click' : 'ui_back');
    this.say(ok ? (imported ? t('ui.save.imported', { n: slot }) : t('ui.save.saved', { n: slot })) : 'Could not save: browser storage is full or blocked.');
  }

  private exportFocused(): void {
    const en = this.entries()[this.focus];
    if (!en?.slot || !en.read.ok) { sfx(this.scene, 'ui_back'); return; }
    const save = en.read.save as CampaignSave;
    const url = URL.createObjectURL(new Blob([JSON.stringify(save, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = exportName(en.slot, save.savedAt);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    sfx(this.scene, 'ui_click');
  }

  /** Import into the focused slot, with the same overwrite confirm (UX §6.1). */
  private importFile(): void {
    const en = this.entries()[this.focus];
    if (!en?.slot) return;
    const slot = en.slot;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      void f.text().then((text) => {
        if (!this.open) return;
        const r = parseImport(text);
        if (!r.ok) { sfx(this.scene, 'ui_back'); this.say(r.reason === 'tooNew' ? t('ui.save.tooNew') : t('ui.save.importBad')); return; }
        const cur = readSlot(slot);
        if (!cur.ok && cur.reason === 'tooNew') { this.say(t('ui.save.tooNew')); return; }
        if (cur.ok) { this.confirm = { slot, save: r.save, imported: true }; this.toast = ''; this.draw(); return; }
        this.write(slot, r.save, true);
      });
    };
    input.click();
  }

  private draw(): void {
    for (const x of this.objs) x.destroy();
    this.objs = [];
    const s = this.scene;
    const keep = <T extends Phaser.GameObjects.GameObject>(o: T) => { this.objs.push(o); return o; };
    const txt = (x: number, y: number, str: string, size: number, color: string = INK.boneHex) => keep(s.add.text(X(x), X(y), str, { fontSize: `${size}px`, color }).setDepth(4003));
    const { w: W, h: H } = screenLp();
    const list = this.entries();
    const pw = 384, ph = 32 + list.length * 60 + (this.mode === 'save' ? 44 : 22);
    const px = Math.round((W - pw) / 2), py = Math.max(4, Math.round((H - ph) / 2));
    keep(s.add.rectangle(0, 0, X(W), X(H), 0x000000, 0.6).setOrigin(0).setDepth(4000).setInteractive()).on('pointerdown', () => { if (!this.confirm) { sfx(s, 'ui_back'); this.close(); } });
    keep(s.add.rectangle(X(px), X(py), X(pw), X(ph), INK.ink, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(4001).setInteractive());
    txt(px + 12, py + 8, this.mode === 'save' ? t('ui.save.title') : t('ui.save.loadTitle'), 32);
    txt(px + pw - 12, py + 12, this.mode === 'save' ? 'Enter save · X export · I import · Esc back' : 'Enter load · Esc back', 14, INK.muteHex).setOrigin(1, 0);
    list.forEach((en, i) => {
      const rx = px + 12, ry = py + 32 + i * 60;
      const focus = i === this.focus;
      const bad = !en.read.ok && en.read.reason === 'tooNew';
      const row = keep(s.add.rectangle(X(rx), X(ry), X(360), X(56), focus ? INK.ink3 : INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), focus ? INK.bone : INK.line).setDepth(4002).setInteractive({ useHandCursor: true }));
      row.on('pointerover', () => { if (this.focus !== i && !this.confirm) { this.focus = i; sfx(s, 'ui_hover'); this.draw(); } });
      row.on('pointerdown', () => { if (!this.confirm) this.press(i); });
      const head = bad ? INK.muteHex : INK.boneHex;
      txt(rx + 8, ry + 5, en.label, 14, head);
      if (this.confirm && this.confirm.slot === en.slot) {
        txt(rx + 8, ry + 22, `${t('ui.save.overwrite', { n: en.slot })} [Enter] yes  [Esc] no`, 14, INK.boneHex);
        return;
      }
      if (!en.read.ok) {
        txt(rx + 8, ry + 22, en.read.reason === 'none' ? `— ${t('ui.save.emptySlot')}` : en.read.reason === 'tooNew' ? t('ui.save.tooNew') : t('ui.save.importBad'), 14, INK.muteHex);
        return;
      }
      const sv = en.read.save;
      if (en.read.migrated) txt(rx + 352, ry + 5, 'updated', 14, INK.dimHex).setOrigin(1, 0);
      if (sv.kind === 'suspend') {
        txt(rx + 8, ry + 18, `${t('ui.save.suspend')} · ${t('ui.save.continueSub', { battle: nameOf(sv.battleId), where: t('ui.save.whereBattle', { n: sv.state.turnNumber }) })}`, 14, INK.dimHex);
        txt(rx + 8, ry + 30, 'Resumes mid-battle. This bookmark is removed when loaded.', 14, INK.muteHex);
        txt(rx + 8, ry + 42, new Date(sv.savedAt).toLocaleString(), 14, INK.muteHex);
        return;
      }
      const where = sv.where === 'deploy'
        ? t('ui.save.continueSub', { battle: nameOf(sv.nextBattle), where: t('ui.save.whereDeploy') })
        : sv.lastWon ? `${t('ui.save.whereCamp')} after ${nameOf(sv.lastWon)}` : t('ui.save.whereCamp');
      txt(rx + 8, ry + 18, (en.slot ? '' : `${t('ui.save.autosave')} · `) + where, 14, INK.dimHex);
      txt(rx + 8, ry + 30, `Act ${sv.act} · Battle ${battleNumber(sv.nextBattle)} next`, 14, INK.dimHex);
      txt(rx + 8, ry + 42, `${formatPlaytime(sv.playtime)} · ${new Date(sv.savedAt).toLocaleDateString()}`, 14, INK.muteHex);
      // The squad strip: 4 portraits at 22.
      ROSTER.forEach((r, k) => {
        const fx = rx + 360 - 8 - (4 - k) * 24, fy = ry + 26;
        keep(s.add.rectangle(X(fx), X(fy), X(22), X(22), INK.ink, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(4003));
        if (s.textures.exists(PORTRAITS) && s.textures.get(PORTRAITS).has(`por22_${r.id}`)) keep(s.add.image(X(fx), X(fy), PORTRAITS, `por22_${r.id}`).setOrigin(0).setScale(LP).setDepth(4004));
      });
    });
    const fy = py + 32 + list.length * 60;
    if (this.mode === 'save') {
      const btn = (x: number, label: string, fn: () => void) => {
        const b = keep(s.add.rectangle(X(x), X(fy), X(100), X(16), INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(4002).setInteractive({ useHandCursor: true }));
        b.on('pointerdown', fn);
        txt(x + 50, fy + 4, label, 14).setOrigin(0.5, 0);
      };
      btn(px + 12, `[X] ${t('ui.save.export')}`, () => this.exportFocused());
      btn(px + 118, `[I] ${t('ui.save.import')}`, () => this.importFile());
      txt(px + 12, fy + 22, this.toast || 'Saves live in this browser. Export to keep a copy.', 14, this.toast ? INK.boneHex : INK.muteHex);
    } else if (this.toast) txt(px + 12, fy + 2, this.toast, 14, INK.boneHex);
  }
}

/**
 * UX §6.4: "Saving…" → "Saved" at the bottom right for about 1 s after an autosave. On failure a red chip stays,
 * "Autosave failed · Export your save", and clicking it runs onFail (camp opens Save).
 */
export function autosaveChip(scene: Phaser.Scene, ok: boolean, onFail?: () => void, depth = 5000): void {
  const { w: W, h: H } = screenLp();
  const make = (s: string, color: string, fill: number) => {
    const tx = scene.add.text(0, 0, s, { fontSize: '14px', color }).setDepth(depth + 1);
    const w = Math.ceil(tx.width / LP) + 12;
    const x = W - 8 - w, y = H - 34;
    const bg = scene.add.rectangle(X(x), X(y), X(w), X(14), fill, 0.95).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(depth);
    tx.setPosition(X(x + 6), X(y + 3));
    return [bg, tx] as const;
  };
  if (!ok) {
    const [bg] = make('Autosave failed · Export your save', '#ede6d3', 0x7a2a1e);
    if (onFail) bg.setInteractive({ useHandCursor: true }).on('pointerdown', onFail);
    return;
  }
  const [bg, tx] = make('Saving…', INK.dimHex, INK.ink);
  scene.time.delayedCall(350, () => { if (tx.active) tx.setText('Saved').setColor(INK.boneHex); });
  scene.time.delayedCall(1300, () => scene.tweens.add({ targets: [bg, tx], alpha: 0, duration: 250, onComplete: () => { bg.destroy(); tx.destroy(); } }));
}
