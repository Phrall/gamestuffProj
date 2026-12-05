// Camp hub (UX jobs-camp-save-ui §2 and §4, Design jobs-camp-save-rules B1-B2). Opens after every won battle.
// Menu on the left over Art's night camp; the squad strip at the bottom; To the war table opens the Briefing, then Deploy.
import Phaser from 'phaser';
import { BATTLES, battleSetup } from '../data';
import { battleText, battleUnitName, lookup, t, unitName, vowName } from '../data/strings';
import { fitScene, LP, screenLp } from '../view';
import { CAMP_BACKDROP, PORTRAITS } from '../art';
import { playMusic, sfx } from '../audio';
import { classOf, classRank, jobClassName, loadParty, readyClasses, ROSTER, type Party } from '../party';
import { battleNumber, briefing, lastWon, nextBattle, vowsOnOffer } from '../campaign';
import { drawMinimap, minimapIso, type MinimapDot } from './minimap';
import { objectiveLine } from './battleInfo';
import { sliceRule } from './sliceUi';
import { INK } from './theme';
import { autosaveChip, SlotsPanel } from './slotsPanel';
import { SettingsPanel } from './settingsPanel';
import { ShopPanel, TalkPanel } from './campPanels';
import { shopIsOpen } from '../shop';
import { talkList, talkNew } from '../talk';
import { snapshot, writeAutosave } from '../save';

const X = (v: number) => v * LP;
/** Same as the Party screen: the Writer's class name, else the id spaced out. */
const className = (c: string): string => (lookup(`ui.units.${c}.name`) as string | undefined) ?? c.replace(/([A-Z])/g, ' $1').replace(/^./, (x) => x.toUpperCase());
type Row = { id: string; label: string; tip: string; enabled: boolean; fn: () => void };

export default class CampScene extends Phaser.Scene {
  constructor() { super('Camp'); }

  private party!: Party;
  private focus = 0;
  private rows: Row[] = [];
  private menuObjs: Phaser.GameObjects.GameObject[] = [];
  private brief: Phaser.GameObjects.GameObject[] = [];
  private gone = false;
  private campLine = '';
  private panel: SlotsPanel | SettingsPanel | ShopPanel | TalkPanel | null = null;

