import Phaser from 'phaser';
import { BUSTS, hudPanel, UNITS48 } from '../art';
import { LP, layoutSize } from '../view';
import { RAW_DATA } from '../data';
import { t, unitName } from '../data/strings';
import { COLORS, FACTION, FONT, INK } from './theme';

export interface Line { id: string; speaker: string; text: string }

const SQUAD = new Set(RAW_DATA.playerUnits.map((p) => p.id));

/**
 * Show scene lines one at a time in a lower-third panel (UX ui-revamp §3): (W/2 − 220, H − 74) lp, 440 x 68,
 * a 40 x 40 portrait, the name in bone with a 2 lp faction underline, the line, and the keys at the bottom right.
 * Click, Space or Enter advances; Esc skips the rest. Calls `done` once at the end.
 */
export function playDialogue(scene: Phaser.Scene, lines: Line[], done: () => void): void {
  if (!lines.length) { done(); return; }
  const L = layoutSize();
  const X = (v: number) => v * LP;
  const W = L.w / LP, H = L.h / LP;
  const x = Math.round(W / 2 - 220), y = H - 74, w = 440, h = 68;
  const box = scene.add.rectangle(X(x), X(y), X(w), X(h), COLORS.panel, 0.97).setOrigin(0).setStrokeStyle(X(1), COLORS.panelEdge).setDepth(3100).setInteractive({ useHandCursor: true });
  const frame = hudPanel(scene, X(x), X(y), w, h)?.setDepth(3100.5) ?? null;
  if (frame) box.setStrokeStyle();
  const portrait = scene.add.container(0, 0).setDepth(3101);
  const who = scene.add.text(X(x + 54), X(y + 4), '', { fontFamily: FONT, fontSize: '32px', color: '#ede6d3' }).setDepth(3101);
  const underline = scene.add.rectangle(X(x + 54), X(y + 21), X(10), X(2), FACTION.squad).setOrigin(0).setDepth(3101);
  const body = scene.add.text(X(x + 54), X(y + 26), '', { fontFamily: FONT, fontSize: '14px', color: COLORS.text, wordWrap: { width: X(w - 62) }, lineSpacing: X(2) }).setDepth(3101);
  const help = scene.add.text(X(x + w - 6), X(y + h - 4), '[Space] next   [Esc] skip', { fontFamily: FONT, fontSize: '14px', color: INK.muteHex }).setOrigin(1, 1).setDepth(3101);
  let i = 0;
  let finished = false;
  const show = () => {
    const l = lines[i]!;
    const narrator = l.speaker === 'narrator';
    const name = narrator ? '' : (t(`speakers.${l.speaker}`) || unitName(l.speaker));
    const squad = SQUAD.has(l.speaker);
    who.setText(name);
    underline.setVisible(!!name).setFillStyle(squad ? FACTION.squad : FACTION.court).setSize(Math.max(X(10), who.width), X(2));
    portrait.removeAll(true);
    const frameKey = `${l.speaker}_se_idle0`;
    // Anime look: Art's 96 px bust in a 48 lp frame (native pixels at 2x) for the four heroes.
    const bust = !narrator && scene.textures.exists(BUSTS) && scene.textures.get(BUSTS).has(`por96_${l.speaker}`) ? `por96_${l.speaker}` : null;
    const hasFace = !!bust || (!narrator && scene.textures.exists(UNITS48) && scene.textures.get(UNITS48).has(frameKey));
    const tx = bust ? x + 62 : hasFace ? x + 54 : x + 10;
    who.setX(X(tx));
    underline.setX(X(tx));
    body.setX(X(tx)).setWordWrapWidth(X(w - (tx - x) - 8)).setY(X(name ? y + 26 : y + 8));
    if (bust) {
      portrait.add(scene.add.rectangle(X(x + 6), X(y + 6), X(50), X(50), squad ? FACTION.squad : FACTION.court).setOrigin(0));
      portrait.add(scene.add.image(X(x + 7), X(y + 7), BUSTS, bust).setOrigin(0).setDisplaySize(X(48), X(48)));
    } else if (hasFace) {
      portrait.add(scene.add.rectangle(X(x + 6), X(y + 6), X(40), X(40), squad ? FACTION.squad : FACTION.court).setOrigin(0));
      portrait.add(scene.add.rectangle(X(x + 7), X(y + 7), X(38), X(38), squad ? 0x28456a : 0x681f27).setOrigin(0));
      portrait.add(scene.add.image(X(x + 7 - 5), X(y + 7 - 2), UNITS48, frameKey).setOrigin(0).setScale(LP).setCrop(5, 2, 38, 38));
    }
    body.setText(l.text).setColor(narrator ? COLORS.textDim : COLORS.text);
    console.info('[oathbound] line', l.id);
  };
  const end = () => {
    if (finished) return;
    finished = true;
    scene.input.keyboard?.off('keydown', onKey);
    for (const o of [box, who, underline, body, help, frame, portrait]) o?.destroy();
    done();
  };
  const next = () => { if (finished) return; i += 1; if (i >= lines.length) end(); else show(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') end();
    else if (e.key === ' ' || e.key === 'Enter') next();
  };
  box.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); next(); });
  scene.input.keyboard?.on('keydown', onKey);
  show();
}
