// Camp Shop and Talk panels (UX jobs-camp-save-ui §2, build step 6; Design gear-acquisition-spec §1 and §4).
import Phaser from 'phaser';
import { ITEMS } from '../data';
import { lookup, t } from '../data/strings';
import { LP, screenLp } from '../view';
import { UI16 } from '../art';
import { sfx } from '../audio';
import { CRACKED, itemEffect, itemName, loadParty, saveParty, type Party } from '../party';
import { buy, sell, sellList, shopKeeper, shopStages, shopStock } from '../shop';
import { markHeard, talkList, type TalkEntry } from '../talk';
import { playDialogue } from './dialogue';
import { ITEM_ICON } from './sheetModel';
import { INK } from './theme';

const X = (v: number) => v * LP;
const GOLD = '#f5c451';
const iconOf = (id: string): string => {
  const it = ITEMS[id];
  if (!it) return id === CRACKED ? 'oathstone' : 'item';
  if (it.slot === 'consumable') return ITEM_ICON[id] ?? 'item';
  if (it.slot === 'accessory') return it.perk?.oathstone ? 'oathstone' : 'accessory';
  return it.type ?? it.slot;
};

/** Shared bits: dim, box, text, and keys that stop at the panel. */
abstract class Panel {
  open = true;
  protected objs: Phaser.GameObjects.GameObject[] = [];
  private readonly onKey = (e: KeyboardEvent) => { if (this.open && !this.paused) this.key(e); };
  protected paused = false;

  constructor(protected scene: Phaser.Scene, protected onClose: () => void) {
    scene.input.keyboard?.on('keydown', this.onKey);
  }
  protected abstract key(e: KeyboardEvent): void;
  protected abstract draw(): void;

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.scene.input.keyboard?.off('keydown', this.onKey);
    this.clear();
    this.scene.time.delayedCall(0, () => this.onClose());
  }
  protected clear(): void { for (const o of this.objs) o.destroy(); this.objs = []; }
  protected keep<T extends Phaser.GameObjects.GameObject>(o: T): T { this.objs.push(o); return o; }
  protected txt(x: number, y: number, s: string, size: number, color: string = INK.boneHex): Phaser.GameObjects.Text {
    return this.keep(this.scene.add.text(X(x), X(y), s, { fontSize: `${size}px`, color }).setDepth(3202));
  }
  protected frame(w: number, h: number): { x: number; y: number } {
    const { w: SW, h: SH } = screenLp();
    const x = Math.round(SW / 2 - w / 2), y = Math.round(SH / 2 - h / 2);
    this.keep(this.scene.add.rectangle(0, 0, X(SW), X(SH), 0x000000, 0.4).setOrigin(0).setDepth(3200).setInteractive()).on('pointerdown', () => this.close());
    this.keep(this.scene.add.rectangle(X(x), X(y), X(w), X(h), INK.ink, 0.98).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(3201).setInteractive());
    return { x, y };
  }
  protected row(x: number, y: number, w: number, h: number, on: boolean, fn: () => void, over: () => void): void {
    const bg = this.keep(this.scene.add.rectangle(X(x), X(y), X(w), X(h), on ? INK.ink3 : INK.ink2, 1).setOrigin(0).setDepth(3201).setInteractive({ useHandCursor: true }));
    if (on) bg.setStrokeStyle(X(1), INK.bone);
    bg.on('pointerover', over);
    bg.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); fn(); });
  }
}

const W = 440, H = 250, ROWS = 9;

/** Buy and Sell (UX §2; Design §1: sell at 50%, Masterwork can't be sold). */
export class ShopPanel extends Panel {
  private tab: 'buy' | 'sell' = 'buy';
  private focus = 0;
  private top = 0;
  private confirm = false;
  private toast = '';
  private toastTimer?: Phaser.Time.TimerEvent;
  private party: Party;
  private readonly greet: string;
  private readonly seenAtOpen: number;

  constructor(scene: Phaser.Scene, private o: { onClose: () => void; onChange?: (p: Party) => void }) {
    super(scene, o.onClose);
    this.party = loadParty();
    this.seenAtOpen = this.party.shopSeen;
    const lines = (lookup(`ui.shop.keeper.${shopKeeper(this.party)}.greet`) as string[] | undefined) ?? [];
    this.greet = lines.length ? lines[Math.floor(Math.random() * lines.length)]! : '';
    // "New stock" tags show for this visit; the next visit treats them as seen.
    this.party = { ...this.party, shopSeen: shopStages(this.party) };
    saveParty(this.party);
    this.draw();
  }

  close(): void { this.toastTimer?.remove(); super.close(); }

  private rows(): { id: string; price: number; right: string; fresh: boolean; ok: boolean }[] {
    if (this.tab === 'buy') return shopStock({ ...this.party, shopSeen: this.seenAtOpen }).map((r) => ({ ...r, right: t('ui.shop.owned', { n: this.party.stock[r.id] ?? 0 }), ok: this.party.crowns >= r.price }));
    return sellList(this.party).map((r) => ({ id: r.id, price: r.price, right: `×${r.count}`, fresh: false, ok: r.ok }));
  }

