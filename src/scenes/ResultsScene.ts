import Phaser from 'phaser';
import { fitScene, LP, screenLp } from '../view';
import type { BattleState } from '../core/battle';
import type { Unit } from '../core/types';
import { teamMorale } from '../core/stats';
import { reckonVows } from '../core/vows';
import { abilitiesAtRank, battleClassXp, JOB_DATA, rankFor } from '../core/jobs';
import { abilityName, lookup, scene, t, vowName, vowParams } from '../data/strings';
import { playDialogue } from './dialogue';
import { INK } from './theme';
import { PORTRAITS } from '../art';
import { playMusic, sfx } from '../audio';
import { itemName, jobClassName, loadParty, type WinAward } from '../party';
import { foesLine, villagerRows } from './sliceUi';

// Reckoning (UX ui-revamp §7, board 3 restyled with the ink-and-bone tokens; slice-battles-2-3-ui §3 order):
// banner, one card per squad unit (status, vow result, detail, class XP, reaction), villagers and foes, morale,
// crowns with their sources on hover, then the post-battle scene and the buttons. Vow colours stay gold and red.
const X = (v: number) => v * LP;
const GOLD = '#f5c451', RED = '#f87171';
type Key = 'kept' | 'broken' | 'lapsed' | 'none';
const KEY = { fulfilled: 'kept', broken: 'broken', lapsed: 'lapsed', intact: 'lapsed' } as const;
const RESULT_COLOUR: Record<Key, string> = { kept: GOLD, broken: RED, lapsed: INK.dimHex, none: INK.muteHex };

export default class ResultsScene extends Phaser.Scene {
  constructor() { super('Results'); }

  private txt(x: number, y: number, s: string, size: number, color: string = INK.boneHex): Phaser.GameObjects.Text {
    return this.add.text(X(x), X(y), s, { fontSize: `${size}px`, color });
  }

