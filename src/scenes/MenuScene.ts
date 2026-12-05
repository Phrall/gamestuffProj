import Phaser from 'phaser';
import { BATTLES, battleSetup, type BattleId, type BattleInfo } from '../data';
import { FONT, INK } from './theme';
import { fitScene, layoutSize, LP, screenLp } from '../view';
import { CAMP_BACKDROP } from '../art';
import { CREDITS } from '../credits';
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

  private rows: { id: string; label: string; sub?: string; run: () => void }[] = [];
  private focus = 0;
  private rowObjs: Phaser.GameObjects.GameObject[] = [];
  private credits: Phaser.GameObjects.GameObject[] = [];
  private vol: Phaser.GameObjects.Text | null = null;

  /** UX ui-revamp §7 title: an ink fade on the left with the logo, gold rule, tagline and menu list; art on the right. */
  create(data?: { picker?: boolean }): void {
    fitScene(this);
    this.picker = [];
    this.credits = [];
    this.panel = null;
    const { w: W, h: H } = screenLp();
    this.add.rectangle(0, 0, X(W), X(H), 0x0e0c0a, 1).setOrigin(0);
    // Right side: Art's backdrop at 1 art px per lp (the live chapter map render is a follow-up).
    if (this.textures.exists(CAMP_BACKDROP)) this.add.image(X(W - 640), X(Math.round((H - 360) / 2)), CAMP_BACKDROP).setOrigin(0).setScale(LP);
    const fade = this.add.graphics();
    const solid = Math.round(W * 0.4) - 60;
    for (let i = 0; i < 40; i++) fade.fillStyle(INK.ink, 0.85 * (1 - i / 40)).fillRect(X(solid + i * 2), 0, X(2), X(H));
    fade.fillStyle(INK.ink, 0.85).fillRect(0, 0, X(solid), X(H));

    const top = Math.round(H * 0.2);
    this.add.text(X(40), X(top), 'OATHBOUND', { fontFamily: FONT, fontSize: '48px', color: INK.boneHex });
    this.add.rectangle(X(40), X(top + 40), X(120), X(1), 0xc99a3c, 1).setOrigin(0);
    this.add.text(X(40), X(top + 46), t('ui.title.tagline'), { fontFamily: FONT, fontSize: '14px', color: INK.dimHex });

    // UX jobs-camp-save §1 and §6.2: Continue is the newest of the suspend save and the autosave.
    const c = continueTarget();
    const sus = readSuspend();
    const nameOf = (id: string | null) => BATTLES.find((b) => b.id === id)?.name ?? id ?? '';
    const newGame = () => { if (this.busy()) return; sfx(this, 'ui_click'); this.scene.start('Battle', { battle: 'millFord' }); };
    const openLoad = () => { if (this.busy()) return; sfx(this, 'ui_click'); this.panel = new SlotsPanel(this, 'load', { onClose: () => { this.panel = null; }, onLoad: (p) => this.loadPick(p) }); };
    const openSettings = () => { if (this.busy()) return; sfx(this, 'ui_click'); this.panel = new SettingsPanel(this, { onClose: () => { this.panel = null; } }); };
    this.rows = [];
    if (c) {
      const sub = c.kind === 'suspend'
        ? t('ui.save.continueSub', { battle: nameOf(c.save.battleId), where: t('ui.save.whereBattle', { n: c.save.state.turnNumber }) })
        : c.save.where === 'deploy' ? nameOf(c.save.nextBattle) : c.save.lastWon ? `${t('ui.save.whereCamp')} after ${nameOf(c.save.lastWon)}` : t('ui.save.whereCamp');
      const cont = () => { if (this.busy()) return; this.loadPick(c.kind === 'suspend' ? { kind: 'suspend', save: c.save } : { kind: 'campaign', save: c.save }); };
      this.rows.push({ id: 'continue', label: t('ui.save.continue'), sub, run: cont });
      this.input.keyboard?.on('keydown-C', cont);
    }
    this.rows.push(
      { id: 'new', label: t('ui.title.newGame'), run: newGame },
      { id: 'battles', label: t('ui.title.battles'), run: () => { if (!this.busy()) this.openPicker(); } },
      { id: 'load', label: t('ui.title.load'), run: openLoad },
      { id: 'options', label: t('ui.settings.title'), run: openSettings },
      { id: 'credits', label: t('ui.title.credits'), run: () => { if (!this.busy()) this.openCredits(); } },
    );
    this.focus = 0;
    this.drawRows(top + 80);
    if (!c && !sus.ok && sus.reason === 'tooNew') this.add.text(X(40), X(top + 64), `${t('ui.save.suspend')}: ${t('ui.save.tooNew')}`, { fontFamily: FONT, fontSize: '14px', color: INK.muteHex });
    const footY = top + 80 + this.rows.length * 18 + 10;
    this.vol = this.add.text(X(40), X(footY), '', { fontFamily: FONT, fontSize: '14px', color: INK.muteHex });
    this.setVolText();
    // CC BY 3.0: the short credit stays on screen; the full line and link are on Credits (Art, assets/CREDITS.md).
    this.add.text(X(40), X(H - 18), t('ui.title.creditShort'), { fontFamily: FONT, fontSize: '14px', color: INK.muteHex });

    playMusic(this, 'mus_title');
    this.input.keyboard?.on('keydown-SPACE', newGame);
    this.input.keyboard?.on('keydown-L', openLoad);
    this.input.keyboard?.on('keydown-O', openSettings);
    this.input.keyboard?.on('keydown-M', () => { toggleMute(this); this.setVolText(); });
    this.input.keyboard?.on('keydown-B', () => { if (!this.busy()) this.openPicker(); });
    this.input.keyboard?.on('keydown', (e: KeyboardEvent) => { if (this.credits.length) this.creditsKey(e); else if (this.picker.length) this.pickerKey(e); else this.titleKey(e); });
    if (data?.picker) this.openPicker();
  }

  private setVolText(): void { this.vol?.setText(t('ui.title.foot', { volume: volumeLabel() })); }

  private drawRows(y0: number): void {
    for (const o of this.rowObjs) o.destroy();
    this.rowObjs = [];
    const keep = <T extends Phaser.GameObjects.GameObject>(o: T) => { this.rowObjs.push(o); return o; };
    this.rows.forEach((r, i) => {
      const y = y0 + i * 18, on = i === this.focus;
      const bg = keep(this.add.rectangle(X(36), X(y), X(220), X(16), on ? INK.ink3 : INK.ink, on ? 1 : 0).setOrigin(0).setInteractive({ useHandCursor: true }));
      if (on) keep(this.add.rectangle(X(36), X(y), X(2), X(16), INK.bone, 1).setOrigin(0));
      const label = keep(this.add.text(X(44), X(y + 3), r.label, { fontFamily: FONT, fontSize: '14px', color: on ? INK.boneHex : INK.dimHex }));
      if (r.sub) keep(this.add.text(label.x + label.width + X(4), X(y + 3), `· ${r.sub}`, { fontFamily: FONT, fontSize: '14px', color: INK.muteHex }));
      bg.on('pointerover', () => { if (this.focus !== i && !this.busy()) { this.focus = i; sfx(this, 'ui_hover'); this.drawRows(y0); } });
      bg.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); if (!this.busy()) { this.focus = i; r.run(); } });
    });
    this.rowsY = y0;
  }

  private rowsY = 0;

  private titleKey(e: KeyboardEvent): void {
    if (this.panel) return;
    const n = this.rows.length;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      this.focus = (this.focus + (e.key === 'ArrowUp' ? n - 1 : 1)) % n;
      sfx(this, 'ui_hover');
      this.drawRows(this.rowsY);
    } else if (e.key === 'Enter') this.rows[this.focus]?.run();
  }

  /** Credits: every pack in assets/CREDITS.md, with the CC BY licence link (Producer, Act 1 build gate). */
  private openCredits(): void {
    sfx(this, 'ui_click');
    const { w: W, h: H } = screenLp();
    const add = <T extends Phaser.GameObjects.GameObject>(o: T) => { this.credits.push(o); return o; };
    add(this.add.rectangle(0, 0, X(W), X(H), 0x000000, 0.5).setOrigin(0).setDepth(3000).setInteractive()).on('pointerdown', () => this.closeCredits());
    // Two columns, balanced by height, so the list keeps room on a 360-lp-tall screen as credits grow (QA, Dec 5).
    const pw = Math.min(W - 32, 600), px = Math.round(W / 2 - pw / 2), cw = Math.floor((pw - 36) / 2);
    const body: Phaser.GameObjects.Text[] = [];
    const style = (color: string, width: number) => ({ fontFamily: FONT, fontSize: '14px', color, wordWrap: { width: X(width) } });
    const blocks = CREDITS.map((c) => {
      const what = this.add.text(0, 0, c.what, style(INK.boneHex, cw)).setDepth(3002);
      const who = this.add.text(0, 0, `${c.who} · ${c.license}${c.url ? ` · ${c.url}` : ''}`, style(INK.dimHex, cw)).setDepth(3002);
      body.push(what, who);
      const hw = Math.ceil(what.height / LP) + 1;
      return { what, who, hw, h: hw + Math.ceil(who.height / LP) + 6 };
    });
    const total = blocks.reduce((n, k) => n + k.h, 0);
    const top = 36, colY = [top, top];
    let col = 0;
    for (const k of blocks) {
      if (col === 0 && colY[0]! - top + k.h / 2 > total / 2) col = 1;
      const x = px + 12 + col * (cw + 12);
      k.what.setPosition(X(x), X(colY[col]!));
      k.who.setPosition(X(x), X(colY[col]! + k.hw));
      colY[col] = colY[col]! + k.h;
    }
    let y = Math.max(colY[0]!, colY[1]!);
    body.push(this.add.text(X(px + 12), X(y), t('ui.title.creditsOwn'), style(INK.muteHex, pw - 24)).setDepth(3002));
    y += Math.ceil(body[body.length - 1]!.height / LP) + 8;
    const ph = y + 16, py = Math.max(8, Math.round(H / 2 - ph / 2));
    add(this.add.rectangle(X(px), X(py), X(pw), X(ph), INK.ink, 0.98).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(3001).setInteractive());
    add(this.add.text(X(px + 12), X(py + 8), t('ui.title.credits'), { fontFamily: FONT, fontSize: '24px', color: INK.boneHex }).setDepth(3002));
    for (const b of body) add(b.setY(b.y + X(py)));
    add(this.add.text(X(px + 12), X(py + ph - 16), t('ui.title.creditsFoot'), { fontFamily: FONT, fontSize: '14px', color: INK.muteHex }).setDepth(3002));
  }

  private closeCredits(): void { for (const o of this.credits) o.destroy(); this.credits = []; sfx(this, 'ui_back'); }
  private creditsKey(e: KeyboardEvent): void { if (e.key === 'Escape' || e.key === 'Enter' || e.key === 'Backspace') this.closeCredits(); }

  private panel: SlotsPanel | SettingsPanel | null = null;
  private busy(): boolean { return this.picker.length > 0 || !!this.panel || this.credits.length > 0; }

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
