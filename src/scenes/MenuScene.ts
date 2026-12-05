import Phaser from 'phaser';
import { BATTLES, battleSetup, type BattleId, type BattleInfo } from '../data';
import { FONT, INK } from './theme';
import { fitScene, layoutSize, LP } from '../view';
import { SettingsPanel } from './settingsPanel';
import { playMusic, sfx, toggleMute, volumeLabel } from '../audio';
import { loadRecords } from '../records';
import { battleText, battleUnitName, t } from '../data/strings';
import { applyCampaign, continueTarget, readSuspend } from '../save';
import { SlotsPanel, type LoadPick } from './slotsPanel';
import { drawMinimap, minimapIso, type MinimapDot } from './minimap';
import { objectiveLine, deployLine } from './battleInfo';

const X = (v: number) => v * LP;
const txt = (s: Phaser.Scene, x: number, y: number, str: string, size: number, color: string) => s.add.text(x, y, str, { fontFamily: FONT, fontSize: `${size}px`, color });

export default class MenuScene extends Phaser.Scene {
  constructor() { super('Menu'); }

  private picker: Phaser.GameObjects.GameObject[] = [];
  private pickFocus = 0;

  create(data?: { picker?: boolean }): void {
    fitScene(this);
    this.picker = [];
    const { w: width, h: height } = layoutSize();
    this.add.text(width / 2, height / 2 - 60, 'OATHBOUND', { fontFamily: FONT, fontSize: '56px', color: '#f5c451' }).setOrigin(0.5);
    this.add.text(width / 2, height / 2, 'Prototype: Mill Ford', { fontFamily: FONT, fontSize: '22px', color: '#e5e7eb' }).setOrigin(0.5);
    this.add.text(width / 2, height / 2 + 60, 'Click or press SPACE to start', { fontFamily: FONT, fontSize: '18px', color: '#9ca3af' }).setOrigin(0.5);
    const battles = this.add.text(width / 2, height / 2 + 92, 'B: Battles', { fontFamily: FONT, fontSize: '18px', color: '#e5e7eb' }).setOrigin(0.5).setInteractive({ useHandCursor: true });
    battles.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); this.openPicker(); });

    // UX jobs-camp-save §6.2: Continue is the newest of the suspend save and the autosave (C: or click). L opens Load.
    this.panel = null;
    const c = continueTarget();
    const sus = readSuspend();
    const nameOf = (id: string | null) => BATTLES.find((b) => b.id === id)?.name ?? id ?? '';
    if (c) {
      const tag = c.kind === 'suspend'
        ? `${t('ui.save.suspend')} · ${t('ui.save.continueSub', { battle: nameOf(c.save.battleId), where: t('ui.save.whereBattle', { n: c.save.state.turnNumber }) })}`
        : `${t('ui.save.autosave')} · ${c.save.where === 'deploy' ? t('ui.save.continueSub', { battle: nameOf(c.save.nextBattle), where: t('ui.save.whereDeploy') }) : c.save.lastWon ? `${t('ui.save.whereCamp')} after ${nameOf(c.save.lastWon)}` : t('ui.save.whereCamp')}`;
      const cont = () => { if (this.busy()) return; this.loadPick(c.kind === 'suspend' ? { kind: 'suspend', save: c.save } : { kind: 'campaign', save: c.save }); };
      this.add.text(width / 2, height / 2 + 30, `C: ${t('ui.save.continue')} · ${tag}`, { fontFamily: FONT, fontSize: '18px', color: '#f5c451' }).setOrigin(0.5)
        .setInteractive({ useHandCursor: true }).on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); cont(); });
      this.input.keyboard?.on('keydown-C', cont);
    } else if (!sus.ok && sus.reason === 'tooNew') {
      this.add.text(width / 2, height / 2 + 30, `${t('ui.save.suspend')}: ${t('ui.save.tooNew')}`, { fontFamily: FONT, fontSize: '14px', color: '#6b7280' }).setOrigin(0.5);
    }
    const openLoad = () => { if (this.busy()) return; sfx(this, 'ui_click'); this.panel = new SlotsPanel(this, 'load', { onClose: () => { this.panel = null; }, onLoad: (p) => this.loadPick(p) }); };
    this.add.text(width / 2, height / 2 + 108, 'L: Load', { fontFamily: FONT, fontSize: '18px', color: '#e5e7eb' }).setOrigin(0.5).setInteractive({ useHandCursor: true })
      .on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); openLoad(); });
    this.input.keyboard?.on('keydown-L', openLoad);
    // UX jobs-camp-save §7: Settings from the title.
    const openSettings = () => { if (this.busy()) return; sfx(this, 'ui_click'); this.panel = new SettingsPanel(this, { onClose: () => { this.panel = null; } }); };
    this.add.text(width / 2, height / 2 + 122, `O: ${t('ui.settings.title')}`, { fontFamily: FONT, fontSize: '14px', color: '#e5e7eb' }).setOrigin(0.5).setInteractive({ useHandCursor: true })
      .on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); openSettings(); });
    this.input.keyboard?.on('keydown-O', openSettings);
    const vol = this.add.text(width / 2, height / 2 + 136, `M: sound ${volumeLabel()}`, { fontFamily: FONT, fontSize: '14px', color: '#6b7280' }).setOrigin(0.5);
    this.input.keyboard?.on('keydown-M', () => { toggleMute(this); vol.setText(`M: sound ${volumeLabel()}`); });
    // CC-BY 3.0 needs the credit on screen with the license link (Art, assets/CREDITS.md).
    this.add.text(width / 2, height - 30, 'Terrain tiles: "Isometric 64x64 Outside Tileset" by Yar (opengameart.org), CC BY 3.0. Modified: water recoloured, foam and edge pieces added.', { fontFamily: FONT, fontSize: '11px', color: '#9ca3af', align: 'center', wordWrap: { width: width - 32 } }).setOrigin(0.5, 1);
    this.add.text(width / 2, height - 14, 'https://creativecommons.org/licenses/by/3.0/', { fontFamily: FONT, fontSize: '11px', color: '#9ca3af' }).setOrigin(0.5, 1);
    // Browsers keep audio locked until the first click or key; Phaser unlocks on it and the music starts then.
    playMusic(this, 'mus_camp_loop');
    const start = () => { if (this.busy()) return; sfx(this, 'ui_click'); this.scene.start('Battle', { battle: 'millFord' }); };
    this.input.keyboard?.on('keydown-SPACE', start);
    this.input.on('pointerdown', (_p: Phaser.Input.Pointer, over: Phaser.GameObjects.GameObject[]) => { if (!over.length && !this.panel) start(); });
    this.input.keyboard?.on('keydown-B', () => { if (!this.busy()) this.openPicker(); });
    this.input.keyboard?.on('keydown', (e: KeyboardEvent) => this.pickerKey(e));
    if (data?.picker) this.openPicker();
  }

  private panel: SlotsPanel | SettingsPanel | null = null;
  private busy(): boolean { return this.picker.length > 0 || !!this.panel; }

  /** Load a pick from Continue or the Load list: the bookmark resumes its battle; a campaign save becomes the live game. */
  private loadPick(p: LoadPick): void {
    sfx(this, 'ui_click');
    if (p.kind === 'suspend') { this.scene.start('Battle', { resume: true }); return; }
    applyCampaign(p.save);
    if (p.save.where === 'deploy') this.scene.start('Battle', { battle: p.save.nextBattle });
    else this.scene.start('Camp');
  }

  // ---------- battle picker (UX big-maps §6) ----------

  private closePicker(): void {
    for (const o of this.picker) o.destroy();
    this.picker = [];
  }

  private pickerKey(e: KeyboardEvent): void {
    if (!this.picker.length) return;
    if (e.key === 'Escape') { sfx(this, 'ui_back'); this.closePicker(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      this.pickFocus = (this.pickFocus + (e.key === 'ArrowUp' ? BATTLES.length - 1 : 1)) % BATTLES.length;
      sfx(this, 'ui_hover');
      this.drawPicker();
    } else if (e.key === 'Enter') this.startBattle(BATTLES[this.pickFocus]!);
    else if (e.key === 'p' || e.key === 'P') { sfx(this, 'ui_click'); this.scene.start('Party', { from: 'menu', battle: BATTLES[this.pickFocus]!.playable ? BATTLES[this.pickFocus]!.id : 'millFord' }); }
  }

  private startBattle(b: BattleInfo): void {
    if (!b.playable) { sfx(this, 'ui_back'); return; }
    sfx(this, 'ui_click');
    this.scene.start('Battle', { battle: b.id });
  }

  private openPicker(): void {
    sfx(this, 'ui_click');
    this.drawPicker();
  }

  /** 360 × 240 lp, centred: the list on the left (200 lp), the focused map's minimap and objective on the right. */
  private drawPicker(): void {
    this.closePicker();
    const { w, h } = layoutSize();
    const add = <T extends Phaser.GameObjects.GameObject>(o: T) => { this.picker.push(o); return o; };
    const px = Math.round((w - X(360)) / 2), py = Math.round((h - X(240)) / 2);
    add(this.add.rectangle(0, 0, w, h, 0x000000, 0.55).setOrigin(0).setInteractive()).on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); this.closePicker(); });
    add(this.add.rectangle(px, py, X(360), X(240), INK.ink, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setInteractive());
    add(txt(this, px + X(8), py + X(6), 'Battles', 16, INK.boneHex));
    add(txt(this, px + X(352), py + X(8), 'Up/Down choose · Enter start · P party · Esc back', 12, INK.muteHex).setOrigin(1, 0));
    const recs = loadRecords();
    BATTLES.forEach((b, i) => {
      const ry = py + X(24 + i * 26);
      const focus = i === this.pickFocus;
      const row = add(this.add.rectangle(px + X(6), ry, X(200), X(24), focus ? INK.ink3 : INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), focus ? INK.bone : INK.line).setInteractive({ useHandCursor: b.playable }));
      row.on('pointerover', () => { if (this.pickFocus !== i) { this.pickFocus = i; sfx(this, 'ui_hover'); this.drawPicker(); } });
      row.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); this.startBattle(b); });
      const r = recs[b.id];
      const name = b.playable ? INK.boneHex : INK.muteHex;
      add(txt(this, px + X(12), ry + X(3), b.name, 14, name));
      add(txt(this, px + X(200), ry + X(3), b.tier, 12, INK.muteHex).setOrigin(1, 0));
      const status = !b.playable ? 'coming soon' : r?.won ? `Won${r.best ? ` · best ${r.best} turns` : ''}` : 'Not played';
      add(txt(this, px + X(12), ry + X(13), `Lv ${b.level} · ${status}`, 12, b.playable ? INK.dimHex : INK.muteHex));
    });
    // Right side: the focused map.
    const b = BATTLES[this.pickFocus]!;
    const setup = battleSetup(b.id as BattleId);
    const box = { x: px + X(212), y: py + X(28), w: X(104 + 36), h: X(64 + 20) };
    add(this.add.rectangle(box.x, box.y, box.w, box.h, INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), INK.line));
    const g = add(this.add.graphics());
    const iso = minimapIso(setup.map, 0, { x: box.x + X(4), y: box.y + X(4), w: box.w - X(8), h: box.h - X(8) }, LP);
    const dots: MinimapDot[] = setup.units.map((u) => ({ pos: u.pos, kind: u.team === 'player' ? 'squad' : u.group && !setup.groups?.find((x) => x.id === u.group)?.awake ? 'sleeping' : 'foe' }));
    drawMinimap(g, setup.map, iso, { dots, scale: LP, objective: setup.objectives?.flatMap((o) => o.tiles) });
    const info = [battleText(b.id, 'objective.picker') ?? objectiveLine(setup, (id) => battleUnitName(b.id, setup.units.find((u) => u.id === id) ?? { id, classId: null, name: id })), deployLine(setup)].join('\n\n');
    add(txt(this, box.x, box.y + box.h + X(8), info, 12, INK.dimHex).setWordWrapWidth(box.w).setLineSpacing(X(2)));
    const go = add(txt(this, box.x + box.w / 2, py + X(240 - 16), b.playable ? 'Enter: start' : 'Coming soon', 14, b.playable ? INK.boneHex : INK.muteHex).setOrigin(0.5));
    if (b.playable) go.setInteractive({ useHandCursor: true }).on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); this.startBattle(b); });
  }
}
