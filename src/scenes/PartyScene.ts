// Party screen (UX ui-revamp §5 and §10, mockups 03 and 04): roster, Units, Equipment and Items tabs.
// Opens from the battle picker, from deploy (as an overlay over the paused battle) and from Results.
import Phaser from 'phaser';
import { ABILITIES, BATTLES, battleSetup, CLASS_GEAR, deriveStats, ITEMS, type BattleId } from '../data';
import { abilityName, abilityParams, lookup, t } from '../data/strings';
import { fitScene, LP, screenLp } from '../view';
import { FACTION, FONT, INK } from './theme';
import { UI16, UNITS48 } from '../art';
import { sfx } from '../audio';
import {
  addToPouch, bestFor, CRACKED, equip, equipRows, fillPouches, GEAR_SLOTS, inPouches, itemEffect, itemName, itemTooltip,
  loadParty, previewStats, previewWhy, removeFromPouch, ROSTER, saveParty, takesFrom, type GearSlot, type Party, type Worn,
  battleAbilities, canBePrimary, classActives, classOf, classRank, classState, CLASS_SECTIONS, hasKit, jobClassName, markSeen,
  requirements, setPrimary, setSecondary, setTrait, traitOptions, uncappedRank,
} from '../party';
import { JOB_DATA } from '../core/jobs';
import { weaponOk } from '../core/combat';
import { ITEM_ICON } from './sheetModel';

const X = (v: number) => v * LP;
type Tab = 'units' | 'equipment' | 'classes' | 'items';
/** UX jobs-camp-save §3: Units · Gear · Classes · Items. */
const TABS: Tab[] = ['units', 'equipment', 'classes', 'items'];
export interface PartyData {
  /** Where Esc goes back to. */
  from: 'menu' | 'deploy' | 'results' | 'camp';
  /** The battle about to be fought (picker, deploy) or just won (results). */
  battle?: BattleId;
  tab?: Tab;
  /** Roster id to open on (deploy's Change class). */
  unit?: string;
}

const s = (path: string, fallback: string, params?: Record<string, string | number>) => { const v = t(path, params); return v === path ? fallback : v; };
const className = (statClass: string) => s(`ui.units.${statClass}.name`, jobClassName(statClass));
/** A trait or ability name: Writing's ui.traits first (hardToKill, hedgeLore…), then the ability strings. */
const traitName = (id: string): string => s(`ui.traits.${id}.name`, abilityName(id));
/** Writing's trait tooltip with its numbers (QA on #83: not job-system.json's raw effect text). */
const TRAIT_PARAMS: Record<string, Record<string, number>> = { hedgeLore: { heal: 2 }, sureFooting: { jump: 1 }, steadfast: { def: 2 }, riposte: { power: 3 }, vigil: { radius: 3 } };
const traitTip = (id: string): string => {
  const d = (JOB_DATA.traits as Record<string, { effect: string; minPct?: number }>)[id];
  return s(`ui.traits.${id}.tooltip`, d?.effect ?? '', { minPct: d?.minPct ?? 20, ...TRAIT_PARAMS[id] });
};
const slotName = (slot: string) => s(`ui.party.slots.${slot}`, slot);
const itemIcon = (id: string): string => {
  const it = ITEMS[id];
  if (!it) return id === CRACKED ? 'oathstone' : 'item';
  if (it.slot === 'consumable') return ITEM_ICON[id] ?? 'item';
  if (it.slot === 'accessory') return it.perk?.oathstone ? 'oathstone' : 'accessory';
  return it.type ?? it.slot;
};

const TUTORIAL_KEY = 'oathbound.tutorial.classes';

export default class PartyScene extends Phaser.Scene {
  constructor() { super('Party'); }

  private data0!: PartyData;
  private party!: Party;
  private tab: Tab = 'equipment';
  private unit = 0;
  /** Equipment: 0 roster, 1 slots, 2 list. */
  private col = 1;
  private slot = 0;
  private row = 0;
  /** Items: stock or pouches. */
  private side: 'stock' | 'pouches' = 'stock';
  private stockIdx = 0;
  private pouchUnit = 0;
  private pouchSlot = 0;
  private confirm: { id: string; from: string } | null = null;
  /** Classes tab (UX jobs-camp-save §3): the focused slot (Primary, Secondary, Trait), the list row, and a toast. */
  private clsSlot = 0;
  private clsRow = 0;
  private toast = '';
  private toastTimer?: Phaser.Time.TimerEvent;
  private objs: Phaser.GameObjects.GameObject[] = [];
  private level = 1;