  create(data: { state: BattleState; battle?: string; award?: WinAward | null }): void {
    const s = data.state;
    const battle = data.battle ?? 'millFord';
    fitScene(this);
    const { w: W, h: H } = screenLp();
    const won = s.winner === 'player';
    this.add.rectangle(0, 0, X(W), X(H), INK.ink, 1).setOrigin(0);

    this.txt(W / 2, 10, (won ? t('ui.banner.victory') : t('ui.banner.defeat')).toUpperCase(), 48, won ? GOLD : RED).setOrigin(0.5, 0);
    this.add.rectangle(X(W / 2 - 60), X(44), X(120), X(1), won ? 0xf5c451 : 0xf87171, 0.8).setOrigin(0);
    this.txt(W / 2, 48, `${t('ui.reckoning.title')} · ${t('ui.reckoning.subtitle')}`, 14, INK.dimHex).setOrigin(0.5, 0);
    this.txt(W / 2, 58, `${s.map.name} · ${s.turnNumber} turns`, 14, INK.muteHex).setOrigin(0.5, 0);

    // ---------- unit cards ----------
    const squad = s.units.filter((u) => u.team === 'player' && !u.civilian);
    const vows = new Map(reckonVows(s).map((v) => [v.unitId, v]));
    const gap = 6;
    const cw = Math.min(150, Math.floor((W - 32 - gap * (squad.length - 1)) / Math.max(1, squad.length)));
    const x0 = Math.round(W / 2 - (squad.length * cw + (squad.length - 1) * gap) / 2);
    const cy = 72;
    let cardH = 0;
    const party = loadParty();
    squad.forEach((u, i) => { cardH = Math.max(cardH, this.card(u, x0 + i * (cw + gap), cy, cw, s, vows.get(u.id), party, data.award)); });
    const objs = this.children.list.filter((o) => (o as unknown as { getData?: (k: string) => unknown }).getData?.('card'));
    for (const o of objs) if ((o as Phaser.GameObjects.Rectangle).getData('frame')) (o as Phaser.GameObjects.Rectangle).setSize(X(cw), X(cardH));

    // ---------- villagers, foes, morale, crowns ----------
    let y = cy + cardH + 8;
    const line = (str: string, color: string = INK.dimHex) => { const tx = this.txt(W / 2, y, str, 14, color).setOrigin(0.5, 0); y += 11; return tx; };
    for (const r of villagerRows(s)) line(r);
    const foes = foesLine(s);
    if (foes) {
      const tx = line(foes.line);
      const tip = this.txt(W / 2, y, foes.hover, 14, INK.muteHex).setOrigin(0.5, 0).setVisible(false);
      tx.setInteractive().on('pointerover', () => tip.setVisible(true)).on('pointerout', () => tip.setVisible(false));
      y += 11;
    }
    const tier = teamMorale(s, 'player').name.toLowerCase();
    const change = s.morale.player - 50;
    line(t('ui.reckoning.morale', { value: s.morale.player, tier: t(`ui.morale.${tier}.name`), change: change >= 0 ? `+${change}` : String(change) }));

    // Gear-acquisition §1: purse, vow bonus and loot on a first win. One crowns line, sources on hover (UX slice §3).
    const aw = data.award;
    if (aw?.first) {
      const total = aw.purse + (aw.escapes ?? 0) + aw.vowBonus;
      const crowns = line(`+${total} Crowns`, GOLD);
      const tip = this.txt(W / 2, y, t('ui.reckoning.crownsSources', { purse: aw.purse, escapes: aw.escapes ?? 0, vowBonus: aw.vowBonus }), 14, INK.muteHex).setOrigin(0.5, 0).setVisible(false);
      crowns.setInteractive().on('pointerover', () => tip.setVisible(true)).on('pointerout', () => tip.setVisible(false));
      if (aw.loot.length) {
        y += 11;
        line(`${t('ui.loot.recovered')}: ${[...new Set(aw.loot)].map((id) => { const n = aw.loot.filter((x) => x === id).length; return n > 1 ? `${itemName(id)} ×${n}` : itemName(id); }).join(', ')}`, GOLD);
      }
    }

    // Vow sounds: kept first, then lapsed. The sting plays out, then the camp loop.
    const results = [...vows.values()].map((v) => v.status);
    if (results.includes('fulfilled')) this.time.delayedCall(500, () => sfx(this, 'vow_kept'));
    if (results.some((r) => r === 'lapsed' || r === 'intact')) this.time.delayedCall(results.includes('fulfilled') ? 2300 : 500, () => sfx(this, 'vow_lapsed'));
    this.time.delayedCall(3600, () => playMusic(this, 'mus_camp_loop'));

    // ---------- buttons ----------
    let gone = false;
    const go = (fn: () => void) => () => { if (gone) return; gone = true; sfx(this, 'ui_click'); fn(); };
    const again = go(() => this.scene.start('Battle', { battle }));
    const picker = go(() => this.scene.start('Menu', { picker: true }));
    const camp = go(() => this.scene.start('Camp'));
    const prompt = () => {
      const btns: [string, string, () => void, boolean][] = [
        ...(won ? [[`C`, `${t('ui.reckoning.continue')} to ${t('ui.camp.title')}`, camp, true] as [string, string, () => void, boolean]] : []),
        ['Space', t('ui.reckoning.retry'), again, !won],
        ['B', 'Battles', picker, false],
      ];
      const bw = 150, bg = 8;
      const bx0 = Math.round(W / 2 - (btns.length * bw + (btns.length - 1) * bg) / 2);
      btns.forEach(([key, label, fn, primary], i) => {
        const bx = bx0 + i * (bw + bg), by = H - 28;
        const r = this.add.rectangle(X(bx), X(by), X(bw), X(18), primary ? INK.ink3 : INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), primary ? INK.bone : INK.line).setInteractive({ useHandCursor: true });
        r.on('pointerover', () => r.setStrokeStyle(X(1), INK.bone)).on('pointerout', () => r.setStrokeStyle(X(1), primary ? INK.bone : INK.line));
        r.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); fn(); });
        this.txt(bx + bw / 2, by + 5, `[${key}] ${label}`, 14, primary ? INK.boneHex : INK.dimHex).setOrigin(0.5, 0);
      });
      this.input.keyboard?.once('keydown-SPACE', again);
      this.input.keyboard?.once('keydown-B', picker);
      if (won) { this.input.keyboard?.once('keydown-C', camp); this.input.keyboard?.once('keydown-ENTER', camp); }
    };
    const post = scene(`${battle}.post.${won ? 'win' : 'loss'}`);
    this.time.delayedCall(300, () => playDialogue(this, post, () => this.time.delayedCall(0, prompt)));
  }

  /** One unit's card; returns its height in lp. */
  private card(u: Unit, x: number, y: number, w: number, s: BattleState, v: ReturnType<typeof reckonVows>[number] | undefined, party: ReturnType<typeof loadParty>, award: WinAward | null | undefined): number {
    const frame = this.add.rectangle(X(x), X(y), X(w), X(10), INK.ink2, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setData('card', true).setData('frame', true);
    const k: Key = v ? KEY[v.status] : 'none';
    // A 2 lp bar along the top in the vow's colour.
    if (k === 'kept' || k === 'broken') this.add.rectangle(X(x), X(y), X(w), X(2), k === 'kept' ? 0xf5c451 : 0xf87171, 1).setOrigin(0);
    this.add.rectangle(X(x + 4), X(y + 5), X(28), X(28), INK.ink3, 1).setOrigin(0).setStrokeStyle(X(1), INK.line);
    if (this.textures.exists(PORTRAITS) && this.textures.get(PORTRAITS).has(`por26_${u.id}`)) this.add.image(X(x + 5), X(y + 6), PORTRAITS, `por26_${u.id}`).setOrigin(0).setScale(LP);
    this.txt(x + 36, y + 6, u.name, 14);
    const status = u.status === 'ok' ? 'standing' : u.status;
    this.txt(x + 36, y + 16, `${t(`ui.reckoning.status.${status}`)} · ${t('ui.reckoning.columns.defeats')} ${u.defeats}`, 14, u.status === 'ok' ? INK.dimHex : u.status === 'lost' ? RED : INK.muteHex);
    let cy = y + 38;
    const wrap = w - 10;
    const line = (str: string, color: string) => { if (!str) return; const tx = this.txt(x + 5, cy, str, 14, color).setWordWrapWidth(X(wrap)); cy += Math.ceil(tx.height / LP) + 2; };
    // Vow result and gains
    if (v) {
      line(`${vowName(v.vowId)} · ${t(`ui.reckoning.result.${k}`)}`, RESULT_COLOUR[k]);
      // A replay grants no Resolve or Shadow (afterBattle), so only a first win lists them.
      if (award?.first) line([v.resolve ? `+${v.resolve} ${t('ui.reckoning.columns.resolve')}` : '', v.shadow ? `+${v.shadow} ${t('ui.reckoning.columns.shadow')}` : '', k === 'lapsed' ? t('ui.reckoning.lapsedNote') : ''].filter(Boolean).join(' · '), INK.boneHex);
      const n = s.vows[u.id]?.progress ?? 0;
      // Writer v0.8/v0.14: a separate plural key for kept vows.
      line(t(`ui.reckoning.detail.${v.vowId}.${k === 'kept' && n !== 1 ? 'keptMany' : k}`, vowParams(v.vowId, n)), INK.muteHex);
    } else line(`${t('ui.reckoning.result.none')} · ${t('ui.reckoning.noneNote')}`, INK.muteHex);
    // Class XP (Design A2/A4): first wins only; a replay is practice.
    const job = party.jobs[u.id];
    if (job && award?.first) {
      const cls = job.primary;
      const gain = battleClassXp(s, u.id).total;
      const after = job.classXp[cls] ?? 0, before = Math.max(0, after - gain);
      const cap = (JOB_DATA.classXp.chapterCap.act1.rank as number) ?? 3;
      const r1 = rankFor(after), r0 = rankFor(before);
      const thr = (JOB_DATA.rankThresholds as Record<string, number>)[String(r1 + 1)];
      cy += 2;
      line(r1 >= cap || !thr ? t('ui.jobs.reckoning.xpLineCap', { className: jobClassName(cls), gain }) : t('ui.jobs.reckoning.xpLine', { className: jobClassName(cls), gain, xp: after, threshold: thr }), INK.dimHex);
      if (thr && r1 < cap) {
        const prev = (JOB_DATA.rankThresholds as Record<string, number>)[String(r1)] ?? 0;
        const f = Math.max(0, Math.min(1, (after - prev) / Math.max(1, thr - prev)));
        this.add.rectangle(X(x + 5), X(cy), X(wrap), X(3), INK.ink3, 1).setOrigin(0);
        this.add.rectangle(X(x + 5), X(cy), X(Math.round(wrap * f)), X(3), 0x3b82c4, 1).setOrigin(0);
        cy += 6;
      }
      if (r1 > r0) {
        const fresh = abilitiesAtRank(cls, r1).filter((id) => !abilitiesAtRank(cls, r0).includes(id));
        line(fresh.length > 1 ? t('ui.jobs.reckoning.rankUpMany', { className: jobClassName(cls), rank: r1, ability: abilityName(fresh[0]!), ability2: abilityName(fresh[1]!) })
          : t('ui.jobs.reckoning.rankUp', { className: jobClassName(cls), rank: r1, ability: fresh[0] ? abilityName(fresh[0]) : '' }), GOLD);
      }
      if (u.status === 'lost') line(t('ui.jobs.reckoning.lostKeepsXp'), INK.muteHex);
    }
    // End-of-battle reaction (Writing: a sworn unit that ended downed or lost says its 'lost' line).
    if (v) {
      const said = lookup(`vows.${v.vowId}.reaction.${u.id}.${u.status === 'ok' ? k : 'lost'}`);
      if (typeof said === 'string') { cy += 2; line(`"${said}"`, INK.dimHex); }
    }
    frame.setSize(X(w), X(cy - y + 4));
    return cy - y + 4;
  }
}
