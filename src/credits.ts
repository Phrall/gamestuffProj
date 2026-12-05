// Credits screen data (Producer, Act 1 build gate: every pack in assets/CREDITS.md on screen). Licence text is
// copied word for word from assets/CREDITS.md, so it isn't in the string tables (Writer, Dec 5).
export interface Credit { what: string; who: string; license: string; url?: string }

export const CREDITS: Credit[] = [
  { what: 'Terrain tiles: "Isometric 64x64 Outside Tileset" (opengameart.org). Modified: water recoloured, foam, edge pieces, slopes and banks added, colour-graded, and textures for the 3D camera turn derived.', who: 'Yar', license: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
  { what: 'Tiny Tactics - Battle Kit I (terrain and props, recoloured)', who: 'Gabriel "tiopalada" Lima', license: 'CC0 1.0' },
  { what: 'Tiny RPG - Dragon Regalia GUI (target cursor colours)', who: 'Gabriel "tiopalada" Lima', license: 'CC0 1.0' },
  { what: 'Pixel Bow Pack (bows)', who: 'Stealthix', license: 'CC0 1.0' },
  { what: 'Title music: "Medieval Melancholy". Modified: looped.', who: 'Fatal Exit (soundcloud.com/fatalexit)', license: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
  { what: 'Music: "Battle" (opengameart.org). Modified: trimmed to a loop.', who: 'Peter Eastman', license: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
  { what: 'Interface Sounds, RPG Audio and Music Jingles (menu, combat and level-up sounds)', who: 'Kenney', license: 'CC0 1.0' },
  { what: 'RPG Sound Pack (whooshes, wood and metal knocks)', who: 'artisticdude', license: 'CC0 1.0' },
  { what: 'Swamp Environment Audio (marsh ambience)', who: 'LokiF', license: 'CC0 1.0' },
  { what: 'Park Ambiences (river ambience)', who: 'Thimras', license: 'CC0 1.0' },
  { what: 'Tiny5 font', who: 'Stefan Schmidt', license: 'SIL Open Font License 1.1' },
  { what: 'Pixelify Sans font', who: 'Stefie Justprince', license: 'SIL Open Font License 1.1' },
];