  create(data: PartyData): void {
    this.data0 = { from: data?.from ?? 'menu', battle: data?.battle, tab: data?.tab, unit: data?.unit };
    fitScene(this);
    this.party = loadParty();
    this.tab = data?.tab ?? 'equipment';
    // QA on #74: every open starts fresh (Phaser reuses the scene instance).
    this.unit = 0; this.col = 1; this.slot = 0; this.row = 0; this.confirm = null; this.side = 'stock'; this.stockIdx = 0; this.pouchUnit = 0; this.pouchSlot = 0;
    this.clsSlot = 0; this.clsRow = 0; this.toast = ''; this.tutorial = false;
    if (data?.unit) this.unit = Math.max(0, ROSTER.findIndex((r) => r.id === data.unit));
    if (this.tab === 'classes') this.col = 1;
    const setup = battleSetup(this.data0.battle ?? 'millFord');
    this.level = setup.units.find((u) => u.team === 'player' && u.level !== undefined)?.level ?? 1;
    this.input.keyboard?.on('keydown', (e: KeyboardEvent) => this.key(e));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => { this.input.keyboard?.removeAllListeners(); this.objs = []; });
    this.draw();
  }

  // ---------- state changes ----------

  private commit(p: Party): void {
    this.party = p;
    saveParty(p);
    this.draw();
  }

  private get unitId(): string { return ROSTER[this.unit]!.id; }
  private get gearSlot(): GearSlot { return GEAR_SLOTS[this.slot]!; }

  private listRows() {
    const rows = equipRows(this.party, this.unitId, this.gearSlot).map((r) => ({ id: r.id as string | null, r }));
    if (this.gearSlot === 'accessory' && this.party.worn[this.unitId]!.accessory) rows.push({ id: null, r: null as never });
    return rows;
  }

  private stockRows(): string[] {
    const ids = Object.values(ITEMS).filter((i) => i.slot === 'consumable' && ((this.party.stock[i.id] ?? 0) > 0 || inPouches(this.party, i.id) > 0)).map((i) => i.id);
    return ids;
  }

  private equipFocused(): void {
    const pick = this.listRows()[this.row];
    if (!pick) return;
    const from = takesFrom(this.party, this.unitId, this.gearSlot, pick.id);
    if (from && !this.confirm) { this.confirm = { id: pick.id!, from }; sfx(this, 'ui_click'); this.draw(); return; }
    this.confirm = null;
    sfx(this, 'ui_click');
    this.commit(equip(this.party, this.unitId, this.gearSlot, pick.id));
    this.row = 0;
    this.draw();
  }

  private best(): void {
    const id = bestFor(this.party, this.unitId, this.gearSlot);
    if (id === this.party.worn[this.unitId]![this.gearSlot]) { sfx(this, 'ui_back'); return; }
    const from = takesFrom(this.party, this.unitId, this.gearSlot, id);
    this.row = Math.max(0, this.listRows().findIndex((r) => r.id === id));
    this.col = 2;
    if (from) { this.confirm = { id: id!, from }; this.draw(); return; }
    this.equipFocused();
  }

  private back(): void {
    if (this.confirm) { this.confirm = null; sfx(this, 'ui_back'); this.draw(); return; }
    sfx(this, 'ui_back');
    if (this.data0.from === 'deploy') {
      this.scene.stop();
      this.scene.resume('Battle', { partyClosed: true });
    } else if (this.data0.from === 'camp') this.scene.start('Camp');
    else this.scene.start('Menu', { picker: true });
  }

  private nextBattle(): void {
    const i = BATTLES.findIndex((b) => b.id === this.data0.battle);
    const next = BATTLES.slice(i + 1).find((b) => b.playable) ?? BATTLES.find((b) => b.playable)!;
    sfx(this, 'ui_click');
    this.scene.start('Battle', { battle: next.id });
  }

  private setTab(tb: Tab): void {
    if (tb === this.tab) return;
    this.tab = tb;
    this.confirm = null;
    sfx(this, 'ui_hover');
    this.draw();
  }

  private key(e: KeyboardEvent): void {
    const k = e.key;
    if (this.tutorial) { if (k === 'Enter' || k === ' ' || k === 'Escape') this.closeTutorial(); return; }
    if ((k === 'h' || k === 'H' || k === '?') && this.tab === 'classes') { this.tutorial = true; this.draw(); return; }
    if (k === 'q' || k === 'Q' || k === 'PageUp') { this.setTab(TABS[(TABS.indexOf(this.tab) + TABS.length - 1) % TABS.length]!); return; }
    if (k === 'e' || k === 'E' || k === 'PageDown') { this.setTab(TABS[(TABS.indexOf(this.tab) + 1) % TABS.length]!); return; }
    if (k === 'Escape') { this.back(); return; }
    if ((k === 'n' || k === 'N') && this.data0.from === 'results') { this.nextBattle(); return; }
    const move = (d: number, n: number, v: number) => (v + d + n) % n;
    if (this.tab === 'units') {
      if (k === 'ArrowLeft' || k === 'ArrowUp') this.unit = move(-1, ROSTER.length, this.unit);
      else if (k === 'ArrowRight' || k === 'ArrowDown') this.unit = move(1, ROSTER.length, this.unit);
      else if (k === 'g' || k === 'G') { this.setTab('equipment'); return; }
      else return;
      sfx(this, 'ui_hover');
    } else if (this.tab === 'equipment') {
      if (this.confirm) { if (k === 'Enter') this.equipFocused(); return; }
      if (k === 'ArrowLeft') this.col = Math.max(0, this.col - 1);
      else if (k === 'ArrowRight') this.col = Math.min(2, this.col + 1);
      else if (k === 'ArrowUp' || k === 'ArrowDown') {
        const d = k === 'ArrowUp' ? -1 : 1;
        if (this.col === 0) { this.unit = move(d, ROSTER.length, this.unit); this.row = 0; }
        else if (this.col === 1) { this.slot = move(d, 3, this.slot); this.row = 0; }
        else this.row = move(d, Math.max(1, this.listRows().length), this.row);
      } else if (k === 'Enter') { if (this.col === 1) this.col = 2; else if (this.col === 2) { this.equipFocused(); return; } }
      else if (k === 'b' || k === 'B') { this.best(); return; }
      else return;
      sfx(this, 'ui_hover');
    } else if (this.tab === 'classes') {
      const rows = this.classRows();
      if (k === 'ArrowLeft') { this.col = Math.max(0, this.col - 1); }
      else if (k === 'ArrowRight') { this.col = Math.min(2, this.col + 1); }
      else if (k === 'ArrowUp' || k === 'ArrowDown') {
        const d = k === 'ArrowUp' ? -1 : 1;
        if (this.col === 0) { this.unit = move(d, ROSTER.length, this.unit); this.clsRow = 0; }
        else if (this.col === 1) { this.clsSlot = move(d, 3, this.clsSlot); this.clsRow = 0; }
        else this.clsRow = move(d, Math.max(1, rows.length), this.clsRow);
      } else if (k === 'Enter') { if (this.col < 2) this.col = 2; else { this.applyClassRow(); return; } }
      else return;
      sfx(this, 'ui_hover');
      this.seeFocused();
    } else {
      const stock = this.stockRows();
      if (k === 'Tab') { e.preventDefault(); this.side = this.side === 'stock' ? 'pouches' : 'stock'; }
      else if (k === 'f' || k === 'F') { sfx(this, 'ui_click'); this.commit(fillPouches(this.party)); return; }
      else if (this.side === 'stock') {
        if (k === 'ArrowUp' || k === 'ArrowDown') this.stockIdx = move(k === 'ArrowUp' ? -1 : 1, Math.max(1, stock.length), this.stockIdx);
        else if (k === 'ArrowRight') this.side = 'pouches';
        else if (k === 'Enter') { const id = stock[this.stockIdx]; if (id) { sfx(this, 'ui_click'); this.commit(addToPouch(this.party, ROSTER[this.pouchUnit]!.id, id)); } return; }
        else return;
      } else {
        if (k === 'ArrowUp' || k === 'ArrowDown') this.pouchUnit = move(k === 'ArrowUp' ? -1 : 1, ROSTER.length, this.pouchUnit);
        else if (k === 'ArrowLeft') { if (this.pouchSlot === 0) this.side = 'stock'; else this.pouchSlot--; }
        else if (k === 'ArrowRight') this.pouchSlot = Math.min(2, this.pouchSlot + 1);
        else if (k === 'Enter') { this.pouchEnter(this.pouchUnit, this.pouchSlot); return; }
        else return;
      }
      sfx(this, 'ui_hover');
    }
    this.draw();
  }

  private pouchEnter(ui: number, si: number): void {
    const id = ROSTER[ui]!.id;
    const pouch = this.party.pouches[id] ?? [];
    sfx(this, 'ui_click');
    if (pouch[si]) this.commit(removeFromPouch(this.party, id, si));
    else { const pick = this.stockRows()[this.stockIdx]; if (pick) this.commit(addToPouch(this.party, id, pick)); }
  }

  // ---------- drawing ----------

  private txt(x: number, y: number, str: string, size = 14, color: string = INK.boneHex): Phaser.GameObjects.Text {
    return this.keep(this.add.text(X(x), X(y), str, { fontFamily: FONT, fontSize: `${size}px`, color }));
  }
  private keep<T extends Phaser.GameObjects.GameObject>(o: T): T { this.objs.push(o); return o; }
  private box(x: number, y: number, w: number, h: number, fill: number = INK.ink, stroke: number = INK.line, alpha = 1): Phaser.GameObjects.Rectangle {
    return this.keep(this.add.rectangle(X(x), X(y), X(w), X(h), fill, alpha).setOrigin(0).setStrokeStyle(X(1), stroke));
  }
  private icon(x: number, y: number, frame: string, alpha = 1): void {
    if (this.textures.exists(UI16) && this.textures.get(UI16).has(frame)) this.keep(this.add.image(X(x), X(y), UI16, frame).setOrigin(0).setScale(LP).setAlpha(alpha));
  }
  private click(o: Phaser.GameObjects.GameObject & { setInteractive: (c?: object) => unknown }, fn: (p: Phaser.Input.Pointer) => void, over?: () => void): void {
    o.setInteractive({ useHandCursor: true });
    o.on('pointerdown', (p: Phaser.Input.Pointer) => fn(p));
    if (over) o.on('pointerover', over);
  }
  private portrait(x: number, y: number, size: number, id: string): void {
    this.box(x, y, size, size, 0x28456a, FACTION.squad);
    if (!this.textures.exists(UNITS48)) return;
    const crop = size - 2, ox = Math.round((48 - crop) / 2), oy = 4;
    this.keep(this.add.image(X(x + 1 - ox), X(y + 1 - oy), UNITS48, `${id}_se_idle0`).setOrigin(0).setScale(LP).setCrop(ox, oy, crop, Math.min(crop, 60)));
  }
  private keycap(x: number, y: number, k: string): number {
    const w = 4 + k.length * 5;
    this.box(x, y, w, 9, INK.ink2, INK.hi);
    this.txt(x + w / 2, y + 4.5, k, 14, INK.dimHex).setOrigin(0.5);
    return w;
  }
  private button(x: number, y: number, w: number, k: string, label: string, fn: () => void, on = true): void {
    const b = this.box(x, y, w, 16, INK.ink2, on ? INK.line : INK.ink3);
    const kw = this.keycap(x + 6, y + 3.5, k);
    this.txt(x + 10 + kw, y + 4, label, 14, on ? INK.boneHex : INK.muteHex);
    if (on) this.click(b, () => fn());
  }

  private draw(): void {
    for (const o of this.objs) o.destroy();
    this.objs = [];
    const { w: W, h: H } = screenLp();
    // Warm backdrop (§5): #2B241C at the centre to #0F0C09 at the edges, as stepped rings.
    const bg = this.keep(this.add.graphics());
    bg.fillStyle(0x0f0c09, 1).fillRect(0, 0, X(W), X(H));
    for (let i = 0; i < 8; i++) {
      const k = 1 - i / 8;
      const c = Phaser.Display.Color.Interpolate.ColorWithColor(Phaser.Display.Color.ValueToColor(0x0f0c09), Phaser.Display.Color.ValueToColor(0x2b241c), 8, i + 1);
      bg.fillStyle(Phaser.Display.Color.GetColor(c.r, c.g, c.b), 1).fillEllipse(X(W / 2), X(H / 2), X(W * 1.3 * k), X(H * 1.3 * k));
    }
    this.keep(this.add.rectangle(0, 0, X(W), X(H), 0, 0).setOrigin(0).setInteractive()); // swallow clicks to the battle below
    this.txt(8, 5, t('ui.party.title'), 32);
    // Tabs.
    let tx = 150;
    tx += this.keycap(tx, 11, 'Q') + 2;
    for (const tb of TABS) {
      const label = tb === 'classes' ? t('ui.jobs.screen.viewClasses') : t(`ui.party.tabs.${tb}`);
      const w = 16 + label.length * 5;
      const on = tb === this.tab;
      const r = this.box(tx, on ? 7 : 9, w, on ? 21 : 18, on ? INK.ink3 : INK.ink2, on ? INK.hi : INK.line);
      this.click(r, () => this.setTab(tb));
      this.txt(tx + w / 2, 18, label, 14, on ? INK.boneHex : INK.dimHex).setOrigin(0.5);
      tx += w + 2;
    }
    this.keycap(tx, 11, 'E');
    const crowns = this.txt(W - 8, 12, t('ui.party.crowns', { n: this.party.crowns }), 14, INK.dimHex).setOrigin(1, 0);
    if (this.data0.from === 'results') {
      const nb = this.txt(W - 16 - crowns.width / X(1), 12, t('ui.party.nextBattle'), 14, INK.boneHex).setOrigin(1, 0);
      this.click(nb, () => this.nextBattle());
    }
    this.keep(this.add.rectangle(X(8), X(30), X(W - 16), X(1), INK.hi, INK.hiAlpha).setOrigin(0));
    if (this.tab === 'items') this.drawItems(W, H);
    else {
      this.drawRoster();
      if (this.tab === 'units') this.drawUnits(W, H); else if (this.tab === 'classes') this.drawClasses(W, H); else this.drawEquipment(W, H);
    }
    const foot = this.tab === 'items'
      ? 'Arrows move · Enter add / remove · Tab stock ⇄ pouches · F fill · Esc back'
      : this.tab === 'equipment' ? `Arrows move · Enter equip · B best · Esc back · ${t('ui.party.lockedInBattle')}`
      : this.tab === 'classes' ? 'Arrows move · Enter choose · Q/E tabs · H help · Esc back' : 'Arrows switch unit · G gear · Q/E tabs · Esc back';
    this.txt(8, H - 12, foot + (this.data0.from === 'results' ? ' · N next battle' : ''), 14, INK.muteHex);
    if (this.tab === 'classes' && !this.tutorialSeen()) this.tutorial = true;
    if (this.tutorial) this.drawTutorial(W, H);
  }

  // ---------- first-visit tutorial card (UX jobs-camp-save §3.5) ----------
  private tutorial = false;
  private tutorialSeen(): boolean { try { return localStorage.getItem(TUTORIAL_KEY) === '1'; } catch { return true; } }
  private closeTutorial(): void {
    this.tutorial = false;
    try { localStorage.setItem(TUTORIAL_KEY, '1'); } catch { /* private mode: shows again next time */ }
    sfx(this, 'ui_click');
    this.draw();
  }
  /** 300×120, centred, over a 40% dim. H on the Classes tab shows it again. */
  private drawTutorial(W: number, H: number): void {
    this.keep(this.add.rectangle(0, 0, X(W), X(H), 0x000000, 0.4).setOrigin(0).setInteractive()).on('pointerdown', () => this.closeTutorial());
    const x = Math.round(W / 2 - 150), y = Math.round(H / 2 - 60);
    this.box(x, y, 300, 120, INK.ink, INK.bone).setInteractive();
    this.txt(x + 12, y + 8, t('ui.jobs.tutorial.title'), 24);
    const lines = (lookup('ui.jobs.tutorial.lines') as string[] | undefined) ?? [];
    let ly = y + 32;
    for (const l of lines) { const tx = this.txt(x + 12, ly, `· ${l}`, 14, INK.dimHex).setWordWrapWidth(X(276)); ly += Math.ceil(tx.height / LP) + 3; }
    const ok = this.box(x + 300 - 92, y + 120 - 22, 84, 16, INK.ink3, INK.bone);
    this.click(ok, () => this.closeTutorial());
    this.txt(x + 300 - 50, y + 120 - 14, `[Enter] ${t('ui.jobs.tutorial.ok')}`, 14).setOrigin(0.5);
  }

  private drawRoster(): void {
    ROSTER.forEach((r, i) => {
      const y = 38 + i * 42;
      const sel = i === this.unit;
      const card = this.box(8, y, 128, 38, sel ? INK.ink3 : INK.ink, sel ? INK.bone : (this.col === 0 && this.tab === 'equipment' ? INK.hi : INK.line));
      this.click(card, () => { this.unit = i; this.row = 0; this.confirm = null; sfx(this, 'ui_hover'); this.draw(); });
      this.portrait(14, y + 6, 26, r.id);
      this.txt(46, y + 6, r.name, 14);
      this.txt(46, y + 16, `${className(classOf(this.party, r.id))} · Lv ${this.level}`, 14, INK.dimHex);
      this.keep(this.add.rectangle(X(46), X(y + 29), X(82), X(2), FACTION.squadHp).setOrigin(0));
    });
    this.txt(8, 38 + ROSTER.length * 42 + 2, '◀ ▶ or click to switch', 14, INK.muteHex);
  }

  private worn(): Worn { return this.party.worn[this.unitId]!; }

  private drawUnits(W: number, H: number): void {
    const r = ROSTER[this.unit]!;
    const x = 144, w = W - 152;
    this.box(x, 38, w, H - 58);
    this.txt(x + 10, 44, r.name, 32);
    this.txt(x + 10, 64, `${className(classOf(this.party, r.id))} · Lv ${this.level}`, 14, INK.dimHex);
    const wn = this.worn();
    const st = deriveStats(classOf(this.party, r.id), this.level, { weapon: wn.weapon, armor: wn.armor, accessory: wn.accessory });
    const rows: [string, string][] = [['HP', String(st.hp)], ['Atk', String(st.atk)], ['Mag', String(st.mag)], ['Def', String(st.def)], ['Res', String(st.res)], ['Spd', String(st.spd)], ['Eva', String(st.eva)], ['Hit', `+${st.hitBonus ?? 0}`], ['Move', String(st.move)], ['Jump', String(st.jump)]];
    this.txt(x + 10, 80, 'STATS', 14, INK.muteHex);
    rows.forEach(([k, v], i) => { this.txt(x + 10, 92 + i * 11, k, 14, INK.dimHex); this.txt(x + 60, 92 + i * 11, v, 14).setOrigin(1, 0); });
    const gx = x + 90;
    this.txt(gx, 80, 'GEAR', 14, INK.muteHex);
    GEAR_SLOTS.forEach((sl, i) => {
      const id = this.worn()[sl];
      this.icon(gx, 92 + i * 22, id ? itemIcon(id) : 'accessory', id ? 1 : 0.35);
      this.txt(gx + 20, 92 + i * 22, id ? itemName(id) : t('ui.party.noAccessory'), 14, id ? INK.boneHex : INK.muteHex);
      if (id) this.txt(gx + 20, 101 + i * 22, itemEffect(id), 14, INK.dimHex);
    });
    this.button(gx, 164, 60, 'G', t('ui.party.gearButton'), () => this.setTab('equipment'));
    const ax = gx + 170;
    this.txt(ax, 80, 'ABILITIES', 14, INK.muteHex);
    const kit = battleSetup('millFord').units.find((u) => u.id === r.id)?.abilities ?? [];
    const abil = battleAbilities(this.party.jobs[r.id]!, r.statClass, kit).abilities.filter((a) => !a.startsWith('item:'));
    // UX on #74: each ability with the first sentence of its battle tooltip.
    let ay = 92;
    for (const a of abil) {
      this.txt(ax, ay, abilityName(a), 14);
      ay += 9;
      const tip = t(`ui.abilities.${a}.tooltip`, abilityParams(a, st.mag));
      if (!tip.startsWith('ui.')) ay += this.txt(ax, ay, tip.split(/(?<=\.)\s/)[0]!, 14, INK.dimHex).setWordWrapWidth(X(W - ax - 20)).height / LP;
      ay += 4;
    }
  }

  // ---------- Classes tab (UX jobs-camp-save §3, Design A2-A4) ----------

  private say(msg: string): void {
    this.toast = msg;
    this.toastTimer?.remove();
    this.toastTimer = this.time.delayedCall(2600, () => { this.toast = ''; if (this.scene.isActive()) this.draw(); });
  }

  private classRows(): { id: string | null; cls?: string; label: string; sub: string; on: boolean; head?: string }[] {
    const r = ROSTER[this.unit]!;
    const job = this.party.jobs[r.id]!;
    const rankLine = (c: string) => `${jobClassName(c)} R${classRank(job, c)}`;
    if (this.clsSlot === 0) {
      return CLASS_SECTIONS.flatMap((sec) => sec.classes.map((c, i) => {
        const st = classState(job, c, r.statClass);
        const head = i === 0 ? t(sec.id === 'base' ? 'ui.jobs.screen.sectionBase' : sec.id === 'oath' ? 'ui.jobs.screen.sectionOath' : 'ui.jobs.screen.sectionShadow') : undefined;
        const sub = st === 'locked' ? t('ui.jobs.screen.chipLocked') : !hasKit(c) ? t('ui.jobs.screen.shadowKitPending') : st === 'ready' ? t('ui.jobs.screen.chipReady') : c === job.primary ? 'Primary' : c === job.secondary ? 'Secondary' : '';
        return { id: c, cls: c, label: st === 'locked' ? jobClassName(c) : rankLine(c), sub, on: canBePrimary(job, c, r.statClass) && c !== job.primary, ...(head ? { head } : {}) };
      }));
    }
    if (this.clsSlot === 1) {
      const opts = CLASS_SECTIONS.flatMap((sec) => sec.classes).filter((c) => c !== job.primary && classState(job, c, r.statClass) !== 'locked' && hasKit(c));
      return [{ id: null, label: t('ui.jobs.screen.traitEmpty'), sub: '', on: !!job.secondary },
        ...opts.map((c) => ({ id: c, cls: c, label: rankLine(c), sub: t('ui.jobs.screen.secondaryScope', { className: jobClassName(c), rank: classRank(job, c) }), on: c !== job.secondary }))];
    }
    const traits = traitOptions(job);
    const primaryPassive = (JOB_DATA.classes as Record<string, { passive: string }>)[job.primary]?.passive;
    return [{ id: null, label: traits.length ? t('ui.jobs.screen.traitEmpty') : t('ui.jobs.screen.traitNone'), sub: '', on: !!job.trait },
      ...traits.map((id) => ({ id, label: traitName(id), sub: '', on: id !== job.trait })),
      ...(primaryPassive && classRank(job, job.primary) >= 3 ? [{ id: `primary:${primaryPassive}`, label: traitName(primaryPassive), sub: t('ui.jobs.screen.traitIsPrimary'), on: false }] : [])];
  }

  /** A3: a Ready class flips to Unlocked the first time it's viewed. */
  private seeFocused(): void {
    if (this.tab !== 'classes' || this.clsSlot !== 0 || this.col !== 2) return;
    const row = this.classRows()[this.clsRow];
    if (row?.cls) { const q = markSeen(this.party, this.unitId, row.cls); if (q !== this.party) { this.party = q; saveParty(q); } }
  }

  private applyClassRow(): void {
    const row = this.classRows()[this.clsRow];
    if (!row || !row.on) { sfx(this, 'ui_back'); this.draw(); return; }
    sfx(this, 'ui_click');
    if (this.clsSlot === 0 && row.cls) {
      const { party, notes } = setPrimary(this.party, this.unitId, row.cls);
      if (notes.length) this.say(notes.join(' · '));
      this.commit(party);
    } else if (this.clsSlot === 1) this.commit(setSecondary(this.party, this.unitId, row.cls ?? null));
    else this.commit(setTrait(this.party, this.unitId, row.id));
  }

  private drawClasses(W: number, H: number): void {
    const r = ROSTER[this.unit]!;
    const job = this.party.jobs[r.id]!;
    const x = 144, w = W - 152;
    this.box(x, 38, w, H - 58);
    this.txt(x + 10, 42, `Classes for ${r.name}`, 32);
    // Slots: Primary · Secondary · Trait.
    const sw = Math.floor((w - 28) / 3);
    const slotVals = [
      `${jobClassName(job.primary)} R${classRank(job, job.primary)}`,
      job.secondary ? `${jobClassName(job.secondary)} R${classRank(job, job.secondary)}` : t('ui.jobs.screen.traitEmpty'),
      job.trait ? traitName(job.trait) : t('ui.jobs.screen.traitEmpty'),
    ];
    ['slotPrimary', 'slotSecondary', 'slotTrait'].forEach((k, i) => {
      const sx = x + 10 + i * (sw + 4), focus = this.clsSlot === i;
      const b = this.box(sx, 64, sw, 26, focus ? INK.ink3 : INK.ink2, focus && this.col === 1 ? INK.bone : focus ? INK.hi : INK.line);
      this.click(b, () => { this.clsSlot = i; this.col = 1; this.clsRow = 0; sfx(this, 'ui_hover'); this.draw(); });
      this.txt(sx + 6, 67, t(`ui.jobs.screen.${k}`), 14, INK.muteHex);
      this.txt(sx + 6, 77, slotVals[i]!, 14, (i === 0 || (i === 1 && job.secondary) || (i === 2 && job.trait)) ? INK.boneHex : INK.muteHex);
    });
    // The list for the focused slot.
    const rows = this.classRows();
    const lx = x + 10, lw = 196;
    let ly = 96;
    const bottom = H - 34;
    rows.forEach((row, i) => {
      if (row.head) { if (ly + 10 > bottom) return; this.txt(lx, ly + 1, row.head, 14, INK.muteHex); ly += 11; }
      if (ly + 19 > bottom) return;
      const focus = i === this.clsRow;
      const st = row.cls && this.clsSlot === 0 ? classState(job, row.cls, r.statClass) : 'unlocked';
      const card = this.box(lx, ly, lw, 18, focus ? INK.ink3 : INK.ink, focus && this.col === 2 ? INK.bone : st === 'ready' ? 0xc9a43a : INK.line);
      if (st === 'locked') card.setStrokeStyle(X(1), INK.ink3);
      this.click(card, () => { if (this.clsRow === i && this.col === 2) { this.applyClassRow(); return; } this.clsRow = i; this.col = 2; sfx(this, 'ui_hover'); this.seeFocused(); this.draw(); });
      this.txt(lx + 6, ly + 5, row.label, 14, row.on || row.id === job.primary || row.id === job.secondary || row.id === job.trait ? INK.boneHex : INK.muteHex);
      if (row.sub) this.txt(lx + lw - 6, ly + 5, row.sub, 14, st === 'ready' ? '#c9a43a' : INK.dimHex).setOrigin(1, 0);
      ly += 20;
    });
    // Detail for the focused row.
    const dx = x + 216, dw = w - 226;
    const row = rows[this.clsRow];
    let dy = 96;
    const line = (str: string, color: string = INK.dimHex) => { const tx = this.txt(dx, dy, str, 14, color).setWordWrapWidth(X(dw)); dy += Math.ceil(tx.height / LP) + 2; return tx; };
    if (row?.cls) {
      const c = row.cls;
      const xp = job.classXp[c] ?? 0, rank = classRank(job, c);
      const st = classState(job, c, r.statClass);
      line(t('ui.jobs.screen.header', { className: jobClassName(c), xp }), INK.boneHex);
      // Rank track (A2): five nodes; 4 and 5 dashed above the Act 1 cap.
      const cap = (JOB_DATA.classXp.chapterCap.act1.rank as number) ?? 3;
      const thr = JOB_DATA.rankThresholds as Record<string, number>;
      const step = Math.floor(dw / 5);
      let subH = 0;
      const sub = (sx: number, str: string, color: string) => { const tx = this.txt(sx, dy + 13, str, 14, color).setWordWrapWidth(X(step - 6)); subH = Math.max(subH, Math.ceil(tx.height / LP)); };
      for (let n = 1; n <= 5; n++) {
        const nx = dx + (n - 1) * step;
        const reached = st !== 'locked' && rank >= n;
        const g = this.keep(this.add.graphics());
        if (n > cap) {
          g.lineStyle(X(1), INK.mute, 1);
          for (let k = 0; k < 4; k++) g.lineBetween(X(nx + k * 3), X(dy), X(nx + k * 3 + 1.5), X(dy));
          for (let k = 0; k < 4; k++) g.lineBetween(X(nx + k * 3), X(dy + 10), X(nx + k * 3 + 1.5), X(dy + 10));
          sub(nx, n === 4 ? (uncappedRank(job, c) >= 4 ? t('ui.jobs.screen.rank4Ready') : t('ui.jobs.screen.later')) : t('ui.jobs.screen.mastery'), INK.muteHex);
        } else {
          g.fillStyle(reached ? INK.bone : INK.ink3, 1).fillRect(X(nx), X(dy), X(10), X(10));
          g.lineStyle(X(1), reached ? INK.bone : INK.line, 1).strokeRect(X(nx), X(dy), X(10), X(10));
          if (n === cap && rank >= cap) g.lineStyle(X(1), INK.bone, 1).strokeRect(X(nx - 2), X(dy - 2), X(14), X(14));
          this.txt(nx + 14, dy + 1, `R${n}`, 14, reached ? INK.boneHex : INK.muteHex);
          const nodeSub = n === cap && rank >= cap ? t('ui.jobs.screen.nodeCapped', { xp }) : n === rank + 1 && st !== 'locked' ? t('ui.jobs.screen.nodeXp', { xp, threshold: thr[String(n)] ?? 0 }) : '';
          if (nodeSub) sub(nx, nodeSub, INK.dimHex);
        }
      }
      dy += 16 + Math.max(10, subH);
      // Abilities by rank, up to the cap; no stats anywhere (A2).
      const ranks = (JOB_DATA.classes as Record<string, { ranks: Record<string, string[]> }>)[c]?.ranks ?? {};
      for (let n = 1; n <= cap; n++) {
        const ids = (ranks[String(n)] ?? []).filter((id) => !id.startsWith('mastery:'));
        if (ids.length) line(`R${n}  ${ids.map((id) => (ABILITIES[id] || id in (JOB_DATA.traits as object) ? traitName(id) : id)).join(', ')}`, rank >= n && st !== 'locked' ? INK.boneHex : INK.muteHex);
      }
      if (st !== 'unlocked' || !hasKit(c)) dy += 2;
      if (st === 'locked') {
        const reqs = requirements(job, c);
        for (const q of reqs) {
          this.txt(dx, dy, q.label, 14, q.met ? INK.boneHex : INK.dimHex);
          const bw = 70, bx = dx + dw - bw;
          this.keep(this.add.rectangle(X(bx), X(dy + 3), X(bw), X(3), INK.ink3).setOrigin(0));
          this.keep(this.add.rectangle(X(bx), X(dy + 3), X(Math.min(1, q.have / q.need) * bw), X(3), q.kind === 'resolve' ? 0xc9a43a : q.kind === 'shadow' ? 0x8b5cf6 : 0x3b82c4).setOrigin(0));
          this.txt(bx - 4, dy, `${q.have}/${q.need}`, 14, INK.dimHex).setOrigin(1, 0);
          dy += 11;
        }
        const unmet = reqs.filter((q) => !q.met);
        if (unmet.length === 1) {
          const q = unmet[0]!;
          const vow = (JOB_DATA.unlocks as Record<string, { resolve?: { vow: string }; shadow?: { vow: string } }>)[c];
          const vowId = (q.kind === 'resolve' ? vow?.resolve?.vow : vow?.shadow?.vow) ?? '';
          const n = q.need - q.have;
          line(q.kind === 'rank' ? t('ui.jobs.screen.hintRank', { className: q.label.replace(/ rank$/, ''), rank: q.need })
            : t(`ui.jobs.screen.hint${q.kind === 'resolve' ? 'Resolve' : 'Shadow'}${n <= 2 ? 'Once' : 'Many'}`, { n, vow: t(`ui.vows.${vowId}.name`), times: Math.ceil(n / 2) }), INK.boneHex);
        }
      } else if (!hasKit(c)) line(t('ui.jobs.screen.shadowKitTip'), INK.dimHex);
      if (this.clsSlot === 1) {
        // Design ruling on #83: bow abilities need a bow; say how many the worn weapon can use.
        const acts = classActives(c, classRank(job, c));
        const n = acts.filter((id) => weaponOk({ loadout: { weapon: this.party.worn[r.id]?.weapon } }, id)).length;
        if (acts.length && n < acts.length) line(t('ui.jobs.screen.usableWithWeapon', { n, total: acts.length }), INK.boneHex);
        line(t('ui.jobs.screen.secondaryActivesOnly'), INK.muteHex);
      }
    } else if (row && this.clsSlot === 2 && row.id && !row.id.startsWith('primary:')) {
      line(traitName(row.id), INK.boneHex);
      line(traitTip(row.id));
    }
    // ABILITIES IN BATTLE (A4): primary, a divider with the secondary's name, then Items.
    const kit = battleSetup('millFord').units.find((u) => u.id === r.id)?.abilities ?? classActives(r.statClass, 1);
    const ab = battleAbilities(job, r.statClass, kit);
    const prim = ab.abilities.slice(0, ab.secondaryFrom ?? ab.abilities.length).filter((a) => ABILITIES[a]?.type !== 'passive');
    const sec = ab.secondaryFrom === null ? [] : ab.abilities.slice(ab.secondaryFrom);
    const ay = Math.max(dy + 6, bottom - (sec.length ? 40 : 28));
    this.txt(dx, ay, 'ABILITIES IN BATTLE', 14, INK.muteHex);
    this.txt(dx, ay + 10, prim.map(abilityName).join(' · '), 14, INK.boneHex).setWordWrapWidth(X(dw));
    if (sec.length) this.txt(dx, ay + 20, `${jobClassName(job.secondary!)}: ${sec.map(abilityName).join(' · ')}`, 14, INK.dimHex).setWordWrapWidth(X(dw));
    this.txt(dx, ay + (sec.length ? 30 : 20), 'Items', 14, INK.muteHex);
    if (this.toast) this.txt(x + 10, H - 30, this.toast, 14, INK.boneHex);
  }

  private drawEquipment(W: number, H: number): void {
    const r = ROSTER[this.unit]!;
    const cur = this.worn();
    // Centre: the unit, its three slots, and the preview.
    const cx = 144, cw = 236;
    this.box(cx, 38, cw, H - 58);
    this.txt(cx + 10, 43, r.name, 32);
    this.txt(cx + 10, 62, `${className(classOf(this.party, r.id))} · Lv ${this.level}`, 14, INK.dimHex);
    GEAR_SLOTS.forEach((sl, i) => {
      const y = 76 + i * 34;
      const focus = i === this.slot;
      const b = this.box(cx + 8, y, cw - 16, 30, focus ? INK.ink3 : INK.ink2, focus && this.col === 1 ? INK.bone : focus ? INK.hi : INK.line);
      this.click(b, () => { this.slot = i; this.col = 2; this.row = 0; this.confirm = null; sfx(this, 'ui_hover'); this.draw(); });
      const id = cur[sl];
      this.icon(cx + 14, y + 7, id ? itemIcon(id) : 'accessory', id ? 1 : 0.35);
      this.txt(cx + 36, y + 5, slotName(sl).toUpperCase(), 14, INK.muteHex);
      this.txt(cx + 36, y + 16, id ? itemName(id) : t('ui.party.noAccessory'), 14, id ? INK.boneHex : INK.muteHex);
      if (id) this.txt(cx + cw - 14, y + 16, itemEffect(id), 14, INK.dimHex).setOrigin(1, 0);
    });
    const rows = this.listRows();
    this.row = Math.min(this.row, Math.max(0, rows.length - 1));
    const pick = rows[this.row];
    const next: Worn = { ...cur, [this.gearSlot]: pick ? pick.id : cur[this.gearSlot] };
    const py = 182;
    this.keep(this.add.rectangle(X(cx + 8), X(py - 6), X(cw - 16), X(1), INK.line).setOrigin(0));
    const pickName = pick ? (pick.id ? itemName(pick.id) : t('ui.party.remove', { slot: slotName(this.gearSlot).toLowerCase() })) : '';
    this.txt(cx + 8, py, t('ui.party.ifYouEquip', { item: pickName }).toUpperCase(), 14, INK.muteHex);
    const prev = previewStats(classOf(this.party, r.id), this.level, cur, next);
    prev.forEach((p, i) => {
      const y = py + 12 + i * 11;
      const d = p.next - p.cur;
      const fmt = (v: number) => (p.key === 'hit' ? `+${v}` : String(v));
      this.txt(cx + 8, y, p.label, 14, INK.dimHex);
      this.txt(cx + 64, y, fmt(p.cur), 14).setOrigin(1, 0);
      this.txt(cx + 70, y, '→', 14, INK.muteHex);
      this.txt(cx + 94, y, fmt(p.next), 14, d > 0 ? INK.upHex : d < 0 ? INK.downHex : INK.boneHex).setOrigin(1, 0);
      if (d) this.txt(cx + 100, y, d > 0 ? `+${d}` : String(d), 14, d > 0 ? INK.upHex : INK.downHex);
    });
    this.txt(cx + 122, py + 12, previewWhy(prev, r.name, cur[this.gearSlot], pick ? pick.id : null), 14, INK.dimHex).setWordWrapWidth(X(cw - 132));

    // Right: the list for the focused slot (only allowed items, B2).
    const rx = 388, rw = W - rx - 8;
    this.box(rx, 38, rw, H - 58);
    const types = this.gearSlot === 'accessory' ? t('ui.party.anyAccessory') : equipRowsTypes(classOf(this.party, r.id), this.gearSlot === 'weapon' ? 'weapons' : 'armor');
    this.txt(rx + 8, 44, slotName(this.gearSlot), 14);
    this.txt(rx + rw - 8, 44, types, 14, INK.muteHex).setOrigin(1, 0);
    rows.forEach((row, i) => {
      const y = 56 + i * 24;
      if (y + 24 > H - 46) return;
      const focus = i === this.row;
      const gold = row.r?.item.tier === 'masterwork';
      const b = this.box(rx + 1, y, rw - 2, 24, focus ? INK.ink3 : gold ? 0x2a2415 : INK.ink, focus && this.col === 2 ? INK.bone : INK.ink);
      this.click(b, () => { if (this.row === i && this.col === 2) this.equipFocused(); else { this.row = i; this.col = 2; this.confirm = null; sfx(this, 'ui_hover'); this.draw(); } });
      if (focus) this.keep(this.add.rectangle(X(rx + 1), X(y), X(2), X(24), INK.bone).setOrigin(0));
      if (!row.id) { this.txt(rx + 30, y + 8, `— ${t('ui.party.remove', { slot: slotName(this.gearSlot).toLowerCase() })}`, 14, INK.muteHex); return; }
      const it = row.r.item;
      this.icon(rx + 8, y + 4, itemIcon(row.id));
      this.txt(rx + 30, y + 3, itemName(row.id), 14, gold ? '#e8c873' : INK.boneHex);
      this.txt(rx + 30, y + 13, `${it.tier && it.tier !== 'common' ? `${t(`ui.party.tiers.${it.tier}`)} · ` : ''}${itemEffect(row.id)}`, 14, INK.dimHex);
      const tag = row.r.equipped ? t('ui.party.onUnit', { unit: r.name }) : row.r.count === null ? '' : row.r.count > 0 ? t('ui.party.count', { n: row.r.count }) : t('ui.party.onUnit', { unit: ROSTER.find((o) => o.id === row.r.wornBy[0])?.name ?? '' });
      if (tag) this.txt(rx + rw - 8, y + 3, tag, 14, INK.muteHex).setOrigin(1, 0);
    });
    const by = H - 42;
    if (this.confirm) {
      const who = ROSTER.find((o) => o.id === this.confirm!.from)!.name;
      this.txt(rx + 8, by + 4, t('ui.party.takeFrom', { unit: who }), 14);
      this.button(rx + 110, by, 52, 'Enter', 'yes', () => this.equipFocused());
      this.button(rx + 168, by, 46, 'Esc', 'no', () => this.back());
    } else {
      this.button(rx + 8, by, 96, 'B', t('ui.party.bestForSlot'), () => this.best());
      this.button(rx + 112, by, 76, 'Enter', t('ui.party.equip'), () => { this.col = 2; this.equipFocused(); }, !!pick && pick.id !== cur[this.gearSlot]);
    }
  }

  private drawItems(W: number, H: number): void {
    const stock = this.stockRows();
    this.stockIdx = Math.min(this.stockIdx, Math.max(0, stock.length - 1));
    const lx = 8, lw = 252;
    this.box(lx, 38, lw, H - 58);
    this.txt(lx + 8, 44, 'Party stock', 14);
    this.txt(lx + lw - 8, 44, 'shared by everyone', 14, INK.muteHex).setOrigin(1, 0);
    if (!stock.length) this.txt(lx + 8, 62, t('ui.party.stockEmpty'), 14, INK.dimHex).setWordWrapWidth(X(lw - 16));
    stock.forEach((id, i) => {
      const y = 56 + i * 24;
      const n = this.party.stock[id] ?? 0;
      const focus = i === this.stockIdx;
      const b = this.box(lx + 1, y, lw - 2, 24, focus ? INK.ink3 : INK.ink, focus && this.side === 'stock' ? INK.bone : INK.ink);
      this.click(b, () => { if (this.stockIdx === i && this.side === 'stock') { this.commit(addToPouch(this.party, ROSTER[this.pouchUnit]!.id, id)); } else { this.stockIdx = i; this.side = 'stock'; sfx(this, 'ui_hover'); this.draw(); } });
      const a = n > 0 ? 1 : 0.45;
      this.icon(lx + 8, y + 4, itemIcon(id), a);
      this.txt(lx + 30, y + 3, itemName(id), 14).setAlpha(a);
      this.txt(lx + 30, y + 13, itemEffect(id), 14, INK.dimHex).setAlpha(a);
      // UX on #74: say how many are free to hand out, not just owned.
      this.txt(lx + lw - 8, y + 3, n > 0 ? `${n} free` : t('ui.party.outOfStock'), 14, n > 0 ? INK.dimHex : INK.muteHex).setOrigin(1, 0);
      const ip = inPouches(this.party, id);
      if (ip) this.txt(lx + lw - 8, y + 13, t('ui.party.inPouches', { n: ip }), 14, INK.dimHex).setOrigin(1, 0);
    });
    const dy = H - 120;
    const focusId = stock[this.stockIdx];
    if (focusId) {
      this.keep(this.add.rectangle(X(lx + 1), X(dy - 6), X(lw - 2), X(1), INK.line).setOrigin(0));
      this.txt(lx + 8, dy, itemName(focusId), 32);
      this.txt(lx + 8, dy + 20, itemTooltip(focusId), 14, INK.dimHex).setWordWrapWidth(X(lw - 16));
      const it = ITEMS[focusId]!;
      this.txt(lx + 8, dy + 44, `${t('ui.party.price', { price: it.price })} · ${t('ui.party.sells', { sell: Math.floor(it.price / 2) })}`, 14, INK.muteHex);
    }
    const target = ROSTER[this.pouchUnit]!;
    const free = focusId ? this.party.stock[focusId] ?? 0 : 0;
    this.button(lx + 8, H - 42, 100, 'Enter', focusId && !free ? 'None left in stock' : t('ui.party.addTo', { unit: target.name }), () => { if (focusId) this.commit(addToPouch(this.party, target.id, focusId)); }, !!free && (this.party.pouches[target.id]?.length ?? 3) < 3);
    this.button(lx + 116, H - 42, 88, 'F', t('ui.party.fillPouches'), () => this.commit(fillPouches(this.party)));

    const rx = 268, rw = W - rx - 8;
    this.box(rx, 38, rw, H - 58);
    this.txt(rx + 8, 44, t('ui.party.slots.pouch') + 'es', 14);
    this.txt(rx + rw - 8, 44, '3 slots each · used items are gone', 14, INK.muteHex).setOrigin(1, 0);
    ROSTER.forEach((r, i) => {
      const y = 56 + i * 56;
      const sel = i === this.pouchUnit;
      const card = this.box(rx + 8, y, rw - 16, 52, INK.ink2, sel && this.side === 'pouches' ? INK.bone : sel ? INK.hi : INK.line);
      this.click(card, () => { this.pouchUnit = i; sfx(this, 'ui_hover'); this.draw(); });
      this.portrait(rx + 14, y + 6, 22, r.id);
      this.txt(rx + 42, y + 7, r.name, 14);
      this.txt(rx + 42, y + 17, className(classOf(this.party, r.id)), 14, INK.dimHex);
      const pouch = this.party.pouches[r.id] ?? [];
      for (let k = 0; k < 3; k++) {
        const sx = rx + rw - 16 - (3 - k) * 44, sy = y + 6;
        const id = pouch[k];
        const focus = sel && this.side === 'pouches' && k === this.pouchSlot;
        const slot = this.box(sx, sy, 40, 40, id ? INK.ink3 : INK.ink2, focus ? INK.bone : id ? INK.line : INK.ink3);
        if (!id) this.dashed(sx, sy, 40, 40, focus ? INK.bone : INK.line);
        slot.setInteractive({ useHandCursor: true });
        slot.on('pointerdown', (p: Phaser.Input.Pointer) => {
          this.pouchUnit = i; this.pouchSlot = k; this.side = 'pouches';
          if (p.rightButtonDown() && id) { sfx(this, 'ui_click'); this.commit(removeFromPouch(this.party, r.id, k)); return; }
          this.pouchEnter(i, k);
        });
        if (id) {
          this.icon(sx + 12, sy + 6, itemIcon(id));
          this.txt(sx + 20, sy + 28, s(`items.${id}.shortName`, itemName(id).split(' ').pop()!), 14, INK.dimHex).setOrigin(0.5, 0);
        } else if (focus) this.txt(sx + 20, sy + 16, t('ui.party.addSlot'), 14, INK.dimHex).setOrigin(0.5, 0);
      }
    });
    this.txt(rx + 8, H - 40, t('ui.party.passFooter'), 14, INK.dimHex).setWordWrapWidth(X(rw - 16));
  }

  private dashed(x: number, y: number, w: number, h: number, color: number): void {
    const g = this.keep(this.add.graphics());
    g.lineStyle(X(1), color, 1);
    for (let k = 0; k < w; k += 4) { g.lineBetween(X(x + k), X(y), X(x + Math.min(k + 2, w)), X(y)); g.lineBetween(X(x + k), X(y + h), X(x + Math.min(k + 2, w)), X(y + h)); }
    for (let k = 0; k < h; k += 4) { g.lineBetween(X(x), X(y + k), X(x), X(y + Math.min(k + 2, h))); g.lineBetween(X(x + w), X(y + k), X(x + w), X(y + Math.min(k + 2, h))); }
  }
}

/** "Swords, spears, hatchets": the class's allowed types (ui.party.types.<type>.many), first capitalised. */
function equipRowsTypes(statClass: string, kind: 'weapons' | 'armor'): string {
  const types = CLASS_GEAR[statClass]?.[kind] ?? [];
  const names = types.map((ty, i) => { const n = s(`ui.party.types.${ty}.many`, ty); return i ? n.toLowerCase() : n; });
  return t('ui.party.wears', { types: names.join(', ') });
}
