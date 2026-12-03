import Phaser from 'phaser';
import { initVolume, preloadAudio } from '../audio';
import { preloadArt, setupArt } from '../art';
import { loadFonts } from '../fonts';
import { preloadKit3d } from './swing';

// Loads assets: Audio's music and sound effects, and Art's pixel-v1 sprite sheets.
export default class BootScene extends Phaser.Scene {
  constructor() { super('Boot'); }

  preload(): void {
    preloadAudio(this);
    preloadArt(this);
    preloadKit3d(this);
  }

  create(): void {
    initVolume(this);
    setupArt(this);
    // UX big-maps §6: ?battle=<id> skips the title and goes straight to deploy (for QA).
    const battle = new URLSearchParams(window.location.search).get('battle');
    void loadFonts().then(() => (battle ? this.scene.start('Battle', { battle }) : this.scene.start('Menu')));
  }
}