  private say(s: string): void {
    this.toast = s;
    this.toastTimer?.remove();
    this.toastTimer = this.scene.time.delayedCall(2200, () => { this.toast = ''; if (this.open) this.draw(); });
  }

  private act(): void {
    const r = this.rows()[this.focus];
    if (!r) return;
    const name = itemName(r.id);
    if (!this.confirm) {
      if (this.tab === 'buy' && !r.ok) { sfx(this.scene, 'ui_back'); this.say(t('ui.shop.cantAfford')); this.draw(); return; }
      if (this.tab === 'sell' && !r.ok) { sfx(this.scene, 'ui_back'); this.say(t('ui.shop.cantSell')); this.draw(); return; }
      this.confirm = true; sfx(this.scene, 'ui_click'); this.draw(); return;
    }
    this.confirm = false;
    const res = this.tab === 'buy' ? buy(this.party, r.id) : sell(this.party, r.id);
    if (!res.ok) { sfx(this.scene, 'ui_back'); this.say(t(res.reason === 'cantSell' ? 'ui.shop.cantSell' : 'ui.shop.cantAfford')); this.draw(); return; }
    this.party = res.party;
    saveParty(this.party);
    this.o.onChange?.(this.party);
    sfx(this.scene, 'ui_click');
    this.say(this.tab === 'buy' ? t('ui.shop.bought', { item: name }) : t('ui.shop.sold', { item: name, price: r.price }));
    this.focus = Math.min(this.focus, Math.max(0, this.rows().length - 1));
    this.draw();
  }

  private setTab(tb: 'buy' | 'sell'): void {
    if (tb === this.tab) return;
    this.tab = tb; this.focus = 0; this.top = 0; this.confirm = false;
    sfx(this.scene, 'ui_hover');
    this.draw();
  }

  protected key(e: KeyboardEvent): void {
    const k = e.key;
    const n = this.rows().length;
    if (k === 'Escape' || k === 'Backspace') { if (this.confirm) { this.confirm = false; this.draw(); } else { sfx(this.scene, 'ui_back'); this.close(); } return; }
    if (k === 'Tab' || k === 'q' || k === 'Q' || k === 'e' || k === 'E' || k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); this.setTab(this.tab === 'buy' ? 'sell' : 'buy'); return; }
    if ((k === 'ArrowUp' || k === 'ArrowDown') && n) {
      this.focus = (this.focus + (k === 'ArrowUp' ? n - 1 : 1)) % n;
      this.confirm = false;
      sfx(this.scene, 'ui_hover');
      this.draw();
      return;
    }
    if (k === 'Enter' || k === ' ') { e.preventDefault(); this.act(); }
  }

  protected draw(): void {
    this.clear();
    const { x, y } = this.frame(W, H);
    const keeper = shopKeeper(this.party);
    this.txt(x + 12, y + 8, `${t('ui.shop.title')} · ${t(`ui.shop.keeper.${keeper}.name`)}`, 24);
    this.txt(x + W - 12, y + 12, t('ui.party.crowns', { n: this.party.crowns }), 14, GOLD).setOrigin(1, 0);
    if (this.greet) this.txt(x + 12, y + 28, `"${this.greet}"`, 14, INK.dimHex).setWordWrapWidth(X(W - 24));
    // Tabs
    (['buy', 'sell'] as const).forEach((tb, i) => {
      const on = tb === this.tab;
      const tx = x + 12 + i * 64;
      const r = this.keep(this.scene.add.rectangle(X(tx), X(y + 44), X(60), X(14), on ? INK.ink3 : INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), on ? INK.bone : INK.line).setDepth(3201).setInteractive({ useHandCursor: true }));
      r.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); this.setTab(tb); });
      this.txt(tx + 30, y + 47, t(`ui.shop.${tb}`), 14, on ? INK.boneHex : INK.dimHex).setOrigin(0.5, 0);
    });
    const rows = this.rows();
    if (this.focus < this.top) this.top = this.focus;
    if (this.focus >= this.top + ROWS) this.top = this.focus - ROWS + 1;
    const ly = y + 62;
    if (!rows.length) this.txt(x + 14, ly + 4, t(this.tab === 'buy' ? 'ui.camp.tip.shopClosed' : 'ui.shop.empty'), 14, INK.muteHex);
    rows.slice(this.top, this.top + ROWS).forEach((r, k) => {
      const i = this.top + k;
      const ry = ly + k * 16;
      const on = i === this.focus;
      this.row(x + 8, ry, W - 16, 14, on, () => { if (this.focus === i) this.act(); else { this.focus = i; this.confirm = false; this.draw(); } }, () => { if (this.focus !== i && !this.confirm) { this.focus = i; this.draw(); } });
      const frame = iconOf(r.id);
      if (this.scene.textures.exists(UI16) && this.scene.textures.get(UI16).has(frame)) this.keep(this.scene.add.image(X(x + 12), X(ry - 1), UI16, frame).setOrigin(0).setScale(LP).setDepth(3202).setAlpha(r.ok ? 1 : 0.5));
      const name = this.txt(x + 32, ry + 3, itemName(r.id), 14, r.ok ? (on ? INK.boneHex : INK.dimHex) : INK.muteHex);
      if (r.fresh) this.txt(x + 36 + name.width / LP, ry + 3, t('ui.shop.newStock'), 14, GOLD);
      this.txt(x + W - 120, ry + 3, r.right, 14, INK.muteHex);
      this.txt(x + W - 14, ry + 3, this.tab === 'sell' && !r.ok ? '—' : t('ui.shop.price', { price: r.price }), 14, r.ok ? GOLD : INK.muteHex).setOrigin(1, 0);
    });
    if (rows.length > ROWS) this.txt(x + W - 14, ly + ROWS * 16, `${this.top + 1}–${Math.min(rows.length, this.top + ROWS)} of ${rows.length}`, 14, INK.muteHex).setOrigin(1, 0);
    // Detail and confirm
    const cur = rows[this.focus];
    const dy = y + H - 38;
    if (cur) this.txt(x + 12, dy, cur.id === CRACKED ? t('ui.shop.spentNote') : itemEffect(cur.id) || (ITEMS[cur.id]?.name ?? ''), 14, INK.dimHex).setWordWrapWidth(X(W - 24));
    const foot = this.confirm && cur
      ? `${t(this.tab === 'buy' ? 'ui.shop.confirmBuy' : 'ui.shop.confirmSell', { item: itemName(cur.id), price: cur.price })}  Enter yes · Esc no`
      : this.toast || 'Up/Down choose · Enter buy or sell · Q/E Buy ⇄ Sell · Esc back';
    this.txt(x + 12, y + H - 14, foot, 14, this.confirm ? INK.boneHex : this.toast ? GOLD : INK.muteHex);
  }
}