  create(): void {
    fitScene(this);
    // Phaser reuses the scene instance: every visit starts fresh.
    this.party = loadParty();
    this.menuObjs = [];
    this.brief = [];
    this.gone = false;
    const lines = [...((lookup('ui.party.flavour.camp') as string[] | undefined) ?? []), ...(this.party.claimed.includes('hollowRoad') ? (lookup('ui.party.flavour.campAfterHollowRoad') as string[] | undefined) ?? [] : [])];
    this.campLine = lines.length ? lines[Math.floor(Math.random() * lines.length)]! : '';
    const next = nextBattle(this.party);
    this.rows = [
      { id: 'squad', label: t('ui.camp.squad'), tip: t('ui.camp.tip.squad'), enabled: true, fn: () => this.go('Party', { from: 'camp', battle: next }) },
      // UX §2: Shop from after battle 3 (hidden before); Talk with a count of new scenes.
      ...(shopIsOpen(this.party) ? [{ id: 'shop', label: t('ui.camp.shop'), tip: t('ui.camp.tip.shop'), enabled: true, fn: () => this.openPanel('shop') }] : []),
      { id: 'talk', label: t('ui.camp.talk'), tip: t('ui.camp.tip.talk'), enabled: talkList(this.party).length > 0, fn: () => this.openPanel('talk') },
      { id: 'save', label: t('ui.camp.save'), tip: t('ui.camp.tip.save'), enabled: true, fn: () => this.openSave() },
      { id: 'settings', label: t('ui.camp.settings'), tip: t('ui.camp.tip.settings'), enabled: true, fn: () => this.openSettings() },
      { id: 'leave', label: `${t('ui.camp.leave')} ▸`, tip: t('ui.camp.tip.nextBattle'), enabled: true, fn: () => this.openBriefing() },
    ];
    this.focus = this.rows.length - 1;
    this.input.keyboard?.on('keydown', (e: KeyboardEvent) => this.key(e));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.input.keyboard?.removeAllListeners());
    playMusic(this, 'mus_camp_loop');
    this.panel = null;
    this.drawStatic();
    this.drawMenu();
    // Design C1: autosave when camp opens.
    const ok = writeAutosave(this.snap());
    autosaveChip(this, ok, () => this.openSave());
  }

  private openPanel(kind: 'shop' | 'talk'): void {
    if (this.panel?.open) return;
    sfx(this, 'ui_click');
    const o = { onClose: () => { this.panel = null; this.drawMenu(); }, onChange: (p: Party) => { this.party = p; } };
    this.panel = kind === 'shop' ? new ShopPanel(this, o) : new TalkPanel(this, o);
  }

  private openSettings(): void {
    if (this.panel?.open) return;
    sfx(this, 'ui_click');
    this.panel = new SettingsPanel(this, { onClose: () => { this.panel = null; } });
  }

  private snap() { return snapshot('camp', nextBattle(this.party), lastWon(this.party)); }

  private openSave(): void {
    if (this.panel?.open) return;
    sfx(this, 'ui_click');
    this.panel = new SlotsPanel(this, 'save', { snapshot: () => this.snap(), onClose: () => { this.panel = null; } });
  }

  private txt(x: number, y: number, s: string, size: number, color: string = INK.boneHex): Phaser.GameObjects.Text {
    return this.add.text(X(x), X(y), s, { fontSize: `${size}px`, color });
  }

  private go(key: string, data?: object): void {
    if (this.gone) return;
    this.gone = true;
    sfx(this, 'ui_click');
    this.scene.start(key, data);
  }

  private drawStatic(): void {
    const { w: W, h: H } = screenLp();
    this.add.rectangle(0, 0, X(W), X(H), 0x0e0c0a, 1).setOrigin(0);
    // The backdrop at 1 art px per lp, right-aligned so the clear left side holds the menu on wide screens too.
    if (this.textures.exists(CAMP_BACKDROP)) this.add.image(X(W - 640), X(Math.round((H - 360) / 2)), CAMP_BACKDROP).setOrigin(0).setScale(LP);
    // Dark ink fade behind the menu.
    const fade = this.add.graphics();
    for (let i = 0; i < 40; i++) fade.fillStyle(INK.ink, 0.7 * (1 - i / 40)).fillRect(X(200 + i * 2), 0, X(2), X(H));
    fade.fillStyle(INK.ink, 0.7).fillRect(0, 0, X(200), X(H));

    const last = lastWon(this.party);
    const lastName = BATTLES.find((b) => b.id === last)?.name;
    const next = nextBattle(this.party);
    this.txt(24, 20, lastName ? `${t('ui.camp.title')} · after ${lastName}` : t('ui.camp.title'), 32);
    this.txt(24, 40, `Act 1 · Battle ${battleNumber(next)} next`, 14, INK.dimHex);

    // Squad strip (UX §2): everyone is healed and present at camp (B2).
    ROSTER.forEach((r, i) => {
      const x = 24 + i * 124, y = H - 76;
      this.add.rectangle(X(x), X(y), X(120), X(56), INK.ink, 0.92).setOrigin(0).setStrokeStyle(X(1), INK.line);
      this.add.rectangle(X(x + 4), X(y + 4), X(28), X(28), INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), INK.line);
      if (this.textures.exists(PORTRAITS) && this.textures.get(PORTRAITS).has(`por26_${r.id}`)) this.add.image(X(x + 5), X(y + 5), PORTRAITS, `por26_${r.id}`).setOrigin(0).setScale(LP);
      this.txt(x + 36, y + 4, unitName(r.id, r.name), 14);
      // Step 4: class and rank, and a Ready chip when a class can be taken up (Classes tab).
      const job = this.party.jobs[r.id];
      const cls = classOf(this.party, r.id);
      this.txt(x + 36, y + 14, job ? `${jobClassName(cls)} R${classRank(job, cls)}` : className(r.statClass), 14, INK.dimHex);
      if (readyClasses(this.party, r.id).length) {
        this.add.rectangle(X(x + 84), X(y + 3), X(32), X(10), 0x3b2f12, 1).setOrigin(0).setStrokeStyle(X(1), 0xf5c451);
        this.txt(x + 100, y + 4, t('ui.jobs.screen.chipReady'), 14, '#f5c451').setOrigin(0.5, 0);
      }
      this.add.rectangle(X(x + 36), X(y + 27), X(78), X(3), 0x3b82c4, 1).setOrigin(0);
      this.txt(x + 36, y + 34, 'HP full · rested', 14, INK.muteHex);
    });
    this.txt(24, H - 14, this.campLine, 14, INK.dimHex);
    this.txt(W - 16, H - 14, 'Up/Down choose · Enter open · Esc title', 14, INK.muteHex).setOrigin(1, 0);
  }

  private drawMenu(): void {
    for (const o of this.menuObjs) o.destroy();
    this.menuObjs = [];
    const keep = <T extends Phaser.GameObjects.GameObject>(o: T) => { this.menuObjs.push(o); return o; };
    let y = 70;
    this.rows.forEach((r, i) => {
      if (r.id === 'leave') y += 10; // the gap before To the war table
      const focus = i === this.focus;
      const ry = y;
      const bg = keep(this.add.rectangle(X(24), X(ry), X(180), X(16), focus ? INK.ink3 : INK.ink, focus ? 1 : 0.6).setOrigin(0).setInteractive({ useHandCursor: r.enabled }));
      if (focus) keep(this.add.rectangle(X(24), X(ry), X(180), X(16)).setOrigin(0).setStrokeStyle(X(1), INK.bone));
      if (r.id === 'leave') keep(this.add.rectangle(X(24), X(ry), X(2), X(16), INK.bone, 1).setOrigin(0));
      keep(this.txt(32, ry + 4, r.label, 14, r.enabled ? INK.boneHex : INK.muteHex));
      if (!r.enabled) keep(this.txt(198, ry + 4, r.id === 'talk' ? '—' : 'soon', 14, INK.muteHex).setOrigin(1, 0));
      const fresh = r.id === 'talk' ? talkNew(this.party) : 0;
      if (fresh) keep(this.txt(198, ry + 4, t('ui.camp.talkBadge', { n: fresh }), 14, '#f5c451').setOrigin(1, 0));
      bg.on('pointerover', () => { if (this.focus !== i && !this.brief.length) { this.focus = i; sfx(this, 'ui_hover'); this.drawMenu(); } });
      bg.on('pointerdown', () => { if (!this.brief.length && !this.panel) this.press(i); });
      y += 18;
    });
    const r = this.rows[this.focus]!;
    keep(this.txt(24, y + 6, r.tip, 14, INK.dimHex).setWordWrapWidth(X(180)));
  }

  private press(i: number): void {
    this.focus = i;
    const r = this.rows[i]!;
    if (!r.enabled) { sfx(this, 'ui_back'); this.drawMenu(); return; }
    r.fn();
  }

  private key(e: KeyboardEvent): void {
    if (this.gone || this.panel) return;
    if (this.brief.length) {
      if (e.key === 'Enter') this.go('Battle', { battle: nextBattle(this.party) });
      else if (e.key === 'Escape') { sfx(this, 'ui_back'); this.closeBriefing(); }
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const n = this.rows.length;
      this.focus = (this.focus + (e.key === 'ArrowUp' ? n - 1 : 1)) % n;
      sfx(this, 'ui_hover');
      this.drawMenu();
    } else if (e.key === 'Enter' || e.key === ' ') this.press(this.focus);
    else if (e.key === 'Escape') this.go('Menu');
  }

  // ---------- Briefing (UX §4) ----------

  private closeBriefing(): void {
    for (const o of this.brief) o.destroy();
    this.brief = [];
  }

  private openBriefing(): void {
    sfx(this, 'ui_click');
    this.closeBriefing();
    const { w: W, h: H } = screenLp();
    const id = nextBattle(this.party);
    const b = briefing(id);
    const setup = battleSetup(id);
    const before = new Set(this.children.list);
    const px = Math.round((W - 440) / 2), py = Math.round((H - 260) / 2);
    this.add.rectangle(0, 0, X(W), X(H), 0x000000, 0.6).setOrigin(0).setInteractive().on('pointerdown', () => { sfx(this, 'ui_back'); this.closeBriefing(); });
    this.add.rectangle(X(px), X(py), X(440), X(260), INK.ink, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setInteractive();
    this.txt(px + 12, py + 10, b.name, 32);
    this.txt(px + 12, py + 30, `Battle ${b.number} · ${b.tier}`, 14, INK.dimHex);
    const nameOf = (uid: string) => battleUnitName(id, setup.units.find((u) => u.id === uid) ?? { id: uid, classId: null, name: uid });
    const objective = sliceRule(id) ?? battleText(id, 'objective.picker') ?? objectiveLine(setup, nameOf);
    const vows = vowsOnOffer(id);
    const left = [
      t('ui.briefing.objective'), objective, '',
      t('ui.briefing.squadLevel', { n: b.squadLevel }), '',
      t('ui.briefing.vows'),
      ...(vows.length ? vows.map((v) => t('ui.briefing.vowRow', { unit: unitName(v.unit, v.unit), vow: vowName(v.vow) })) : [t('ui.briefing.noVows')]),
      ...(b.guests.length ? ['', t('ui.briefing.guests'), ...b.guests.map((g) => t('ui.briefing.guestRow', { guest: nameOf(g) }))] : []),
    ];
    this.txt(px + 12, py + 46, left.join('\n'), 14, INK.boneHex).setWordWrapWidth(X(300)).setLineSpacing(X(2));
    // Right column: the map with deploy zones and known enemy groups.
    const box = { x: px + 324, y: py + 46, w: 104, h: 104 };
    this.add.rectangle(X(box.x), X(box.y), X(box.w), X(box.h), INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), INK.line);
    const g = this.add.graphics();
    // QA on #78: zoomed to fit the box.
    const iso = minimapIso(setup.map, 0, { x: X(box.x + 4), y: X(box.y + 4), w: X(box.w - 8), h: X(box.h - 8) }, LP, 32);
    const dots: MinimapDot[] = setup.units.filter((u) => !u.civilian).map((u) => ({ pos: u.pos, kind: u.team === 'player' ? 'squad' : u.group && !setup.groups?.find((x) => x.id === u.group)?.awake ? 'sleeping' : 'foe' }));
    drawMinimap(g, setup.map, iso, { dots, scale: LP, objective: setup.objectives?.flatMap((o) => o.tiles) });
    this.txt(box.x, box.y + box.h + 4, t('ui.briefing.map'), 14, INK.muteHex);
    // Buttons: [Enter] To deploy (default), [Esc] Back to camp.
    const by = py + 260 - 26;
    const deploy = this.add.rectangle(X(px + 440 - 12 - 120), X(by), X(120), X(16), INK.ink3, 1).setOrigin(0).setStrokeStyle(X(1), INK.bone).setInteractive({ useHandCursor: true });
    deploy.on('pointerdown', () => this.go('Battle', { battle: id }));
    this.txt(px + 440 - 12 - 60, by + 4, `[Enter] ${t('ui.briefing.deploy')}`, 14).setOrigin(0.5, 0);
    const back = this.add.rectangle(X(px + 440 - 12 - 250), X(by), X(124), X(16), INK.ink, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setInteractive({ useHandCursor: true });
    back.on('pointerdown', () => { sfx(this, 'ui_back'); this.closeBriefing(); });
    this.txt(px + 440 - 12 - 188, by + 4, `[Esc] ${t('ui.briefing.back')}`, 14, INK.dimHex).setOrigin(0.5, 0);
    this.brief = this.children.list.filter((o) => !before.has(o));
  }
}
