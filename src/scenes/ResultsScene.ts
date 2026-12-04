import Phaser from 'phaser';
import { fitScene, layoutSize } from '../view';
import type { BattleState } from '../core/battle';
import { teamMorale } from '../core/stats';
import { reckonVows } from '../core/vows';
import { lookup, scene, t, vowName, vowParams } from '../data/strings';
import { playDialogue } from './dialogue';
import { FONT } from './theme';
import { playMusic, sfx } from '../audio';
import { itemName, type WinAward } from '../party';
import { foesLine, villagerRows } from './sliceUi';

// End screen: banner, Reckoning table (text from Writing's strings), then the post-battle scene.
// The fully styled Reckoning is issue #10.
export default class ResultsScene extends Phaser.Scene {
  constructor() { super('Results'); }

  create(data: { state: BattleState; battle?: string; award?: WinAward | null }): void {
    const s = data.state;
    const battle = data.battle ?? 'millFord';
    fitScene(this);
    const width = layoutSize().w;
    const won = s.winner === 'player';
    this.add.text(width / 2, 70, (won ? t('ui.banner.victory') : t('ui.banner.defeat')).toUpperCase(), { fontFamily: FONT, fontSize: '52px', color: won ? '#f5c451' : '#f87171' }).setOrigin(0.5);
    this.add.text(width / 2, 122, `${t('ui.reckoning.title')} · ${t('ui.reckoning.subtitle')}`, { fontFamily: FONT, fontSize: '16px', color: '#e5e7eb' }).setOrigin(0.5);
    this.add.text(width / 2, 146, `${s.map.name} · ${s.turnNumber} turns · seed ${s.seed}`, { fontFamily: FONT, fontSize: '13px', color: '#9ca3af' }).setOrigin(0.5);

    const vows = new Map(reckonVows(s).map((v) => [v.unitId, v]));
    const key = { fulfilled: 'kept', broken: 'broken', lapsed: 'lapsed', intact: 'lapsed' } as const;
    const rows: string[] = [];
    for (const u of s.units.filter((x) => x.team === 'player' && !x.civilian)) {
      const v = vows.get(u.id);
      const head = `${u.name.padEnd(7)} ${t(`ui.reckoning.status.${u.status === 'ok' ? 'standing' : u.status}`).padEnd(9)} ${t('ui.reckoning.columns.defeats')} ${u.defeats}   `;
      if (!v) { rows.push(`${head}${t('ui.reckoning.result.none')} · ${t('ui.reckoning.noneNote')}`); continue; }
      const k = key[v.status];
      const gains = [v.resolve ? `+${v.resolve} ${t('ui.reckoning.columns.resolve')}` : '', v.shadow ? `+${v.shadow} ${t('ui.reckoning.columns.shadow')}` : '', k === 'lapsed' ? t('ui.reckoning.lapsedNote') : ''].filter(Boolean).join(' · ');
      rows.push(`${head}${vowName(v.vowId)} ${t(`ui.reckoning.result.${k}`)}${gains ? ` · ${gains}` : ''}`);
      rows.push(`${''.padEnd(9)}${t(`ui.reckoning.detail.${v.vowId}.${k}`, vowParams(v.vowId, s.vows[u.id]!.progress))}`);
      // End-of-battle reaction (Bulwark's Kept and every Lapsed land here).
      // Writing's rule: a sworn unit that ended downed or lost says its 'lost' line instead.
      const line = lookup(`vows.${v.vowId}.reaction.${u.id}.${u.status === 'ok' ? k : 'lost'}`);
      if (typeof line === 'string') rows.push(`${''.padEnd(9)}"${line}"`);
    }
    // UX slice battles §1-2: villager rows and the spared/routed line come after the vow rows.
    const village = villagerRows(s);
    const foes = foesLine(s);
    if (village.length || foes) rows.push('', ...village, ...(foes ? [foes.line] : []));
    const foesRow = foes ? rows.length - 1 : -1;
    const tier = teamMorale(s, 'player').name.toLowerCase();
    const change = s.morale.player - 50;
    rows.push('', t('ui.reckoning.morale', { value: s.morale.player, tier: t(`ui.morale.${tier}.name`), change: change >= 0 ? `+${change}` : String(change) }));
    const table = this.add.text(width / 2, 170, rows.join('\n'), { fontFamily: FONT, fontSize: '16px', color: '#e5e7eb', lineSpacing: 6 }).setOrigin(0.5, 0);
    // UX on #76: the spared count's breakdown on hover ("Fled 2 · Left standing 0").
    if (foes && foesRow >= 0) {
      const lh = table.height / rows.length;
      const tip = this.add.text(width / 2, 170 + lh * (foesRow + 1) + 2, foes.hover, { fontFamily: FONT, fontSize: '14px', color: '#9ca3af', backgroundColor: '#16130f', padding: { x: 6, y: 2 } }).setOrigin(0.5, 0).setVisible(false).setDepth(10);
      this.add.zone(width / 2, 170 + lh * foesRow, table.width, lh).setOrigin(0.5, 0).setInteractive().on('pointerover', () => tip.setVisible(true)).on('pointerout', () => tip.setVisible(false));
    }

    // Vow sounds for the Reckoning: kept (incl. Bulwark judged at battle end), then lapsed.
    const results = [...vows.values()].map((v) => v.status);
    if (results.includes('fulfilled')) this.time.delayedCall(500, () => sfx(this, 'vow_kept'));
    if (results.some((r) => r === 'lapsed' || r === 'intact')) this.time.delayedCall(results.includes('fulfilled') ? 2300 : 500, () => sfx(this, 'vow_lapsed'));
    // The victory/defeat sting (4.5 s) plays out first, then the camp loop.
    this.time.delayedCall(3600, () => playMusic(this, 'mus_camp_loop'));

    // Gear-acquisition §1: purse, vow bonus and field loot ("Recovered") on a first win.
    const aw = data.award;
    if (aw?.first) {
      const parts = [aw.purse ? t('ui.loot.purse', { n: aw.purse }) : '', aw.escapes ? t('ui.loot.escapes', { n: aw.escapes }) : '', aw.vowBonus ? t('ui.loot.vowBonus', { n: aw.vowBonus }) : '', aw.loot.length ? `${t('ui.loot.recovered')}: ${[...new Set(aw.loot)].map((id) => { const n = aw.loot.filter((x) => x === id).length; return n > 1 ? `${itemName(id)} ×${n}` : itemName(id); }).join(', ')}` : ''].filter(Boolean);
      if (parts.length) this.add.text(width / 2, 596, parts.join(' · '), { fontFamily: FONT, fontSize: '16px', color: '#f5c451' }).setOrigin(0.5);
    }

    let gone = false;
    const again = () => { if (gone) return; gone = true; sfx(this, 'ui_click'); this.scene.start('Battle', { battle }); };
    const picker = () => { if (gone) return; gone = true; sfx(this, 'ui_click'); this.scene.start('Menu', { picker: true }); };
    const prompt = () => {
      this.add.text(width / 2, 640, `${t('ui.reckoning.retry')}: click or press SPACE`, { fontFamily: FONT, fontSize: '18px', color: '#9ca3af' }).setOrigin(0.5);
      // UX big-maps §6: Battles next to Replay.
      this.add.text(width / 2, 668, 'B: Battles', { fontFamily: FONT, fontSize: '18px', color: '#e5e7eb' }).setOrigin(0.5).setInteractive({ useHandCursor: true })
        .on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); picker(); });
      this.input.keyboard?.once('keydown-SPACE', again);
      this.input.keyboard?.once('keydown-B', picker);
      // UX ui-revamp §10: Results → Continue → Party, which has Next battle.
      if (won) {
        const party = () => { if (gone) return; gone = true; sfx(this, 'ui_click'); this.scene.start('Party', { from: 'results', battle }); };
        this.add.text(width / 2, 696, `C: ${t('ui.party.title')} · ${t('ui.party.nextBattle')}`, { fontFamily: FONT, fontSize: '18px', color: '#f5c451' }).setOrigin(0.5).setInteractive({ useHandCursor: true })
          .on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); party(); });
        this.input.keyboard?.once('keydown-C', party);
      }
      this.time.delayedCall(400, () => this.input.on('pointerdown', (_p: Phaser.Input.Pointer, over: Phaser.GameObjects.GameObject[]) => { if (!over.length) again(); }));
    };
    const post = scene(`${battle}.post.${won ? 'win' : 'loss'}`);
    this.time.delayedCall(300, () => playDialogue(this, post, () => this.time.delayedCall(0, prompt)));
  }
}
