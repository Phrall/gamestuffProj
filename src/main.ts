import Phaser from 'phaser';
import BootScene from './scenes/BootScene';
import MenuScene from './scenes/MenuScene';
import BattleScene from './scenes/BattleScene';
import ResultsScene from './scenes/ResultsScene';
import PartyScene from './scenes/PartyScene';
import CampScene from './scenes/CampScene';
import { canvasSize, cssZoom, installCrispText, watchScale } from './view';
import { addPlaytime } from './save';

installCrispText();

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  parent: 'game',
  ...canvasSize(),
  // Transparent: the page draws the backdrop gradient and vignette behind the board (UX ui-revamp §2.1).
  transparent: true,
  pixelArt: true,
  // Whole-number scaling only (src/view.ts): the canvas is sized in device pixels, never stretched.
  scale: { mode: Phaser.Scale.NONE, zoom: cssZoom(), autoCenter: Phaser.Scale.CENTER_BOTH },
  scene: [BootScene, MenuScene, BattleScene, ResultsScene, PartyScene, CampScene],
};

// Exposed for debugging and automated smoke tests.
const game = new Phaser.Game(config);
watchScale(game);
// Playtime for save slots (UX §6.1): counted while the page is visible.
setInterval(() => { if (document.visibilityState === 'visible') addPlaytime(5); }, 5000);
(window as unknown as { game: Phaser.Game }).game = game;