/** Writer's camp scenes, newest first, with the variant reason and a New tag (UX §2: never required). */
export class TalkPanel extends Panel {
  private focus = 0;
  private party: Party;

  constructor(scene: Phaser.Scene, private o: { onClose: () => void; onChange?: (p: Party) => void }) {
    super(scene, o.onClose);
    this.party = loadParty();
    this.draw();
  }

  private list(): TalkEntry[] { return talkList(this.party); }

  private play(e: TalkEntry): void {
    sfx(this.scene, 'ui_click');
    this.paused = true;
    this.clear();
    playDialogue(this.scene, e.lines, () => {
      this.party = markHeard(loadParty(), e.battle);
      saveParty(this.party);
      this.o.onChange?.(this.party);
      // Next tick, so the key that ended the scene doesn't press a row.
      this.scene.time.delayedCall(0, () => { this.paused = false; if (this.open) this.draw(); });
    });
  }

  protected key(e: KeyboardEvent): void {
    const k = e.key;
    const n = this.list().length;
    if (k === 'Escape' || k === 'Backspace') { sfx(this.scene, 'ui_back'); this.close(); return; }
    if ((k === 'ArrowUp' || k === 'ArrowDown') && n) { this.focus = (this.focus + (k === 'ArrowUp' ? n - 1 : 1)) % n; sfx(this.scene, 'ui_hover'); this.draw(); return; }
    if ((k === 'Enter' || k === ' ') && n) { e.preventDefault(); this.play(this.list()[this.focus]!); }
  }

  protected draw(): void {
    this.clear();
    const w = 360, h = 200;
    const { x, y } = this.frame(w, h);
    this.txt(x + 12, y + 8, t('ui.camp.talk'), 24);
    this.txt(x + 12, y + 28, t('ui.camp.tip.talk'), 14, INK.dimHex);
    const list = this.list();
    list.slice(0, 6).forEach((e, i) => {
      const ry = y + 46 + i * 24;
      const on = i === this.focus;
      this.row(x + 8, ry, w - 16, 22, on, () => { this.focus = i; this.play(e); }, () => { if (this.focus !== i) { this.focus = i; this.draw(); } });
      this.txt(x + 14, ry + 3, e.title, 14, on ? INK.boneHex : INK.dimHex);
      this.txt(x + 14, ry + 12, e.reason, 14, INK.muteHex);
      if (e.fresh) this.txt(x + w - 14, ry + 3, t('ui.camp.talkBadge', { n: 1 }).replace(/^1 /, '').replace(/^./, (c) => c.toUpperCase()), 14, GOLD).setOrigin(1, 0);
    });
    this.txt(x + 12, y + h - 14, 'Up/Down choose · Enter listen · Esc back', 14, INK.muteHex);
  }
}
