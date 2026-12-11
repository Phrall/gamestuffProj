import Phaser from 'phaser';
import { ABILITIES, CLASSES, RULES, STAT_CLASSES, battleSetup, isBattleId, type BattleId, type BattleSetup } from '../data';
import { sheetGear, sheetPouch, sheetStats, sheetStatuses, type SheetStatDelta } from './sheetModel';
import { saveResult } from '../records';
import { afterBattle, applyParty, classRank, jobClassName, loadParty, saveParty } from '../party';
import { snapshot, takeSuspend, writeAutosave, writeSuspend } from '../save';
import { onSettings, setSetting, settings } from '../settings';
import { SettingsPanel } from './settingsPanel';
import { autosaveChip } from './slotsPanel';
import { lastWon, vowOrder } from '../campaign';
import { pixelFont } from '../fonts';
import { drawMinimap, minimapIso, type MinimapDot } from './minimap';
import { objectiveLine } from './battleInfo';
import { slicePlate, sliceRule, twistLine, villagerName } from './sliceUi';
import { escapeRoute, planTurn } from '../core/ai';
import { activeUnit, createBattle, endTurn, getUnit, isAsleep, moveUnit, canUndoMove, undoMove, startNextTurn, twistTiles, useAbility, type BattleState } from '../core/battle';
import { abilityReady, weaponOk, areaTiles, inRange, previewAction, targetTiles } from '../core/combat';
import { DIRS, FACINGS, facingToward, heightAt, key, samePoint, tileAt } from '../core/grid';
import { moveTree, occupant, pathTo, reachableTiles } from '../core/pathfinding';
import { effectiveStats, teamMorale } from '../core/stats';
import { forecast } from '../core/timeline';
import { bulwarkReach, swearVow, vowDef } from '../core/vows';
import { movePreview, type MovePreview, type Threat } from '../core/movePreview';
import type { ActionPreview, BattleEvent, Facing, Point, Tile, Unit, VowId } from '../core/types';
import { depthOf, pickTile, screenDir, tileCenter, topDiamond, viewDir, type IsoConfig, type Vec } from '../render/iso';
import { COLORS, FACTION, FONT, INK, MARK } from './theme';
import { LP, RESCALE, canvasSize, fitCamera, layoutScale, layoutSize, mapHome, mapZooms, screenLp } from '../view';
import { abilityName, abilityParams, abilityShort, bark, battleText, battleUnitName, groupName, lookup, moraleParams, scene, t, unitShort, vowName, vowParams } from '../data/strings';
import { playDialogue } from './dialogue';
import { mulberry32 } from '../core/rng';
import { dangerZone, engagedUnits, type Reach } from '../core/threat';
import { SwingLayer, type SwingHost } from './swing';
import { isLowSide, swingDepth, swingPoint, type SwingView } from '../render/swing';
import { ANIME, skyKey, type Sky, FIELD, HEIGHTS, SIGILS, TERRAIN, UNITS48, UNIT48_ORIGIN, face, unit48, guiButton, hasArt, hudBoxSkin, hudImage, hudPanel, hudPlate, setBoxFrame, setButtonState, UI16, type BoxFrame, type ButtonState } from '../art';
import { abilitySound, buttonSounds, initVolume, isAttack, playMusic, sfx, sting, toggleMute } from '../audio';

type Mode =
  | { kind: 'busy' }
  | { kind: 'deploy' }
  | { kind: 'move' }
  /** selected: the first click picks a target and fills the preview; a second click, Enter or Confirm acts (UX readability §2). */
  | { kind: 'target'; abilityId: string; selected?: Point }
  | { kind: 'facing'; facing: Facing };

interface UnitView {
  root: Phaser.GameObjects.Container;
  body: Phaser.GameObjects.Graphics;
  glyph: Phaser.GameObjects.Text;
  hp: Phaser.GameObjects.Graphics;
  nub: Phaser.GameObjects.Graphics;
  sigil: Phaser.GameObjects.Graphics;
  sigilText: Phaser.GameObjects.Text;
  /** Faint outline drawn above all terrain, so a unit behind high ground stays visible (UX §2). */
  outline: Phaser.GameObjects.Graphics;
  /** Sigil layer above every unit, so a sigil and its leader line are never hidden by a token in front. */
  sigilRoot: Phaser.GameObjects.Container;
  /** Pack body sprite (null in gray-box mode). */
  sprite: Phaser.GameObjects.Sprite | null;
  /** Weapon overlay (48x48 frames) or the bow image. */
  weapon: Phaser.GameObjects.Sprite | Phaser.GameObjects.Image | null;
  /** Small team-coloured name badge shown with the sprite. */
  badge: Phaser.GameObjects.Text | null;
  /** UX §4 sprite outline: four tinted copies at ±1 art px behind the body. */
  silhouette: Phaser.GameObjects.Sprite[];
  sigilImg: Phaser.GameObjects.Image | null;
  /** ▼ over the head: bone for the active unit (bobbing), red-orange for the selected target. */
  marker: Phaser.GameObjects.Graphics;
  /** Ring and ▼: these stay visible above higher ground in front (UX v2.2 §7); the body and its outline stay depth-sorted. */
  over: Phaser.GameObjects.Container;
}

// Captain is "Cp" so it never reads as Calla's "C" (QA #27).
const ENEMY_GLYPH: Record<string, string> = { captain: 'Cp', spearA: 'P1', spearB: 'P2', archerA: 'A1', archerB: 'A2', binder: 'O' };
/** Enemy ids whose role appears more than once in this battle; only those get a number (QA #27). */
let numbered = new Set<string>();
const setNumbering = (units: Unit[]): void => {
  const role = (id: string) => ENEMY_GLYPH[id]?.replace(/\d$/, '');
  const ids = units.filter((u) => u.team === 'enemy').map((u) => u.id);
  numbered = new Set(ids.filter((id) => /\d$/.test(ENEMY_GLYPH[id] ?? '') && ids.filter((o) => role(o) === role(id)).length > 1));
};
/** Board token: player units by name initial (QA #15), enemies by role, numbered only when duplicated. */
const glyphFor = (u: Unit): string => {
  if (u.team === 'player') return u.name[0]!;
  const g = ENEMY_GLYPH[u.id] ?? u.name[0]!;
  return numbered.has(u.id) ? g : g.replace(/\d$/, '');
};
/** Short name for timeline chips; numbered when two units share a name. */
const shortName = (u: Unit): string => {
  const n = u.name.replace('Court ', '');
  const tag = numbered.has(u.id) ? ENEMY_GLYPH[u.id]?.match(/\d$/)?.[0] : undefined;
  return unitShort(u.id, tag ? `${n} ${tag}` : n);
};

/** Ability display name from Writing's strings (falls back to the id, spaced out). */
export const abilityLabel = (id: string): string => {
  const n = abilityName(id);
  return n !== id ? n : id.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
};

/** lp to layout units (view.ts: 2 layout units per lp). The HUD is specified in lp (UX §8). */
const X = (v: number): number => v * LP;
/** Safe area for camera framing (UX ui-revamp §3): clear of the timeline, the bottom cards and the camera strip. */
const SAFE_TOP = 42;
const SAFE_BOTTOM = 80;
const SAFE_RIGHT = 28;
/** Framing puts a box edge exactly on the safe edge; float error must not read that as out (QA on #59). */
const EDGE_EPS = 1;
const DARK = '#1f1e1b';
const BONE = '#ede6d3';

/** dragonCursorTarget palette (Art, #47): its navy drop edge and the five frame colours the target pulses through. */
const CURSOR = { edge: 0x131549, pulse: [0xf7eddc, 0xf4a13a, 0xf4a13a, 0xf9d42f, 0xf8dfa6] } as const;

/** What the target panel shows (UX §8). */
interface Rect { x: number; y: number; w: number; h: number }

/** Target card content (UX ui-revamp §3): portrait unit, header, sub line, big numbers with reasons, HP bar, lines, warning strip. */
interface PanelView { /** Holds an extra line (Mercy, a yielder, a villager): may grow past 96 lp. */ tall?: boolean; unit?: Unit; head: string; sub?: string; line3?: string; big?: string; reasons?: string[]; hp?: { now: number; after: number; max: number; team: 'player' | 'enemy' }; lines: string[]; strip?: string; /** Oath amber (an ally's Mercy) instead of court red (this unit breaks its vow). */ stripOath?: boolean }

const text = (scene: Phaser.Scene, x: number, y: number, s: string, size = 14, color: string = COLORS.text) => // crisp via view.installCrispText
  scene.add.text(x, y, s, { fontFamily: FONT, fontSize: `${size}px`, color });

/** Bone edge on rings and the move range boundary (UX v2.2). */
const BONE_EDGE = 0xede6d3;
/** Danger zone toggle (UX slice §1): off at launch, then kept for the session, across battles. */
let dangerOn = settings().dangerDefault;
// Changing the Settings default applies at once; the T toggle still holds for the session.
let dangerDefault = dangerOn;
onSettings((st) => { if (st.dangerDefault !== dangerDefault) { dangerDefault = st.dangerDefault; dangerOn = dangerDefault; } });
/** UX big-maps §3: minimap shown (null: by board size, on for 16×16 and up). Kept for the session. */
let miniOn: boolean | null = null;
/** UX big-maps §1: edge-scroll, on by default, kept in local settings. */
// Edge scroll, fast enemy turns and auto-face live in Settings (UX jobs-camp-save §7).
const EDGE_LP = 12, EDGE_DELAY = 250, EDGE_RAMP = 200, EDGE_SPEED = 360;
/** The player has moved a unit this session; the move hint stops showing (UX ui-revamp §3). */
let movedOnce = false;
/** Camera C test: animated 3D swing between the 4 views (?swing=0 turns it off; ?swingms=N sets its length). */
const swingParams = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const swingOn = swingParams.get('swing') !== '0';
const SWING_MS = Number(swingParams.get('swingms') ?? 400);
/** Danger hatch and boundary colour (UX slice §1). */
const DANGER = 0xa33a26;

/** Range fills (UX v2.4, agreed with Art). */
const RANGE = { move: 0x9fc3d6, attack: 0xc0533f, area: 0xe0876a } as const;

/** Mill Ford decoration (Art's README, Director ruling): tall props stay off deploy tiles and main paths. Props don't block anything. */
/**
 * Art's height64 README: which tiles draw as stairs (logical side they descend toward) or flat stone steps.
 * Everything else picks its shape from the heights (a side is low when the ground there is half a step lower).
 */
const STEPS: Record<string, Record<string, 'N' | 'E' | 'S' | 'W' | 'stone'>> = {
  millFord: { '2,7': 'S', '2,8': 'S' },
  saltmarshChapel: { '7,2': 'N', '7,3': 'N', '7,4': 'N', '7,5': 'N', '2,4': 'stone', '5,7': 'stone' },
  ashfordGreen: { '4,3': 'stone', '5,3': 'stone', '4,6': 'stone', '5,6': 'stone' },
};
/** Art's height v2 legend: muddy bank sides (logical letters). Not every shore is a bank, so this is data, not a rule. */
const BANKS: Record<string, Record<string, string>> = {
  millFord: { '0,3': 'S', '1,3': 'S', '8,3': 'S', '9,3': 'S', '0,6': 'N', '1,6': 'N', '8,6': 'N', '9,6': 'N' },
};
const LOGICAL: Record<'N' | 'E' | 'S' | 'W', Vec> = { N: { x: 0, y: -1 }, E: { x: 1, y: 0 }, S: { x: 0, y: 1 }, W: { x: -1, y: 0 } };

const MILL_FORD_PROPS: Record<string, string> = {
  '0,0': 'pine_a', '9,9': 'pine_a', '9,0': 'pine_b', '0,1': 'pine_b',
  '0,3': 'reeds_a', '9,3': 'reeds_b', '0,6': 'reeds_c', '9,6': 'reeds_b',
  '8,2': 'bush_a', '0,9': 'bush_b', '8,8': 'bush_c', '2,0': 'pebbles_a', '9,7': 'log_a',
};

export default class BattleScene extends Phaser.Scene {
  state!: BattleState;
  private iso: IsoConfig = { originX: 640, originY: 150, tileW: 64, tileH: 32, step: 16 };
  private overlays: Phaser.GameObjects.Graphics[] = [];
  /** Per tile, above the fills: the danger hatch (UX slice §1 layer order). */
  private hatches: Phaser.GameObjects.Graphics[] = [];
  /** Per tile, above the hatch: range outlines, boundaries and tile marks. */
  private lines: Phaser.GameObjects.Graphics[] = [];
  private dangerCache: { sig: string; zone: { tiles: Point[]; reaches: Reach[] } } | null = null;
  private shiftKey: Phaser.Input.Keyboard.Key | null = null;
  private views = new Map<string, UnitView>();
  /** Camera C test: the 3D swing layer while the board turns (null at rest). */
  private swing: SwingLayer | null = null;
  private swingTween: Phaser.Tweens.Tween | null = null;
  /** Mid-swing facing view (quarter turns), or null at rest. */
  private faceRot: number | null = null;
  private swingPool: SwingLayer | null = null;
  private mode: Mode = { kind: 'busy' };
  private hover: Point | null = null;
  private hoverUnitId: string | null = null;
  private debug = false;
  private mapGfx: (Phaser.GameObjects.Graphics | Phaser.GameObjects.Image | Phaser.GameObjects.Text)[] = [];
  /** Props and boulders (they're in mapGfx too); they fade when a unit stands behind them. */
  private props: Phaser.GameObjects.Image[] = [];
  private barkRand: () => number = Math.random;
  private lastBarkAt: Record<string, number> = {};
  private wasShaken = false;
  private uiCam!: Phaser.Cameras.Scene2D.Camera;
  /** Pulsing outline on the confirmed target (Art: the cursor sheet's colours, code-drawn). */
  private targetMark!: Phaser.GameObjects.Graphics;
  private sorted = new WeakSet<Phaser.GameObjects.GameObject>();
  private drag: { x: number; y: number; moved: boolean; button: number } | null = null;
  private compass!: Phaser.GameObjects.Graphics;
  /** Move preview for the hovered tile (#21), cached per tile for the current turn. */
  private movePv: MovePreview | null = null;
  private movePvCache = new Map<string, MovePreview>();
  private chips: Phaser.GameObjects.GameObject[] = [];

  private timeline!: Phaser.GameObjects.Container;
  /** Morale panel (UX ui-revamp §3). */
  private morale!: { squad: Phaser.GameObjects.Text; squadVal: Phaser.GameObjects.Text; foe: Phaser.GameObjects.Text; foeVal: Phaser.GameObjects.Text; bars: Phaser.GameObjects.Graphics; at: Rect };
  /** Unit card (§3). */
  private card!: { portrait: Phaser.GameObjects.Container; name: Phaser.GameObjects.Text; cls: Phaser.GameObjects.Text; hpLabel: Phaser.GameObjects.Text; hpVal: Phaser.GameObjects.Text; bars: Phaser.GameObjects.Graphics; stats: Phaser.GameObjects.Text; foot: Phaser.GameObjects.Text; at: Rect };
  private unitVow!: Phaser.GameObjects.Graphics;
  /** The armed or hovered action in one line over the action bar. */
  private abilityLine!: Phaser.GameObjects.Text;
  /** Contextual target card (§3). */
  private pv!: { frame: Phaser.GameObjects.GameObject; portrait: Phaser.GameObjects.Container; head: Phaser.GameObjects.Text; sub: Phaser.GameObjects.Text; line3: Phaser.GameObjects.Text; rule: Phaser.GameObjects.Rectangle; big: Phaser.GameObjects.Text; reasons: Phaser.GameObjects.Text; hpLabel: Phaser.GameObjects.Text; hpVal: Phaser.GameObjects.Text; bars: Phaser.GameObjects.Graphics; body: Phaser.GameObjects.Text; strip: Phaser.GameObjects.Rectangle; stripText: Phaser.GameObjects.Text };
  private targetRect: Rect = { x: 0, y: 0, w: 0, h: 0 };
  /** The target card is showing (it hides when there is nothing to show). */
  private cardShown = false;
  /** The timeline chip under the pointer: its name shows under the strip. */
  private chipHoverId: string | null = null;
  /** HUD rects in lp; the board ignores pointer input inside them. */
  private hudRects: Rect[] = [];
  /** Unit card, ability line and hint objects (hidden while dialogue plays). */
  private bottomHud: Phaser.GameObjects.GameObject[] = [];
  /** Timeline chip rects (lp) for clicks the rebuilt strip misses. */
  private chipHits: (Rect & { id: string })[] = [];
  private cardFrame?: Phaser.GameObjects.Components.Visible;
  private sheetBtn?: Phaser.GameObjects.GameObject;
  private dialogueOn = false;
  private compassImg: Phaser.GameObjects.Image | null = null;
  private dangerBtn: Phaser.GameObjects.GameObject | null = null;
  /** The camera rail on the right edge: the target card grows up to it, not under it. */
  private railRect: Rect | null = null;
  private railHome = 0;
  private railObjs: Phaser.GameObjects.GameObject[] = [];

  /** UX on #76: the rail steps up (never above y 56) only while a tall target card needs the room, then goes home. */
  private setRailY(y: number): void {
    const r = this.railRect;
    if (!r || r.y === y) return;
    const dy = X(y - r.y);
    for (const o of this.railObjs) { const g = o as unknown as { y?: number; active?: boolean }; if (g.active !== false && typeof g.y === 'number') g.y += dy; }
    this.compassAt = { x: this.compassAt.x, y: this.compassAt.y + dy };
    r.y = y;
    this.drawCompass();
  }
  private fastBtn: Phaser.GameObjects.Rectangle | null = null;
  private spaceKey: Phaser.Input.Keyboard.Key | null = null;
  private targetArrows: Phaser.GameObjects.GameObject[] = [];
  private hint!: Phaser.GameObjects.Text;
  private hintPlate!: Phaser.GameObjects.Rectangle;
  private logText!: Phaser.GameObjects.Text;
  private debugText!: Phaser.GameObjects.Text;
  private buttons: { id: string; bg: Phaser.GameObjects.Rectangle; label: Phaser.GameObjects.Text; cd: Phaser.GameObjects.Text; skin: Phaser.GameObjects.NineSlice | null; objs: Phaser.GameObjects.GameObject[]; x: number; y: number; destroy: () => void }[] = [];
  private logTimes: number[] = [];
  private log: string[] = [];
  private eventCursor = 0;

  constructor() { super('Battle'); }

  /** Which battle this is (UX big-maps §6: the picker, or ?battle=<id> for QA). */
  battleId: BattleId = 'millFord';
  setup!: BattleSetup;

  create(data?: { battle?: string; resume?: boolean }): void {
    const params = new URLSearchParams(window.location.search);
    const seedParam = Number(params.get('seed'));
    // UX jobs-camp-save §6.2: Continue loads the suspend save, which is deleted as it loads (Design C1).
    const resumed = data?.resume ? takeSuspend() : null;
    const seed = resumed ? resumed.state.seed : Number.isInteger(seedParam) && seedParam > 0 ? seedParam : (Date.now() % 1_000_000) + 1;
    const want = resumed?.battleId ?? data?.battle ?? params.get('battle');
    this.battleId = isBattleId(want) ? want : 'millFord';
    // Squad units wear the party's gear and carry its pouches (Party screen, UX ui-revamp §10).
    const setup = applyParty(battleSetup(this.battleId), loadParty());
    this.setup = setup;
    // The suspend save holds the whole battle, RNG state included, so the same rolls come back (Design C3).
    this.state = resumed && isBattleId(resumed.battleId) ? resumed.state : createBattle(setup, seed);
    if (!resumed) for (const u of this.state.units) u.name = battleUnitName(this.battleId, u);
    setNumbering(this.state.units);
    // Barks use their own RNG so flavour never shifts combat rolls (replays stay identical).
    this.barkRand = mulberry32(seed ^ 0x5eed);
    this.lastBarkAt = {};
    this.iso = { ...this.iso, rot: 0, mapW: this.state.map.width, mapH: this.state.map.height };
    this.mapGfx = [];
    this.boundsCache = null;
    this.objPlateGone = false;
    this.heldBarks = [];
    this.resolving = false;
    this.autoFacing = false;
    this.spaceKey = this.input.keyboard?.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE, false) ?? null;
    this.objPlate = [];
    this.lastTurnTeam = null;
    this.liveGfx = null;
    this.wallLevels = null;
    this.horns = [];
    this.eventBanners = [];
    this.bannerBusy = false;
    this.sorted = new WeakSet();
    this.drag = null;
    this.vowChoice = Object.fromEntries(setup.units.filter((u) => u.team === 'player' && !u.civilian).map((u) => [u.id, u.suggestedVow ?? null]));
    this.views.clear();
    this.swing = null;
    this.swingPool = null;
    this.faceRot = null;
    this.overlays = [];
    this.buttons = [];
    this.secDivider = [];
    this.log = [];
    this.eventCursor = 0;
    this.mode = { kind: 'busy' };
    this.movePvCache = new Map();
    this.movePv = null;
    this.chips = [];

    this.art = hasArt(this);
    this.setupCameras();
    this.addSky();
    this.drawMap();
    for (const u of this.state.units) this.views.set(u.id, this.makeUnitView(u));
    // Camera C test: ?fps=1 shows the frame rate and the slowest frame of the last second (for checking on a real GPU).
    if (swingParams.get('fps') === '1') {
      // HUD layer (depth 999+): laid out in lp like the other HUD text, so it follows the UI camera's zoom and centre.
      const label = text(this, X(4), X(56), '', 12, '#f2d16b').setDepth(5000);
      const frames: number[] = [];
      let last = performance.now();
      this.events.on('postupdate', () => { const now = performance.now(); frames.push(now - last); last = now; if (frames.length > 120) frames.shift(); });
      this.time.addEvent({ delay: 250, loop: true, callback: () => {
        const recent = frames.slice(-60);
        const worst = recent.length ? Math.max(...recent) : 0;
        label.setText(`${Math.round(this.game.loop.actualFps)} fps · worst ${worst.toFixed(0)} ms${this.swing ? ' · swinging' : ''}`);
      } });
    }
    // Camera C test: build the swing layer up front so the first turn of the board has no hitch.
    if (this.art && swingOn) { this.swingPool = new SwingLayer(this, this.swingHost()); this.swingPool.hide(); }
    this.targetMark = this.add.graphics();
    this.hudObjs = [];
    this.overlay = [];
    this.overlayKind = null;
    this.logTimes = [];
    this.buildHud();
    this.time.addEvent({ delay: 250, loop: true, callback: () => this.renderLog() });
    this.bindInput();
    this.exposeForQa();
    initVolume(this);
    if (resumed && this.state === resumed.state) { this.resume(); return; }
    playMusic(this, 'mus_camp_loop');
    this.showDeploy(seed);
  }

  /** Back into a suspended battle: the board as it was, on the same player turn (Quit is only offered on one). */
  private resume(): void {
    this.eventCursor = this.state.events.length;
    for (const u of this.state.units) if (u.status === 'lost') this.views.get(u.id)?.root.setVisible(false);
    this.lastTurnTeam = 'player';
    this.objPlateGone = this.state.squadTurns > 1;
    console.info('[oathbound] battle resumed', JSON.stringify({ battle: this.battleId, turn: this.state.turnNumber, seed: this.state.seed }));
    playMusic(this, 'mus_battle_loop');
    const u = activeUnit(this.state);
    if (!u) { this.nextTurn(); return; }
    // Saves are only written on a squad turn; anything else (an older or hand-made save) ends that turn and moves on.
    if (u.team !== 'player' || u.civilian) { endTurn(this.state, u.facing); this.nextTurn(); return; }
    this.rebuildButtons();
    this.centerOnActive(true);
    this.mode = this.state.acted ? { kind: 'facing', facing: u.facing } : { kind: 'move' };
    this.refresh();
  }

  // ---------- deploy and swear (§9) ----------

  private vowChoice: Record<string, VowId | null> = {};
  private deployUi: Phaser.GameObjects.GameObject[] = [];
  private redrawDeploy?: () => void;

  private showDeploy(seed: number): void {
    this.mode = { kind: 'busy' };
    this.refresh();
    // Design slice rules §2: Mercy is taught at Saltmarsh Chapel.
    const order = vowOrder(this.battleId);
    const guests = new Set(this.setup.guests ?? []);
    for (const id of guests) this.vowChoice[id] = null;
    const draw = () => {
      if (this.mode.kind !== 'deploy') return;
      for (const o of this.deployUi) o.destroy();
      this.deployUi = [];
      // UX feel pass §2: every map deploys from the left column; the board centres in the space that's left.
      this.drawDeployColumn(order, guests, draw, begin);
    };
    const begin = () => {
      if (this.mode.kind !== 'deploy' || this.overlayKind) return;
      for (const o of this.deployUi) o.destroy();
      this.deployUi = [];
      this.deployRect = null;
      for (const [id, vow] of Object.entries(this.vowChoice)) if (vow) swearVow(this.state, id, vow);
      // Design C1: autosave when deploy is confirmed, so battle start can always be restored.
      autosaveChip(this, writeAutosave(snapshot('deploy', this.battleId, lastWon(loadParty()))));
      this.input.keyboard?.off('keydown-ENTER', begin);
      console.info('[oathbound] battle start', JSON.stringify({ seed, battle: this.battleId, map: this.state.map.id, vows: this.vowChoice }));
      this.mode = { kind: 'busy' };
      playMusic(this, 'mus_battle_loop');
      // Oath bubbles (Writing): each sworn unit speaks its oath, staggered.
      let delay = 0;
      for (const [id, vow] of Object.entries(this.vowChoice)) {
        const line = vow ? lookup(`vows.${vow}.oath.${id}`) : undefined;
        if (typeof line === 'string') { this.time.delayedCall(delay, () => this.say(id, line, 1800)); delay += 2200; }
      }
      this.nextTurn();
    };
    this.input.keyboard?.on('keydown-ENTER', begin);
    this.dialogueOn = true;
    this.setBottomHud(false);
    playDialogue(this, scene(`${this.battleId}.pre`), () => {
      this.dialogueOn = false;
      this.setBottomHud(true);
      // Next tick, so the key that closed the dialogue doesn't also press Begin.
      this.time.delayedCall(0, () => {
        this.mode = { kind: 'deploy' };
        this.refreshHint();
        this.redrawDeploy = draw;
        draw();
        this.frameDeploy();
      });
    });
  }

  // ---------- big-map aids (UX big-maps §2-5) ----------

  /** Sleeping groups with members still standing, in data order. */
  private sleepingGroups(): { id: string; units: Unit[] }[] {
    return Object.entries(this.state.groups).filter(([, g]) => !g.awake)
      .map(([id]) => ({ id, units: this.state.units.filter((u) => u.group === id && u.status === 'ok') }))
      .filter((g) => g.units.length);
  }

  /** Awake enemy groups with members standing, nearest to the active unit (or the squad) first. */
  private awakeGroups(): { id: string; units: Unit[] }[] {
    const from = activeUnit(this.state)?.pos ?? this.state.units.find((u) => u.team === 'player' && u.status === 'ok')?.pos ?? { x: 0, y: 0 };
    const d = (us: Unit[]) => Math.min(...us.map((u) => Math.abs(u.pos.x - from.x) + Math.abs(u.pos.y - from.y)));
    return Object.entries(this.state.groups).filter(([, g]) => g.awake)
      .map(([id]) => ({ id, units: this.state.units.filter((u) => u.group === id && u.status === 'ok') }))
      .filter((g) => g.units.length).sort((a, b) => d(a.units) - d(b.units));
  }

  /** Pan the camera so a tile sits in the safe-area centre (250 ms ease, UX §1). */
  private panToTile(p: Point, ms = 250): Promise<void> {
    this.manualCam = true;
    const to = this.scrollToSafe(this.tc(p.x, p.y, this.drawH(p)));
    return new Promise((r) => this.tweens.add({ targets: this.cameras.main, scrollX: to.x, scrollY: to.y, duration: this.camMs(ms), ease: 'Sine.easeOut', onComplete: () => { this.clampCamera(); r(); } }));
  }

  /** True when a tile is outside the safe area at the current scroll. */
  private offScreen(p: Point, margin = 8): boolean {
    const sp = this.lpOf(this.tc(p.x, p.y, this.drawH(p)));
    const { w: W, h: H } = screenLp();
    return sp.x < margin || sp.x > W - SAFE_RIGHT - margin || sp.y < this.safeTop() + margin || sp.y > H - SAFE_BOTTOM - margin;
  }

  /** A world point in screen lp. */
  private lpOf(w: Vec): Vec {
    const s = this.toScreen(w);
    const k = layoutScale() * LP;
    return { x: s.x / k, y: s.y / k };
  }

  private groupCycle = 0;
  /** Next group (G): the nearest awake group that still has units, cycling; with none awake, the sleeping ones. */
  private nextGroup(): void {
    const awake = this.awakeGroups();
    const list = awake.length ? awake : this.sleepingGroups();
    if (!list.length) return;
    const g = list[this.groupCycle++ % list.length]!;
    const name = groupName(this.battleId, g.id);
    void this.panToTile(g.units[0]!.pos);
    this.setHint(awake.length ? t('ui.groups.nextGroup', { group: name, n: g.units.length }) : t('ui.groups.asleep', { group: name }));
    sfx(this, 'ui_click');
  }

  /** Where the objective is: the first objective tile, or the defeat target's tile. */
  private objectiveTile(): Point | null {
    const os = this.state.objectives;
    const withTiles = os.find((o) => o.def.required && o.def.tiles.length) ?? os.find((o) => o.def.tiles.length);
    if (withTiles) return withTiles.def.tiles[0]!;
    const defeat = os.find((o) => o.def.kind === 'defeat' && o.def.unit);
    const u = defeat ? this.state.units.find((x) => x.id === defeat.def.unit && x.status === 'ok') : undefined;
    return u?.pos ?? null;
  }

  /** Jump to objective (O, the plate, or the minimap diamond). */
  private jumpObjective(): void {
    const p = this.objectiveTile();
    if (p) { sfx(this, 'ui_click'); void this.panToTile(p); }
  }

  // Minimap (§3): 104 × 64 at (W − 110, 38), under the morale box.
  private mini: { g: Phaser.GameObjects.Graphics; back: Phaser.GameObjects.Rectangle; zone: Phaser.GameObjects.Zone; at: Rect; iso: IsoConfig } | null = null;
  private miniSig = '';

  /** N or the map button set `miniOn`; until then (null) the minimap shows on big maps unless the whole board is in view (UX on #73). */
  private miniShown(): boolean {
    if (miniOn !== null) return miniOn;
    return this.state.map.width >= 16 && !this.boardInView();
  }

  /** True when the whole board sits inside the map safe area at the current camera. */
  private boardInView(): boolean {
    const b = this.mapBounds();
    const tl = this.toScreen({ x: b.l, y: b.t }), br = this.toScreen({ x: b.r, y: b.b });
    const ls = layoutScale();
    const { w: W, h: H } = screenLp();
    return tl.x / ls >= 0 && br.x / ls <= X(W - SAFE_RIGHT) && tl.y / ls >= X(SAFE_TOP) && br.y / ls <= X(H - SAFE_BOTTOM);
  }

  private toggleMinimap(): void {
    sfx(this, 'ui_click');
    miniOn = !this.miniShown();
    this.showMinimap(miniOn);
  }

  private buildMinimap(): void {
    const { w: W } = screenLp();
    // (W − 110, 38) per UX, but at 360 lp tall the 190 lp camera strip reaches up to y 85, so the map sits just
    // left of the strip instead: its right edge 4 lp clear of the strip, top still under the morale box.
    const at = { x: W - 26 - 4 - 104, y: 38, w: 104, h: 64 };
    const back = this.add.rectangle(X(at.x), X(at.y), X(at.w), X(at.h), INK.ink, 0.8).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(1000);
    const g = this.add.graphics().setDepth(1001);
    const zone = this.add.zone(X(at.x), X(at.y), X(at.w), X(at.h)).setOrigin(0).setDepth(1002).setInteractive({ useHandCursor: true });
    const pan = (p: Phaser.Input.Pointer) => {
      const m = this.mini;
      if (!m) return;
      const lx = p.x / layoutScale(), ly = p.y / layoutScale();
      // Minimap point → view coords → world point at height 0, then centre it.
      const u = (lx - m.iso.originX) / (m.iso.tileW / 2), v = (ly - m.iso.originY) / (m.iso.tileH / 2);
      const w = { x: this.iso.originX + (u * this.iso.tileW) / 2, y: this.iso.originY + (v * this.iso.tileH) / 2 };
      const to = this.scrollToSafe(w);
      this.cameras.main.setScroll(to.x, to.y);
      this.manualCam = true;
      this.clampCamera();
    };
    zone.on('pointerdown', (p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); pan(p); });
    zone.on('pointermove', (p: Phaser.Input.Pointer) => { if (p.isDown) pan(p); });
    zone.on('pointerover', () => this.setHint('Minimap (N): click or drag to pan'));
    zone.on('pointerout', () => this.refreshHint());
    this.mini = { g, back, zone, at, iso: minimapIso(this.state.map, this.iso.rot ?? 0, { x: X(at.x), y: X(at.y), w: X(at.w), h: X(at.h) }, LP) };
    this.miniSig = '';
    this.showMinimap(this.miniShown());
  }

  private showMinimap(on: boolean): void {
    if (!this.mini) return;
    for (const o of [this.mini.g, this.mini.back, this.mini.zone]) o.setVisible(on);
    this.miniSig = '';
  }

  /** Redraw the minimap when the units, the danger zone, the rotation or the camera changed. */
  private updateMinimap(): void {
    const m = this.mini;
    if (!m || this.swingView) return;
    const on = this.miniShown();
    if (on !== m.back.visible) this.showMinimap(on);
    if (!on) return;
    const c = this.cameras.main;
    const rot = this.iso.rot ?? 0;
    const sig = `${rot}|${Math.round(c.scrollX)},${Math.round(c.scrollY)},${c.zoom.toFixed(3)}|${dangerOn}|${this.state.units.map((u) => `${u.pos.x},${u.pos.y}${u.status[0]}`).join(';')}|${Object.values(this.state.groups).map((g) => +g.awake).join('')}`;
    if (sig === this.miniSig) return;
    this.miniSig = sig;
    if (m.iso.rot !== rot) m.iso = minimapIso(this.state.map, rot, { x: X(m.at.x), y: X(m.at.y), w: X(m.at.w), h: X(m.at.h) }, LP);
    const dots: MinimapDot[] = this.state.units.filter((u) => u.status === 'ok' && !u.civilian).map((u) => ({ pos: u.pos, kind: u.team === 'player' ? 'squad' : isAsleep(this.state, u) ? 'sleeping' : 'foe' }));
    // The camera's safe area as a quad: screen corners → world (height 0) → view coords → minimap.
    const { w: W, h: H } = screenLp();
    const k = layoutScale() * LP;
    const view = [[0, SAFE_TOP], [W - SAFE_RIGHT, SAFE_TOP], [W - SAFE_RIGHT, H - SAFE_BOTTOM], [0, H - SAFE_BOTTOM]].map(([sx, sy]) => {
      const wx = (sx! * k - c.width / 2) / c.zoom + c.width / 2 + c.scrollX;
      const wy = (sy! * k - c.height / 2) / c.zoom + c.height / 2 + c.scrollY;
      const u = (wx - this.iso.originX) / (this.iso.tileW / 2), v = (wy - this.iso.originY) / (this.iso.tileH / 2);
      const x = Math.min(m.at.x + m.at.w - 1, Math.max(m.at.x + 1, (m.iso.originX + (u * m.iso.tileW) / 2) / LP));
      const y = Math.min(m.at.y + m.at.h - 1, Math.max(m.at.y + 1, (m.iso.originY + (v * m.iso.tileH) / 2) / LP));
      return { x: X(x), y: X(y) };
    });
    drawMinimap(m.g, this.state.map, m.iso, {
      dots, view, scale: LP,
      objective: this.state.objectives.flatMap((o) => o.def.tiles),
      danger: dangerOn ? this.danger().tiles : undefined,
    });
  }

  // Off-screen markers (§2): the active unit, and the target while targeting.
  private offMarks: { g: Phaser.GameObjects.Graphics; img: Phaser.GameObjects.Image | null; zone: Phaser.GameObjects.Zone; unitId: string | null }[] = [];

  private buildOffMarks(): void {
    this.offMarks = [0, 1].map((i) => {
      const g = this.add.graphics().setDepth(1003).setVisible(false);
      const img = this.art ? this.add.image(0, 0, UNITS48, 'maren_se_idle0').setOrigin(0).setScale(LP).setDepth(1004).setVisible(false) : null;
      const zone = this.add.zone(0, 0, X(18), X(18)).setOrigin(0).setDepth(1005).setInteractive({ useHandCursor: true }).setVisible(false);
      zone.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => {
        ev.stopPropagation();
        const id = this.offMarks[i]?.unitId;
        const u = id ? this.state.units.find((x) => x.id === id) : undefined;
        if (u) void this.panToTile(u.pos);
      });
      return { g, img, zone, unitId: null };
    });
  }

  private updateOffMarks(): void {
    if (!this.offMarks.length) return;
    const a = activeUnit(this.state);
    const sel = this.mode.kind === 'target' && this.mode.selected ? occupant(this.state, this.mode.selected) : undefined;
    const want = [a && !isAsleep(this.state, a) && this.mode.kind !== 'deploy' ? a : undefined, sel && sel.id !== a?.id ? sel : undefined];
    const { w: W, h: H } = screenLp();
    const c = { x: (W - SAFE_RIGHT) / 2, y: (SAFE_TOP + H - SAFE_BOTTOM) / 2 };
    want.forEach((u, i) => {
      const m = this.offMarks[i]!;
      const hide = () => { m.g.setVisible(false); m.img?.setVisible(false); m.zone.setVisible(false); m.unitId = null; };
      if (!u || this.swingView || this.overlayKind || this.dialogueOn || !this.offScreen(u.pos, 0)) { hide(); return; }
      const p = this.lpOf(this.tc(u.pos.x, u.pos.y, this.drawH(u.pos) + 1));
      const dx = p.x - c.x, dy = p.y - c.y;
      const box = { l: 14, r: W - SAFE_RIGHT - 14, t: SAFE_TOP + 14, b: H - SAFE_BOTTOM - 14 };
      const tt = Math.min(dx ? ((dx > 0 ? box.r : box.l) - c.x) / dx : Infinity, dy ? ((dy > 0 ? box.b : box.t) - c.y) / dy : Infinity);
      const e = { x: Math.round(c.x + dx * tt), y: Math.round(c.y + dy * tt) };
      const n = Math.hypot(dx, dy) || 1;
      const ux = dx / n, uy = dy / n;
      m.g.clear().setVisible(true);
      // Bone frame with a 6 lp chevron pointing outward.
      const tip = { x: e.x + ux * 15, y: e.y + uy * 15 }, base = { x: e.x + ux * 9, y: e.y + uy * 9 };
      m.g.fillStyle(MARK.edge, 1).fillTriangle(X(tip.x + ux), X(tip.y + uy), X(base.x - uy * 5), X(base.y + ux * 5), X(base.x + uy * 5), X(base.y - ux * 5));
      m.g.fillStyle(MARK.bone, 1).fillTriangle(X(tip.x), X(tip.y), X(base.x - uy * 4), X(base.y + ux * 4), X(base.x + uy * 4), X(base.y - ux * 4));
      m.g.fillStyle(MARK.edge, 1).fillRect(X(e.x - 10), X(e.y - 10), X(20), X(20));
      m.g.fillStyle(i === 1 ? MARK.target : MARK.bone, 1).fillRect(X(e.x - 9), X(e.y - 9), X(18), X(18));
      m.g.fillStyle(u.team === 'player' ? 0x28456a : 0x681f27, 1).fillRect(X(e.x - 8), X(e.y - 8), X(16), X(16));
      if (m.img) m.img.setFrame(`${unit48(u)}_se_idle0`).setOrigin(0).setCrop(16, 4, 16, 16).setPosition(X(e.x - 8 - 16), X(e.y - 8 - 4)).setVisible(true);
      m.zone.setPosition(X(e.x - 9), X(e.y - 9)).setVisible(true);
      m.unitId = u.id;
    });
  }

  // Sleeping groups (§4): a "z" plate over each sleeping group's first unit.
  private zPlates: Phaser.GameObjects.Text[] = [];

  private refreshSleepPlates(): void {
    for (const z of this.zPlates) z.destroy();
    this.zPlates = [];
    if (this.swingView) return;
    for (const g of this.sleepingGroups()) {
      const u = g.units[0]!;
      const c = this.tc(u.pos.x, u.pos.y, this.drawH(u.pos));
      this.zPlates.push(text(this, c.x + 14, c.y - this.tokenH - 6, 'z', 14, BONE).setOrigin(0.5).setBackgroundColor('#16130f').setPadding(3, 1, 3, 1).setDepth(990));
    }
  }

  /** Tiles that wake a sleeping group: within its wake radius (Manhattan, as the engine counts) of any member. */
  private wakeTiles(groupId: string): Point[] {
    const g = this.state.groups[groupId];
    const r = g?.def.wakeRadius ?? 6;
    const members = this.state.units.filter((u) => u.group === groupId && u.status === 'ok');
    const out: Point[] = [];
    const { width, height } = this.state.map;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (members.some((u) => Math.abs(u.pos.x - x) + Math.abs(u.pos.y - y) <= r)) out.push({ x, y });
    return out;
  }

  /** A 1 lp dashed bone line round the outside of a set of tiles (a sleeping group's wake radius). */
  private dashedEdge(tiles: Point[]): void {
    const set = new Set(tiles.map(key));
    for (const p of tiles) {
      const g = this.lines[p.y * this.state.map.width + p.x];
      if (!g) continue;
      const d = this.td(p.x, p.y, this.drawH(p));
      for (const dir of Object.values(LOGICAL)) {
        const n = { x: p.x + dir.x, y: p.y + dir.y };
        if (set.has(key(n))) continue;
        const nc = this.tc(n.x, n.y, this.drawH(p));
        const [a, b] = [...d].sort((m, q) => Math.hypot(m.x - nc.x, m.y - nc.y) - Math.hypot(q.x - nc.x, q.y - nc.y));
        const len = Math.hypot(b!.x - a!.x, b!.y - a!.y);
        g.lineStyle(2, MARK.bone, 0.9);
        for (let s0 = 0; s0 < len; s0 += 7) {
          const s1 = Math.min(len, s0 + 4);
          g.lineBetween(a!.x + ((b!.x - a!.x) * s0) / len, a!.y + ((b!.y - a!.y) * s0) / len, a!.x + ((b!.x - a!.x) * s1) / len, a!.y + ((b!.y - a!.y) * s1) / len);
        }
      }
    }
  }

  // ---------- Battles 2 and 3 (UX slice-battles-2-3-ui) ----------

  /** Flee paths, the wave's arrival marks and their horns: redrawn on every refresh. */
  private liveGfx: Phaser.GameObjects.Graphics | null = null;
  private horns: Phaser.GameObjects.Image[] = [];

  private dashLine(g: Phaser.GameObjects.Graphics, a: Vec, b: Vec, on = 4, off = 3): void {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    for (let s0 = 0; s0 < len; s0 += on + off) {
      const s1 = Math.min(len, s0 + on);
      g.lineBetween(a.x + ((b.x - a.x) * s0) / len, a.y + ((b.y - a.y) * s0) / len, a.x + ((b.x - a.x) * s1) / len, a.y + ((b.y - a.y) * s1) / len);
    }
  }

  /**
   * §1-2: a yielding foe's way out is always drawn (it's the player's decision); a villager's only while hovered.
   * §2: once the wave is announced, its arrival tiles get a dashed bone-and-red outline and a horn.
   */
  private drawLiveMarks(): void {
    if (!this.liveGfx || !this.liveGfx.active) this.liveGfx = this.add.graphics().setDepth(897);
    const g = this.liveGfx.clear();
    for (const h of this.horns) h.destroy();
    this.horns = [];
    if (this.swing) return;
    for (const u of this.state.units) {
      if (u.status !== 'ok' || !(u.yielding || (u.civilian && this.hoverUnitId === u.id))) continue;
      const route = escapeRoute(this.state, u);
      if (!route.length) continue;
      const pts = [u.pos, ...route].map((p) => this.tc(p.x, p.y, this.drawH(p)));
      g.lineStyle(3, MARK.edge, 0.5);
      for (let i = 1; i < pts.length; i++) this.dashLine(g, pts[i - 1]!, pts[i]!);
      g.lineStyle(1, MARK.bone, 1);
      for (let i = 1; i < pts.length; i++) this.dashLine(g, pts[i - 1]!, pts[i]!);
      const end = pts[pts.length - 1]!;
      g.fillStyle(MARK.edge, 1).fillCircle(end.x, end.y, 4).fillStyle(MARK.bone, 1).fillCircle(end.x, end.y, 3);
    }
    for (const tw of this.state.twists) {
      if (!tw.announced || tw.fired) continue;
      for (const p of twistTiles(this.state, tw)) {
        const d = this.td(p.x, p.y, this.drawH(p));
        g.lineStyle(2, MARK.edge, 0.8);
        for (let i = 0; i < 4; i++) this.dashLine(g, d[i]!, d[(i + 1) % 4]!, 5, 3);
        for (let i = 0; i < 4; i++) { g.lineStyle(2, i % 2 ? FACTION.court : MARK.bone, 1); this.dashLine(g, d[i]!, d[(i + 1) % 4]!, 4, 4); }
        const c = this.tc(p.x, p.y, this.drawH(p));
        if (this.textures.exists(UI16)) this.horns.push(this.add.image(c.x, c.y - 6, UI16, 'horn').setOrigin(0.5, 1).setDepth(897.5));
      }
    }
  }

  /** Ashford's south edge (§1): a faint bone line along the map border for the whole battle, labelled Escape. */
  private drawEscapeEdge(): void {
    const edges = new Set(this.state.units.filter((u) => u.civilian && u.escapeEdge).map((u) => u.escapeEdge!));
    const { width: w, height: h } = this.state.map;
    for (const e of edges) {
      const dir = LOGICAL[e as 'N'];
      const tiles: Point[] = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!tileAt(this.state.map, { x: x + dir.x, y: y + dir.y })) tiles.push({ x, y });
      const g = this.add.graphics().setDepth(Math.max(...tiles.map((p) => this.dep(p.x, p.y))) * 10 + 1.2);
      this.mapGfx.push(g);
      g.lineStyle(2, MARK.bone, 0.55);
      for (const p of tiles) {
        const d = this.td(p.x, p.y, this.drawH(p));
        const nc = this.tc(p.x + dir.x, p.y + dir.y, this.drawH(p));
        const [a, b] = [...d].sort((m, q) => Math.hypot(m.x - nc.x, m.y - nc.y) - Math.hypot(q.x - nc.x, q.y - nc.y));
        g.lineBetween(a!.x, a!.y, b!.x, b!.y);
      }
      // The label sits just outside the edge, at its middle.
      const mx = dir.x ? (dir.x > 0 ? w - 1 : 0) + dir.x * 0.9 : (w - 1) / 2;
      const my = dir.y ? (dir.y > 0 ? h - 1 : 0) + dir.y * 0.9 : (h - 1) / 2;
      const c = this.tc(mx, my, 0);
      this.mapGfx.push(text(this, c.x, c.y, t('ui.villagers.escapeEdge'), 12, BONE).setOrigin(0.5).setDepth(g.depth + 0.01).setBackgroundColor('#16130f').setPadding(4, 1, 4, 1));
    }
  }

  /** A group woke (§4): banner, and if it's off-screen, look there for 600 ms, then come back. */
  private async onGroupWake(groupId: string): Promise<void> {
    this.banner(t('ui.groups.wakes', { group: groupName(this.battleId, groupId) }), BONE);
    const u = this.state.units.find((x) => x.group === groupId && x.status === 'ok');
    if (!u || !this.offScreen(u.pos)) return;
    const c = this.cameras.main;
    const back = { x: c.scrollX, y: c.scrollY };
    const keep = this.manualCam;
    // Fast enemy turns (▶▶ or held Space) shorten the look too.
    const k = this.ff();
    await this.panToTile(u.pos, 300 / k);
    await this.wait(600 / k);
    await new Promise<void>((r) => this.tweens.add({ targets: c, scrollX: back.x, scrollY: back.y, duration: this.camMs(300 / k), ease: 'Sine.easeInOut', onComplete: () => r() }));
    this.manualCam = keep;
  }

  // Objective plate (§5): one line under the timeline until the first player turn ends; click to jump there.
  private objPlate: Phaser.GameObjects.GameObject[] = [];
  private objPlateGone = false;
  private lastTurnTeam: 'player' | 'enemy' | null = null;

  private buildObjectivePlate(): void {
    this.objPlate = [];
    // UX slice battles §0: on Battles 2 and 3 the plate is live information and stays up all battle.
    const live = slicePlate(this.state, this.battleId);
    if (!live && (!this.state.objectives.length || this.objPlateGone)) return;
    const { w: W } = screenLp();
    const line = live ?? battleText(this.battleId, 'objective.plate') ?? objectiveLine(this.setup, (id) => this.state.units.find((u) => u.id === id)?.name ?? id);
    const r = { x: Math.round(W / 2 - 100), y: 40, w: 200, h: 12 };
    const back = this.add.rectangle(X(r.x), X(r.y), X(r.w), X(r.h), INK.ink, 0.85).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(1000).setInteractive({ useHandCursor: true });
    back.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); this.jumpObjective(); });
    back.on('pointerover', () => this.setHint(live ? sliceRule(this.battleId) ?? line : 'Objective (O): click to look there'));
    back.on('pointerout', () => this.refreshHint());
    const tx = text(this, X(r.x + r.w / 2), X(r.y + r.h / 2), line, 14, BONE).setOrigin(0.5).setDepth(1001);
    this.objPlate = [back, tx];
  }

  /** Rebuild the live plate when its words change (an escape, a fall, the wave). */
  private refreshObjectivePlate(): void {
    const live = slicePlate(this.state, this.battleId);
    if (!live) return;
    const tx = this.objPlate[1] as Phaser.GameObjects.Text | undefined;
    if (tx?.text === live) return;
    const flash = !!tx && /\d/.test(live);
    for (const o of this.objPlate) o.destroy();
    this.buildObjectivePlate();
    // §1: a one-frame bone flash on the count.
    const nt = this.objPlate[1] as Phaser.GameObjects.Text | undefined;
    if (flash && nt) { nt.setTint(0xffffff).setColor('#ffffff'); this.time.delayedCall(80, () => nt.active && nt.setColor(BONE)); }
  }

  private hideObjectivePlate(): void {
    if (slicePlate(this.state, this.battleId)) return;
    this.objPlateGone = true;
    for (const o of this.objPlate) o.destroy();
    this.objPlate = [];
  }

  /** Objective tiles on the board (§5): a bone diamond with a 2 px dark edge. */
  private drawObjectiveMarks(): void {
    for (const p of this.state.objectives.flatMap((o) => o.def.tiles)) {
      const c = this.tc(p.x, p.y, this.drawH(p));
      const g = this.add.graphics().setDepth(this.dep(p.x, p.y) * 10 + 1.15);
      const dia = (r: number) => [{ x: c.x, y: c.y - r / 2 }, { x: c.x + r, y: c.y }, { x: c.x, y: c.y + r / 2 }, { x: c.x - r, y: c.y }];
      g.fillStyle(MARK.edge, 1).fillPoints(dia(10), true);
      g.fillStyle(MARK.bone, 1).fillPoints(dia(7), true);
      this.mapGfx.push(g);
    }
  }

  /** Deploy column for big maps (review of #73): 220 lp down the left inside the safe area, Begin at its foot. */
  private static readonly DEPLOY_COL = { x: 6, w: 220 };

  private drawDeployColumn(order: (VowId | null)[], guests: Set<string>, redraw: () => void, begin: () => void): void {
    const add = <T extends Phaser.GameObjects.GameObject>(o: T) => { this.deployUi.push(o); return o; };
    const { h: H } = screenLp();
    const col = { x: BattleScene.DEPLOY_COL.x, y: SAFE_TOP, w: BattleScene.DEPLOY_COL.w, h: H - SAFE_TOP - 6 };
    const stop = (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => ev.stopPropagation();
    add(this.add.rectangle(X(col.x), X(col.y), X(col.w), X(col.h), INK.ink, 0.96).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(3000).setInteractive()).on('pointerdown', stop);
    add(text(this, X(col.x + 8), X(col.y + 6), t('ui.deploy.title'), 24, BONE).setDepth(3001));
    const sub = add(text(this, X(col.x + 8), X(col.y + 26), t('ui.deploy.subtitle'), 13, INK.dimHex).setDepth(3001).setWordWrapWidth(X(col.w - 16)));
    let y = col.y + 26 + Math.ceil(sub.height / LP) + 8;
    const zones = this.setup.deployZones ?? [];
    for (const u of this.state.units.filter((x) => x.team === 'player' && !x.civilian)) {
      const guest = guests.has(u.id);
      // A squad unit's class is on its class line below; a guest keeps it beside the name.
      const cls = guest || !loadParty().jobs[u.id] ? `  ${CLASSES[u.classId!]?.name ?? ''}` : '';
      add(text(this, X(col.x + 8), X(y), `${u.name}${cls}${guest ? ' (guest)' : ''}`, 14, BONE).setDepth(3001));
      // Zone chip (UX big-maps §5): click to move the unit to the next zone that has room.
      const zone = this.setup.zoneOf?.[u.id] ?? zones[0]?.id ?? '';
      if (zones.length > 1) {
        const chip = add(this.add.rectangle(X(col.x + col.w - 52), X(y - 1), X(44), X(11), INK.ink3, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(3001).setInteractive({ useHandCursor: true }));
        add(text(this, X(col.x + col.w - 30), X(y + 4.5), zone.replace(/^./, (c) => c.toUpperCase()), 14, BONE).setOrigin(0.5).setDepth(3002));
        chip.on('pointerdown', (p: Phaser.Input.Pointer, x: number, yy: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, yy, ev); this.cycleZone(u.id); redraw(); });
        chip.on('pointerover', () => this.setHint(`${u.name}: deploy zone ${zone}. Click for the next zone.`));
      }
      y += 12;
      if (!guest) {
        // UX jobs-camp-save §4: class line and [C] Change class.
        const job = loadParty().jobs[u.id];
        if (job) {
          const params = { className: jobClassName(job.primary), rank: classRank(job, job.primary), secondary: job.secondary ? `${jobClassName(job.secondary)} R${classRank(job, job.secondary)}` : '' };
          add(text(this, X(col.x + 8), X(y), t(job.secondary ? 'ui.jobs.screen.deployClassLine' : 'ui.jobs.screen.deployNoSecondary', params), 13, INK.dimHex).setDepth(3001));
          const cc = add(text(this, X(col.x + col.w - 8), X(y), `C: ${t('ui.jobs.screen.changeClass')}`, 13, INK.dimHex).setOrigin(1, 0).setDepth(3002).setInteractive({ useHandCursor: true }));
          cc.on('pointerover', () => cc.setColor(BONE));
          cc.on('pointerout', () => cc.setColor(INK.dimHex));
          cc.on('pointerdown', (p: Phaser.Input.Pointer, x: number, yy: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, yy, ev); this.openParty('classes', u.id); });
          y += 12;
        }
        const choice = this.vowChoice[u.id] ?? null;
        const btn = add(this.add.rectangle(X(col.x + 8), X(y), X(col.w - 16), X(16), choice ? 0x3b2f12 : INK.ink2).setOrigin(0).setStrokeStyle(X(1), choice ? COLORS.gold : INK.line).setDepth(3001).setInteractive({ useHandCursor: true }));
        const skin = this.skinButton(btn, choice ? 'selected' : 'rest');
        if (skin) add(skin);
        const label = choice ? `${vowName(choice)}: ${t(`ui.vows.${choice}.progress`, vowParams(choice, 0))}` : t('ui.deploy.noVow');
        add(text(this, X(col.x + 14), X(y + 8), label, 14, choice ? '#f5c451' : INK.dimHex).setOrigin(0, 0.5).setDepth(3002));
        btn.on('pointerdown', (p: Phaser.Input.Pointer, x: number, yy: number, ev: Phaser.Types.Input.EventData) => {
          stop(p, x, yy, ev);
          this.vowChoice[u.id] = order[(order.indexOf(choice) + 1) % order.length]!;
          sfx(this, this.vowChoice[u.id] ? 'vow_sworn' : 'ui_back');
          redraw();
        });
        y += 18;
      }
      y += 6;
    }
    const goY = col.y + col.h - 30;
    const chosen = [...new Set(Object.values(this.vowChoice).filter((v): v is VowId => !!v))];
    if (chosen.length) {
      const notes = add(text(this, X(col.x + 8), X(y), chosen.map((v) => `${vowName(v)}: ${t(`ui.vows.${v}.summary`, vowParams(v))} ${t(`ui.vows.${v}.breaks`, vowParams(v))}`).join('\n\n'), 13, INK.dimHex).setDepth(3001).setWordWrapWidth(X(col.w - 16)));
      if (y + notes.height / LP > goY - 4) notes.setVisible(false);
    }
    const go = add(this.add.rectangle(X(col.x + col.w / 2 - 80), X(goY), X(160), X(22), 0x14532d).setOrigin(0).setStrokeStyle(X(1), 0x4ade80).setDepth(3001).setInteractive({ useHandCursor: true }));
    const goSkin = this.skinButton(go, 'primary');
    if (goSkin) add(goSkin);
    add(text(this, X(col.x + col.w / 2), X(goY + 11), t('ui.deploy.begin'), 18).setOrigin(0.5).setDepth(3002));
    buttonSounds(this, go);
    go.on('pointerdown', (p: Phaser.Input.Pointer, x: number, yy: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, yy, ev); begin(); });
    const party = add(text(this, X(col.x + col.w / 2), X(goY - 12), `P: ${t('ui.party.openParty')}`, 14, INK.dimHex).setOrigin(0.5, 0).setDepth(3002).setInteractive({ useHandCursor: true }));
    party.on('pointerdown', (p: Phaser.Input.Pointer, x: number, yy: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, yy, ev); this.openParty(); });
    // Zone labels on the map (UX big-maps §5): a bone label at each zone's centre.
    if (zones.length > 1) for (const z of zones) {
      const c = z.tiles.reduce((a, p) => ({ x: a.x + p.x / z.tiles.length, y: a.y + p.y / z.tiles.length }), { x: 0, y: 0 });
      const h = Math.max(...z.tiles.map((p) => this.drawH(p)));
      const w = this.tc(c.x, c.y, h);
      add(text(this, w.x, w.y + 18, z.id.replace(/^./, (ch) => ch.toUpperCase()), 14, BONE).setOrigin(0.5).setDepth(990).setStroke(DARK, 4));
    }
    this.deployRect = { x: col.x, y: col.y, w: col.w, h: col.h };
  }

  /** [Z] in deploy: the zone the camera last showed. */
  private zoneView = 0;
  /** The deploy column, so the board ignores clicks under it. */
  private deployRect: Rect | null = null;

  /** Deploy → [P] Party (UX ui-revamp §10): the Party screen over the paused battle; placements are kept. */
  private openParty(tab?: 'classes', unit?: string): void {
    if (this.mode.kind !== 'deploy' || this.overlayKind || this.scene.isActive('Party')) return;
    sfx(this, 'ui_click');
    this.events.once(Phaser.Scenes.Events.RESUME, () => this.wearParty());
    this.scene.launch('Party', { from: 'deploy', battle: this.battleId, tab, unit: unit ?? this.state.units.find((x) => x.team === 'player' && !x.civilian)?.id });
    this.scene.pause();
  }

  /** Re-equip the squad from the saved party: stats, HP, gear abilities, pouch and Oathstone. */
  private wearParty(): void {
    const fresh = applyParty(battleSetup(this.battleId), loadParty());
    for (const su of fresh.units) {
      const u = this.state.units.find((x) => x.id === su.id);
      if (!u || u.team !== 'player') continue;
      u.base = { ...su.stats };
      u.hp = su.stats.hp;
      u.abilities = [...su.abilities];
      // Change class at deploy (UX jobs-camp-save §4): the class, its traits and the secondary's actives come with it.
      u.classId = su.classId;
      u.statClass = su.statClass;
      u.traits = [...(su.traits ?? [])];
      if (su.secondary) u.secondary = { ...su.secondary }; else delete u.secondary;
      u.pouch = [...(su.pouch ?? [])];
      if (su.statClass) u.loadout = { ...su.loadout };
      if (su.oathstone) u.oathstone = 'ready'; else delete u.oathstone;
    }
    this.setup = { ...this.setup, units: this.setup.units.map((x) => fresh.units.find((f) => f.id === x.id) ? { ...fresh.units.find((f) => f.id === x.id)!, pos: x.pos, facing: x.facing } : x) };
    this.refresh();
    this.redrawDeploy?.();
  }

  /** Move a squad unit to the next deploy zone with room; everyone is placed again by the role rules. */
  private cycleZone(id: string): void {
    const zones = this.setup.deployZones ?? [];
    const cur = this.setup.zoneOf?.[id] ?? zones[0]?.id;
    for (let k = 1; k < zones.length; k++) {
      const next = zones[(zones.findIndex((z) => z.id === cur) + k) % zones.length]!.id;
      try {
        const setup = battleSetup(this.battleId, { deploy: { ...this.setup.zoneOf, [id]: next } });
        for (const su of setup.units.filter((x) => x.team === 'player')) {
          const u = this.state.units.find((x) => x.id === su.id);
          if (u) { u.pos = { ...su.pos }; u.facing = su.facing; this.placeUnit(u, u.pos); }
        }
        this.setup = { ...this.setup, zoneOf: setup.zoneOf };
        sfx(this, 'ui_click');
        this.frameDeploy(next);
        this.refresh();
        return;
      } catch { /* that zone is full: try the next one */ }
    }
    sfx(this, 'ui_back');
  }

  /** Pan so a deploy zone (default: where the squad stands) sits in the middle of the space right of the column. */
  private frameDeploy(zoneId?: string): void {
    const tiles = zoneId ? this.setup.deployZones?.find((z) => z.id === zoneId)?.tiles ?? [] : this.state.units.filter((u) => u.team === 'player').map((u) => u.pos);
    if (!tiles.length) return;
    const ws = tiles.map((p) => this.tc(p.x, p.y, this.drawH(p)));
    // A small map (no zones) centres the whole board; a big one centres the zone.
    const w = !this.setup.deployZones && !zoneId ? this.mapMiddle() : { x: ws.reduce((a, q) => a + q.x, 0) / ws.length, y: ws.reduce((a, q) => a + q.y, 0) / ws.length - 20 };
    const { w: W, h: H } = screenLp();
    const left = BattleScene.DEPLOY_COL.x + BattleScene.DEPLOY_COL.w;
    const to = this.scrollToScreen(w, X((left + W - SAFE_RIGHT) / 2), X((SAFE_TOP + H - 6) / 2));
    this.tweens.add({ targets: this.cameras.main, scrollX: to.x, scrollY: to.y, duration: this.camMs(250), ease: 'Sine.easeOut' });
  }

  // ---------- map and units ----------

  /** Fills, then the danger hatch, then outlines and marks, all above the tile and below its units. */
  private addOverlays(d0: number): void {
    this.overlays.push(this.add.graphics().setDepth(d0 + 1));
    this.hatches.push(this.add.graphics().setDepth(d0 + 1.1));
    this.lines.push(this.add.graphics().setDepth(d0 + 1.2));
  }

  private drawMap(): void {
    const { map } = this.state;
    this.props = [];
    for (const g of this.mapGfx) g.destroy();
    for (const g of [...this.overlays, ...this.hatches, ...this.lines]) g.destroy();
    this.mapGfx = [];
    this.overlays = [];
    this.hatches = [];
    this.lines = [];
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        const t = tileAt(map, { x, y })!;
        const d0 = this.dep(x, y) * 10;
        if (this.art) {
          this.drawTileArt(x, y, t.bridge ? 'bridge' : t.kind, t.height, d0);
          this.addOverlays(d0);
          continue;
        }
        const g = this.add.graphics().setDepth(d0);
        this.mapGfx.push(g);
        const top = this.td(x, y, t.height);
        const [n, e, s, w] = top as [Vec, Vec, Vec, Vec];
        const drop = t.height * this.iso.step + this.iso.step / 2;
        g.fillStyle(COLORS.tileLeft).fillPoints([w, s, { x: s.x, y: s.y + drop }, { x: w.x, y: w.y + drop }], true);
        g.fillStyle(COLORS.tileRight).fillPoints([s, e, { x: e.x, y: e.y + drop }, { x: s.x, y: s.y + drop }], true);
        const topColor = t.kind === 'water' ? COLORS.water : t.kind === 'ford' || t.bridge ? COLORS.ford : COLORS.tileTop[Math.min(t.height, 3)]!;
        g.fillStyle(topColor).fillPoints(top, true);
        g.lineStyle(1, 0x000000, 0.35).strokePoints([n, e, s, w], true);
        if (t.kind === 'boulder') {
          const c = this.tc(x, y, t.height);
          g.fillStyle(COLORS.boulder).fillEllipse(c.x, c.y - 8, 34, 26);
        }
        this.addOverlays(d0);
      }
    }
    this.drawObjectiveMarks();
    this.drawEscapeEdge();
  }

  private art = false;
  /** Camera C: the projection while the board swings (null at rest, when this.iso is used as before). */
  private swingView: SwingView | null = null;
  /** Tile centre on screen: the rest view, or the swing's yaw while turning. */
  private tc(x: number, y: number, h: number): Vec { return this.swingView ? swingPoint(this.swingView, x, y, h) : tileCenter(this.iso, x, y, h); }
  /** Draw depth of a tile (larger is nearer). */
  private dep(x: number, y: number): number { return this.swingView ? swingDepth(this.swingView, x, y) : depthOf(this.iso, x, y); }
  /** A tile's flat top as [north, east, south, west] screen vertices, at rest or mid-swing. */
  private td(x: number, y: number, h: number): Vec[] {
    const v = this.swingView;
    if (!v) return topDiamond(this.iso, x, y, h);
    const pts = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([dx, dy]) => swingPoint(v, x + dx!, y + dy!, h));
    // Same order as at rest: top, right, bottom, left (clockwise on screen from the topmost vertex).
    const c = pts.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
    const key = (p: Vec) => (((Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI + 90 + 360) % 360);
    return pts.sort((a, b) => key(a) - key(b));
  }
  /** Height v2: px a unit stands below its tile's standing height on that view's shape (Art's feetDy). */
  private feet = new Map<string, number>();
  private heightFrame(name: string): string | undefined { return this.textures.get(HEIGHTS).has(name) ? name : undefined; }
  private frameFeet(name: string, atlas = HEIGHTS): number {
    const f = this.textures.get(atlas).get(name) as Phaser.Textures.Frame & { customData?: { feetDy?: number } };
    return f?.customData?.feetDy ?? 0;
  }
  /** Token height above the tile centre, HP bar included: gray-box token 47 px, 2x sprite 62 px. */
  private get tokenH(): number { return this.art ? 62 : 47; }
  /**
   * Height the art shows a tile at, in levels: the river sits one level below its banks, and units on a
   * ford stand on the stones, feet 14 px below level 0 (Art). Gameplay heights don't change.
   */
  private drawH(p: Point): number {
    const t = tileAt(this.state.map, p);
    if (!t) return 0;
    const feet = (this.feet.get(`${p.x},${p.y}`) ?? 0) / this.iso.step;
    if (!this.art) return t.height;
    if (t.bridge) return t.height - feet;
    return t.kind === 'water' ? -1 : t.kind === 'ford' ? -14 / this.iso.step : t.height - feet;
  }

  /** Stable variant pick from the world tile (rotation doesn't reshuffle the grass). */
  private variant(x: number, y: number, n: number): number { return (x * 7 + y * 3) % n; }

  /** Foam bits in screen space after rotation (Art README): 1 NW, 2 NE, 4 SE, 8 SW, set where land borders the water. */
  /** Screen side bit (NW 1, NE 2, SE 4, SW 8) of a logical grid direction in the current view. */
  private screenBit(d: Vec): number {
    const s = screenDir(this.iso, d);
    return s.y < 0 ? (s.x < 0 ? 1 : 2) : s.x > 0 ? 4 : 8;
  }

  /** Screen bits of the sides whose neighbour passes the test. */
  private sideBits(x: number, y: number, test: (n: Tile | undefined) => boolean): number {
    let m = 0;
    for (const d of Object.values(LOGICAL)) if (test(tileAt(this.state.map, { x: x + d.x, y: y + d.y }))) m |= this.screenBit(d);
    return m;
  }

  private foamMask(x: number, y: number): number {
    let mask = 0;
    for (const d of [{ x: -1, y: 0 }, { x: 1, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 }]) {
      const n = tileAt(this.state.map, { x: x + d.x, y: y + d.y });
      if (!n || n.kind === 'water' || n.kind === 'ford' || n.bridge) continue;
      const s = screenDir(this.iso, d);
      mask |= s.y < 0 ? (s.x < 0 ? 1 : 2) : s.x > 0 ? 4 : 8;
    }
    return mask;
  }

  /** One Mill Ford atlas frame with its top vertex (slabs) or bottom centre (props) at a point. */
  private terrain(frame: string, x: number, y: number, depth: number, prop = false, atlas = TERRAIN): Phaser.GameObjects.Image {
    const img = this.add.image(x, y, atlas, frame).setOrigin(0.5, prop ? 1 : 0).setDepth(depth);
    this.mapGfx.push(img);
    return img;
  }

  /**
   * Mill Ford tiles at 64x32 (Art, B+C): slabs from level -1 up to the tile height, 16 px a level.
   * Water, the ford and the river under the bridge sit one level below the banks; visual only.
   */
  private drawTileArt(x: number, y: number, kind: string, h: number, depth: number): void {
    const top = (lv: number) => { const c = this.tc(x, y, lv); return { x: c.x, y: c.y - this.iso.tileH / 2 }; };
    if (kind === 'water' || kind === 'ford' || kind === 'bridge') {
      const mask = this.foamMask(x, y);
      const frame = kind === 'ford' ? (mask === 0 ? 'ford_00' : mask & 5 ? 'ford_05' : 'ford_10') : `water_${String(mask).padStart(2, '0')}`;
      const w = top(-1);
      this.terrain(frame, w.x, w.y, depth);
      if (kind === 'bridge') {
        // Height v2 (Art height64): the deck axis is the screen axis of logical y; ends half a step above the bank ramp down.
        const axis = [2, 8].includes(this.screenBit(LOGICAL.N)) ? 'v' : 'u';
        const lo = this.sideBits(x, y, (n) => isLowSide(h, n));
        const name = this.heightFrame(`bridge_${axis}_r${String(lo).padStart(2, '0')}`) ?? `bridge_${axis}`;
        const b = top(h);
        this.terrain(name, b.x, b.y, depth + 0.2, false, HEIGHTS);
        this.feet.set(`${x},${y}`, this.frameFeet(name));
      }
      return;
    }
    // Height v2 (Art height64 README, preview_v2.py): pick the shape from the heights and the view.
    const tile = tileAt(this.state.map, { x, y });
    if (tile && this.setup.deployZones && this.textures.exists(FIELD)) { this.drawFieldTile(x, y, tile, depth); return; }
    if (tile && this.battleId in SLICE_BATTLES && this.textures.exists(FIELD) && this.textures.get(FIELD).has('wall_cottage') && this.drawSliceTile(x, y, tile, depth)) return;
    const frac = h % 1 !== 0;
    const low = kind === 'boulder' ? 0 : this.sideBits(x, y, (n) => isLowSide(h, n));
    let km = 0;
    for (const ch of BANKS[this.state.map.id]?.[`${x},${y}`] ?? '') km |= this.screenBit(LOGICAL[ch as 'N']);
    const m = low | km;
    const step = STEPS[this.state.map.id]?.[`${x},${y}`];
    const shaped = frac || m !== 0 || !!step;
    const B = frac ? Math.floor(h) : shaped ? h - 1 : h;
    const wetf = km & 12;
    const slabWet = wetf ? `slab_wet_${String(wetf).padStart(2, '0')}` : null;
    for (let lv = -1; lv <= B; lv++) {
      const p = top(lv);
      if (slabWet && lv <= B) { this.terrain(slabWet, p.x, p.y, depth, false, HEIGHTS); continue; }
      const frame = lv < Math.floor(h) || (shaped && lv === B && !frac) ? 'ground_plain' : `ground_${String(this.variant(x, y, 19)).padStart(2, '0')}`;
      this.terrain(frame, p.x, p.y, depth);
    }
    let feet = 0;
    if (shaped) {
      const fam = frac ? 'lo' : 'hi';
      const mm = String(m).padStart(2, '0');
      let name: string | undefined;
      if (step === 'stone') name = `stone_${fam}`;
      else if (step) name = `stairs_${fam}_${String(this.screenBit(LOGICAL[step])).padStart(2, '0')}`;
      else if (kind === 'boulder') name = frac ? 'lo_00' : undefined;
      else name = (km ? this.heightFrame(`${fam}_${mm}_k${String(km).padStart(2, '0')}`) : undefined) ?? this.heightFrame(`${fam}_${mm}`) ?? `${fam}_00`;
      if (name && this.heightFrame(name)) {
        const p = top(B + 1);
        this.terrain(name, p.x, p.y, depth, false, HEIGHTS);
        feet = this.frameFeet(name);
      }
    }
    this.feet.set(`${x},${y}`, feet);
    const c = this.tc(x, y, h);
    if (kind === 'boulder') this.props.push(this.terrain(['boulder_a', 'boulder_b', 'boulder_c'][this.variant(x, y, 3)]!, c.x, c.y + 10, depth + 0.5, true).setData('tile', { x, y }).setData('dy', 10));
    const prop = this.state.map.id === 'millFord' ? MILL_FORD_PROPS[`${x},${y}`] : undefined;
    if (prop) this.props.push(this.terrain(prop, c.x, c.y + 12, depth + 0.5, true).setData('tile', { x, y }).setData('dy', 12));
    const tile2 = tileAt(this.state.map, { x, y });
    const terr = tile2?.terrain ?? tile2?.kind;
    if (tile2 && terr && ['cottageWall', 'chapelWall', 'fence', 'marsh', 'wellRim'].includes(terr) && !this.textures.get(FIELD)?.has('wall_cottage')) this.drawSliceStandIn(x, y, tile2, terr, depth);
  }

  /** Each connected group of wall tiles stands at one level: the highest walkable height around it (Art, Dec 4). */
  private wallLevels: Map<string, number> | null = null;

  private wallLevel(p: Point): number {
    if (!this.wallLevels || this.wallLevels.get('map') !== this.state.map.width * 1000 + this.state.map.height) {
      const m = new Map<string, number>([['map', this.state.map.width * 1000 + this.state.map.height]]);
      const isX = (q: Point) => tileAt(this.state.map, q)?.kind === 'wall';
      for (const t0 of this.state.map.tiles.map((_, i) => ({ x: i % this.state.map.width, y: Math.floor(i / this.state.map.width) }))) {
        if (!isX(t0) || m.has(key(t0))) continue;
        const grp: Point[] = [], st = [t0], hs: number[] = [];
        m.set(key(t0), 0);
        while (st.length) {
          const a = st.pop()!;
          grp.push(a);
          for (const d of Object.values(LOGICAL)) {
            const n = { x: a.x + d.x, y: a.y + d.y };
            const nt = tileAt(this.state.map, n);
            if (!nt) continue;
            if (isX(n)) { if (!m.has(key(n))) { m.set(key(n), 0); st.push(n); } } else hs.push(Math.floor(nt.height));
          }
        }
        const lv = hs.length ? Math.max(...hs) : 0;
        for (const q of grp) m.set(key(q), lv);
      }
      this.wallLevels = m;
    }
    return this.wallLevels.get(key(p)) ?? 0;
  }

  /** A field64 frame placed at a level, lifted by its drawDy (Art's JSON). */
  private fieldPiece(name: string, x: number, y: number, lv: number, depth: number): Phaser.GameObjects.Image | null {
    if (!this.textures.get(FIELD).has(name)) return null;
    const c = this.tc(x, y, lv);
    const f = this.textures.get(FIELD).get(name) as Phaser.Textures.Frame & { customData?: { drawDy?: number } };
    return this.terrain(name, c.x, c.y - this.iso.tileH / 2 + (f.customData?.drawDy ?? 0), depth, false, FIELD);
  }

  /**
   * Battles 2 and 3 in Art's field64 pieces (height64 README, "field64 additions for battles 2 and 3", preview_slice23.py):
   * cottage and chapel wall blocks, fences, the well rim, marsh, the chapel floor and doors. Returns false for plain tiles.
   */
  private drawSliceTile(x: number, y: number, t: Tile, depth: number): boolean {
    const terr = t.terrain ?? t.kind;
    const slabs = (to: number, plainTop = true) => {
      for (let lv = -1; lv <= to; lv++) {
        const c = this.tc(x, y, lv);
        this.terrain(lv < to || plainTop ? 'ground_plain' : `ground_${String(this.variant(x, y, 19)).padStart(2, '0')}`, c.x, c.y - this.iso.tileH / 2, depth);
      }
    };
    // The screen axis of a run along logical y ('v' or 'u'), per view, as for the bridge deck.
    const axisY = [2, 8].includes(this.screenBit(LOGICAL.N)) ? 'v' : 'u';
    const axisX = axisY === 'v' ? 'u' : 'v';
    const at = (dx: number, dy: number) => tileAt(this.state.map, { x: x + dx, y: y + dy });
    if (t.kind === 'wall') {
      const L = this.wallLevel({ x, y });
      slabs(L);
      // Art (Dec 4): chapel wall beside a door is the low, broken-down frame, so a unit in the doorway shows.
      const byDoor = Object.values(LOGICAL).some((d) => tileAt(this.state.map, { x: x + d.x, y: y + d.y })?.terrain === 'chapelDoor');
      this.fieldPiece(terr === 'chapelWall' ? (byDoor && this.textures.get(FIELD).has('wall_chapel_low') ? 'wall_chapel_low' : 'wall_chapel') : 'wall_cottage', x, y, L, depth + 0.3);
      this.feet.set(`${x},${y}`, 0);
      return true;
    }
    if (t.kind === 'fence') {
      slabs(0, false);
      const alongX = at(-1, 0)?.kind === 'fence' || at(1, 0)?.kind === 'fence';
      const f = this.fieldPiece(`fence_${alongX ? axisX : axisY}`, x, y, 0, depth + 0.3);
      if (f) this.props.push(f.setData('tile', { x, y }).setData('dy', 0));
      this.feet.set(`${x},${y}`, 0);
      return true;
    }
    if (terr === 'wellRim') {
      slabs(1);
      let cc = 0;
      for (const d of Object.values(LOGICAL)) if (tileAt(this.state.map, { x: x + d.x, y: y + d.y })?.terrain === 'wellRim') cc |= this.screenBit(d);
      const name = `well_lo_c${String(cc).padStart(2, '0')}`;
      this.fieldPiece(name, x, y, 2, depth);
      this.feet.set(`${x},${y}`, this.frameFeet(name, FIELD));
      return true;
    }
    if (t.kind === 'marsh') {
      for (let lv = -1; lv < t.height; lv++) this.fieldPiece('marsh_slab', x, y, lv, depth);
      const m = this.sideBits(x, y, (n) => !!n && n.kind !== 'wall' && n.height < t.height);
      const name = m && this.textures.get(FIELD).has(`marsh_hi_${String(m).padStart(2, '0')}`) ? `marsh_hi_${String(m).padStart(2, '0')}` : 'marsh_hi_00';
      this.fieldPiece(name, x, y, t.height, depth);
      this.feet.set(`${x},${y}`, 0);
      return true;
    }
    if (terr === 'chapelDoor') {
      slabs(0);
      this.fieldPiece('floor_hi', x, y, 1, depth);
      const wallsNS = at(0, -1)?.kind === 'wall' || at(0, 1)?.kind === 'wall';
      this.fieldPiece(`door_arch_${wallsNS ? axisY : axisX}`, x, y, 1, depth + 0.3);
      this.feet.set(`${x},${y}`, this.frameFeet('floor_hi', FIELD));
      return true;
    }
    // Saltmarsh's chapel floor: the whole-height-1 tiles inside the walls.
    const f = CHAPEL_FLOOR[this.state.map.id];
    if (f && t.height === 1 && x >= f.x0 && x <= f.x1 && y >= f.y0 && y <= f.y1 && !STEPS[this.state.map.id]?.[`${x},${y}`]) {
      slabs(0);
      this.fieldPiece('floor_hi', x, y, 1, depth);
      this.feet.set(`${x},${y}`, this.frameFeet('floor_hi', FIELD));
      return true;
    }
    return false;
  }

  /**
   * Battles 2 and 3 until Art's tiles land: flat stand-ins drawn in code so walls, fences, the well and the marsh
   * read at a glance. Walls are a block up to the ground around them; fences are two rails on posts.
   */
  private drawSliceStandIn(x: number, y: number, t: Tile, terr: string, depth: number): void {
    const g = this.add.graphics().setDepth(depth + 0.45);
    this.mapGfx.push(g);
    const h = t.height;
    if (terr === 'marsh') {
      g.fillStyle(0x2f4a44, 0.5).fillPoints(this.td(x, y, h), true);
      const c = this.tc(x, y, h);
      g.fillStyle(0x7f9a6a, 0.9);
      for (let i = 0; i < 3; i++) { const v = this.variant(x * 7 + i, y * 3 + i, 9); g.fillRect(c.x - 16 + v * 4, c.y - 6 + i * 3, 1, 6); }
      if (this.variant(x, y, 3) === 0 && this.textures.get(TERRAIN).has('reeds_a')) this.props.push(this.terrain(['reeds_a', 'reeds_b', 'reeds_c'][this.variant(y, x, 3)]!, c.x, c.y + 6, depth + 0.5, true).setData('tile', { x, y }).setData('dy', 6));
      return;
    }
    if (terr === 'wellRim') {
      const c = this.tc(x, y, h);
      g.fillStyle(0x5e5a53, 1).fillEllipse(c.x, c.y, 26, 13).fillStyle(0x1c2630, 1).fillEllipse(c.x, c.y, 18, 8);
      return;
    }
    if (terr === 'fence') {
      const d = this.td(x, y, h);
      g.lineStyle(2, 0x3a2a1c, 1);
      const rail = (a: Vec, b: Vec, up: number) => g.lineBetween(a.x, a.y - up, b.x, b.y - up);
      // Rails along the tile's long diagonal (west to east corner) and posts at the corners.
      for (const up of [7, 13]) rail(d[3]!, d[1]!, up);
      g.lineStyle(1, 0x9a7650, 1);
      for (const up of [7, 13]) rail(d[3]!, d[1]!, up - 1);
      for (const p of [d[3]!, this.tc(x, y, h), d[1]!]) { g.fillStyle(0x3a2a1c, 1).fillRect(p.x - 2, p.y - 17, 4, 17); g.fillStyle(0x9a7650, 1).fillRect(p.x - 1, p.y - 16, 2, 15); }
      return;
    }
    // Walls: a block from the tile up to the highest open ground beside it (at least one level).
    const ns = Object.values(LOGICAL).map((dd) => tileAt(this.state.map, { x: x + dd.x, y: y + dd.y })).filter((n): n is Tile => !!n && n.kind !== 'wall');
    const top = Math.max(h + 1, ...ns.map((n) => n.height));
    const lo = this.td(x, y, h), hi = this.td(x, y, top);
    const stone = terr === 'chapelWall';
    const [cTop, cL, cR] = stone ? [0xa29d92, 0x77736a, 0x5e5a53] : [0x8f7452, 0x6b5640, 0x564432];
    g.fillStyle(cL, 1).fillPoints([hi[3]!, hi[2]!, lo[2]!, lo[3]!], true);
    g.fillStyle(cR, 1).fillPoints([hi[2]!, hi[1]!, lo[1]!, lo[2]!], true);
    g.fillStyle(cTop, 1).fillPoints(hi, true);
    g.lineStyle(1, 0x16130f, 0.8).strokePoints(hi, true).lineBetween(hi[2]!.x, hi[2]!.y, lo[2]!.x, lo[2]!.y);
  }

  /**
   * Field maps (Art's field64 README, Dec 3): sides come from neighbours. Low side: for an n.5 tile any lower
   * neighbour, for a whole tile one exactly half a step lower (water and ford count as −1, a bridge as 1, X never).
   * Wet: a low side onto water or ford. Fringe (road): a side whose neighbour isn't road or bridge.
   */
  private drawFieldTile(x: number, y: number, t: Tile, depth: number): void {
    const map = this.state.map;
    const top = (lv: number) => { const c = this.tc(x, y, lv); return { x: c.x, y: c.y - this.iso.tileH / 2 }; };
    const isX = (n: Tile | undefined) => !!n && n.kind === 'wall';
    const hOf = (n: Tile) => (n.kind === 'water' || n.kind === 'ford' ? -1 : n.bridge ? 1 : n.height);
    const terr = t.terrain ?? '';
    // X tiles sit at the height of their highest non-X neighbour.
    let h = t.height;
    if (isX(t)) {
      const ns = Object.values(LOGICAL).map((d) => tileAt(map, { x: x + d.x, y: y + d.y })).filter((n): n is Tile => !!n && !isX(n) && n.kind !== 'water');
      h = ns.length ? Math.max(...ns.map((n) => n.height)) : 0;
    }
    const frac = h % 1 !== 0;
    const lowTo = (n: Tile | undefined) => !!n && !isX(n) && (frac ? hOf(n) < h : hOf(n) === h - 0.5);
    const m = this.sideBits(x, y, lowTo);
    const km = this.sideBits(x, y, (n) => lowTo(n) && (n!.kind === 'water' || n!.kind === 'ford'));
    const road = !!t.road && !t.bridge;
    const forest = /tree/i.test(terr);
    const weir = /weir/i.test(terr);
    const rubble = isX(t) && /ruin/i.test(terr);
    const capped = road || forest || weir || rubble;
    const shaped = capped || frac || m !== 0;
    const B = frac ? Math.floor(h) : shaped ? h - 1 : h;
    const wetf = km & 12;
    const slabWet = wetf ? `slab_wet_${String(wetf).padStart(2, '0')}` : null;
    for (let lv = -1; lv <= B; lv++) {
      const p = top(lv);
      if (weir) { this.terrain('weir_slab', p.x, p.y, depth, false, FIELD); continue; }
      if (slabWet) { this.terrain(slabWet, p.x, p.y, depth, false, HEIGHTS); continue; }
      const plain = lv < Math.floor(h) || (shaped && lv === B && !frac);
      const img = this.terrain(plain ? 'ground_plain' : `ground_${String(this.variant(x, y, 19)).padStart(2, '0')}`, p.x, p.y, depth);
      // Hollow Road's fort wall: normal ground until the palisade prop arrives; tinted dark so it reads as blocked.
      if (!plain && isX(t)) img.setTint(0x8a8478);
    }
    let feet = 0;
    if (shaped) {
      const fam = frac ? 'lo' : 'hi';
      const mm = String(m).padStart(2, '0');
      let name: string | undefined, atlas = FIELD;
      if (road) {
        const f = this.sideBits(x, y, (n) => !!n && !n.road && !n.bridge);
        name = `road_${fam}_${mm}_f${String(f).padStart(2, '0')}`;
        if (!this.textures.get(FIELD).has(name)) name = `road_${fam}_${mm}_f00`;
      } else if (forest) name = `forest_${fam}_${mm}`;
      else if (weir) name = 'weir_lo';
      else if (rubble) name = `rubble_${fam}`;
      else {
        atlas = HEIGHTS;
        name = (km ? this.heightFrame(`${fam}_${mm}_k${String(km).padStart(2, '0')}`) : undefined) ?? this.heightFrame(`${fam}_${mm}`) ?? `${fam}_00`;
      }
      if (name && this.textures.get(atlas).has(name)) {
        const p = top(B + 1);
        this.terrain(name, p.x, p.y, depth, false, atlas);
        feet = this.frameFeet(name, atlas);
      }
    }
    this.feet.set(`${x},${y}`, feet);
    const c = this.tc(x, y, h);
    if (forest) this.props.push(this.terrain((['pine_a', 'pine_b'] as const)[this.variant(x, y, 2)]!, c.x, c.y + 12, depth + 0.5, true).setData('tile', { x, y }).setData('dy', 12));
    if (t.kind === 'boulder') this.props.push(this.terrain(['boulder_a', 'boulder_b', 'boulder_c'][this.variant(x, y, 3)]!, c.x, c.y + 10, depth + 0.5, true).setData('tile', { x, y }).setData('dy', 10));
  }

  private makeUnitView(u: Unit): UnitView {
    const root = this.add.container(0, 0);
    const body = this.add.graphics();
    const nub = this.add.graphics();
    const glyph = text(this, 0, -22, glyphFor(u), 14, '#111318').setOrigin(0.5);
    const hp = this.add.graphics();
    const sigil = this.add.graphics();
    const sigilText = text(this, -14, -68, '', 12, '#111318').setOrigin(0.5);
    root.add([nub, body, glyph, hp]);
    let sprite: Phaser.GameObjects.Sprite | null = null;
    let weapon: Phaser.GameObjects.Sprite | Phaser.GameObjects.Image | null = null;
    const badge: Phaser.GameObjects.Text | null = null;
    const silhouette: Phaser.GameObjects.Sprite[] = [];
    if (this.art) {
      // Art's 48x64 units (B+C), feet on the tile centre; weapons are part of the frame.
      const frame = `${unit48(u)}_se_idle0`;
      sprite = this.add.sprite(0, 0, UNITS48, frame).setOrigin(UNIT48_ORIGIN.x, UNIT48_ORIGIN.y);
      // Outline (UX v2.2): copies offset 1 px each way, tinted; 2 px for active and target is drawn by a second ring.
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-2, 0], [2, 0], [0, -2], [0, 2]]) {
        silhouette.push(this.add.sprite(dx!, dy!, UNITS48, frame).setOrigin(UNIT48_ORIGIN.x, UNIT48_ORIGIN.y).setVisible(false));
      }
      // Ring under the feet, then the outline copies, then the body (nub, body, outline, sprite, glyph, hp).
      root.addAt(silhouette, 2);
      root.addAt(sprite, 2 + silhouette.length);
      glyph.setVisible(false);
    }
    const marker = this.add.graphics();
    root.add(marker);
    const outline = this.add.graphics().setDepth(898);
    // Art's 26x26 vow sigils (UX v2.3), between the leader line and the pips.
    const sigilImg = this.art ? this.add.image(0, 0, SIGILS, 'sigil_intact').setVisible(false) : null;
    const sigilPips = this.add.graphics();
    const sigilRoot = this.add.container(0, 0, [sigil, ...(sigilImg ? [sigilImg] : []), sigilPips, sigilText]).setDepth(899);
    sigilRoot.setData('pips', sigilPips);
    const over = this.add.container(0, 0);
    // Outline copies stay with the body (they hide with it); the ring and ▼ move to the over layer.
    if (this.art) { root.remove([body, marker]); over.add([body, marker]); }
    const view = { root, body, glyph, hp, nub, sigil, sigilText, outline, sigilRoot, sprite, weapon, badge, silhouette, sigilImg, marker, over };
    this.placeUnit(u, u.pos, view);
    return view;
  }

  private placeUnit(u: Unit, p: Point, view = this.views.get(u.id)): void {
    if (!view) return;
    const c = this.tc(p.x, p.y, this.drawH(p));
    // The body stays depth-sorted; its ring, outline and ▼ draw above higher ground in front (UX v2.2 §7).
    const own = this.dep(p.x, p.y) * 10;
    const front = this.frontDepth(p);
    view.root.setPosition(c.x, c.y).setDepth(own + 5);
    view.over.setData('depth', front === own ? own + 4.9 : front + 3);
    this.syncOver(view);
    view.outline.setPosition(c.x, c.y);
    view.sigilRoot.setPosition(c.x, c.y);
  }

  /** Show a unit's pose from Art's atlas, facing its current direction on screen (sw and nw mirror se and ne). */
  private pose(u: Unit, v: UnitView, p: 'idle' | 'walk' | 'attack' | 'dead' | 'damage' | 'downed', dir?: Vec): void {
    if (!v.sprite) return;
    const { f, flip } = face(dir ?? screenDir(this.faceIso(), DIRS[u.facing]));
    const base = `${unit48(u)}_${f.toLowerCase()}`;
    v.sprite.setFlipX(flip);
    switch (p) {
      case 'walk': v.sprite.play(`${base}_walk`, true); break;
      case 'attack': v.sprite.play(`${base}_attack`); break;
      case 'dead': v.sprite.play(`${base}_death`); break;
      case 'damage': v.sprite.stop().setFrame(`${base}_hurt0`); break;
      case 'downed': v.sprite.stop().setFrame(`${base}_downed0`); break;
      default:
        // Idle breathes on two frames; keep its phase if it's already playing this facing.
        if (v.sprite.anims.currentAnim?.key !== `${base}_idle` || !v.sprite.anims.isPlaying) v.sprite.play(`${base}_idle`);
    }
  }

  /** Team ring (UX v2.2): 40x20 px, 3 px with dark inner and bone outer edges; squad solid, Oathcourt in 4 arcs; a facing notch. */
  private drawRing(u: Unit, v: UnitView): void {
    const g = v.body;
    // UX slice battles §1: villagers wear a neutral bone ring, so they never read as squad or foe.
    const col = u.civilian ? BONE_EDGE : u.team === 'player' ? FACTION.squad : FACTION.court;
    const rx = 20, ry = 10;
    const arc = (a0: number, a1: number, w: number, c: number, grow = 0) => {
      const pts: Phaser.Math.Vector2[] = [];
      for (let i = 0; i <= 16; i++) { const a = a0 + ((a1 - a0) * i) / 16; pts.push(new Phaser.Math.Vector2(Math.cos(a) * (rx + grow), Math.sin(a) * (ry + grow))); }
      g.lineStyle(w, c, 1).strokePoints(pts, false);
    };
    // §2: a yielding foe's ring is dashed (about 4 px on, 3 off) instead of the court's four arcs.
    const dash = (Math.PI * 2) / 14;
    const spans: [number, number][] = u.yielding && u.status === 'ok'
      ? Array.from({ length: 14 }, (_, i): [number, number] => [i * dash, i * dash + dash * (4 / 7)])
      : u.team === 'player'
      ? [[0, Math.PI * 2]]
      // Gaps at E, S, W, N. The ellipse is flat, so the E/W gaps need a wider angle to show the same size.
      : [0, 1, 2, 3].map((q) => [q * (Math.PI / 2) + (q % 2 ? 0.25 : 0.55), (q + 1) * (Math.PI / 2) - (q % 2 ? 0.55 : 0.25)]);
    // UX v2.2: 3 px team colour, 1 px dark edge inside, 1 px bone edge outside (always on, even over water).
    if (!u.civilian) for (const [a0, a1] of spans) arc(a0, a1, 1, BONE_EDGE, 2);
    for (const [a0, a1] of spans) arc(a0, a1, 1, MARK.edge, -2);
    for (const [a0, a1] of spans) arc(a0, a1, 3, col);
    if (u.status !== 'ok') return;
    const d = screenDir(this.faceIso(), DIRS[u.facing]);
    const len = Math.hypot(d.x, d.y) || 1;
    const n = { x: d.x / len, y: d.y / len };
    const rim = { x: n.x * rx, y: n.y * ry };
    const tip = { x: rim.x + n.x * 8, y: rim.y + n.y * 6 };
    const side = { x: -n.y * 6, y: n.x * 6 };
    g.fillStyle(MARK.edge, 1).fillTriangle(tip.x + n.x * 2, tip.y + n.y * 2, rim.x + side.x * 1.4, rim.y + side.y * 1.4, rim.x - side.x * 1.4, rim.y - side.y * 1.4);
    g.fillStyle(col, 1).fillTriangle(tip.x, tip.y, rim.x + side.x, rim.y + side.y, rim.x - side.x, rim.y - side.y);
  }

  /**
   * Director (QA on #49): a prop drops to 40% while any unit, downed included, stands on a tile drawn
   * behind it and the unit's body overlaps the prop on screen. Checked every frame, so walks and turns follow.
   */
  private fadeProps(): void {
    if (!this.props.length) return;
    const bodies = this.state.units.filter((u) => u.status !== 'lost').map((u) => {
      const v = this.views.get(u.id);
      const x = v ? v.root.x : 0, y = v ? v.root.y : 0;
      const r = u.status === 'downed' ? new Phaser.Geom.Rectangle(x - 24, y - 24, 48, 28) : new Phaser.Geom.Rectangle(x - 16, y - 56, 32, 58);
      return { d: this.dep(u.pos.x, u.pos.y), r };
    });
    for (const img of this.props) {
      const t = img.getData('tile') as Point;
      const d = this.dep(t.x, t.y);
      const b = img.getBounds();
      const behind = bodies.some((o) => o.d < d && Phaser.Geom.Intersects.RectangleToRectangle(o.r, b));
      img.setAlpha(behind ? 0.4 : 1);
    }
  }

  /** The over layer follows the body's position, fade and visibility (tweens move only the body). */
  private syncOver(v: UnitView): void {
    v.over.setPosition(v.root.x, v.root.y).setAlpha(v.root.alpha).setVisible(v.root.visible);
    const d = v.over.getData('depth') as number | undefined;
    v.over.setDepth(this.tweens.isTweening(v.root) ? v.root.depth - 0.1 : d ?? v.root.depth - 0.1);
  }

  /** Keep the outline copies on the body's current texture, frame and flip. */
  private syncSilhouette(v: UnitView): void {
    if (!v.sprite || !v.silhouette[0]?.visible) return;
    for (const s of v.silhouette) {
      if (!s.visible) continue;
      if (s.frame.name !== v.sprite.frame.name) s.setFrame(v.sprite.frame.name);
      s.setFlipX(v.sprite.flipX);
    }
  }

  update(time: number, delta: number): void {
    this.flushBarks();
    this.edgeScroll(time, delta);
    this.updateMinimap();
    this.updateOffMarks();
    const draw = this.targetMark?.getData('draw') as ((c: number) => void) | null;
    if (draw) {
      const f = settings().reduceMotion ? 1 : Math.floor(time / 125) % CURSOR.pulse.length; // ~8 fps; Reduce motion holds one colour
      if (this.targetMark.getData('frame') !== f) { this.targetMark.setData('frame', f); draw(CURSOR.pulse[f]!); }
    }
    const bob = Math.floor(time / 400) % 2 ? -2 : 0; // active ▼: 2 frames, 400 ms (UX §4)
    this.fadeProps();
    for (const v of this.views.values()) {
      this.syncOver(v);
      this.syncSilhouette(v);
      v.marker.setY(v.marker.getData('bob') ? bob : 0);
      // QA on #61: mid-swing the board can pass under the timeline; keep the ▼ from showing through it.
      if (this.swingView) {
        const top = this.toScreen({ x: v.over.x, y: v.over.y + v.marker.y - (this.tokenH + 15) });
        // Hidden under the timeline band, or under the target card while it shows (UX ui-revamp §3).
        const lx = top.x / layoutScale() / LP, ly = top.y / layoutScale() / LP;
        const r = this.targetRect;
        const underCard = this.cardShown && lx >= r.x && lx <= r.x + r.w && ly >= r.y - 6 && ly <= r.y + r.h;
        v.marker.setVisible(ly >= SAFE_TOP && !underCard);
      } else if (!v.marker.visible) v.marker.setVisible(true);
    }
  }

  private drawUnit(u: Unit): void {
    const v = this.views.get(u.id);
    if (!v) return;
    if (u.status === 'lost' && u.fled) {
      // §1-2: an escape fades out (see react 'fled'); no death animation.
      v.outline.clear(); v.body.clear(); v.hp.clear(); v.marker.clear();
      return;
    }
    if (u.status === 'lost') {
      // Death animation (#20): sink and fade out over ~400 ms, then leave the board.
      v.outline.clear();
      if (v.root.visible && !this.tweens.isTweening(v.root)) {
        if (v.sprite) {
          // Death: hurt frame, then the three death frames, then fade out.
          v.body.clear(); v.hp.clear(); v.nub.clear(); v.badge?.setVisible(false);
          this.pose(u, v, 'damage');
          this.time.delayedCall(200, () => this.pose(u, v, 'dead'));
          this.tweens.add({ targets: v.root, alpha: 0, duration: 400, delay: 550, onComplete: () => v.root.setVisible(false) });
        } else {
          this.tweens.add({ targets: v.root, alpha: 0, y: v.root.y + 10, duration: 400, delay: 250, onComplete: () => v.root.setVisible(false) });
        }
      }
      return;
    }
    v.root.setVisible(true).setAlpha(1);
    v.outline.clear();
    const edge = u.team === 'player' ? COLORS.player : COLORS.enemy;
    // Occlusion outline (UX §2), only when higher ground in front can hide the unit (QA #44), sized to the token.
    if (!v.sprite) {
      const h = this.tokenH;
      if (u.status === 'downed') v.outline.lineStyle(2, edge, 0.6).strokeEllipse(0, -4, 30, 12);
      else v.outline.lineStyle(2, edge, 0.45).strokeRoundedRect(-16, -h, 32, h - 2, 5);
    }
    const color = u.status === 'downed' ? COLORS.downed : u.team === 'player' ? COLORS.player : COLORS.enemy;
    const active = this.state.activeId === u.id;
    const lit = this.hoverUnitId === u.id;
    v.body.clear();
    if (v.sprite) {
      // Faction ring under the feet (Director): crimson for the Oathcourt, steel blue for the squad,
      // 2 art px thick, about 20x8 art px. Gold outer ring for the active unit, pale for hover.
      this.drawRing(u, v);
      // UX big-maps §4: a sleeping unit's ring at 60%.
      v.body.setAlpha(isAsleep(this.state, u) ? 0.6 : 1);
      this.pose(u, v, u.status === 'downed' ? 'downed' : 'idle');
      // Sprite outline (UX §4): the selected target in red-orange wins over hover in bone.
      const sel = this.mode.kind === 'target' ? this.mode.selected : undefined;
      const targeted = !!sel && samePoint(sel, u.pos);
      const tint = targeted ? MARK.target : lit || active || this.hiddenByTerrain(u.pos) ? MARK.bone : null;
      // UX v2.2: 1 px outline on hover, 2 px on the active unit and the selected target.
      const wide = targeted || active;
      v.silhouette.forEach((s, i) => s.setVisible(tint !== null && u.status === 'ok' && (i < 4 || wide)).setTintFill(tint ?? 0xffffff));
      this.syncSilhouette(v);
      v.marker.clear();
      if (u.status === 'ok' && (targeted || active)) {
        const y = -(this.tokenH + 14);
        const col = targeted ? MARK.target : MARK.bone;
        // ▼ 12x8 px (UX v2.2) with a 1 px dark edge.
        v.marker.fillStyle(MARK.edge, 1).fillTriangle(-7, y - 1, 7, y - 1, 0, y + 9);
        v.marker.fillStyle(col, 1).fillTriangle(-6, y, 6, y, 0, y + 8);
      }
      v.marker.setData('bob', active && !targeted);
    } else if (u.status === 'downed') {
      v.body.fillStyle(color).fillEllipse(0, -4, 30, 12);
      v.glyph.setY(-4).setText('☠');
    } else {
      v.body.fillStyle(color).fillRoundedRect(-13, -38, 26, 36, 5);
      v.body.lineStyle(active || lit ? 3 : 1, active ? COLORS.gold : lit ? COLORS.hover : 0x000000, 1).strokeRoundedRect(-13, -38, 26, 36, 5);
      v.glyph.setY(-20).setText(glyphFor(u));
    }
    v.nub.clear();
    if (u.status === 'ok' && !v.sprite) {
      const d = screenDir(this.faceIso(), DIRS[u.facing]);
      v.nub.fillStyle(0xffffff, 0.9).fillTriangle(d.x * 22, d.y * 22, d.x * 10 - d.y * 8, d.y * 10 + d.x * 4, d.x * 10 + d.y * 8, d.y * 10 - d.x * 4);
    }
    this.drawSigil(u, v);
    v.hp.clear();
    if (u.status !== 'ok') return;
    const frac = Math.max(0, u.hp / u.base.hp);
    const hy = -(this.tokenH - 1);
    if (v.sprite) {
      // UX v2.2: 40x6 px with a 1 px dark edge, filled in the team colour.
      v.hp.fillStyle(MARK.edge, 1).fillRect(-21, hy - 1, 42, 8);
      v.hp.fillStyle(0x3a3631, 1).fillRect(-20, hy, 40, 6);
      v.hp.fillStyle(u.civilian ? 0xb5ac97 : u.team === 'player' ? FACTION.squadHp : FACTION.court, 1).fillRect(-20, hy, Math.round(40 * frac), 6);
      this.drawFlag(u, v, hy);
      return;
    }
    v.hp.fillStyle(0x000000, 0.7).fillRect(-15, hy, 30, 5);
    v.hp.fillStyle(frac > 0.5 ? 0x4ade80 : frac > 0.25 ? 0xfacc15 : 0xef4444).fillRect(-15, hy, 30 * frac, 5);
  }

  /** §2: a white flag over a yielding foe's head (Art's status_yielding), above its HP bar. */
  private drawFlag(u: Unit, v: UnitView, hy: number): void {
    let flag = v.root.getData('flag') as Phaser.GameObjects.Image | undefined;
    if (!u.yielding) { flag?.setVisible(false); return; }
    if (!flag) {
      if (!this.textures.exists(UI16)) return;
      flag = this.add.image(0, 0, UI16, 'status_yielding').setOrigin(0.5, 1);
      v.root.add(flag);
      v.root.setData('flag', flag);
    }
    flag.setPosition(0, hy - 3).setVisible(true);
  }

  /**
   * Depth base for things on p that must stay visible: above any higher tile in front that can cover p
   * (its terrain, bridge, props and overlay), but below units standing on that tile.
   */
  private frontDepth(p: Point): number {
    const d = this.dep(p.x, p.y);
    const h = heightAt(this.state.map, p);
    let best = d * 10;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const q = { x: p.x + dx, y: p.y + dy };
      const dq = this.dep(q.x, q.y);
      if ((dx || dy) && Math.abs(dx) + Math.abs(dy) <= 2 && tileAt(this.state.map, q) && dq > d && heightAt(this.state.map, q) > h) best = Math.max(best, dq * 10 + 1);
    }
    return best;
  }

  /** True when a tile drawn in front of p (within 2 tiles) stands higher, so it can cover a unit on p. */
  private hiddenByTerrain(p: Point): boolean {
    const d = this.dep(p.x, p.y);
    const h = heightAt(this.state.map, p);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const q = { x: p.x + dx, y: p.y + dy };
      if ((dx || dy) && Math.abs(dx) + Math.abs(dy) <= 2 && tileAt(this.state.map, q) && this.dep(q.x, q.y) > d && heightAt(this.state.map, q) > h) return true;
    }
    return false;
  }

  /** Sigil boxes placed in the current refresh, in world space. */
  private placedSigils: Phaser.Geom.Rectangle[] = [];

  private sigilSpot(u: Unit): Vec {
    const base = u.status === 'downed' ? -26 : -(this.tokenH + 21);
    const candidates: Vec[] = [{ x: -14, y: base }, { x: 14, y: base }, { x: 0, y: base - 6 }, { x: -24, y: base + 6 }, { x: 24, y: base + 6 }, { x: -33, y: base + 12 }, { x: 33, y: base + 12 }, { x: 0, y: base - 26 }];
    const me = this.tc(u.pos.x, u.pos.y, this.drawH(u.pos));
    const others = this.state.units.filter((o) => o.id !== u.id && o.status !== 'lost').map((o) => {
      const c = this.tc(o.pos.x, o.pos.y, this.drawH(o.pos));
      const dx = c.x - me.x;
      const dy = c.y - me.y;
      // Token body plus HP bar (or the flat downed marker), relative to this unit.
      return o.status === 'downed' ? new Phaser.Geom.Rectangle(dx - 15, dy - 10, 30, 12) : new Phaser.Geom.Rectangle(dx - 15, dy - this.tokenH, 30, this.tokenH);
    });
    // Other units' placed sigils, moved into this unit's local space.
    for (const q of this.placedSigils) others.push(new Phaser.Geom.Rectangle(q.x - me.x, q.y - me.y, q.width, q.height));
    const box = (p: Vec) => new Phaser.Geom.Rectangle(p.x - 14, p.y - 14, 28, 36); // diamond plus pips
    const overlap = (p: Vec) => others.reduce((sum, r) => {
      const i = Phaser.Geom.Rectangle.Intersection(r, box(p));
      return sum + (i.width > 0 && i.height > 0 ? i.width * i.height : 0);
    }, 0);
    // First free spot; if none is free (4+ units packed round one tile), the one covering least.
    const spot = candidates.find((p) => overlap(p) === 0) ?? candidates.reduce((a, b) => (overlap(b) < overlap(a) ? b : a));
    const b = box(spot);
    this.placedSigils.push(new Phaser.Geom.Rectangle(b.x + me.x, b.y + me.y, b.width, b.height));
    return spot;
  }

  /** Vow sigil (UX board 4): gold while intact or kept, cracked violet when broken, dim when frozen or lapsed. */
  /** Move range outer boundary (UX v2.2): 1 px dark on the edge, 1 px bone just outside it. */
  private rangeEdge(tiles: Point[]): void {
    const set = new Set(tiles.map(key));
    for (const p of tiles) {
      const g = this.lines[p.y * this.state.map.width + p.x];
      if (!g) continue;
      for (const [a, b, o] of this.outerEdges(p, set)) {
        g.lineStyle(1, BONE_EDGE, 1).lineBetween(a.x + o.x, a.y + o.y, b.x + o.x, b.y + o.y);
        g.lineStyle(1, MARK.edge, 1).lineBetween(a.x, a.y, b.x, b.y);
      }
    }
  }

  /** Screen edges of tile p whose neighbour is outside `set`, with the outward unit offset. */
  private outerEdges(p: Point, set: Set<string>): [Vec, Vec, Vec][] {
    const [n, e, s, w] = this.td(p.x, p.y, this.drawH(p)) as [Vec, Vec, Vec, Vec];
    const out: [Vec, Vec, Vec][] = [];
    for (const d of [{ x: -1, y: 0 }, { x: 1, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 }]) {
      if (set.has(key({ x: p.x + d.x, y: p.y + d.y }))) continue;
      const sd = screenDir(this.iso, d);
      const [a, b] = sd.y < 0 ? (sd.x < 0 ? [w, n] : [n, e]) : sd.x > 0 ? [e, s] : [s, w];
      out.push([a, b, { x: Math.sign(sd.x), y: Math.sign(sd.y) }]);
    }
    return out;
  }

  /** Danger region boundary (UX slice §1): 2 px #A33A26, 1 px dark just outside; never bone. */
  private dangerEdge(tiles: Point[], alpha: number): void {
    const set = new Set(tiles.map(key));
    for (const p of tiles) {
      const g = this.lines[p.y * this.state.map.width + p.x];
      if (!g) continue;
      for (const [a, b, o] of this.outerEdges(p, set)) {
        g.lineStyle(1, MARK.edge, alpha).lineBetween(a.x + o.x * 1.5, a.y + o.y * 1.5, b.x + o.x * 1.5, b.y + o.y * 1.5);
        g.lineStyle(2, DANGER, alpha).lineBetween(a.x, a.y, b.x, b.y);
      }
    }
  }

  /**
   * Danger hatch on one tile top (UX slice §1): stripes running down-right at 45 degrees, 8 px apart in
   * world space so they line up across tiles; 2 px #A33A26 at 85% with a 1 px bone line at 50% below it.
   */
  private hatch(p: Point, alpha: number): void {
    const g = this.hatches[p.y * this.state.map.width + p.x];
    if (!g) return;
    const d = this.td(p.x, p.y, this.drawH(p));
    const xs = d.map((q) => q.x), ys = d.map((q) => q.y);
    const lo = Math.min(...ys) - Math.max(...xs), hi = Math.max(...ys) - Math.min(...xs);
    const clip = (k: number): [Vec, Vec] | null => {
      // Line y = x + k against the diamond's four edges.
      const hits: Vec[] = [];
      for (let i = 0; i < 4; i++) {
        const a = d[i]!, b = d[(i + 1) % 4]!;
        const den = (b.y - a.y) - (b.x - a.x);
        if (Math.abs(den) < 1e-9) continue;
        const t = (a.x + k - a.y) / den;
        if (t >= 0 && t <= 1) hits.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
      if (hits.length < 2) return null;
      hits.sort((m, n) => m.x - n.x);
      return [hits[0]!, hits[hits.length - 1]!];
    };
    for (let k = Math.ceil(lo / 8) * 8; k <= hi; k += 8) {
      const red = clip(k), bone = clip(k + 1.5);
      if (bone) g.lineStyle(1, BONE_EDGE, 0.5 * alpha).lineBetween(bone[0].x, bone[0].y, bone[1].x, bone[1].y);
      if (red) g.lineStyle(2, DANGER, 0.85 * alpha).lineBetween(red[0].x, red[0].y, red[1].x, red[1].y);
    }
  }

  /** Dashed 1 px tile outline (UX slice §2: a hovered enemy's move tiles), 4 on, 3 off. */
  private dashed(p: Point): void {
    const g = this.lines[p.y * this.state.map.width + p.x];
    if (!g) return;
    const d = this.td(p.x, p.y, this.drawH(p));
    g.lineStyle(1, DANGER, 1);
    for (let i = 0; i < 4; i++) {
      const a = d[i]!, b = d[(i + 1) % 4]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let s0 = 0; s0 < len; s0 += 7) {
        const s1 = Math.min(len, s0 + 4);
        g.lineBetween(a.x + ((b.x - a.x) * s0) / len, a.y + ((b.y - a.y) * s0) / len, a.x + ((b.x - a.x) * s1) / len, a.y + ((b.y - a.y) * s1) / len);
      }
    }
  }

  /** The danger zone for the current state, recomputed only when units or cooldowns change. */
  private danger(): { tiles: Point[]; reaches: Reach[] } {
    const sig = this.state.units.map((u) => `${u.id}:${u.pos.x},${u.pos.y}:${u.status}:${JSON.stringify(u.cooldowns)}:${u.modifiers.length}:${u.moraleMove}`).join('|');
    const awake = Object.values(this.state.groups).map((g) => +g.awake).join('');
    if (this.dangerCache?.sig !== sig + awake) {
      // UX big-maps §4: the zone counts awake enemies only; a sleeper's reach shows only while it's hovered.
      const zone = dangerZone(this.state);
      const tiles = new Map<string, Point>();
      for (const r of zone.reaches) if (!isAsleep(this.state, getUnit(this.state, r.unitId))) for (const p of r.hit) tiles.set(key(p), p);
      this.dangerCache = { sig: sig + awake, zone: { tiles: [...tiles.values()], reaches: zone.reaches } };
    }
    return this.dangerCache.zone;
  }

  /** The enemy whose reach to show: hovered, with no ability armed (or Shift held while one is). */
  private reachUnit(): Unit | undefined {
    const hu = this.hoverUnitId ? getUnit(this.state, this.hoverUnitId) : this.hover ? occupant(this.state, this.hover) : undefined;
    if (!hu || hu.team !== 'enemy' || hu.status !== 'ok') return undefined;
    if (this.mode.kind === 'target' && !this.shiftKey?.isDown) return undefined;
    return hu;
  }

  /** Danger zone and hover reach (UX slice §1–2), on the player's turn only. */
  private drawDanger(): void {
    const u = activeUnit(this.state);
    if (!u || u.team !== 'player' || this.mode.kind === 'busy' || this.mode.kind === 'deploy') return;
    const zone = this.danger();
    const ru = this.reachUnit();
    const reach = ru ? zone.reaches.find((r) => r.unitId === ru.id) : undefined;
    const armed = this.mode.kind === 'target';
    if (dangerOn) {
      const a = armed ? 0.4 : reach ? 0.35 : 1;
      const mine = new Set(reach ? reach.hit.map(key) : []);
      for (const p of zone.tiles) if (!mine.has(key(p))) this.hatch(p, a);
      this.dangerEdge(zone.tiles, a);
    }
    if (ru?.group && isAsleep(this.state, ru)) this.dashedEdge(this.wakeTiles(ru.group));
    if (reach) {
      const moves = new Set(reach.move.map(key));
      for (const p of reach.move) this.dashed(p);
      for (const p of reach.hit) if (!moves.has(key(p))) this.hatch(p, 1);
      const all = new Map([...reach.hit, ...reach.move].map((p) => [key(p), p]));
      this.dangerEdge([...all.values()], 1);
    }
  }

  /** "Reach: Move 4 · Spear Thrust 1–2" (UX review of #52): one line, the longest-range ability plus "+n" for the rest. */
  private reachLine(u: Unit): string {
    const r = this.danger().reaches.find((x) => x.unitId === u.id);
    const ids = [...(r?.abilities ?? [])].sort((a, b) => (ABILITIES[b]!.range?.[1] ?? 0) - (ABILITIES[a]!.range?.[1] ?? 0));
    const parts = [`Reach: Move ${effectiveStats(this.state, u).move}`];
    if (ids.length) {
      const [min, max] = ABILITIES[ids[0]!]!.range ?? [0, 0];
      parts.push(`${abilityLabel(ids[0]!)} ${min === max ? max : `${min}–${max}`}${ids.length > 1 ? ` +${ids.length - 1}` : ''}`);
    }
    return parts.join(' · ');
  }

  private toggleDanger(): void {
    dangerOn = !dangerOn;
    sfx(this, 'ui_click');
    this.styleDangerChip();
    this.refresh();
  }

  private toggleFast(): void {
    const enemyFast = setSetting('enemyFast', !settings().enemyFast).enemyFast;
    this.styleFast();
    this.setHint(enemyFast ? 'Fast enemy turns: on' : 'Fast enemy turns: off');
  }

  /** ▶▶ stays lit (bone ring, bright glyph) while fast enemy turns are on. */
  private styleFast(): void {
    const b = this.fastBtn;
    if (!b?.active) return;
    const enemyFast = settings().enemyFast;
    b.setFillStyle(enemyFast ? INK.ink3 : INK.ink2).setStrokeStyle(X(1), enemyFast ? INK.bone : INK.line);
    (b.getData('glyph') as Phaser.GameObjects.Text | undefined)?.setColor(enemyFast ? BONE : INK.muteHex);
  }

  /** Danger toggle in the camera strip (UX ui-revamp §3): court red fill when on. */
  private styleDangerChip(): void {
    const b = this.dangerBtn as Phaser.GameObjects.Image | null;
    if (!b?.active) return;
    b.setData('on', dangerOn);
    (b.getData('restyle') as (() => void) | undefined)?.();
  }

  private drawSigil(u: Unit, v: UnitView): void {
    v.sigil.clear();
    const vow = this.state.vows[u.id];
    if (!vow || u.status === 'lost') { v.sigilText.setText(''); return; }
    // Above the token, at the first spot that covers no other unit's token or HP bar (QA #16, #27).
    // Offsets are in screen space, so this is re-checked at every rotation.
    const { x, y } = this.sigilSpot(u);
    const dim = vow.status === 'lapsed';
    // v1.7 "Held": goal met but still breakable until battle end (UX sigil board).
    const held = vow.status === 'intact' && vow.progress >= vow.goal;
    // Frozen (unit downed with the vow intact): last state at 40% with a pause bar; nothing can break it.
    const frozen = vow.frozen && vow.status === 'intact';
    const color = vow.status === 'broken' ? COLORS.violet : dim ? COLORS.downed : held ? 0xf3e3b5 : COLORS.gold;
    const pips = v.sigilRoot.getData('pips') as Phaser.GameObjects.Graphics;
    pips.clear();
    v.sigilRoot.setAlpha(1);
    if (v.sigilImg) {
      // Art's sigil set: the frame carries the state (frozen has its pause bars); only progress is drawn here.
      const key = frozen ? 'frozen' : vow.status === 'fulfilled' ? 'kept' : vow.status === 'broken' ? 'broken' : dim ? 'lapsed' : held ? 'held' : 'intact';
      if (u.status === 'ok' && (x !== 0 || y < -(this.tokenH + 27))) {
        v.sigil.lineStyle(4, MARK.edge, 1).lineBetween(x, y + 13, 0, -this.tokenH);
        v.sigil.lineStyle(2, color, 1).lineBetween(x, y + 13, 0, -this.tokenH);
      }
      v.sigilImg.setVisible(true).setFrame(`sigil_${key}`).setPosition(x, y);
      v.sigilText.setText('');
      // Pips on the 13x13 inner diamond: 2x2 px, 1 px apart, filled as progress grows.
      if (key === 'intact' || key === 'held') {
        for (let i = 0; i < vow.goal; i++) {
          const px = Math.round(x + (i - (vow.goal - 1) / 2) * 3) - 1;
          pips.fillStyle(i < vow.progress ? 0x1f1e1b : 0xb8ad8f, 1).fillRect(px, y - 1, 2, 2);
        }
      }
      return;
    }
    const d = [{ x, y: y - 14 }, { x: x + 14, y }, { x, y: y + 14 }, { x: x - 14, y }];
    v.sigil.setAlpha(frozen ? 0.4 : 1);
    v.sigilText.setAlpha(frozen ? 0.4 : 1);
    // Leader line to the owner's head, so a sigil that had to move aside still reads as this unit's.
    if (u.status === 'ok' && (x !== 0 || y < -(this.tokenH + 27))) {
      v.sigil.lineStyle(4, 0x000000, 0.8).lineBetween(x, y + 14, 0, -this.tokenH);
      v.sigil.lineStyle(2, color, 1).lineBetween(x, y + 14, 0, -this.tokenH);
    }
    v.sigil.fillStyle(color, 1).fillPoints(d, true);
    if (frozen) v.sigil.fillStyle(0xe5e7eb, 1).fillRect(x + 12, y - 12, 2, 7).fillRect(x + 16, y - 12, 2, 7);
    if (held) {
      // Dashed inner ring.
      for (let i = 0; i < 12; i += 2) {
        const a0 = (i / 12) * Math.PI * 2;
        const a1 = ((i + 1) / 12) * Math.PI * 2;
        v.sigil.lineStyle(1.5, 0x8a6d1f, 1).lineBetween(x + Math.cos(a0) * 8, y + Math.sin(a0) * 8, x + Math.cos(a1) * 8, y + Math.sin(a1) * 8);
      }
    }
    v.sigil.lineStyle(2, 0x000000, 0.85).strokePoints(d, true);
    if (vow.status === 'broken') {
      v.sigil.lineStyle(2, 0x1e1b4b, 1).lineBetween(x - 5, y - 10, x + 2, y - 1).lineBetween(x + 2, y - 1, x - 2, y + 4).lineBetween(x - 2, y + 4, x + 5, y + 10);
      v.sigilText.setText('');
    } else {
      // UX §5: progress lives in the unit panel and the sigil tooltip; the map keeps the diamond, pips and ✓.
      v.sigilText.setPosition(x, y).setText(vow.status === 'fulfilled' ? '✓' : this.art ? '' : `${vow.progress}/${vow.goal}`);
    }
    // Pips (UX): one per goal step, filled as progress grows.
    for (let i = 0; i < vow.goal && vow.status !== 'broken'; i++) {
      const px = x + (i - (vow.goal - 1) / 2) * 8;
      v.sigil.fillStyle(i < vow.progress ? color : 0x000000, i < vow.progress ? 1 : 0.7).fillCircle(px, y + 19, 3);
    }
  }

  // ---------- HUD (UX readability §8: laid out in lp on a W x H screen, GUI pieces at 1 lp) ----------

  /** Everything buildHud made, destroyed and rebuilt when the logical screen size changes. */
  private hudObjs: Phaser.GameObjects.GameObject[] = [];
  private compassAt = { x: 0, y: 0 };
  private hoverBtn = -1;

  private buildHud(): void {
    for (const o of this.hudObjs) o.destroy();
    this.hudObjs = [];
    for (const b of this.buttons) b.destroy();
    this.buttons = [];
    for (const o of this.secDivider) o.destroy();
    this.secDivider = [];
    const before = new Set(this.children.list);
    const { w: W, h: H } = screenLp();
    this.hudRects = [];

    // Top left: Menu and Help (18 x 18, UX ui-revamp §3), then the battle log.
    this.hudButton(6, 6, 18, { key: 'gui-ico18-menu', glyph: '≡', tip: 'Menu (Esc): volume, restart, quit', fn: () => this.openOverlay('pause') });
    this.hudButton(27, 6, 18, { key: 'gui-ico18-help', glyph: '?', tip: 'Help (H): every key and control', fn: () => this.openOverlay('help') });
    this.fastBtn = this.hudButton(48, 6, 18, { glyph: '▶▶', tip: 'Fast enemy turns (F): about twice as quick. Hold Space for the same while held.', fn: () => this.toggleFast() }) as Phaser.GameObjects.Rectangle;
    this.fastBtn.on('pointerout', () => this.styleFast()).on('pointerup', () => this.styleFast());
    this.styleFast();
    this.hudRects.push({ x: 6, y: 6, w: 39, h: 18 });
    this.logText = text(this, X(6), X(28), '', 14).setDepth(1000).setWordWrapWidth(X(166)).setBackgroundColor('#16130fb0').setPadding(X(2), X(1), X(2), X(1));
    this.debugText = text(this, X(6), X(28), '', 14, '#a7f3d0').setDepth(1001).setBackgroundColor('#000000cc').setVisible(this.debug);

    // Top centre: the slim timeline panel. Top right: morale.
    const tl = { x: Math.round(W / 2 - 152), y: 4, w: 304, h: 34 };
    this.hudBox(tl.x, tl.y, tl.w, tl.h, 'panel', 0.8);
    this.hudRects.push(tl);
    this.timeline = this.add.container(0, 0).setDepth(1000);
    const m = { x: W - 110, y: 6, w: 104, h: 28 };
    this.hudBox(m.x, m.y, m.w, m.h);
    this.hudRects.push(m);
    this.morale = {
      squad: text(this, X(m.x + 6), X(m.y + 3), '', 14, BONE).setDepth(1000),
      squadVal: text(this, X(m.x + m.w - 6), X(m.y + 3), '', 14, BONE).setOrigin(1, 0).setDepth(1000),
      foe: text(this, X(m.x + 6), X(m.y + 16), '', 14, BONE).setDepth(1000),
      foeVal: text(this, X(m.x + m.w - 6), X(m.y + 16), '', 14, BONE).setOrigin(1, 0).setDepth(1000),
      bars: this.add.graphics().setDepth(1000),
      at: m,
    };
    const mz = this.add.zone(X(m.x), X(m.y), X(m.w), X(m.h)).setOrigin(0).setDepth(1000).setInteractive();
    mz.on('pointerover', () => {
      const tier = teamMorale(this.state, 'player').name.toLowerCase();
      this.setHint(`${t(`ui.morale.${tier}.name`)}: ${t(`ui.morale.${tier}.tooltip`, moraleParams(tier))}`);
    });
    mz.on('pointerout', () => this.refreshHint());

    // Camera strip on the right edge (§3): rotate left, compass, rotate right | zoom in, zoom out, centre | Danger.
    // UX big-maps §5: rotate | zoom, centre | map, next group | danger, 22 × 190.
    const c = { x: W - 26, y: Math.round(H / 2 - 95), w: 22, h: 190 };
    this.hudRects.push(c);
    this.railRect = c;
    this.railHome = c.y;
    const railStart = this.children.list.length;
    this.hudBox(c.x, c.y, c.w, c.h, 'plate');
    const bx = c.x + 2;
    this.hudButton(bx, c.y + 3, 18, { key: 'gui-ico18-rotL', glyph: '⟲', tip: t('ui.camera.rotateLeft'), fn: () => this.rotateView(-1) });
    this.compassAt = { x: X(c.x + 11), y: X(c.y + 31) };
    this.compass = this.add.graphics().setDepth(1000);
    this.compassImg = this.textures.exists(UI16) ? this.add.image(this.compassAt.x, this.compassAt.y, UI16, 'compass').setScale(LP).setDepth(1001) : null;
    this.hudButton(bx, c.y + 41, 18, { key: 'gui-ico18-rotR', glyph: '⟳', tip: t('ui.camera.rotateRight'), fn: () => this.rotateView(1) });
    const sep = this.add.graphics().setDepth(1000);
    sep.fillStyle(INK.line, 0.6).fillRect(X(c.x + 4), X(c.y + 62), X(14), X(1)).fillRect(X(c.x + 4), X(c.y + 124), X(14), X(1)).fillRect(X(c.x + 4), X(c.y + 166), X(14), X(1));
    this.hudButton(bx, c.y + 66, 18, { key: 'gui-ico18-zoomIn', glyph: '+', tip: `${t('ui.camera.zoomIn')} (+)`, fn: () => this.zoomStep(1) });
    this.hudButton(bx, c.y + 85, 18, { key: 'gui-ico18-zoomOut', glyph: '−', tip: `${t('ui.camera.zoomOut')} (-)`, fn: () => this.zoomStep(-1) });
    this.hudButton(bx, c.y + 104, 18, { key: 'gui-ico18-centre', glyph: '◎', tip: `${t('ui.camera.center')} (C)`, fn: () => this.centerOnActive(true) });
    this.hudButton(bx, c.y + 127, 18, { key: 'gui-ico18-map', glyph: '▦', tip: 'Minimap (N)', fn: () => this.toggleMinimap() });
    this.hudButton(bx, c.y + 146, 18, { key: 'gui-ico18-nextGroup', glyph: '»', tip: 'Next awake group (G)', fn: () => this.nextGroup() });
    this.dangerBtn = this.hudButton(bx, c.y + 169, 18, { key: 'gui-ico18-danger', glyph: '◈', h: 20, tip: 'Danger zone: every tile an enemy could hit next turn (T)', fn: () => this.toggleDanger() });
    this.railObjs = this.children.list.slice(railStart);
    this.drawCompass();
    this.styleDangerChip();
    this.buildMinimap();
    this.buildOffMarks();
    this.buildObjectivePlate();

    // Bottom left: the unit card (§3).
    const beforeBottom = new Set(this.children.list);
    const uc = { x: 6, y: H - 74, w: 172, h: 68 };
    this.cardFrame = this.hudBox(uc.x, uc.y, uc.w, uc.h);
    this.hudRects.push(uc);
    this.card = {
      portrait: this.add.container(0, 0).setDepth(1000),
      name: text(this, X(uc.x + 42), X(uc.y + 3), '', 32, BONE).setDepth(1000),
      cls: text(this, X(uc.x + 42), X(uc.y + 20), '', 14, INK.dimHex).setDepth(1000),
      hpLabel: text(this, X(uc.x + 6), X(uc.y + 37), 'HP', 14, INK.muteHex).setDepth(1000),
      hpVal: text(this, X(uc.x + uc.w - 6), X(uc.y + 37), '', 14, BONE).setOrigin(1, 0).setDepth(1000),
      bars: this.add.graphics().setDepth(1000),
      stats: text(this, X(uc.x + 6), X(uc.y + 47), '', 14, BONE).setDepth(1000),
      foot: text(this, X(uc.x + 6), X(uc.y + 57), '', 14, INK.dimHex).setDepth(1000),
      at: uc,
    };
    this.unitVow = this.add.graphics().setDepth(1000);
    // [S] opens the active unit's sheet (UX §4).
    this.sheetBtn = this.hudButton(uc.x + uc.w - 36, uc.y + 6, 14, { glyph: 'S', tip: 'Unit sheet: stats, statuses, gear (S)', fn: () => { const a = activeUnit(this.state); if (a) this.openSheet(a.id); } });
    const vz = this.add.zone(X(uc.x + uc.w - 22), X(uc.y + 4), X(18), X(18)).setOrigin(0).setDepth(1001).setInteractive();
    vz.on('pointerover', () => { const a = activeUnit(this.state); const line = a ? this.vowLine(a) : ''; this.setHint(line || 'No vow sworn'); });
    vz.on('pointerout', () => this.refreshHint());

    // Bottom centre: the ability line over the action bar.
    const ax = Math.round(W / 2 - 137);
    this.abilityLine = text(this, X(ax), X(H - 61), '', 14, INK.dimHex).setDepth(1000);
    this.hudRects.push({ x: ax, y: H - 53, w: 274, h: 47 });

    // Hint plate, centred, bottom edge at H - 64 (one line while it adds something).
    this.hintPlate = this.add.rectangle(X(W / 2), X(H - 64), X(220), X(13), INK.ink, 0.85).setOrigin(0.5, 1).setStrokeStyle(X(1), INK.line, 0.6).setDepth(999);
    this.hint = text(this, X(W / 2), X(H - 65.5), '', 14, BONE).setOrigin(0.5, 1).setAlign('center').setDepth(1000);

    // Bottom right: the contextual target card (§3), shown on hover, in targeting and in the move preview.
    const tc = { x: W - 178, y: H - 90, w: 172, h: 84 };
    this.targetRect = tc;
    const frame = hudPanel(this, X(tc.x), X(tc.y), tc.w, tc.h);
    const back = this.add.rectangle(X(tc.x), X(tc.y), X(tc.w), X(tc.h), COLORS.panel, 0.94).setOrigin(0).setStrokeStyle(X(1), COLORS.panelEdge).setDepth(999);
    if (frame) { frame.setDepth(999); back.setVisible(false); }
    const px = X(tc.x + 6);
    this.pv = {
      frame: frame ?? back,
      portrait: this.add.container(0, 0).setDepth(1000),
      head: text(this, X(tc.x + 32), X(tc.y + 5), '', 14, BONE).setDepth(1000),
      sub: text(this, X(tc.x + 32), X(tc.y + 13), '', 14, INK.dimHex).setDepth(1000),
      line3: text(this, X(tc.x + 32), X(tc.y + 21), '', 14, INK.dimHex).setDepth(1000),
      rule: this.add.rectangle(X(tc.x + 6), X(tc.y + 30), X(tc.w - 12), X(1), INK.line, 0.6).setOrigin(0).setDepth(1000),
      big: text(this, px, X(tc.y + 32), '', 32, BONE).setDepth(1000),
      reasons: text(this, X(tc.x + tc.w - 6), X(tc.y + 34), '', 14, INK.dimHex).setOrigin(1, 0).setAlign('right').setDepth(1000),
      hpLabel: text(this, px, X(tc.y + 52), 'HP', 14, INK.muteHex).setDepth(1000),
      hpVal: text(this, X(tc.x + tc.w - 6), X(tc.y + 52), '', 14, BONE).setOrigin(1, 0).setDepth(1000),
      bars: this.add.graphics().setDepth(1000),
      body: text(this, px, 0, '', 14).setDepth(1000).setWordWrapWidth(X(tc.w - 12)),
      strip: this.add.rectangle(X(tc.x + 6), X(tc.y + tc.h - 15), X(tc.w - 12), X(11), 0x5b1f17).setOrigin(0).setDepth(1000),
      stripText: text(this, px + X(2), X(tc.y + tc.h - 9.5), '', 14, BONE).setOrigin(0, 0.5).setDepth(1001),
    };
    this.targetArrows = ([[-1, 'gui-left', '◀', tc.x + tc.w - 40], [1, 'gui-right', '▶', tc.x + tc.w - 22]] as const).map(([dir, key, glyph, x]) =>
      this.hudButton(x, tc.y + 6, 16, { key, glyph, tip: dir < 0 ? 'Previous target (Shift+Tab)' : 'Next target (Tab)', fn: () => this.cycleTarget(dir) }));
    this.bottomHud = this.children.list.filter((o) => !beforeBottom.has(o) && (o as unknown as Phaser.GameObjects.Components.Visible).visible && !this.targetArrows.includes(o) && !Object.values(this.pv).includes(o as never));
    this.setBottomHud(!this.dialogueOn);

    this.hudObjs = this.children.list.filter((o) => !before.has(o));
    this.rebuildButtons();
  }

  /** The unit card, ability line and hint stay hidden while dialogue plays (UX review of #66). */
  private setBottomHud(on: boolean): void {
    for (const o of this.bottomHud) if (o.active) (o as unknown as Phaser.GameObjects.Components.Visible).setVisible(on);
    if (!on) this.showPanel(null);
    // Showing everything again also shows the card's HP label; the panel hides it when no unit is active (deploy).
    else this.refreshUnitPanel();
  }

  /** A framed HUD box: 9-slice panel or plate at 1 lp, with a plain rectangle under it as the canvas fallback. */
  private hudBox(x: number, y: number, w: number, h: number, kind: 'panel' | 'plate' = 'panel', alpha = 1): Phaser.GameObjects.Components.Visible {
    const r = this.add.rectangle(X(x), X(y), X(w), X(h), COLORS.panel, 0.94 * alpha).setOrigin(0).setStrokeStyle(X(1), COLORS.panelEdge).setDepth(999);
    const s = kind === 'panel' ? hudPanel(this, X(x), X(y), w, h) : hudPlate(this, X(x), X(y), w, h);
    if (s) { s.setDepth(999).setAlpha(alpha); r.setVisible(false); }
    return s ?? r;
  }

  /**
   * A small HUD button at (x, y) lp, `size` lp wide (and `h` tall). With a sheet key it uses its frames
   * (0 rest, 1 hover, 2 pressed, 3 disabled, 4 on); otherwise it is drawn in code: dark square, bone glyph.
   */
  private hudButton(x: number, y: number, size: number, o: { key?: string; glyph: string; tip: string; h?: number; fn: () => void }): Phaser.GameObjects.GameObject {
    const img = o.key ? hudImage(this, X(x), X(y), o.key, 0) : null;
    const h = o.h ?? size;
    let hit: Phaser.GameObjects.Image | Phaser.GameObjects.Rectangle;
    let glyph: Phaser.GameObjects.Text | null = null;
    if (img) hit = img;
    else {
      hit = this.add.rectangle(X(x), X(y), X(size), X(h), INK.ink2).setOrigin(0).setStrokeStyle(X(1), INK.line);
      glyph = text(this, X(x + size / 2), X(y + h / 2), o.glyph, size > 20 ? 32 : 14, BONE).setOrigin(0.5).setDepth(1001);
    }
    hit.setDepth(1000).setInteractive({ useHandCursor: true });
    const look = (f: number) => {
      hit.setData('look', f);
      if (img) img.setFrame(img.getData('off') ? 3 : img.getData('on') ? 4 : f);
      else (hit as Phaser.GameObjects.Rectangle).setFillStyle(hit.getData('on') ? DANGER : f ? INK.ink3 : INK.ink2).setStrokeStyle(X(1), f || hit.getData('on') ? INK.bone : INK.line);
    };
    hit.setData('restyle', () => look((hit.getData('look') as number | undefined) ?? 0));
    hit.on('pointerover', () => { look(1); sfx(this, 'ui_hover'); this.setHint(o.tip); });
    hit.on('pointerout', () => { look(0); this.refreshHint(); });
    hit.on('pointerup', () => look(1));
    hit.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => {
      ev.stopPropagation();
      look(2);
      sfx(this, 'ui_click');
      o.fn();
    });
    if (glyph) hit.once('destroy', () => glyph!.destroy());
    if (glyph) hit.setData('glyph', glyph);
    return hit;
  }

  private setHint(s: string): void {
    const { w: W } = screenLp();
    this.hint.setWordWrapWidth(X(W - 2 * 138 - 12)).setMaxLines(3).setText(s);
    const w = Math.max(X(220), this.hint.width + X(12));
    this.hintPlate.setSize(w, Math.max(X(13), this.hint.height + X(3))).setOrigin(0.5, 1).setVisible(!!s);
    this.hint.setVisible(!!s);
  }

  /** Last log lines from the past 4 s, at most 3 wrapped lines (UX §8). */
  private renderLog(): void {
    if (!this.logText?.active) return;
    const now = this.time.now;
    let shown: string[] = [];
    for (let i = this.log.length - 1; i >= 0; i--) {
      if (now - (this.logTimes[i] ?? 0) > 4000) break;
      const next = [this.log[i]!, ...shown];
      if (this.logText.getWrappedText(next.join('\n')).length > 3) break;
      shown = next;
    }
    this.logText.setText(shown.join('\n')).setVisible(!this.debug && shown.length > 0);
  }

  // ---------- pause and help overlays ----------

  private overlay: Phaser.GameObjects.GameObject[] = [];
  private overlayKind: 'pause' | 'help' | 'sheet' | 'choice' | 'settings' | null = null;
  /** Esc on a choice panel (Quit: stay). Unset means Esc does nothing (Defeat must be answered). */
  private choiceEsc: (() => void) | null = null;
  /** Unit sheet (UX §4): whose it is, the focused stat row and the open one. */
  private sheet: { unitId: string; focus: number; open: number | null } | null = null;
  /** Pause menu rows and the focused one (UX #47 review: bone 2 lp outline, Resume by default). */
  private pauseRows: { focus: () => void; press: () => void }[] = [];
  private pauseFocus = 0;

  private closeOverlay(): void {
    // The sheet hides the bottom HUD, which would otherwise show undimmed under it (UX review of #71).
    if (this.overlayKind === 'sheet') {
      this.setBottomHud(!this.dialogueOn);
      this.time.delayedCall(0, () => { if (this.overlayKind !== 'sheet') { this.rebuildButtons(); this.refresh(); } });
    }
    for (const o of this.overlay) o.destroy();
    const had = this.overlayKind;
    this.overlay = [];
    this.overlayKind = null;
    this.sheet = null;
    // Review of #73: the pause menu draws over deploy with deploy hidden; deploy comes back on close.
    if (had && this.mode.kind === 'deploy') this.redrawDeploy?.();
    this.pauseRows = [];
    this.pauseFocus = 0;
    this.choiceEsc = null;
  }

  /**
   * A small centred choice panel in the pause style (UX jobs-camp-save §5 Defeat, §6.3 Quit): a title, one line,
   * then rows with an optional sub-line. The first row has focus. Up/Down and Enter, or click.
   */
  private openChoice(o: { title: string; line: string; rows: { label: string; sub?: string; tip?: string; fn: () => void }[]; esc?: () => void; dim?: number; w?: number }): void {
    this.closeOverlay();
    this.overlayKind = 'choice';
    this.choiceEsc = o.esc ?? null;
    for (const d of this.deployUi) (d as unknown as Phaser.GameObjects.Components.Visible).setVisible?.(false);
    const before = new Set(this.children.list);
    const { w: W, h: H } = screenLp();
    const stop = (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => ev.stopPropagation();
    const shade = this.add.rectangle(0, 0, X(W), X(H), 0x000000, o.dim ?? 0.5).setOrigin(0).setDepth(2900).setInteractive();
    shade.on('pointerdown', (p: Phaser.Input.Pointer, x: number, y: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, y, ev); o.esc?.(); });
    const pw = o.w ?? 300;
    const probe = text(this, 0, 0, o.line, 14).setWordWrapWidth(X(pw - 24));
    const lineH = Math.ceil(probe.height / LP);
    probe.destroy();
    const rowH = (r: { sub?: string }) => (r.sub ? 26 : 16);
    const ph = 30 + lineH + 8 + o.rows.reduce((a, r) => a + rowH(r) + 2, 0) + 8;
    const px = Math.round(W / 2 - pw / 2), py = Math.round(H / 2 - ph / 2);
    const back = this.add.rectangle(X(px), X(py), X(pw), X(ph), COLORS.panel, 0.98).setOrigin(0).setStrokeStyle(X(1), COLORS.panelEdge).setDepth(2901).setInteractive();
    back.on('pointerdown', stop);
    const frame = hudPanel(this, X(px), X(py), pw, ph);
    if (frame) { frame.setDepth(2901.5); back.setStrokeStyle(); }
    text(this, X(px + 12), X(py + 8), o.title, 32, BONE).setDepth(2902);
    text(this, X(px + 12), X(py + 30), o.line, 14, INK.dimHex).setWordWrapWidth(X(pw - 24)).setDepth(2902);
    const ring = this.add.graphics().setDepth(2904);
    let y = py + 30 + lineH + 8;
    this.pauseRows = o.rows.map((r, i) => {
      const ry = y, h = rowH(r);
      y += h + 2;
      const row = this.add.rectangle(X(px + 10), X(ry), X(pw - 20), X(h), MARK.edge, 0.6).setOrigin(0).setDepth(2902).setInteractive({ useHandCursor: true });
      text(this, X(px + 18), X(ry + 2), r.label, 14, BONE).setDepth(2903);
      if (r.sub) text(this, X(px + 18), X(ry + 14), r.sub, 12, INK.muteHex).setDepth(2903);
      const focus = () => {
        this.pauseFocus = i;
        ring.clear().lineStyle(X(2), MARK.bone, 1).strokeRect(X(px + 9), X(ry - 1), X(pw - 18), X(h + 2));
        if (r.tip) this.setHint(r.tip);
      };
      const press = () => { sfx(this, 'ui_click'); r.fn(); };
      row.on('pointerover', () => { if (this.pauseFocus !== i) sfx(this, 'ui_hover'); focus(); });
      row.on('pointerdown', (p: Phaser.Input.Pointer, x: number, yy: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, yy, ev); press(); });
      return { focus, press };
    });
    this.pauseRows[0]?.focus();
    this.overlay = this.children.list.filter((c) => !before.has(c));
  }

  /** A squad unit's turn, waiting on the player (the only time a suspend can be written). */
  private playerTurn(): boolean {
    const u = activeUnit(this.state);
    return !!u && u.team === 'player' && !u.civilian && ['move', 'facing', 'target'].includes(this.mode.kind) && !this.state.winner;
  }

  /** Pause → Quit to title (UX §6.3): confirm, write the suspend save with the RNG state, go to the title. */
  private confirmQuit(): void {
    const stay = () => this.closeOverlay();
    this.openChoice({
      title: t('ui.save.quit'),
      line: t('ui.save.quitBattle'),
      w: 240,
      esc: stay,
      rows: [
        { label: `[Enter] ${t('ui.save.quit')}`, fn: () => {
          if (!this.playerTurn()) { this.closeOverlay(); return; }
          const ok = writeSuspend(this.battleId, this.state);
          console.info('[oathbound] battle suspended', JSON.stringify({ battle: this.battleId, turn: this.state.turnNumber, ok }));
          this.closeOverlay();
          this.scene.start('Menu');
        } },
        { label: `[Esc] ${t('ui.save.stay')}`, fn: stay },
      ],
    });
  }

  /** UX §5 / Design B1: Defeat over the dimmed board. Retry restarts at deploy; items used are restored (afterBattle keeps the party on a loss). */
  private showDefeat(): void {
    this.mode = { kind: 'busy' };
    // Nobody acts any more: no action bar or unit card under the panel.
    for (const b of this.buttons) b.destroy();
    this.buttons = [];
    for (const o of this.secDivider) o.destroy();
    this.secDivider = [];
    this.setBottomHud(false);
    this.openChoice({
      title: t('ui.defeat.title'),
      line: t('ui.defeat.line'),
      rows: [
        { label: t('ui.defeat.retry'), sub: t('ui.defeat.retrySub'), tip: t('ui.defeat.retryTip'), fn: () => { this.closeOverlay(); this.scene.restart({ battle: this.battleId }); } },
        // Design A1: there is no camp before the first win, so that case goes back to the title.
        { label: t('ui.defeat.toCamp'), sub: t('ui.defeat.toCampSub'), tip: t('ui.defeat.toCampTip'), fn: () => { this.closeOverlay(); this.scene.start(lastWon(loadParty()) ? 'Camp' : 'Menu'); } },
      ],
    });
  }

  /** Settings → Reduce motion: camera moves land at once. */
  private camMs(ms: number): number { return settings().reduceMotion ? 0 : ms; }

  /** Pause → Settings (UX jobs-camp-save §7); Esc goes back to Pause. */
  private openSettings(): void {
    this.closeOverlay();
    this.overlayKind = 'settings';
    for (const o of this.deployUi) (o as unknown as Phaser.GameObjects.Components.Visible).setVisible?.(false);
    new SettingsPanel(this, {
      depth: 3200,
      onChange: () => { this.styleFast(); this.styleDangerChip(); this.refresh(); },
      onClose: () => { if (this.overlayKind === 'settings') { this.overlayKind = null; this.openOverlay('pause'); } },
    });
  }

  private openOverlay(kind: 'pause' | 'help'): void {
    this.closeOverlay();
    this.overlayKind = kind;
    for (const o of this.deployUi) (o as unknown as Phaser.GameObjects.Components.Visible).setVisible?.(false);
    const before = new Set(this.children.list);
    const { w: W, h: H } = screenLp();
    const stop = (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => ev.stopPropagation();
    const shade = this.add.rectangle(0, 0, X(W), X(H), 0x000000, 0.55).setOrigin(0).setDepth(2900).setInteractive();
    shade.on('pointerdown', (p: Phaser.Input.Pointer, x: number, y: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, y, ev); this.closeOverlay(); });
    const pw = kind === 'help' ? 300 : 150;
    // Help fits its key list (UX review of #65); pause fits its four rows.
    const left = ['Click: move, select, confirm', 'Right-click / Esc: back', 'U: undo move', '1-6: actions   W: wait', 'Tab / Shift+Tab: next target', 'Enter / Space: confirm', 'Arrows: facing after acting', 'S: unit sheet   Z: zones', 'F or hold Space: fast enemy turns'];
    const right = ['Drag, arrows: pan', 'Wheel, + / -: zoom', 'Q / E: rotate', 'C: centre on unit', 'R / Home: reset view', 'M: mute   T: danger   H: help', 'N: map   G: group   O: goal'];
    const probe = kind === 'help' ? text(this, 0, 0, left.join('\n'), 14).setLineSpacing(X(3)) : null;
    const listH = probe ? Math.ceil(probe.height / LP) : 0;
    probe?.destroy();
    const ph = kind === 'help' ? 30 + listH + 22 : 142;
    const px = Math.round(W / 2 - pw / 2), py = Math.round(H / 2 - ph / 2);
    const back = this.add.rectangle(X(px), X(py), X(pw), X(ph), COLORS.panel, 0.98).setOrigin(0).setStrokeStyle(X(1), COLORS.panelEdge).setDepth(2901).setInteractive();
    back.on('pointerdown', stop);
    const frame = hudPanel(this, X(px), X(py), pw, ph);
    if (frame) { frame.setDepth(2901.5); back.setStrokeStyle(); }
    text(this, X(px + 12), X(py + 8), kind === 'help' ? 'Controls' : 'Paused', 32, BONE).setDepth(2902);
    if (kind === 'help') {
      text(this, X(px + 12), X(py + 30), left.join('\n'), 14).setDepth(2902).setLineSpacing(X(3));
      text(this, X(px + 156), X(py + 30), right.join('\n'), 14).setDepth(2902).setLineSpacing(X(3));
      text(this, X(px + pw / 2), X(py + ph - 16), 'Click anywhere or Esc to close', 14, INK.muteHex).setOrigin(0.5, 0).setDepth(2902);
    } else {
      const items: [() => string, () => void][] = [
        [() => 'Resume', () => this.closeOverlay()],
        [() => t('ui.settings.title'), () => this.openSettings()],
        [() => 'Restart battle', () => { this.closeOverlay(); this.scene.restart({ battle: this.battleId }); }],
        // UX §6.3: mid-battle the row is Quit to title, which suspends; before Begin nothing has started.
        this.mode.kind === 'deploy'
          ? [() => 'Back to title', () => { this.closeOverlay(); this.scene.start('Menu'); }]
          // QA on #77: the ≡ button opens Pause in any mode; a half-done enemy turn can't be suspended or replayed.
          : this.playerTurn()
            ? [() => 'Quit to title', () => this.confirmQuit()]
            : [() => 'Quit: wait for your turn', () => sfx(this, 'ui_back')],
      ];
      const ring = this.add.graphics().setDepth(2904);
      this.pauseRows = items.map(([label, fn], i) => {
        const y = py + 30 + i * 16;
        const row = this.add.rectangle(X(px + 10), X(y), X(pw - 20), X(14), MARK.edge, 0.6).setOrigin(0).setDepth(2902).setInteractive({ useHandCursor: true });
        const tx = text(this, X(px + 18), X(y + 7), label(), 14, BONE).setOrigin(0, 0.5).setDepth(2903);
        const focus = () => {
          this.pauseFocus = i;
          ring.clear().lineStyle(X(2), MARK.bone, 1).strokeRect(X(px + 9), X(y - 1), X(pw - 18), X(16));
        };
        const press = () => { sfx(this, 'ui_click'); fn(); if (tx.active) tx.setText(label()); };
        row.on('pointerover', () => { if (this.pauseFocus !== i) sfx(this, 'ui_hover'); focus(); });
        row.on('pointerdown', (p: Phaser.Input.Pointer, x: number, yy: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, yy, ev); press(); });
        return { focus, press };
      });
      this.pauseRows[0]!.focus();
    }
    this.overlay = this.children.list.filter((o) => !before.has(o));
  }

  /** S: the hovered unit's sheet, else the active unit's. */
  private openSheetFor(): void {
    const hu = this.hover ? occupant(this.state, this.hover) : this.hoverUnitId ? getUnit(this.state, this.hoverUnitId) : undefined;
    const u = hu ?? activeUnit(this.state);
    if (u) this.openSheet(u.id);
  }

  /** Units in timeline order for the sheet's ◀ ▶ (living first, then the downed). */
  private sheetOrder(): string[] {
    const ids = forecast(this.state.units, 40, this.state.activeId ?? undefined).map((e) => e.unitId);
    const seen = [...new Set(ids)];
    for (const u of this.state.units) if (u.status === 'downed' && !seen.includes(u.id)) seen.push(u.id);
    return seen;
  }

  private stepSheet(dir: number): void {
    if (!this.sheet) return;
    const order = this.sheetOrder();
    const i = order.indexOf(this.sheet.unitId);
    const next = order[(i + dir + order.length) % order.length];
    if (next) { sfx(this, 'ui_hover'); this.openSheet(next); }
  }

  /** Stat rows: Up/Down focus, Enter opens or closes the focused breakdown (one open at a time). */
  private sheetKey(e: KeyboardEvent): boolean {
    const sh = this.sheet;
    if (!sh) return false;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { this.stepSheet(e.key === 'ArrowLeft' ? -1 : 1); return true; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { sh.focus = (sh.focus + (e.key === 'ArrowUp' ? 8 : 1)) % 9; this.openSheet(sh.unitId); return true; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sh.open = sh.open === sh.focus ? null : sh.focus; this.openSheet(sh.unitId); return true; }
    if (e.key === 's' || e.key === 'S' || e.key === 'Escape') { this.closeOverlay(); return true; }
    return false;
  }

  /**
   * The unit sheet (gear spec E1, UX ui-revamp §4): read-only in battle, 448 x 312 centred over a dimmed board.
   * Stats come from sheetModel, which builds the breakdown on the same path as deriveStats.
   */
  private openSheet(unitId: string): void {
    const keep = this.sheet?.unitId === unitId ? this.sheet : null;
    this.closeOverlay();
    const u = getUnit(this.state, unitId);
    this.overlayKind = 'sheet';
    this.setBottomHud(false);
    for (const b of this.buttons) for (const o of [b.bg, b.skin, ...b.objs]) (o as unknown as Phaser.GameObjects.Components.Visible | null)?.setVisible(false);
    this.sheet = keep ?? { unitId, focus: 0, open: null };
    const sh = this.sheet;
    const before = new Set(this.children.list);
    const { w: W, h: H } = screenLp();
    const stop = (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => ev.stopPropagation();
    const D = 2900;
    const shade = this.add.rectangle(0, 0, X(W), X(H), 0x000000, 0.55).setOrigin(0).setDepth(D).setInteractive();
    shade.on('pointerdown', (p: Phaser.Input.Pointer, x: number, y: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, y, ev); this.closeOverlay(); });
    const pw = 448, ph = 312;
    const px = Math.round(W / 2 - pw / 2), py = Math.round(H / 2 - ph / 2);
    const back = this.add.rectangle(X(px), X(py), X(pw), X(ph), COLORS.panel, 0.98).setOrigin(0).setStrokeStyle(X(1), COLORS.panelEdge).setDepth(D + 1).setInteractive();
    back.on('pointerdown', stop);
    const frame = hudPanel(this, X(px), X(py), pw, ph);
    if (frame) { frame.setDepth(D + 1.5); back.setStrokeStyle(); }
    const T = (x: number, y: number, str: string, size = 14, color: string = BONE) => text(this, X(px + x), X(py + y), str, size, color).setDepth(D + 3);
    const icon = (x: number, y: number, f: string | null) => (f && this.textures.exists(UI16) && this.textures.get(UI16).has(f) ? this.add.image(X(px + x), X(py + y), UI16, f).setOrigin(0).setScale(LP).setDepth(D + 3) : null);
    const g = this.add.graphics().setDepth(D + 2);
    const player = u.team === 'player' && !u.civilian;

    // Header: portrait, name, class (rank and level wait until the engine tracks them, UX).
    const pc = this.add.container(0, 0).setDepth(D + 3);
    this.portrait(pc, u, px + 10, py + 10, 44);
    T(62, 10, u.name, 32);
    T(62, 29, u.team === 'player' ? this.className(u) : `Enemy · ${this.className(u)}`, 14, INK.dimHex);
    T(pw - 10, 10, 'read-only in battle', 14, INK.muteHex).setOrigin(1, 0);
    const nav = T(pw - 10, 22, '[Esc] close   [◀] [▶] unit', 14, INK.dimHex).setOrigin(1, 0);
    for (const [dx, dir] of [[-34, -1], [-10, 1]] as const) {
      const hit = this.add.rectangle(X(px + pw + dx - 10), X(py + 21), X(20), X(11), 0, 0.001).setOrigin(0).setDepth(D + 4).setInteractive({ useHandCursor: true });
      hit.on('pointerdown', (p: Phaser.Input.Pointer, x: number, y: number, ev: Phaser.Types.Input.EventData) => { stop(p, x, y, ev); this.stepSheet(dir); });
    }
    void nav;

    // HP and CT.
    T(10, 62, 'HP');
    g.fillStyle(INK.ink2, 1).fillRect(X(px + 26), X(py + 64), X(170), X(5));
    g.fillStyle(u.team === 'player' ? FACTION.squadHp : FACTION.court, 1).fillRect(X(px + 26), X(py + 64), X(Math.round(170 * Math.max(0, u.hp / u.base.hp))), X(5));
    T(202, 62, `${u.hp}/${u.base.hp}`);
    const acts = this.actsIn(u);
    T(250, 62, `${acts.charAt(0).toUpperCase()}${acts.slice(1)} · CT ${Math.round(u.ct)}`, 14, INK.dimHex);
    g.fillStyle(INK.line, 0.6).fillRect(X(px + 10), X(py + 76), X(428), X(1));

    // Left column: stats, one breakdown open.
    T(10, 82, 'STATS · [Enter] breakdown', 14, INK.muteHex);
    const rows = sheetStats(this.state, u);
    let ry = 94;
    const deltaText = (d: SheetStatDelta) => `${d.amount > 0 ? '+' : '−'}${Math.abs(d.amount)} ${d.cause}`;
    rows.forEach((r, i) => {
      const open = sh.open === i;
      // Open: the full equation first (UX review of #71), then any extra notes and each status, trait or vow delta.
      const eq = `${r.label} ${r.text} = ${r.parts[0] ?? r.text}${r.deltas.map((d) => ` ${d.amount > 0 ? '+' : '−'} ${Math.abs(d.amount)}`).join('')}`;
      const notes = r.parts.slice(1);
      const lines = open ? [eq, ...notes, ...r.deltas.map((d) => `${deltaText(d)} (${d.left})`)] : [];
      const h = open ? 11 * lines.length : 11;
      if (open) g.fillStyle(INK.ink3, 1).fillRect(X(px + 4), X(py + ry), X(214), X(h)).fillStyle(INK.line, 1).fillRect(X(px + 4), X(py + ry), X(214), X(1)).fillRect(X(px + 4), X(py + ry + h - 1), X(214), X(1));
      if (sh.focus === i) g.lineStyle(X(1), MARK.bone, 0.7).strokeRect(X(px + 4.5), X(py + ry + 0.5), X(213), X(h - 1));
      const sum = r.deltas.reduce((n, d) => n + d.amount, 0);
      const col = sum > 0 ? INK.upHex : sum < 0 ? INK.downHex : BONE;
      T(10, ry + 1, `${open ? '▾ ' : ''}${r.label}`, 14, open ? BONE : INK.dimHex);
      T(62, ry + 1, r.text, 14, col).setOrigin(1, 0);
      if (open) {
        lines.forEach((ln, k) => {
          const d = r.deltas[k - 1 - notes.length];
          T(70, ry + 1 + k * 11, ln, 14, d ? (d.amount > 0 ? INK.upHex : INK.downHex) : k === 0 ? BONE : INK.dimHex);
        });
      } else if (r.deltas.length) {
        T(70, ry + 1, r.deltas.map(deltaText).join(', '), 14, col);
      } else if (r.short) T(70, ry + 1, r.short, 14, INK.muteHex);
      const hit = this.add.rectangle(X(px + 4), X(py + ry), X(214), X(h), 0, 0.001).setOrigin(0).setDepth(D + 4).setInteractive({ useHandCursor: true });
      hit.on('pointerdown', (p: Phaser.Input.Pointer, x: number, y: number, ev: Phaser.Types.Input.EventData) => {
        stop(p, x, y, ev);
        sh.focus = i;
        sh.open = sh.open === i ? null : i;
        sfx(this, 'ui_click');
        this.openSheet(u.id);
      });
      ry += h;
    });

    // Equipment and pouch.
    ry += 6;
    g.fillStyle(INK.line, 0.6).fillRect(X(px + 10), X(py + ry), X(200), X(1));
    ry += 6;
    T(10, ry, 'EQUIPMENT', 14, INK.muteHex);
    const defaults = u.statClass ? { weapon: STAT_CLASSES[u.statClass]!.weapon, armor: STAT_CLASSES[u.statClass]!.armor } : null;
    sheetGear(u, defaults).forEach((gr, k) => {
      const y = ry + 12 + k * 18;
      const im = icon(10, y, gr.icon);
      T(im ? 30 : 10, y + 3, gr.name);
      T((im ? 30 : 10) + Math.ceil(text(this, 0, 0, gr.name, 14).setVisible(false).width / LP) + 6, y + 3, gr.note, 14, INK.muteHex);
    });
    if (player) {
      T(114, ry + 12, 'POUCH', 14, INK.muteHex);
      const items = sheetPouch(u);
      for (let k = 0; k < 3; k++) {
        const x = 114 + k * 25, y = ry + 24;
        const it = items[k];
        if (it) {
          g.fillStyle(INK.ink2, 1).fillRect(X(px + x), X(py + y), X(22), X(22)).lineStyle(X(1), INK.line, 1).strokeRect(X(px + x), X(py + y), X(22), X(22));
          icon(x + 3, y + 3, it.icon);
          T(x + 21, y + 11, String(it.count), 14, BONE).setOrigin(1, 0);
          const hit = this.add.rectangle(X(px + x), X(py + y), X(22), X(22), 0, 0.001).setOrigin(0).setDepth(D + 4).setInteractive();
          hit.on('pointerover', () => this.setHint(`${it.name} ×${it.count}: use it from the action bar`));
        } else {
          g.lineStyle(X(1), INK.line, 0.8);
          for (let q = 0; q < 22; q += 4) {
            g.lineBetween(X(px + x + q), X(py + y), X(px + x + Math.min(q + 2, 22)), X(py + y)).lineBetween(X(px + x + q), X(py + y + 22), X(px + x + Math.min(q + 2, 22)), X(py + y + 22));
            g.lineBetween(X(px + x), X(py + y + q), X(px + x), X(py + y + Math.min(q + 2, 22))).lineBetween(X(px + x + 22), X(py + y + q), X(px + x + 22), X(py + y + Math.min(q + 2, 22)));
          }
        }
      }
    }

    // Divider, then the right column: statuses, vow, trait, abilities.
    g.fillStyle(INK.line, 0.6).fillRect(X(px + 224), X(py + 82), X(1), X(218));
    T(234, 82, 'STATUS', 14, INK.muteHex);
    const sts = sheetStatuses(this.state, u);
    let sy = 94;
    if (!sts.length) { T(234, sy, 'None', 14, INK.muteHex); sy += 14; }
    for (const st of sts.slice(0, 4)) {
      const col = st.kind === 'buff' ? INK.good : FACTION.court;
      g.fillStyle(col, 0.1).fillRect(X(px + 230), X(py + sy), X(208), X(20)).fillStyle(col, 1).fillRect(X(px + 230), X(py + sy), X(2), X(20));
      icon(236, sy + 2, st.icon);
      T(256, sy + 1, st.name);
      T(256, sy + 10, st.effect, 14, INK.muteHex);
      T(434, sy + 6, st.left, 14, BONE).setOrigin(1, 0);
      sy += 22;
    }
    sy += 2;
    g.fillStyle(INK.line, 0.6).fillRect(X(px + 234), X(py + sy), X(204), X(1));
    T(234, sy + 6, 'VOW', 14, INK.muteHex);
    const v = this.state.vows[u.id];
    const vy = sy + 18;
    let vBox = 48;
    if (v) {
      const held = v.status === 'intact' && v.progress >= v.goal;
      const col = v.status === 'broken' ? COLORS.violet : v.status === 'lapsed' ? COLORS.downed : v.status === 'fulfilled' ? INK.good : 0xb7791f;
      // The break rule wraps; the box grows to fit it.
      const rule = T(272, vy + 34, t(`ui.vows.${v.vowId}.breaks`, vowParams(v.vowId)), 14, INK.muteHex).setWordWrapWidth(X(162));
      const vh = Math.max(48, 38 + Math.ceil(rule.height / LP));
      g.fillStyle(col, 0.1).fillRect(X(px + 234), X(py + vy), X(204), X(vh)).lineStyle(X(1), col, 1).strokeRect(X(px + 234), X(py + vy), X(204), X(vh));
      vBox = vh;
      g.fillStyle(held ? 0xf3e3b5 : col, 1).fillCircle(X(px + 253), X(py + vy + 19), X(10)).fillStyle(INK.ink, 1).fillCircle(X(px + 253), X(py + vy + 19), X(6));
      g.fillStyle(held ? 0xf3e3b5 : col, 1).fillCircle(X(px + 253), X(py + vy + 19), X(3));
      T(272, vy + 4, vowName(v.vowId), 32, '#f3e3b5');
      const parts = this.vowLine(u).split(' · ');
      T(272, vy + 23, parts.slice(1).join(' · '), 14, INK.dimHex).setWordWrapWidth(X(160)).setMaxLines(1);
    } else T(234, vy, u.team === 'player' ? 'No vow sworn' : 'Enemies swear no vows', 14, INK.muteHex);
    let ay = v ? vy + vBox + 8 : vy + 16;
    if (player) {
      T(234, ay, 'TRAIT', 14, INK.muteHex);
      T(234, ay + 12, u.traits.length ? u.traits.map((id) => abilityLabel(id)).join(' · ') : '— Empty', 14, u.traits.length ? BONE : INK.muteHex);
      ay += 30;
    }
    T(234, ay, 'ABILITIES', 14, INK.muteHex);
    T(234, ay + 12, u.abilities.map((id) => abilityLabel(id)).join(' · ') || '—', 14, INK.dimHex).setWordWrapWidth(X(204));
    this.overlay = this.children.list.filter((o) => !before.has(o));
  }

  /** Action bar (UX ui-revamp §3): up to 6 buttons, 44 x 42 at a 46 lp pitch, each with a key cap, cooldown, icon and short name. */
  private rebuildButtons(): void {
    for (const b of this.buttons) b.destroy();
    this.buttons = [];
    for (const o of this.secDivider) o.destroy();
    this.secDivider = [];
    const u = activeUnit(this.state);
    if (!u || u.team !== 'player') return;
    const { w: W, h: H } = screenLp();
    const ids = u.abilities.filter((id) => ABILITIES[id]?.type !== 'passive');
    ids.push('wait');
    // Seven or more squeeze the pitch rather than scroll (no unit has that many yet).
    const pitch = ids.length > 6 ? Math.floor(274 / ids.length) : 46;
    const bw = pitch - 2;
    // Centred on the bar's actual width (UX review of #66).
    const x0 = Math.round(W / 2 - (ids.length * pitch - 2) / 2);
    ids.forEach((id, i) => {
      const x = x0 + i * pitch, y = H - 48;
      const objs: Phaser.GameObjects.GameObject[] = [];
      const bg = this.add.rectangle(X(x), X(y), X(bw), X(42), INK.ink2).setOrigin(0).setStrokeStyle(X(1), INK.line).setDepth(1000).setInteractive({ useHandCursor: true });
      const skin = hudBoxSkin(this, X(x), X(y), bw, 42);
      if (skin) { skin.setDepth(1000); bg.setFillStyle(0x000000, 0).setStrokeStyle(); }
      const keyLabel = id === 'wait' ? 'W' : `${i + 1}`;
      const cap = hudBoxSkin(this, X(x + 3), X(y + 3), 9, 9);
      const capText = text(this, X(x + 7.5), X(y + 7.5), keyLabel, 14, INK.dimHex).setOrigin(0.5).setDepth(1002);
      cap?.setTexture('gui-cap').setDepth(1001);
      const cd = text(this, X(x + bw - 4), X(y + 3), '', 14, INK.dimHex).setOrigin(1, 0).setDepth(1001);
      const frame = id === 'wait' ? 'wait' : id;
      const icon = this.textures.exists(UI16) && this.textures.get(UI16).has(frame) ? this.add.image(X(x + bw / 2), X(y + 19), UI16, frame).setScale(LP).setDepth(1001)
        : text(this, X(x + bw / 2), X(y + 19), iconStandIn(id), 24, INK.dimHex).setOrigin(0.5).setDepth(1001);
      const label = text(this, X(x + bw / 2), X(y + 34), '', 14, BONE).setOrigin(0.5).setDepth(1001);
      objs.push(bg, cap!, capText, cd, label);
      if (skin) objs.push(skin);
      if (icon) objs.push(icon);
      bg.on('pointerover', () => { sfx(this, 'ui_hover'); this.hoverBtn = i; this.refreshButtons(); });
      bg.on('pointerout', () => { this.hoverBtn = -1; this.refreshButtons(); this.refreshHint(); });
      bg.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); this.pressAction(i); });
      // UX feel pass §5: a disabled action says why on hover.
      if (id !== 'wait') bg.on('pointerover', () => { const why = this.disabledReason(id); this.setHint(why ? `${abilityLabel(id)}: ${why}` : `${abilityLabel(id)}: ${t(`ui.abilities.${id}.tooltip`, abilityParams(id, effectiveStats(this.state, u).mag))}`); });
      // UX slice battles §1: a Smoked unit's Wait says it gives no bonus CT this time.
      else bg.on('pointerover', () => this.setHint(`Wait or end the turn, then choose a facing (W)${u.modifiers.some((m) => m.noWaitBonus) ? ` · ${t('ui.battle.wait.smoked')}` : ''}`));
      if (id === 'wait' && u.modifiers.some((m) => m.noWaitBonus) && this.textures.exists(UI16)) objs.push(this.add.image(X(x + bw - 2), X(y + 2), UI16, 'status_smoked_mini').setOrigin(1, 0).setScale(LP).setDepth(1002));
      const destroy = () => { for (const o of objs) o?.destroy(); };
      this.buttons.push({ id, bg, label, cd, skin, objs: objs.filter((o) => o !== bg && o !== skin), x, y, destroy });
    });
    // UX jobs-camp-save §5: a 1 lp divider before the secondary class's actives, its name above in mute.
    if (u.secondary) {
      const k = u.abilities.slice(0, u.secondary.from).filter((id) => ABILITIES[id]?.type !== 'passive').length;
      if (k > 0 && k < ids.length - 1) {
        const dx = x0 + k * pitch - 1, y = H - 48;
        const g = this.add.graphics().setDepth(1003);
        g.fillStyle(INK.mute, 1).fillRect(X(dx - 0.5), X(y), X(1), X(42));
        this.secDivider.push(g, text(this, X(dx + 1), X(y - 2), t('ui.jobs.screen.actionDivider', { className: jobClassName(u.secondary.classId) }), 13, INK.muteHex).setOrigin(0, 1).setDepth(1003));
      }
    }
    this.refreshButtons();
  }
  /** The divider and label between primary and secondary actives on the action bar. */
  private secDivider: Phaser.GameObjects.GameObject[] = [];

  private refreshButtons(): void {
    const u = activeUnit(this.state);
    let shown = '';
    this.buttons.forEach((b, i) => {
      let enabled = this.mode.kind === 'move' || this.mode.kind === 'target';
      let suffix = '';
      if (b.id !== 'wait' && u) {
        const cd = u.cooldowns[b.id] ?? 0;
        if (cd > 0) suffix = `${cd}`;
        if (u.usedOnce.includes(b.id)) suffix = '✕';
        enabled &&= !this.state.acted && abilityReady(u, b.id) && targetTiles(this.state, u, b.id).length > 0;
      }
      const selected = this.mode.kind === 'target' && this.mode.abilityId === b.id;
      const name = b.id === 'wait' ? (this.state.moved || this.state.acted ? t('ui.turn.endTurn') : t('ui.turn.wait')) : abilityShort(b.id);
      b.label.setText(name);
      // Pixel fonts come in whole sizes only: a long name is cut to fit the button.
      const room = X((b.bg.width / LP) - 4);
      let cut = name;
      while (b.label.width > room && cut.length > 3) { cut = cut.slice(0, -1); b.label.setText(`${cut}.`); }
      b.cd.setText(suffix);
      const frame: BoxFrame = !enabled ? 3 : selected ? 2 : this.hoverBtn === i ? 1 : 0;
      if (b.skin) setBoxFrame(b.skin, frame);
      else b.bg.setFillStyle(selected || this.hoverBtn === i ? INK.ink3 : INK.ink2).setStrokeStyle(X(1), selected || this.hoverBtn === i ? INK.bone : INK.line);
      // Armed: the button lifts 3 lp. Disabled: 50% (the skin frame carries it; the rest follows).
      const lift = selected ? -X(3) : 0;
      const dy = lift - ((b.bg.getData('lift') as number | undefined) ?? 0);
      if (dy) { for (const o of [b.bg, b.skin, ...b.objs]) (o as unknown as { y: number } | null) && ((o as unknown as { y: number }).y += dy); b.bg.setData('lift', lift); }
      for (const o of b.objs) (o as unknown as Phaser.GameObjects.Components.Alpha).setAlpha?.(enabled ? 1 : 0.5);
      if (selected || (this.hoverBtn === i && !shown)) shown = b.id;
    });
    this.abilityLine?.setText(shown ? this.abilityLineText(shown) : '');
  }

  /** Why an action can't be used now (UX feel pass §5), or null when it can. */
  private disabledReason(id: string): string | null {
    const u = activeUnit(this.state);
    if (!u || id === 'wait') return null;
    if (this.state.acted) return 'Already acted';
    if (u.usedOnce.includes(id)) return 'Once per battle: used';
    const cd = u.cooldowns[id] ?? 0;
    if (cd > 0) return `Cooldown: ${cd} turn${cd === 1 ? '' : 's'}`;
    if (!weaponOk(u, id)) return t('ui.jobs.screen.needsBow');
    if (!abilityReady(u, id)) return 'Not ready';
    if (!targetTiles(this.state, u, id).length) {
      const type = ABILITIES[id]?.type;
      return type === 'heal' || type === 'buff' ? 'Needs an ally in reach' : 'No target in range from here';
    }
    return null;
  }

  /** "Aimed Shot · range 3–6 · +15 hit, ends turn": the armed or hovered action in one line. */
  private abilityLineText(id: string): string {
    if (id === 'wait') return `${t('ui.turn.wait')} · act again sooner`;
    const a = ABILITIES[id];
    if (!a) return abilityLabel(id);
    const u = activeUnit(this.state);
    const parts = [abilityLabel(id)];
    if (a.range) parts.push(a.range[0] === a.range[1] ? `range ${a.range[0]}` : `range ${a.range[0]}–${a.range[1]}`);
    if (a.hitBonus) parts.push(`+${a.hitBonus} hit`);
    if (a.area) parts.push('area');
    const cd = u?.cooldowns[id] ?? 0;
    if (cd > 0) parts.push(`ready in ${cd}`);
    else if (a.cd) parts.push(`cooldown ${a.cd}`);
    if (a.oncePerBattle) parts.push('once per battle');
    return parts.join(' · ');
  }

  /**
   * Slim timeline (UX ui-revamp §3): NEXT and the active name, the active chip 28 x 28 with a bone border, then
   * 22 x 22 chips at a 25 lp pitch with a 2 lp faction band. The hovered or targeted unit gets a red outline,
   * and a dashed ghost marks where the active unit lands after the armed action (or after waiting).
   */
  /**
   * A click on a timeline chip: select it as a target while targeting (never confirms, QA #43), else pan to it.
   * Hovering a chip rebuilds the strip, so the scene's own pointerdown also routes clicks here through
   * chipHits when the rebuilt chip hasn't been hit-tested yet (QA, PR 66).
   */
  private chipClick(id: string): void {
    const u = getUnit(this.state, id);
    if (u.status === 'lost') return;
    if (this.shiftKey?.isDown) { this.openSheet(id); return; }
    if (this.mode.kind === 'target') {
      const au = activeUnit(this.state);
      if (au && targetTiles(this.state, au, this.mode.abilityId).some((p) => samePoint(p, u.pos))) this.selectTarget(u.pos, true);
      return;
    }
    this.setHover({ ...u.pos });
    this.panTo(u.pos);
  }

  private refreshTimeline(): void {
    this.timeline.removeAll(true);
    this.chipHits = [];
    const { w: W } = screenLp();
    const x0 = Math.round(W / 2 - 152);
    const active = this.state.activeId ?? undefined;
    // UX big-maps §5: awake units only; each sleeping group is one chip at the end.
    const awakeUnits = this.state.units.filter((u) => !isAsleep(this.state, u));
    const sleepers = this.sleepingGroups();
    const lim = x0 + 300 - sleepers.length * 25;
    const entries = forecast(awakeUnits, 9, active);
    const a = activeUnit(this.state);
    const sel = this.mode.kind === 'target' ? this.mode.selected : undefined;
    const targetId = sel ? occupant(this.state, sel)?.id : undefined;
    const first = entries[0] ? getUnit(this.state, entries[0].unitId) : undefined;
    this.timeline.add(text(this, X(x0 + 6), X(9), 'NEXT', 14, INK.muteHex));
    let nm = first ? shortName(first) : '';
    const nameT = text(this, X(x0 + 6), X(20), nm, 14, BONE);
    while (nameT.width > X(34) && nm.length > 2) { nm = nm.slice(0, -1); nameT.setText(`${nm}.`); }
    this.timeline.add(nameT);
    // Where the active unit lands after this turn: armed means it will have acted.
    let ghost = -1;
    if (a && a.team === 'player' && !a.civilian) {
      const c = RULES.ctAfterTurn;
      const acted = this.state.acted || this.mode.kind === 'target';
      const ct = this.state.moved && acted ? c.movedAndActed : this.state.moved || acted ? c.oneOnly : c.waited;
      ghost = forecast(awakeUnits, 24, a.id, ct).findIndex((e, i) => i > 0 && e.unitId === a.id);
      // Past the last chip the strip has room for: show it in the last slot.
      if (ghost > 8) ghost = 8;
    }
    let slot = 0;
    const chip = (cx: number, cy: number, size: number, u: Unit, isActive: boolean, downed: boolean) => {
      const out = downed || u.status !== 'ok';
      const lit = this.hoverUnitId === u.id;
      const skin = hudBoxSkin(this, X(cx), X(cy), size, size, out ? 3 : lit || isActive ? 1 : 0);
      // UX slice battles §1: villager chips get a bone band, not blue or red.
      const fill = out ? 0x2e2c2a : u.civilian ? 0x4a453c : u.team === 'player' ? 0x28456a : 0x681f27;
      const hit = this.add.rectangle(X(cx), X(cy), X(size), X(size), fill, skin ? 0.001 : 1).setOrigin(0);
      if (skin) this.timeline.add(skin);
      hit.setInteractive({ useHandCursor: true });
      hit.on('pointerover', () => { this.hoverUnitId = u.id; this.chipHoverId = u.id; this.refresh(); });
      hit.on('pointerout', () => { this.hoverUnitId = null; this.chipHoverId = null; this.refresh(); });
      hit.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => {
        ev.stopPropagation();
        this.chipClick(u.id);
      });
      this.chipHits.push({ x: cx, y: cy, w: size, h: size, id: u.id });
      this.timeline.add(hit);
      const inner = size - 2;
      this.timeline.add(this.add.rectangle(X(cx + 1), X(cy + 1), X(inner), X(inner), fill).setOrigin(0));
      if (this.art) {
        // Head and shoulders from the 48x64 idle frame.
        const img = this.add.image(X(cx + 1 - 11), X(cy + 1 - 4), UNITS48, `${unit48(u)}_se_idle0`).setOrigin(0).setScale(LP).setCrop(11, 4, inner, inner);
        if (out) img.setTint(0x6b6b6b);
        this.timeline.add(img);
      } else this.timeline.add(text(this, X(cx + size / 2), X(cy + size / 2), glyphFor(u), 14).setOrigin(0.5));
      this.timeline.add(this.add.rectangle(X(cx + 1), X(cy + size - 3), X(inner), X(2), out ? 0x4b4b4b : u.civilian ? BONE_EDGE : u.team === 'player' ? FACTION.squadHp : FACTION.court).setOrigin(0));
      // §2: a yielding foe's chip carries the 8×8 flag mini in its corner.
      if (u.yielding && !out && this.textures.exists(UI16)) this.timeline.add(this.add.image(X(cx + size - 1), X(cy + 1), UI16, 'status_yielding_mini').setOrigin(1, 0).setScale(LP));
      const g = this.add.graphics();
      if (isActive) g.lineStyle(X(1), MARK.bone, 1).strokeRect(X(cx + 0.5), X(cy + 0.5), X(size - 1), X(size - 1));
      if (u.id === targetId || (lit && !isActive)) g.lineStyle(X(1), MARK.target, 1).strokeRect(X(cx - 0.5), X(cy - 0.5), X(size + 1), X(size + 1));
      this.timeline.add(g);
      // Names show on hover only, under the strip.
      if (this.chipHoverId === u.id) this.timeline.add(text(this, X(cx + size / 2), X(40), `${downed ? '☠ ' : ''}${u.name}`, 14, BONE).setOrigin(0.5, 0).setStroke(DARK, X(2)));
    };
    const ghostAt = (i: number) => {
      if (i !== ghost) return;
      {
        const gx = x0 + 72 + slot * 25;
        if (gx + 22 <= lim) {
          const g = this.add.graphics();
          g.lineStyle(X(1), MARK.bone, 0.45);
          for (let k = 0; k < 22; k += 4) {
            g.lineBetween(X(gx + k), X(10), X(gx + Math.min(k + 2, 22)), X(10)).lineBetween(X(gx + k), X(32), X(gx + Math.min(k + 2, 22)), X(32));
            g.lineBetween(X(gx), X(10 + k), X(gx), X(10 + Math.min(k + 2, 22))).lineBetween(X(gx + 22), X(10 + k), X(gx + 22), X(10 + Math.min(k + 2, 22)));
          }
          this.timeline.add(g);
          if (a && this.art) this.timeline.add(this.add.image(X(gx + 1 - 11), X(11 - 4), UNITS48, `${unit48(a)}_se_idle0`).setOrigin(0).setScale(LP).setCrop(11, 4, 20, 20).setAlpha(0.45));
          const last = i >= shown.length;
          // UX on #73: the word goes only where it fits: beside a last ghost with room, or under the strip when
          // the objective plate isn't there. A full row drops it.
          if (last && gx + 25 + 22 <= lim) this.timeline.add(text(this, X(gx + 25), X(17), 'after', 14, INK.dimHex));
          else if (!last && !this.objPlate.length) this.timeline.add(text(this, X(gx + 11), X(40), 'after', 14, INK.dimHex).setOrigin(0.5, 0).setStroke(DARK, X(2)));
          slot++;
        }
      }
    };
    // The ghost takes a slot, so one fewer unit chip fits.
    const shown = ghost > 0 ? entries.slice(0, 8) : entries;
    shown.forEach((e, i) => {
      const u = getUnit(this.state, e.unitId);
      if (i === 0) { chip(x0 + 40, 7, 28, u, u.id === active, e.downed); return; }
      ghostAt(i);
      const cx = x0 + 72 + slot * 25;
      if (cx + 22 > lim) return;
      chip(cx, 10, 22, u, false, e.downed);
      slot++;
    });
    ghostAt(shown.length);
    // §2: once the wave is announced, its Raiders join the strip as dashed chips ("Wave 2" on hover).
    const waves = this.state.twists.filter((tw) => tw.announced && !tw.fired);
    let wx = x0 + 72 + slot * 25;
    for (const tw of waves) for (const su of tw.units) {
      if (wx + 22 > lim) break;
      const g = this.add.graphics();
      g.fillStyle(0x2e2c2a, 1).fillRect(X(wx), X(10), X(22), X(22));
      g.lineStyle(X(1), FACTION.court, 1);
      for (let k = 0; k < 22; k += 4) {
        g.lineBetween(X(wx + k), X(10), X(wx + Math.min(k + 2, 22)), X(10)).lineBetween(X(wx + k), X(32), X(wx + Math.min(k + 2, 22)), X(32));
        g.lineBetween(X(wx), X(10 + k), X(wx), X(10 + Math.min(k + 2, 22))).lineBetween(X(wx + 22), X(10 + k), X(wx + 22), X(10 + Math.min(k + 2, 22)));
      }
      this.timeline.add(g);
      if (this.art) this.timeline.add(this.add.image(X(wx + 1 - 11), X(11 - 4), UNITS48, `${unit48({ ...su, statClass: su.statClass } as unknown as Unit)}_se_idle0`).setOrigin(0).setScale(LP).setCrop(11, 4, 20, 20).setAlpha(0.5));
      const hit = this.add.rectangle(X(wx), X(10), X(22), X(22), 0, 0.001).setOrigin(0).setInteractive();
      hit.on('pointerover', () => this.setHint(`${t('ui.battle.twist.chipLabel')} · ${twistLine(tw.def.id, 'hover', { n: tw.units.length })}`));
      hit.on('pointerout', () => this.refreshHint());
      this.timeline.add(hit);
      wx += 25;
    }
    sleepers.forEach((g, i) => {
      const cx = lim + i * 25 + 3;
      const name = groupName(this.battleId, g.id);
      const hit = this.add.rectangle(X(cx), X(10), X(22), X(22), 0x2e2c2a, 1).setOrigin(0).setStrokeStyle(X(1), INK.line).setInteractive({ useHandCursor: true });
      hit.on('pointerover', () => this.setHint(t('ui.groups.asleepCount', { group: name, n: g.units.length })));
      hit.on('pointerout', () => this.refreshHint());
      hit.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, ev: Phaser.Types.Input.EventData) => { ev.stopPropagation(); void this.panToTile(g.units[0]!.pos); });
      this.timeline.add(hit);
      // UX on #73: "z ×3" so the count can't read as "wakes in 3 turns".
      this.timeline.add(text(this, X(cx + 11), X(21), `z×${g.units.length}`, 14, BONE).setOrigin(0.5));
    });
  }

  /** Morale panel (§3): "Squad 50 Steady" with a 2 lp bar, then the foe. */
  private refreshMorale(): void {
    const p = this.state.morale.player;
    const e = this.state.morale.enemy;
    const tier = (team: 'player' | 'enemy') => t(`ui.morale.${teamMorale(this.state, team).name.toLowerCase()}.name`);
    const m = this.morale;
    m.squad.setText(t('ui.morale.squad'));
    m.squadVal.setText(`${p} ${tier('player')}`);
    m.foe.setText(t('ui.morale.foe'));
    m.foeVal.setText(`${e} ${tier('enemy')}`);
    const { x, y, w } = m.at;
    const bar = (by: number, v: number, col: number) => {
      m.bars.fillStyle(INK.ink2, 1).fillRect(X(x + 6), X(by), X(w - 12), X(2));
      m.bars.fillStyle(col, 1).fillRect(X(x + 6), X(by), X(Math.round((w - 12) * Math.max(0, Math.min(100, v)) / 100)), X(2));
    };
    m.bars.clear();
    bar(y + 12, p, FACTION.squadHp);
    bar(y + 25, e, FACTION.court);
    // Bark once when squad morale enters Shaken.
    const shaken = teamMorale(this.state, 'player').name === 'Shaken';
    if (shaken && !this.wasShaken) {
      const speaker = this.state.units.find((u) => u.team === 'player' && u.status === 'ok');
      if (speaker) this.barkFor(speaker.id, 'shaken', true);
    }
    this.wasShaken = shaken;
  }

  private className(u: Unit): string {
    // Battles 2 and 3: villagers are on your side; raiders are named for their stat class (Writing's ui.units).
    const cls = u.classId ? CLASSES[u.classId]!.name : u.civilian ? 'On your side' : u.leader ? 'Leader' : u.statClass && lookup(`ui.units.${u.statClass}.name`) ? String(lookup(`ui.units.${u.statClass}.name`)) : 'Oathcourt';
    return u.status !== 'ok' ? `${u.status.toUpperCase()} (${u.reviveCounter})` : cls;
  }

  /** Stat rows for the hover card. */
  private unitLines(u: Unit, withVow = true): string[] {
    const s = effectiveStats(this.state, u);
    const moraleMove = u.moraleMove ? ` (${u.moraleMove} Shaken)` : '';
    const mods = u.modifiers.map((m) => abilityLabel(m.source)).join(', ');
    return [
      `Atk ${s.atk}  Def ${s.def}  Res ${s.res}  Move ${s.move}${moraleMove}  Eva ${s.eva}`,
      `Facing ${u.facing} ${this.screenArrow(u.facing)} · ${this.actsIn(u)}`,
      mods ? `Effects: ${mods}` : '',
      withVow ? this.vowLine(u) : '',
    ].filter(Boolean);
  }

  /** "acts again in 3": turns until this unit's next turn on the timeline. */
  private actsIn(u: Unit): string {
    if (u.status !== 'ok') return u.status === 'downed' ? `revive window ${u.reviveCounter}` : 'gone';
    const isActive = u.id === this.state.activeId;
    const c = RULES.ctAfterTurn;
    const ct = this.state.moved && this.state.acted ? c.movedAndActed : this.state.moved || this.state.acted ? c.oneOnly : c.waited;
    const list = forecast(this.state.units, 12, this.state.activeId ?? undefined, isActive ? ct : 0);
    const i = list.findIndex((e, k) => (isActive ? k > 0 : true) && e.unitId === u.id);
    return i < 0 ? 'acts later' : i === 0 ? 'acting now' : `acts in ${i}`;
  }

  /** Screen-space arrow for a world facing at the current rotation. */
  private screenArrow(f: Facing): string {
    const d = screenDir(this.iso, DIRS[f]);
    return d.x > 0 ? (d.y > 0 ? '↘' : '↗') : d.y > 0 ? '↙' : '↖';
  }

  private vowLine(u: Unit): string {
    const v = this.state.vows[u.id];
    if (!v) return '';
    const held = v.status === 'intact' && v.progress >= v.goal;
    const key = v.frozen && v.status === 'intact' ? 'frozen' : v.status === 'fulfilled' ? 'kept' : v.status === 'broken' ? 'broken' : v.status === 'lapsed' ? 'lapsed' : held ? 'held' : 'intact';
    const progress = t(`ui.vows.${v.vowId}.progress`, vowParams(v.vowId, v.progress));
    return `${vowName(v.vowId)} · ${t(`ui.sigil.${key}.label`)} · ${t(`ui.sigil.${key}.tooltip`, { progress, goal: v.goal })}`;
  }

  /** A head-and-shoulders portrait with a faction border, into a container (top-left at x, y lp). */
  private portrait(into: Phaser.GameObjects.Container, u: Unit, x: number, y: number, size: number): void {
    into.removeAll(true);
    const out = u.status !== 'ok';
    const border = out ? 0x4b4b4b : u.team === 'player' ? FACTION.squad : FACTION.court;
    into.add(this.add.rectangle(X(x), X(y), X(size), X(size), border).setOrigin(0));
    into.add(this.add.rectangle(X(x + 1), X(y + 1), X(size - 2), X(size - 2), out ? 0x2e2c2a : u.team === 'player' ? 0x28456a : 0x681f27).setOrigin(0));
    if (this.art) {
      const crop = size - 2;
      const ox = Math.round((48 - crop) / 2), oy = 4;
      const img = this.add.image(X(x + 1 - ox), X(y + 1 - oy), UNITS48, `${unit48(u)}_se_idle0`).setOrigin(0).setScale(LP).setCrop(ox, oy, crop, Math.min(crop, 60));
      if (out) img.setTint(0x6b6b6b);
      into.add(img);
    } else into.add(text(this, X(x + size / 2), X(y + size / 2), glyphFor(u), 14).setOrigin(0.5));
  }

  /** Unit card (§3): portrait, name, class, vow sigil, HP bar, one stat row, then facing and when it acts again. */
  private refreshUnitPanel(): void {
    const a = activeUnit(this.state);
    const c = this.card;
    c.bars.clear();
    this.unitVow.clear();
    c.hpLabel.setVisible(!!a && !this.dialogueOn);
    // No active unit (deploy): no empty card either.
    this.cardFrame?.setVisible(!!a && !this.dialogueOn);
    if (this.sheetBtn) for (const o of [this.sheetBtn, this.sheetBtn.getData('glyph') as Phaser.GameObjects.GameObject | undefined]) (o as unknown as Phaser.GameObjects.Components.Visible | undefined)?.setVisible(!!a && !this.dialogueOn);
    if (!a) { for (const o of [c.name, c.cls, c.hpVal, c.stats, c.foot]) o.setText(''); c.portrait.removeAll(true); return; }
    const { x, y, w } = c.at;
    this.portrait(c.portrait, a, x + 6, y + 4, 30);
    // UX on #75: a long name drops to the body face, then is cut, to stay left of the S button.
    const room = X(w - 42 - 38);
    const face = (size: number) => { const f = pixelFont(size); c.name.setFontFamily(f.fontFamily).setFontSize(f.fontSize); };
    face(32);
    c.name.setText(a.name).setColor(a.team === 'player' ? BONE : '#e0876a').setY(X(y + 3));
    // The smaller face sits on the big name's baseline (UX on #75), not at the top of the slot.
    if (c.name.width > room) { face(14); c.name.setY(X(y + 3 + 7)); }
    for (let cut = a.name; c.name.width > room && cut.length > 3;) { cut = cut.slice(0, -1); c.name.setText(`${cut.trimEnd()}…`); }
    c.cls.setText(a.team === 'player' ? this.className(a) : `Enemy · ${this.className(a)}`);
    c.hpVal.setText(`${a.hp}/${a.base.hp}`);
    const bx = x + 22, bw = w - 22 - 6 - c.hpVal.width / LP - 4;
    c.bars.fillStyle(INK.ink2, 1).fillRect(X(bx), X(y + 40), X(bw), X(4));
    c.bars.fillStyle(a.team === 'player' ? FACTION.squadHp : FACTION.court, 1).fillRect(X(bx), X(y + 40), X(Math.round(bw * Math.max(0, a.hp / a.base.hp))), X(4));
    const s = effectiveStats(this.state, a);
    c.stats.setText(`Atk ${s.atk}  Def ${s.def}  Res ${s.res}  Mv ${s.move}  Eva ${s.eva}`);
    c.foot.setText(`Facing ${a.facing} ${this.screenArrow(a.facing)} · ${this.actsIn(a)}`);
    this.drawVowRow(a);
  }

  /** The vow sigil at the card's top right: a diamond in the vow state's colour, or a dashed ring when none is sworn. */
  private drawVowRow(u: Unit): void {
    const g = this.unitVow;
    g.clear();
    const { x, y, w } = this.card.at;
    const cx = X(x + w - 13), cy = X(y + 13);
    const v = this.state.vows[u.id];
    if (!v) {
      g.lineStyle(X(1), INK.mute, 0.8);
      for (let k = 0; k < 12; k += 2) g.beginPath().arc(cx, cy, X(6), (k / 12) * Math.PI * 2, ((k + 1) / 12) * Math.PI * 2).strokePath();
      return;
    }
    const held = v.status === 'intact' && v.progress >= v.goal;
    const frozen = v.frozen && v.status === 'intact';
    const color = v.status === 'broken' ? COLORS.violet : v.status === 'lapsed' ? COLORS.downed : held ? 0xf3e3b5 : COLORS.gold;
    const d = (r: number) => [{ x: cx, y: cy - r }, { x: cx + r, y: cy }, { x: cx, y: cy + r }, { x: cx - r, y: cy }];
    g.fillStyle(MARK.edge, 1).fillPoints(d(X(7.5)), true);
    g.fillStyle(color, frozen ? 0.4 : 1).fillPoints(d(X(6.5)), true);
  }

  private refreshPanels(preview: ActionPreview | null): void {
    this.refreshUnitPanel();
    const a = activeUnit(this.state);
    let v: PanelView | null = null;
    if (preview) v = this.previewView(preview);
    else if (this.movePv) v = this.moveView(this.movePv);
    else {
      const hu = this.hover ? occupant(this.state, this.hover) : this.hoverUnitId ? getUnit(this.state, this.hoverUnitId) : undefined;
      if (hu && hu.id !== a?.id) {
        const reach = hu.team === 'enemy' && hu.status === 'ok' && a?.team === 'player' ? [this.reachLine(hu)] : [];
        v = { unit: hu, head: shortName(hu), sub: shortName(hu) !== hu.name ? hu.name : this.className(hu), hp: { now: hu.hp, after: hu.hp, max: hu.base.hp, team: hu.team }, lines: [...reach, ...this.unitLines(hu)] };
      } else v = this.tileView();
    }
    this.showPanel(v);
    this.refreshTargetControls(!!v);
  }

  /**
   * The contextual target card (§3): hidden when there is nothing to show, so its space goes to the board.
   * It grows up from H − 6 to fit what it shows, up to 96 lp (UX review of #66).
   */
  private showPanel(v: PanelView | null): void {
    const p = this.pv;
    const on = !this.dialogueOn && !!v && !!(v.head || v.lines.length);
    this.cardShown = on;
    if (!on && this.railRect) this.setRailY(this.railHome);
    for (const o of [p.frame, p.portrait, p.head, p.sub, p.line3, p.rule, p.big, p.reasons, p.hpLabel, p.hpVal, p.bars, p.body, p.strip, p.stripText]) (o as unknown as Phaser.GameObjects.Components.Visible).setVisible(on);
    if (!on || !v) return;
    const { h: H } = screenLp();
    const { x, w } = this.targetRect;
    const targeting = this.mode.kind === 'target';
    // Measure first: header rows, big numbers, HP row, body lines, warning strip.
    const headRows = 1 + (v.sub ? 1 : 0) + (v.line3 ? 1 : 0);
    const headH = Math.max(v.unit ? 27 : 0, 4 + headRows * 8 + 1);
    const bigH = v.big || v.reasons?.length ? 19 : 0;
    const hpH = v.hp ? 11 : 0;
    p.body.setMaxLines(0).setText(v.lines.join('\n'));
    const lines = v.lines.length ? p.body.getWrappedText().length : 0;
    const stripH = v.strip ? 14 : 0;
    // QA on #76: the card grows (up to 136 lp) so Mercy's line, the yield note and the downs line all fit.
    // UX on #76: the card grows (to 136 lp) only while it holds an extra line such as Mercy's; the rail makes room.
    const restMax = (v.tall ? 136 : 96) - headH - 5 - bigH - hpH - stripH - 4;
    const bodyLines = Math.min(lines, Math.max(0, Math.floor(restMax / 9)));
    const h = headH + (bigH || hpH || bodyLines ? 5 : 0) + bigH + hpH + bodyLines * 9 + stripH + 4;
    const y = H - 6 - h;
    this.targetRect = { x, y, w, h };
    if (this.railRect) this.setRailY(v.tall && y - 3 < this.railHome + this.railRect.h ? Math.max(56, y - 3 - this.railRect.h) : this.railHome);
    if (p.frame instanceof Phaser.GameObjects.NineSlice) p.frame.setPosition(X(x), X(y)).setSize(w, h);
    else (p.frame as Phaser.GameObjects.Rectangle).setPosition(X(x), X(y)).setSize(X(w), X(h));
    const tx = v.unit ? x + 32 : x + 6;
    if (v.unit) this.portrait(p.portrait, v.unit, x + 6, y + 5, 22);
    else p.portrait.removeAll(true);
    // Keep the header rows clear of the ◀ ▶ arrows (x = w − 44) while targeting.
    const room = X(w - (tx - x) - (targeting ? 46 : 8));
    const fit = (t: Phaser.GameObjects.Text, s: string, yy: number) => {
      t.setPosition(X(tx), X(yy)).setText(s);
      while (t.width > room && t.text.length > 3) t.setText(`${t.text.slice(0, -2)}…`);
    };
    fit(p.head, v.head, y + 4);
    fit(p.sub, v.sub ?? '', y + 12);
    fit(p.line3, v.line3 ?? '', y + (v.sub ? 20 : 12));
    for (const a of this.targetArrows) (a as Phaser.GameObjects.Image).setY(X(y + 6));
    let cy = y + headH;
    p.rule.setY(X(cy + 1)).setVisible(!!(bigH || hpH || bodyLines));
    cy += 5;
    p.big.setText(v.big ?? '').setY(X(cy - 2));
    p.reasons.setText((v.reasons ?? []).join('\n')).setY(X(cy));
    cy += bigH;
    p.bars.clear();
    p.hpLabel.setVisible(!!v.hp).setY(X(cy));
    p.hpVal.setVisible(!!v.hp).setY(X(cy));
    if (v.hp) {
      const { now, after, max, team } = v.hp;
      p.hpVal.setText(after !== now ? `${now}→${after}${after <= 0 && now > 0 ? ' ☠' : ''}` : `${now}/${max}`).setColor(after < now && (after <= 0 || after < max / 3) ? '#e7a08f' : BONE);
      const bx = x + 20, bw = w - 20 - 6 - p.hpVal.width / LP - 4, by = cy + 3;
      const col = v.unit?.civilian ? 0xb5ac97 : team === 'player' ? FACTION.squadHp : FACTION.court;
      const f = (n: number) => Math.round(bw * Math.max(0, Math.min(max, n)) / max);
      p.bars.fillStyle(INK.ink2, 1).fillRect(X(bx), X(by), X(bw), X(4));
      if (after < now) {
        // The after-hit value, with a dark ghost segment for what the hit takes.
        p.bars.fillStyle(col, 1).fillRect(X(bx), X(by), X(f(after)), X(4));
        p.bars.fillStyle(0x5b1f17, 1).fillRect(X(bx + f(after)), X(by), X(f(now) - f(after)), X(4));
      } else {
        p.bars.fillStyle(col, 1).fillRect(X(bx), X(by), X(f(now)), X(4));
        if (after > now) p.bars.fillStyle(INK.good, 1).fillRect(X(bx + f(now)), X(by), X(f(after) - f(now)), X(4));
      }
      cy += hpH;
    }
    p.body.setY(X(cy)).setMaxLines(bodyLines || 1).setText(v.lines.join('\n')).setVisible(bodyLines > 0);
    cy += bodyLines * 9;
    p.strip.setVisible(!!v.strip).setY(X(cy + 1)).setFillStyle(v.stripOath ? 0x6b4e14 : 0x5b1f17);
    p.stripText.setText(v.strip ?? '').setVisible(!!v.strip).setY(X(cy + 6.5));
  }

  /** Target arrows while there is more than one target (Confirm is a second click or Enter, §3 hint). */
  private refreshTargetControls(cardOn: boolean): void {
    const u = activeUnit(this.state);
    const m = this.mode;
    const valid = m.kind === 'target' && u ? targetTiles(this.state, u, m.abilityId) : [];
    for (const a of this.targetArrows) {
      const on = cardOn && valid.length > 0;
      const many = valid.length > 1;
      (a as Phaser.GameObjects.Image).setVisible(on).setAlpha(many ? 1 : 0.35);
      (a.getData('glyph') as Phaser.GameObjects.Text | undefined)?.setVisible(on).setAlpha(many ? 1 : 0.35);
    }
  }

  /** " · target 2 of 4" while targeting. */
  private targetOf(): string {
    const c = this.targetCount().trim();
    if (!c) return '';
    const [i, n] = c.split('/').map((x) => x.trim());
    return ` · target ${i} of ${n}`;
  }

  /** "2 / 4" for the preview header while targeting. */
  private targetCount(): string {
    const u = activeUnit(this.state);
    if (this.mode.kind !== 'target' || !u) return '';
    const order = this.targetOrder(u, targetTiles(this.state, u, this.mode.abilityId));
    const cur = this.mode.selected ?? this.hover;
    const i = cur ? order.findIndex((p) => samePoint(p, cur)) : -1;
    return i >= 0 ? `  ${i + 1} / ${order.length}` : '';
  }

  /** Tile card (slice-battle-readability §5): terrain name, height and move cost, the rule, and who could hit it. */
  private tileView(): PanelView | null {
    if (!this.hover) return null;
    const tile = tileAt(this.state.map, this.hover);
    if (!tile) return null;
    const [name0, cost, rule0] = terrainInfo(tile);
    // Writing's terrain names and rules (fences, cottage and chapel walls, the well rim, marsh, door, bell stairs).
    const named = this.battleId in SLICE_BATTLES ? lookup(`ui.battle.terrain.${tile.terrain ?? tile.kind}`) as { name?: string; rule?: string } | undefined : undefined;
    const name = named?.name ?? name0;
    const rule = named?.rule ?? rule0;
    const at = this.hover;
    const by = dangerOn ? this.danger().reaches.filter((r) => r.hit.some((p) => samePoint(p, at))).map((r) => shortName(getUnit(this.state, r.unitId))) : [];
    return { head: name, sub: cost === null ? `Height ${tile.height}` : `Height ${tile.height} · Move cost ${cost}`, lines: [rule, ...(by.length ? [`⚠ In reach of ${by.join(', ')}`] : [])].filter(Boolean) };
  }

  /** Move preview (#21) in the card: who the unit could hit from the hovered tile, in words. */
  private moveView(mp: MovePreview): PanelView {
    const n = mp.threats.length;
    const lines: string[] = [];
    for (const th of mp.threats.slice(0, 4)) {
      const names = th.abilities.map((a) => `${abilityShort(a.abilityId)}${a.hitsAlly ? ' ⚠' : ''}`).join(', ');
      lines.push(`${shortName(getUnit(this.state, th.unitId))}: ${names} · ${sideTag(th)}${th.canDown ? ' ☠' : ''}`);
    }
    if (n > 4) lines.push(`+${n - 4} more`);
    if (mp.threats.some((th) => th.abilities.some((a) => a.hitsAlly))) lines.push('⚠ would also catch an ally');
    for (const x of mp.excluded) {
      lines.push(x.reason === 'cooldown' ? t('ui.fromTile.cooling', { ability: abilityLabel(x.abilityId), n: x.readyIn ?? 0 }) : t('ui.fromTile.used', { ability: abilityLabel(x.abilityId) }));
    }
    if (mp.breaksLoneBlade) lines.push(t('ui.fromTile.breaksLoneBlade'));
    // UX slice §2: a move tile inside the danger zone says who could hit it next turn.
    const at = this.hover;
    const by = at ? this.danger().reaches.filter((r) => r.hit.some((p) => samePoint(p, at))).map((r) => shortName(getUnit(this.state, r.unitId))) : [];
    if (by.length) lines.push(`⚠ In reach of ${by.length}: ${by.join(', ')}`);
    const u = activeUnit(this.state);
    return { unit: u ?? undefined, head: n ? t('ui.fromTile.targets', { n }) : t('ui.fromTile.none'), sub: u ? `If ${u.name} moves here` : '', lines };
  }

  private previewView(p: ActionPreview): PanelView {
    const actor = getUnit(this.state, p.actorId);
    const v: PanelView = { head: `${abilityLabel(p.abilityId)}${this.targetCount()}`, lines: [] };
    if (p.breaksVow) {
      const vow = this.state.vows[actor.id];
      const ally = this.state.units.find((o) => o.id !== actor.id && o.team === actor.team && o.status === 'ok' && Math.abs(o.pos.x - p.from.x) + Math.abs(o.pos.y - p.from.y) === 1);
      v.strip = `⚠ ${t('ui.preview.breaksVow')}${vow ? `: ${vowName(vow.vowId)}` : ''}`;
      if (vow && ally) v.lines.push(t('ui.preview.breaksVowDetail', { vow: vowName(vow.vowId), ally: ally.name }));
    }
    if (p.interceptedBy) v.lines.unshift(`Guarded: ${getUnit(this.state, p.interceptedBy).name} takes the hit`);
    // UX slice battles §2: Mercy's own line under the strip, when this attack would damage a yielding foe.
    const vowNow = this.state.vows[actor.id];
    if (p.breaksVow && vowNow?.vowId === 'mercy' && p.victims.some((x) => x.damage > 0 && getUnit(this.state, x.unitId).yielding)) {
      // The red strip already says "Breaks vow: Mercy"; the card body keeps only Writing's reason.
      v.tall = true;
      const w = t('ui.yield.previewWarning', { unit: actor.name });
      v.lines.push(w.startsWith(`${t('ui.preview.breaksVow')}: ${vowName('mercy')}. `) ? w.slice(`${t('ui.preview.breaksVow')}: ${vowName('mercy')}. `.length) : w);
    }
    // UX slice 2-3 §2 (Mercy nudge): another unit hitting a yielder sees whose vow spares it, in oath amber. Confirm works as usual.
    if (!p.breaksVow && !v.strip) {
      const sworn = Object.entries(this.state.vows).find(([id, vs]) => id !== actor.id && vs.vowId === 'mercy' && vs.status === 'intact' && getUnit(this.state, id).team === actor.team);
      if (sworn && p.victims.some((x) => x.damage > 0 && getUnit(this.state, x.unitId).yielding)) {
        v.strip = t('ui.yield.allyMercy', { unit: getUnit(this.state, sworn[0]).name });
        v.stripOath = true;
      }
    }
    // §1: attacking a villager is allowed, but the preview warns.
    if (p.victims.some((x) => x.damage > 0 && getUnit(this.state, x.unitId).civilian)) { v.tall = true; v.lines.push(`⚠ ${t('ui.villagers.attackWarning')}`); }
    // An area hit lists one line per unit, allies first (QA #43).
    if (p.victims.length > 1) {
      const name = (u: Unit) => (shortName(u) !== u.name ? shortName(u) : u.name);
      const mine = (id: string) => Number(getUnit(this.state, id).team === actor.team);
      const vs = [...p.victims].sort((a, b) => mine(b.unitId) - mine(a.unitId));
      v.sub = `Hits ${vs.length}: ${vs.map((x) => name(getUnit(this.state, x.unitId))).join(', ')}`;
      for (const x of vs) {
        const u = getUnit(this.state, x.unitId);
        const ally = u.team === actor.team && x.damage ? '⚠ ' : '';
        if (x.heal || x.revives) v.lines.push(`${name(u)}: ${x.revives ? 'revive, ' : ''}heal ${x.heal}  HP ${u.hp}→${x.hpAfter}`);
        else if (x.damage) v.lines.push(`${ally}${name(u)}: ${x.hit}%  ${x.damage} dmg  HP ${u.hp}→${x.hpAfter}${x.downs ? ' ☠' : ''}`);
        else v.lines.push(`${name(u)}: ${describeEffect(p.abilityId)}`);
      }
      if (this.mode.kind === 'target' && !this.mode.selected) v.lines.push('Click to select');
      return v;
    }
    p.victims.forEach((x, i) => {
      const u = getUnit(this.state, x.unitId);
      const hitsAlly = !!x.damage && u.team === actor.team;
      const reasons = [t(`ui.preview.${x.side}`), x.heightDiff > 0 ? `${t('ui.preview.highGround')} +${x.heightDiff}` : x.heightDiff < 0 ? `${t('ui.preview.lowGround')} ${x.heightDiff}` : ''].filter(Boolean);
      if (i === 0) {
        v.unit = u;
        v.head = `${hitsAlly ? '⚠ ' : ''}${shortName(u)}${hitsAlly ? ' (ally!)' : ''}`;
        v.sub = shortName(u) !== u.name ? u.name : this.className(u);
        // UX on #76: "Raider" over "Raider" reads twice; the second line becomes "Raider · L5".
        if (v.sub === shortName(u) && u.level !== undefined) v.sub = `${v.sub} · L${u.level}`;
        v.line3 = `${abilityLabel(p.abilityId)}${this.targetOf()}`;
        if (x.heal || x.revives) {
          v.big = `${x.revives ? 'Revive ' : ''}+${x.heal}`;
          v.hp = { now: u.hp, after: x.hpAfter, max: u.base.hp, team: u.team };
        } else if (x.damage) {
          v.big = `${x.hit}%  ${x.damage} dmg`;
          // §1: a Shove or Shield Bash into a fence says so: "+3 (fence)".
          v.reasons = [...reasons, ...(x.pushedTo ? ['pushed'] : []), ...(x.blocked ? [`+${x.blocked.bonus} (${x.blocked.by})`] : [])];
          if (u.yielding) { v.tall = true; v.lines.push(t('ui.yield.targetLine')); }
          v.hp = { now: u.hp, after: x.hpAfter, max: u.base.hp, team: u.team };
          // QA on #76: a tall card (Mercy, a yielder) is full; the ☠ beside the HP numbers says it there.
          if (x.downs && !v.tall) v.lines.push('☠ This hit downs them');
        } else {
          v.lines.push(describeEffect(p.abilityId));
          v.hp = { now: u.hp, after: u.hp, max: u.base.hp, team: u.team };
        }
      } else if (x.heal || x.revives) v.lines.push(`${u.name}: ${x.revives ? 'revive, ' : ''}heal ${x.heal}  HP ${u.hp}→${x.hpAfter}`);
      else if (x.damage) v.lines.push(`${shortName(u)}: ${x.hit}% ${x.damage}  HP ${u.hp}→${x.hpAfter}${x.downs ? ' ☠' : ''}`);
      else v.lines.push(`${u.name}: ${describeEffect(p.abilityId)}`);
    });
    const mods = v.unit?.modifiers.map((m) => abilityLabel(m.source)) ?? [];
    if (mods.length) v.lines.push(`Effects: ${[...new Set(mods)].join(', ')}`);
    if (this.mode.kind === 'target' && !this.mode.selected) v.lines.push('Click to select, again to confirm');
    return v;
  }

  private refreshUnits(): void {
    this.placedSigils = []; // sigils placed this pass count as obstacles for the next (QA #33 follow-up)
    for (const u of this.state.units) this.drawUnit(u);
    this.liftHpBars();
  }

  /** Neighbouring HP bars that would overlap on screen: the unit further back lifts its bar 5 lp per clash. */
  private liftHpBars(): void {
    const live = this.state.units.filter((u) => u.status === 'ok' && this.views.get(u.id)?.sprite)
      .sort((a, b) => this.dep(b.pos.x, b.pos.y) - this.dep(a.pos.x, a.pos.y));
    const placed: Vec[] = [];
    // The active unit's tile mark and ring (64x32 diamond) also count as taken (UX review of #49).
    const act = activeUnit(this.state);
    const av = act && act.status === 'ok' ? this.views.get(act.id) : undefined;
    const bar = -(this.tokenH - 1);
    const hits = (u: Unit, x: number, y: number) => placed.some((p) => Math.abs(p.x - x) < 46 && Math.abs(p.y - y) < 10)
      || (!!av && act!.id !== u.id && Math.abs(av.root.x - x) < 32 + 21 && y + bar + 8 > av.root.y - 18 && y + bar - 1 < av.root.y + 18);
    for (const u of live) {
      const v = this.views.get(u.id)!;
      let lift = 0;
      while (lift > -20 && hits(u, v.root.x, v.root.y + lift)) lift -= 10;
      // Two lifts at most (UX): past that the back bar only shows on hover, or for the active unit or target.
      const clash = lift <= -20 && hits(u, v.root.x, v.root.y + lift);
      const sel = this.mode.kind === 'target' ? this.mode.selected : undefined;
      const keep = this.hoverUnitId === u.id || samePoint(this.hover ?? { x: -1, y: -1 }, u.pos) || this.state.activeId === u.id || (!!sel && samePoint(sel, u.pos));
      v.hp.setY(clash ? -20 : lift).setVisible(!clash || keep);
      if (clash && !keep) continue;
      placed.push({ x: v.root.x, y: v.root.y + lift });
    }
  }

  /** Redraw tile highlights for the current mode and hover. */
  private refreshOverlays(): ActionPreview | null {
    for (const g of [...this.overlays, ...this.hatches, ...this.lines]) g.clear();
    this.targetMark.clear().setData('draw', null).setData('frame', -1);
    this.movePv = null;
    const u = activeUnit(this.state);
    let preview: ActionPreview | null = null;
    const paint = (p: Point, color: number, alpha: number, stroke = false, width = 2) => {
      const g = (stroke ? this.lines : this.overlays)[p.y * this.state.map.width + p.x];
      if (!g) return;
      const d = this.td(p.x, p.y, this.drawH(p));
      if (stroke) g.lineStyle(width, color, alpha).strokePoints(d, true);
      else g.fillStyle(color, alpha).fillPoints(d, true);
    };
    /** Range tiles (UX v2.4): fill plus a 1 px per-tile outline at 60%. */
    const range = (p: Point, color: number, alpha: number) => { paint(p, color, alpha); paint(p, color, 0.6, true, 1); };
    /** UX §4: 2 lp of colour with a 1 lp dark edge (1 lp = 2 layout units at map zoom 1). */
    const mark = (p: Point, color: number, brackets = false, into?: Phaser.GameObjects.Graphics) => {
      const g = into ?? this.lines[p.y * this.state.map.width + p.x];
      if (!g) return;
      const d = this.td(p.x, p.y, this.drawH(p));
      // Same family as the GUI frames (Art): the cursor sheet's navy drop edge, 1 lp lower, under a 2 lp line.
      // UX v2.2: 3 px of colour over a 1 px dark edge, the edge dropped 1 px.
      const drop = d.map((q) => ({ x: q.x, y: q.y + 1 }));
      g.lineStyle(5, CURSOR.edge, 1).strokePoints(drop, true);
      g.lineStyle(3, color, 1).strokePoints(d, true);
      if (!brackets) return;
      // Four corner brackets just outside the diamond, 6 px along each edge.
      const c = { x: d.reduce((a, q) => a + q.x, 0) / 4, y: d.reduce((a, q) => a + q.y, 0) / 4 };
      for (let i = 0; i < 4; i++) {
        const v = d[i]!, out = { x: v.x + (v.x - c.x) * 0.25, y: v.y + (v.y - c.y) * 0.25 };
        for (const n of [d[(i + 1) % 4]!, d[(i + 3) % 4]!]) {
          const len = Math.hypot(n.x - v.x, n.y - v.y);
          const e = { x: out.x + ((n.x - v.x) / len) * 6, y: out.y + ((n.y - v.y) / len) * 6 };
          g.lineStyle(5, CURSOR.edge, 1).lineBetween(out.x, out.y + 1, e.x, e.y + 1);
          g.lineStyle(3, color, 1).lineBetween(out.x, out.y, e.x, e.y);
        }
      }
    };
    // Bulwark break radius (UX): faint gold outline on tiles within breakRadius while the vow is Intact or Held.
    for (const b of this.state.units) {
      const v = this.state.vows[b.id];
      if (!v || v.vowId !== 'bulwark' || v.status !== 'intact' || v.frozen || b.status !== 'ok') continue; // hidden when Kept, Broken or frozen
      const r = bulwarkReach(b); // break radius = current Guard reach
      for (let y = b.pos.y - r; y <= b.pos.y + r; y++) {
        for (let x = b.pos.x - r; x <= b.pos.x + r; x++) {
          if (Math.abs(x - b.pos.x) + Math.abs(y - b.pos.y) <= r && tileAt(this.state.map, { x, y })) paint({ x, y }, 0xc9a35a, 0.55, true, 1.5);
        }
      }
    }
    if (u && u.team === 'player' && !u.civilian) {
      if (this.mode.kind === 'move' && !this.state.moved) {
        const tree = moveTree(this.state, u);
        const reach = reachableTiles(this.state, u);
        for (const n of reach) range(n.pos, RANGE.move, 0.45);
        this.rangeEdge(reach.map((n) => n.pos).concat([u.pos]));
        if (this.hover && tree.has(key(this.hover)) && !occupant(this.state, this.hover)) {
          for (const p of pathTo(tree, this.hover)) paint(p, RANGE.move, 0.45);
        }
        // Move preview (#21): from a reachable tile, or the unit's own tile ("stay and attack").
        const h = this.hover;
        if (h && (samePoint(h, u.pos) || (tree.has(key(h)) && !occupant(this.state, h)))) this.movePv = this.movePreviewAt(u, h);
      } else if (this.mode.kind === 'move' && !this.state.acted) {
        // After moving, keep showing who is in reach from where the unit now stands (QA #26).
        this.movePv = this.movePreviewAt(u, u.pos);
      }
      if (this.movePv && this.mode.kind === 'move') {
        const from = this.state.moved ? u.pos : this.hover!;
        paint(from, PV.bone, this.state.moved ? 0.35 : 0.75);
        for (const t of this.movePv.threats) {
          const e = getUnit(this.state, t.unitId);
          const g = this.overlays[e.pos.y * this.state.map.width + e.pos.x];
          const c = this.tc(e.pos.x, e.pos.y, this.drawH(e.pos));
          g?.lineStyle(3, PV.ring, 1).strokeEllipse(c.x, c.y, 44, 20);
          if (t.canDown) g?.lineStyle(1.5, PV.ring, 1).strokeEllipse(c.x, c.y, 54, 26); // could be downed from here
        }
      }
      if (this.mode.kind === 'target') {
        const a = ABILITIES[this.mode.abilityId]!;
        const reach: Point[] = [];
        for (let y = 0; y < this.state.map.height; y++) {
          for (let x = 0; x < this.state.map.width; x++) {
            if (a.type !== 'self' && inRange(this.state, a, u.pos, { x, y })) { range({ x, y }, RANGE.attack, 0.35); reach.push({ x, y }); }
          }
        }
        this.rangeEdge(reach);
        const valid = targetTiles(this.state, u, this.mode.abilityId);
        for (const p of valid) paint(p, COLORS.target, 0.9, true);
        const aim = this.mode.selected ?? (this.hover && valid.some((p) => samePoint(p, this.hover!)) ? this.hover : null);
        if (aim) {
          const area = a.type === 'self' ? [u.pos] : areaTiles(this.state, a, u.pos, aim);
          // Single-tile abilities show only the target outline; the area fill is for real areas (UX §4).
          if (area.length > 1 || !this.mode.selected) { for (const p of area) range(p, RANGE.area, 0.35); this.rangeEdge(area); }
          if (this.mode.selected) {
            const sp = this.mode.selected;
            // Target style (UX v2.2): #C0533F 3 px on a 1 px dark edge, brackets too; below the unit's ring.
            this.targetMark.setDepth(this.frontDepth(sp) + 2).setData('draw', null);
            mark(sp, MARK.target, true, this.targetMark);
          }
          preview = previewAction(this.state, u, this.mode.abilityId, aim);
        }
      } else if (this.mode.kind === 'facing') {
        for (const f of FACINGS) {
          const p = { x: u.pos.x + DIRS[f].x, y: u.pos.y + DIRS[f].y };
          if (tileAt(this.state.map, p)) paint(p, COLORS.gold, f === this.mode.facing ? 0.6 : 0.2);
        }
      }
    }
    this.drawDanger();
    // Active unit's tile: bone outline and a 30% bone fill; hover: bone outline only (UX §4).
    if (u && u.status === 'ok') { paint(u.pos, MARK.bone, 0.3); mark(u.pos, MARK.bone); }
    const sel = this.mode.kind === 'target' ? this.mode.selected : undefined;
    if (this.hover && tileAt(this.state.map, this.hover) && !(sel && samePoint(sel, this.hover))) mark(this.hover, MARK.bone);
    return preview;
  }

  private refresh(): void {
    const preview = this.refreshOverlays();
    this.refreshUnits();
    this.refreshSleepPlates();
    this.drawLiveMarks();
    this.drawChips();
    this.refreshPanels(preview);
    this.refreshButtons();
    this.refreshTimeline();
    this.refreshMorale();
    this.refreshHint();
    this.flushEvents();
    if (this.debug) this.debugText.setText(this.debugDump(preview));
  }

  // ---------- move preview (#21) ----------

  private movePreviewAt(u: Unit, p: Point): MovePreview {
    const k = `${this.state.turnNumber}:${u.id}:${key(p)}`;
    let mp = this.movePvCache.get(k);
    if (!mp) {
      if (this.movePvCache.size > 200) this.movePvCache.clear();
      mp = movePreview(this.state, u, p);
      this.movePvCache.set(k, mp);
    }
    return mp;
  }

  /** Clears old move-preview chips. QA #25: chips covered enemy tokens, so the rings on the map
   *  plus the From-this-tile panel carry the detail now. */
  private drawChips(): void {
    for (const o of this.chips) o.destroy();
    this.chips = [];
  }

  private refreshHint(): void {
    const u = activeUnit(this.state);
    let h = '';
    if (this.mode.kind === 'deploy') h = ''; // the swear panel carries its own Begin button
    else if (!u) h = '';
    else if (u.team === 'enemy' || u.civilian) h = `${u.name} is acting…`;
    // UX ui-revamp §3: the move hint hides once the player has moved once this session.
    else if (this.mode.kind === 'move' && canUndoMove(this.state)) h = t('ui.turn.undoHint');
    else if (this.mode.kind === 'move') h = movedOnce ? '' : this.state.moved ? 'Choose an action, or End turn' : 'Click a blue tile to move, or choose an action';
    else if (this.mode.kind === 'target') h = this.mode.selected ? 'Click again or Enter to confirm · Tab next · Esc back' : 'Click a target, or Tab to cycle · Esc back';
    else if (this.mode.kind === 'facing') h = 'Choose facing: click a gold tile or use arrow keys, Enter to confirm';
    this.setHint(h);
  }

  // ---------- input ----------

  private bindInput(): void {
    this.input.mouse?.disableContextMenu();
    const blur = () => { this.blurred = true; }, focus = () => { this.blurred = false; };
    this.game.events.on(Phaser.Core.Events.BLUR, blur);
    this.game.events.on(Phaser.Core.Events.FOCUS, focus);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => { this.game.events.off(Phaser.Core.Events.BLUR, blur); this.game.events.off(Phaser.Core.Events.FOCUS, focus); });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      if (this.drag && p.isDown) {
        const cam = this.cameras.main;
        const dx = p.x - this.drag.x;
        const dy = p.y - this.drag.y;
        if (this.drag.moved || Math.hypot(dx, dy) > 6) {
          this.drag.moved = true;
          this.manualCam = true;
          cam.scrollX -= dx / cam.zoom;
          cam.scrollY -= dy / cam.zoom;
          this.clampCamera();
          this.drag.x = p.x;
          this.drag.y = p.y;
          return;
        }
      }
      const t = this.onBoard(p) ? this.pick(this.cameras.main.getWorldPoint(p.x, p.y)) : null;
      if (t?.x === this.hover?.x && t?.y === this.hover?.y) return;
      this.setHover(t);
    });
    this.input.on('pointerdown', (p: Phaser.Input.Pointer, over: Phaser.GameObjects.GameObject[]) => {
      if (!over.length && p.leftButtonDown()) {
        const s = layoutScale() * LP, lx = p.x / s, ly = p.y / s;
        const c = this.chipHits.find((r) => lx >= r.x && lx < r.x + r.w && ly >= r.y && ly < r.y + r.h);
        if (c) { this.chipClick(c.id); return; }
      }
      if (over.length || !this.onBoard(p)) { if (p.rightButtonDown()) this.cancel(); return; }
      this.drag = { x: p.x, y: p.y, moved: false, button: p.button };
    });
    this.input.on('pointerup', () => {
      const d = this.drag;
      this.drag = null;
      if (!d || d.moved) return;
      // Right-click without dragging cancels; right/middle drag pans (UX §2).
      if (d.button === 2) {
        // Right-click on a unit opens its sheet (UX §4), except while aiming, where it backs out.
        const p2 = this.input.activePointer;
        const tile = this.mode.kind === 'target' ? null : this.pick(this.cameras.main.getWorldPoint(p2.x, p2.y));
        const who = tile ? occupant(this.state, tile) : undefined;
        if (who) this.openSheet(who.id); else this.cancel();
        return;
      }
      if (d.button !== 0) return;
      const p = this.input.activePointer;
      const t = this.pick(this.cameras.main.getWorldPoint(p.x, p.y));
      if (t) { this.hover = t; void this.clickTile(t); }
    });
    this.input.on('wheel', (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => {
      if (this.onBoard(p)) { this.manualCam = true; this.zoomStep(dy > 0 ? -1 : 1, p); }
    });
    const kb = this.input.keyboard!;
    // Shift shows a hovered enemy's reach while an ability is armed (UX slice §2).
    this.shiftKey = kb.addKey(Phaser.Input.Keyboard.KeyCodes.SHIFT, false);
    kb.on('keyup-SHIFT', () => { if (this.mode.kind === 'target') this.refresh(); });
    kb.on('keydown', (e: KeyboardEvent) => {
      if (this.overlayKind === 'sheet') { this.sheetKey(e); return; }
      if (this.overlayKind === 'settings') return; // the Settings panel has its own keys
      if (this.overlayKind) {
        const rows = this.overlayKind === 'pause' || this.overlayKind === 'choice';
        if (this.overlayKind === 'choice' && e.key === 'Escape') { this.choiceEsc?.(); return; }
        if (rows && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          const n = this.pauseRows.length;
          this.pauseRows[(this.pauseFocus + (e.key === 'ArrowUp' ? n - 1 : 1)) % n]!.focus();
          sfx(this, 'ui_hover');
        } else if (rows && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          this.pauseRows[this.pauseFocus]?.press();
        } else if (e.key === 'Escape' || e.key === 'h' || e.key === 'H' || e.key === '?') this.closeOverlay();
        return;
      }
      if (e.key === 'h' || e.key === 'H' || e.key === '?') { this.openOverlay('help'); return; }
      if (e.key === 's' || e.key === 'S') { this.openSheetFor(); return; }
      if (e.key >= '1' && e.key <= '9') this.pressAction(Number(e.key) - 1);
      else if (e.key === 'w' || e.key === 'W') this.pressAction(this.buttons.findIndex((b) => b.id === 'wait'));
      else if (e.key === 'Escape') { if (!this.cancel() && ['move', 'facing', 'deploy'].includes(this.mode.kind)) this.openOverlay('pause'); }
      else if (e.key === 'u' || e.key === 'U') this.takeBackMove();
      else if (e.key === 'm' || e.key === 'M') toggleMute(this);
      else if (e.key === 'd' || e.key === 'D') this.toggleDebug();
      else if (e.key === 'q' || e.key === 'Q') this.rotateView(-1);
      else if (e.key === 'e' || e.key === 'E') this.rotateView(1);
      else if (e.key === 'r' || e.key === 'R' || e.key === 'Home') this.resetCamera();
      else if (e.key === '+' || e.key === '=') { this.manualCam = true; this.zoomStep(1); }
      else if (e.key === '-' || e.key === '_') { this.manualCam = true; this.zoomStep(-1); }
      else if ((e.key === 'c' || e.key === 'C') && this.mode.kind === 'deploy') this.openParty('classes');
      else if (e.key === 'c' || e.key === 'C') this.centerOnActive();
      else if (e.key === 't' || e.key === 'T') this.toggleDanger();
      else if (e.key === 'n' || e.key === 'N') this.toggleMinimap();
      else if (e.key === 'g' || e.key === 'G') this.nextGroup();
      else if (e.key === 'f' || e.key === 'F') this.toggleFast();
      else if (e.key === 'o' || e.key === 'O') this.jumpObjective();
      else if ((e.key === 'p' || e.key === 'P') && this.mode.kind === 'deploy') this.openParty();
      else if ((e.key === 'z' || e.key === 'Z') && this.mode.kind === 'deploy' && this.setup.deployZones) {
        const zs = this.setup.deployZones;
        this.zoneView = (this.zoneView + 1) % zs.length;
        this.frameDeploy(zs[this.zoneView]!.id);
      }
      else if (e.key === 'Shift' && this.mode.kind === 'target') this.refresh();
      else if (this.mode.kind !== 'facing' && e.key.startsWith('Arrow')) {
        const cam = this.cameras.main;
        const step = (48 * layoutScale()) / cam.zoom;
        this.manualCam = true;
        if (e.key === 'ArrowLeft') cam.scrollX -= step;
        if (e.key === 'ArrowRight') cam.scrollX += step;
        if (e.key === 'ArrowUp') cam.scrollY -= step;
        if (e.key === 'ArrowDown') cam.scrollY += step;
        this.clampCamera();
      }
      else if (e.key === 'Tab') { e.preventDefault(); this.cycleTarget(e.shiftKey ? -1 : 1); }
      else if ((e.key === 'Enter' || e.key === ' ') && this.mode.kind === 'target') { e.preventDefault(); this.confirmTarget(); }
      else if (e.key === 'Enter' && this.mode.kind === 'move' && this.hover) void this.clickTile(this.hover);
      else if (this.mode.kind === 'facing') {
        // Arrow keys mean the same screen direction at every rotation.
        const screen: Record<string, Facing> = { ArrowUp: 'N', ArrowRight: 'E', ArrowDown: 'S', ArrowLeft: 'W' };
        const want = screen[e.key] ? DIRS[screen[e.key]!] : null;
        const f = want ? FACINGS.find((g) => samePoint(viewDir(this.iso, DIRS[g]), want)) : undefined;
        const u = activeUnit(this.state);
        if (f && u) { this.autoFacing = false; this.mode = { kind: 'facing', facing: f }; u.facing = f; this.refresh(); }
        if (e.key === 'Enter') this.confirmFacing();
      }
    });
  }

  // ---------- camera (#19) ----------

  /** UX big-maps §1: the player panned or zoomed by hand this turn, so auto-follow stays off until the next unit's turn. */
  private manualCam = false;
  private edgeSince: number | null = null;
  /** The window lost focus: no edge-scroll until it's back. */
  private blurred = false;

  /** Edge-scroll: pointer within 12 lp of a window edge for 250 ms pans at 360 lp/s (ramping over 200 ms). */
  private edgeScroll(time: number, delta: number): void {
    const p = this.input.activePointer;
    const u = activeUnit(this.state);
    const off = !settings().edgeScroll || !!this.drag || !!this.overlayKind || this.dialogueOn || !!this.swingView
      || (u?.team === 'enemy' && this.mode.kind !== 'deploy') || !this.input.isOver || this.blurred;
    const s = layoutScale() * LP, lx = p.x / s, ly = p.y / s;
    const { w: W, h: H } = screenLp();
    const dx = lx < EDGE_LP ? -1 : lx > W - EDGE_LP ? 1 : 0, dy = ly < EDGE_LP ? -1 : ly > H - EDGE_LP ? 1 : 0;
    if (off || (!dx && !dy) || this.inHud(lx, ly, EDGE_LP)) { this.edgeSince = null; return; }
    this.edgeSince ??= time;
    const held = time - this.edgeSince - EDGE_DELAY;
    if (held < 0) return;
    const cam = this.cameras.main;
    const v = EDGE_SPEED * Math.min(1, held / EDGE_RAMP) * (delta / 1000) * s / cam.zoom;
    const n = Math.hypot(dx, dy);
    cam.scrollX += (dx / n) * v;
    cam.scrollY += (dy / n) * v;
    this.manualCam = true;
    this.clampCamera();
  }

  /**
   * The main camera shows the board and can pan, zoom and rotate; a second, fixed camera
   * draws the HUD. Objects at depth 999 and above are HUD; everything else is board.
   */
  private setupCameras(): void {
    this.homeCamera();
    this.uiCam = this.cameras.add(0, 0, 1280, 720).setName('ui');
    fitCamera(this.uiCam);
    this.events.on(Phaser.Scenes.Events.PRE_RENDER, this.sortCameras, this);
    this.events.on(RESCALE, this.onRescale, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.events.off(Phaser.Scenes.Events.PRE_RENDER, this.sortCameras, this);
      this.events.off(RESCALE, this.onRescale, this);
    });
  }

  /** Map zoom as a multiple of the layout zoom: 1 is the default view at any window size. */
  private get mapZoom(): number { return this.cameras.main.zoom / layoutScale(); }

  /** The whole-number scale changed (window resized): keep the board centre and the nearest zoom step. */
  private onRescale(): void {
    const main = this.cameras.main;
    // The canvas has already been resized, so use the size the camera had when it last rendered.
    const centre = { x: main.scrollX + this.lastCamSize.w / 2, y: main.scrollY + this.lastCamSize.h / 2 };
    const was = main.zoom / this.lastLayoutScale;
    this.lastLayoutScale = layoutScale();
    const zs = mapZooms();
    const z = zs.reduce((best, v) => (Math.abs(v - was) < Math.abs(best - was) ? v : best), zs[0]!);
    fitCamera(main);
    main.setZoom(layoutScale() * z).centerOn(centre.x, centre.y);
    fitCamera(this.uiCam);
    this.lastCamSize = { w: main.width, h: main.height };
    this.clampCamera();
    // The logical screen changed size: lay the HUD out again on the new W x H (UX §8).
    this.closeOverlay();
    this.buildHud();
    this.redrawDeploy?.();
    this.refresh();
  }

  /** Map safe area centre in layout units (UX ui-revamp §3: y SAFE_TOP to H - SAFE_BOTTOM, x 0 to W - SAFE_RIGHT); centring and pans aim here. */
  private safeCentre(): Vec {
    const { w: W, h: H } = screenLp();
    return { x: X((W - SAFE_RIGHT) / 2), y: X((this.safeTop() + H - SAFE_BOTTOM) / 2) };
  }

  /** Camera scroll that puts world point w at the safe-area centre. */
  private scrollToSafe(w: Vec): Vec {
    const s = this.safeCentre();
    return this.scrollToScreen(w, s.x, s.y);
  }

  /** Camera scroll that puts world point w at a screen point given in layout units. */
  private scrollToScreen(w: Vec, sx: number, sy: number): Vec {
    const c = this.cameras.main;
    const ls = layoutScale();
    return { x: w.x - c.width / 2 - (sx * ls - c.width / 2) / c.zoom, y: w.y - c.height / 2 - (sy * ls - c.height / 2) / c.zoom };
  }

  /**
   * UX camera spec: a safe-area centre at w, moved so the map never leaves more than 25% of the safe area
   * empty on a side; a map that fits the safe area is centred instead.
   */
  private clampToMap(w: Vec): Vec {
    const b = this.mapBounds();
    const { w: W, h: H } = screenLp();
    const z = this.cameras.main.zoom / layoutScale(); // device px per world px, over device px per lp
    const sw = X(W - SAFE_RIGHT) / z, sh = X(H - SAFE_BOTTOM - this.safeTop()) / z; // safe area in world px
    const fit = (v: number, lo: number, hi: number, span: number) => {
      const a = lo - span * 0.25 + span / 2, c = hi + span * 0.25 - span / 2;
      return a > c || hi - lo <= span ? (lo + hi) / 2 : Math.min(c, Math.max(a, v));
    };
    return { x: fit(w.x, b.l, b.r, sw), y: fit(w.y, b.t, b.b, sh) };
  }

  /** Middle of the drawn map: from the highest tile top to the bottom of the level -1 slabs, at this rotation. */
  private mapMiddle(): Vec { const b = this.mapBounds(); return { x: (b.l + b.r) / 2, y: (b.t + b.b) / 2 }; }

  private boundsCache: { rot: number; b: { l: number; r: number; t: number; b: number } } | null = null;
  private mapBounds(): { l: number; r: number; t: number; b: number } {
    const rot = this.iso.rot ?? 0;
    if (!this.swingView && this.boundsCache?.rot === rot) return this.boundsCache.b;
    const b = this.measureBounds();
    if (!this.swingView) this.boundsCache = { rot, b };
    return b;
  }

  private measureBounds(): { l: number; r: number; t: number; b: number } {
    const { width, height } = this.state.map;
    let t = Infinity, b = -Infinity, l = Infinity, r = -Infinity;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const top = this.tc(x, y, Math.max(0, this.drawH({ x, y })));
      const low = this.tc(x, y, -1);
      t = Math.min(t, top.y - this.iso.tileH / 2); b = Math.max(b, low.y + this.iso.tileH / 2 + this.iso.step);
      l = Math.min(l, top.x - this.iso.tileW / 2); r = Math.max(r, top.x + this.iso.tileW / 2);
    }
    return { l, r, t, b };
  }

  /** Default framing: layout zoom, the map centre in the middle of the safe area. */
  private homeCamera(): void {
    const c = this.cameras.main;
    fitCamera(c);
    c.setZoom(layoutScale() * mapHome());
    this.lastCamSize = { w: c.width, h: c.height };
    const u = activeUnit(this.state);
    const m = this.scrollToSafe(this.frameUnits(this.clampToMap(u ? this.tc(u.pos.x, u.pos.y, this.drawH(u.pos)) : this.mapMiddle())));
    c.setScroll(m.x, m.y);
  }

  /** World box around every unit still on the board (body art, as keepClear measures it). */
  private unitsBox(only?: Unit[]): { l: number; r: number; t: number; b: number } | null {
    if (this.swingView) return this.atRest(() => this.unitsBox(only));
    const us = (only ?? this.state.units).filter((u) => u.status !== 'lost');
    if (!us.length) return null;
    const ws = us.map((u) => this.tc(u.pos.x, u.pos.y, this.drawH(u.pos)));
    // QA on #62: the active unit's ▼ sits above its body (2 px bob included), so it counts toward the top.
    const tops = us.map((u, i) => ws[i]!.y - (u.id === this.state.activeId && u.status === 'ok' ? Math.max(60, this.tokenH + 17) : 60));
    return { l: Math.min(...ws.map((w) => w.x)) - 20, r: Math.max(...ws.map((w) => w.x)) + 20, t: Math.min(...tops), b: Math.max(...ws.map((w) => w.y)) + 12 };
  }

  /**
   * QA S3 (gate report): move a safe-area centre the least distance that puts every unit inside the safe area,
   * so nobody starts under the timeline or the bottom panels. If they can't all fit, keep the top row clear.
   */
  /**
   * The units the camera frames: everyone when they fit in the safe area; otherwise (Director) the active unit
   * and the units it can reach or be reached by.
   */
  /** Top of the map safe area: below the objective plate while it shows (QA on #73, 720p top row). */
  private safeTop(): number { return this.objPlate.length ? 54 : SAFE_TOP; }

  private frameBox(): { l: number; r: number; t: number; b: number } | null {
    const box = this.unitsBox();
    if (!box) return null;
    const { w: W, h: H } = screenLp();
    const z = this.cameras.main.zoom / layoutScale();
    const sw = X(W - SAFE_RIGHT) / z, sh = X(H - SAFE_BOTTOM - this.safeTop()) / z;
    const active = activeUnit(this.state);
    if ((box.r - box.l <= sw && box.b - box.t <= sh) || !active) return box;
    return this.unitsBox(engagedUnits(this.state, active)) ?? box;
  }

  private frameUnits(want: Vec): Vec {
    const box = this.frameBox();
    if (!box) return want;
    const { w: W, h: H } = screenLp();
    const z = this.cameras.main.zoom / layoutScale();
    const sw = X(W - SAFE_RIGHT) / z, sh = X(H - SAFE_BOTTOM - this.safeTop()) / z;
    // Too big to fit: centre across, and keep the top row clear of the timeline (that's where picks were lost).
    const axis = (v: number, lo: number, hi: number, span: number, tooBig: number) => (hi - lo > span ? tooBig : Math.min(lo + span / 2, Math.max(hi - span / 2, v)));
    // Framing a subset: within the room the subset leaves, keep as much of everyone's top row clear as it can.
    const all = this.unitsBox();
    const wantY = all && all.t < box.t ? all.t + sh / 2 : want.y;
    return { x: axis(want.x, box.l, box.r, sw, (box.l + box.r) / 2), y: axis(wantY, box.t, box.b, sh, box.t + sh / 2) };
  }

  /** True if any framed unit's body (see frameBox) is outside the safe area at the current scroll. */
  private unitsOutOfSafe(): boolean {
    if (this.swingView) return this.atRest(() => this.unitsOutOfSafe());
    const box = this.frameBox();
    if (!box) return false;
    const ls = layoutScale();
    const { w: W, h: H } = screenLp();
    const tl = this.toScreen({ x: box.l, y: box.t }), br = this.toScreen({ x: box.r, y: box.b });
    return tl.y / ls < X(this.safeTop()) - EDGE_EPS || br.y / ls > X(H - SAFE_BOTTOM) + EDGE_EPS || tl.x / ls < -EDGE_EPS || br.x / ls > X(W - SAFE_RIGHT) + EDGE_EPS;
  }

  private lastLayoutScale = layoutScale();
  private lastCamSize = { w: canvasSize().width, h: canvasSize().height };

  private sortCameras(): void {
    this.fitSky();
    for (const o of this.children.list) {
      if (this.sorted.has(o)) continue;
      this.sorted.add(o);
      const depth = (o as unknown as { depth: number }).depth;
      if (depth >= 999) this.cameras.main.ignore(o);
      else this.uiCam.ignore(o);
    }
  }

  /** Anime look (?anime=1): Art's sky gradient behind the board instead of the void. */
  private sky: Phaser.GameObjects.Image | null = null;
  private addSky(): void {
    this.sky = null;
    const key = skyKey(BattleScene.SKY[this.battleId] ?? 'day');
    if (!ANIME || !this.textures.exists(key)) return;
    this.sky = this.add.image(0, 0, key).setScrollFactor(0).setDepth(-100000);
  }
  /** Cover the main camera at any zoom: a scroll-factor-0 image is still scaled by the zoom about the centre. */
  private fitSky(): void {
    if (!this.sky) return;
    const cam = this.cameras.main;
    this.sky.setPosition(cam.width / 2, cam.height / 2).setScale(Math.max(cam.width / this.sky.width, cam.height / this.sky.height) / cam.zoom);
  }
  private static readonly SKY: Partial<Record<string, Sky>> = { saltmarshChapel: 'dusk', hollowRoad: 'dusk' };

  /** True when the pointer is over the board area, not the timeline strip or the bottom panels. */
  private onBoard(p: Phaser.Input.Pointer): boolean {
    const s = layoutScale() * LP; // pointer is in canvas pixels; the HUD is laid out in lp
    return !this.inHud(p.x / s, p.y / s);
  }

  /** True when a point in lp is over a HUD panel (the target card only while it shows). */
  /** `pad` grows each panel, so the edge band beside or under a panel doesn't scroll (QA on #73). */
  private inHud(x: number, y: number, pad = 0): boolean {
    const card = (this.cardFrame as { visible?: boolean } | undefined)?.visible === false ? this.card.at : null;
    const rects = (this.cardShown ? [...this.hudRects, this.targetRect] : this.hudRects).filter((r) => r !== card);
    if (this.mode.kind === 'deploy' && this.deployRect) rects.push(this.deployRect);
    if (this.mini?.back.visible) rects.push(this.mini.at);
    if (this.objPlate.length) { const { w: W } = screenLp(); rects.push({ x: Math.round(W / 2 - 100), y: 40, w: 200, h: 12 }); }
    return rects.some((r) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad);
  }

  /** Zoom steps keep every art pixel a whole number of device pixels (src/view.ts, UX camera spec). */
  private zoomStep(dir: number, at?: Phaser.Input.Pointer): void {
    const zs = mapZooms();
    const cur = this.mapZoom;
    let i = zs.findIndex((z) => Math.abs(z - cur) < 0.01);
    if (i < 0) { const home = mapHome(); i = zs.reduce((b, z, j) => (Math.abs(z - home) < Math.abs(zs[b]! - home) ? j : b), 0); }
    const next = zs[Math.max(0, Math.min(zs.length - 1, i + dir))]!;
    if (Math.abs(next - cur) > 0.001) this.zoomBy(next / cur, at);
  }

  /** Visible world rectangle of the main camera, worked out from scroll and zoom. */
  private worldView(): { l: number; r: number; t: number; b: number } {
    const c = this.cameras.main;
    const hw = c.width / 2 / c.zoom;
    const hh = c.height / 2 / c.zoom;
    return { l: c.scrollX + c.width / 2 - hw, r: c.scrollX + c.width / 2 + hw, t: c.scrollY + c.height / 2 - hh, b: c.scrollY + c.height / 2 + hh };
  }

  /**
   * UX big-maps §1 (review of #73): the view stays inside the board's screen bounding box plus 3 tiles on each
   * side; on an axis where the view is bigger than that, the board is centred on that axis instead.
   */
  private clampCamera(): void {
    const b = this.mapBounds();
    const mx = 3 * this.iso.tileW, my = 3 * this.iso.tileH;
    const c = this.cameras.main;
    const v = this.worldView();
    const axis = (lo: number, hi: number, vlo: number, vhi: number): number => {
      // View bigger than the board (Mill Ford): the board may slide but stays wholly in view, so a fitted
      // board isn't locked to the centre and a drag after R or turn-follow doesn't jump (QA on #73).
      if (vhi - vlo >= hi - lo) return vlo > lo ? lo - vlo : vhi < hi ? hi - vhi : 0;
      return vlo < lo ? lo - vlo : vhi > hi ? hi - vhi : 0;
    };
    c.scrollX += axis(b.l - mx, b.r + mx, v.l, v.r);
    c.scrollY += axis(b.t - my, b.b + my, v.t, v.b);
  }

  /** Screen point of a world point (camera matrix only updates at render, so by hand). */
  private toScreen(w: Vec): Vec {
    const c = this.cameras.main;
    return { x: (w.x - c.scrollX - c.width / 2) * c.zoom + c.width / 2, y: (w.y - c.scrollY - c.height / 2) * c.zoom + c.height / 2 };
  }

  /**
   * Director (QA on #49): keep the active unit and the current target out from under the timeline and HUD
   * panels. If either body leaves the safe area, pan so both sit in it (clamped to the map).
   */
  private keepClear(): void {
    if (this.manualCam) return;
    if (this.swingView) { this.atRest(() => this.keepClear()); return; }
    const u = activeUnit(this.state);
    if (!u) return;
    const pts = [u.pos];
    if (this.mode.kind === 'target' && this.mode.selected) pts.push(this.mode.selected);
    const ls = layoutScale();
    const { w: W, h: H } = screenLp();
    const z = this.cameras.main.zoom;
    const out = pts.some((p) => {
      const c = this.toScreen(this.tc(p.x, p.y, this.drawH(p)));
      const top = (c.y - 60 * z) / ls, bottom = (c.y + 12 * z) / ls, l = (c.x - 20 * z) / ls, r = (c.x + 20 * z) / ls;
      return top < X(this.safeTop()) - EDGE_EPS || bottom > X(H - SAFE_BOTTOM) + EDGE_EPS || l < -EDGE_EPS || r > X(W - SAFE_RIGHT) + EDGE_EPS;
    });
    if (!out) return;
    const ws = pts.map((p) => this.tc(p.x, p.y, this.drawH(p)));
    const mid = { x: ws.reduce((a, w) => a + w.x, 0) / ws.length, y: ws.reduce((a, w) => a + w.y, 0) / ws.length - 20 };
    // QA on #59: the pan must not push other units back under the timeline, so it goes through frameUnits too.
    const to = this.scrollToSafe(this.frameUnits(this.clampToMap(mid)));
    this.tweens.add({ targets: this.cameras.main, scrollX: to.x, scrollY: to.y, duration: this.camMs(200), ease: 'Sine.easeInOut' });
  }

  private centerOnActive(animate = false): void {
    const u = activeUnit(this.state);
    if (!u) return;
    const w = this.tc(u.pos.x, u.pos.y, this.drawH(u.pos));
    const c = this.cameras.main;
    // Centre on the map safe area (UX §8), not the whole canvas.
    const { x: sx, y: sy } = this.scrollToSafe(this.frameUnits(this.clampToMap({ x: w.x, y: w.y - 20 })));
    const ms = u.team === 'enemy' || u.civilian ? 200 / this.ff() : 300;
    if (animate) this.tweens.add({ targets: c, scrollX: sx, scrollY: sy, duration: this.camMs(ms), ease: 'Sine.easeInOut' });
    else c.setScroll(sx, sy);
  }

  private zoomBy(f: number, at?: Phaser.Input.Pointer): void {
    // Keep the world point under the pointer fixed. Worked out by hand because the
    // camera matrix only updates at render time.
    const cam = this.cameras.main;
    const sx = at?.x ?? cam.width / 2;
    const sy = at?.y ?? cam.height / 2;
    const wx = (sx - cam.width / 2) / cam.zoom + cam.width / 2 + cam.scrollX;
    const wy = (sy - cam.height / 2) / cam.zoom + cam.height / 2 + cam.scrollY;
    const zs = mapZooms();
    const z = Phaser.Math.Clamp(cam.zoom * f, zs[0]! * layoutScale(), zs[zs.length - 1]! * layoutScale());
    cam.setZoom(z);
    cam.scrollX = wx - (sx - cam.width / 2) / z - cam.width / 2;
    cam.scrollY = wy - (sy - cam.height / 2) / z - cam.height / 2;
    this.clampCamera();
  }

  private resetCamera(): void {
    this.homeCamera();
    if ((this.iso.rot ?? 0) !== 0) this.rotateView(-(this.iso.rot ?? 0));
  }

  /** Turn the board a quarter turn (dir 1 = clockwise), keeping the map centre where it was on screen. */
  private rotateView(dir: number): void {
    if (this.mode.kind === 'busy' && this.tweens.getTweens().length) return;
    // A second turn while the board is still swinging: land the first one now, then start the next from rest.
    this.endSwing();
    const { width, height } = this.state.map;
    const mid = (w: number, h: number) => this.tc((w - 1) / 2, (h - 1) / 2, 0);
    const before = mid(width, height);
    const phi0 = (this.iso.rot ?? 0) * (Math.PI / 2);
    this.iso = { ...this.iso, rot: ((((this.iso.rot ?? 0) + dir) % 4) + 4) % 4 };
    const after = mid(width, height);
    this.cameras.main.scrollX += after.x - before.x;
    this.cameras.main.scrollY += after.y - before.y;
    this.drawMap();
    for (const u of this.state.units) this.placeUnit(u, u.pos);
    // Speech bubbles follow their speaker to the new view position.
    for (const [id, b] of this.bubbles) {
      const u = this.state.units.find((x) => x.id === id);
      if (!u) continue;
      const c = this.tc(u.pos.x, u.pos.y, this.drawH(u.pos));
      b.setPosition(c.x + 14, c.y - 52);
    }
    this.drawCompass();
    // Re-run hover hit-testing: a different tile is under the cursor now.
    const p = this.input.activePointer;
    this.hover = this.onBoard(p) ? this.pick(this.cameras.main.getWorldPoint(p.x, p.y)) : this.hover;
    this.refresh();
    // QA S3: after a turn, frame every unit inside the safe area if any went under the HUD; else keep the active unit clear.
    if (this.unitsOutOfSafe()) {
      const c = this.cameras.main;
      const cur = this.safeWorldCentre();
      const to = this.scrollToSafe(this.frameUnits(cur));
      this.tweens.add({ targets: c, scrollX: to.x, scrollY: to.y, duration: this.camMs(200), ease: 'Sine.easeInOut', onComplete: () => this.keepClear() });
    } else this.keepClear();
    // Camera C: the framing above is worked out for the new rest view; the board then swings into it.
    if (this.art && swingOn) this.startSwing(phi0, phi0 + dir * (Math.PI / 2));
  }

  /** Run with the rest-view projection even mid-swing (camera framing aims at where the board will land). */
  private atRest<T>(f: () => T): T {
    const v = this.swingView;
    this.swingView = null;
    try { return f(); } finally { this.swingView = v; }
  }

  /**
   * Camera C test: swing the board from yaw phi0 to phi1 as textured 3D blocks, then show the 2D atlas again.
   * The 2D board has already been redrawn for the new view; it stays hidden until the swing lands.
   */
  private startSwing(phi0: number, phi1: number): void {
    this.endSwing();
    const { width: W, height: H } = this.state.map;
    const mid = this.tc((W - 1) / 2, (H - 1) / 2, 0);
    if (!this.swingPool) this.swingPool = new SwingLayer(this, this.swingHost());
    this.swing = this.swingPool;
    this.runSwing(phi0, phi1, mid, W, H);
  }

  private swingHost(): SwingHost {
    return {
      map: this.state.map,
      drawH: (p) => this.drawH(p),
      variant: (x, y, n) => this.variant(x, y, n),
      stone: (p) => !!STEPS[this.state.map.id]?.[`${p.x},${p.y}`],
      banks: (p) => [...(BANKS[this.state.map.id]?.[`${p.x},${p.y}`] ?? '')].map((ch) => LOGICAL[ch as 'N']),
      // The scene's own overlay layers follow the swing (tc/td), so the layer draws no danger or hover of its own.
      danger: () => null,
      hover: () => null,
      units: () => this.state.units.filter((u) => u.status !== 'lost').map((u) => ({
        pos: u.pos,
        down: u.status === 'downed',
        place: (p: Vec, depth: number) => {
          const v = this.views.get(u.id);
          if (!v) return;
          v.root.setPosition(p.x, p.y).setDepth(depth);
          v.over.setPosition(p.x, p.y).setDepth(depth + 0.1);
          v.outline.setPosition(p.x, p.y);
          v.sigilRoot.setPosition(p.x, p.y);
        },
      })),
      props: () => this.props.map((img) => { const tile = img.getData('tile') as Point; return { img, tile, h: heightAt(this.state.map, tile), dy: (img.getData('dy') as number) ?? 0 }; }),
    };
  }

  /**
   * The view units face in. Art: units are 2-facing billboards, so mid-swing they keep the old view's facing
   * and flip to the new one when the board passes halfway.
   */
  private faceIso(): IsoConfig {
    return this.faceRot === null ? this.iso : { ...this.iso, rot: this.faceRot };
  }

  private setFaceRot(r: number | null): void {
    if (r === this.faceRot) return;
    this.faceRot = r;
    this.refreshUnits();
  }

  private runSwing(phi0: number, phi1: number, mid: Vec, W: number, H: number): void {
    const st = { phi: phi0 };
    const quarter = (phi: number) => ((Math.round(phi / (Math.PI / 2)) % 4) + 4) % 4;
    const frame = () => {
      this.setFaceRot(quarter(st.phi));
      for (const o of this.mapGfx) if (!this.props.includes(o as Phaser.GameObjects.Image)) o.setVisible(false);
      const view: SwingView = { mid, phi: st.phi, cx: (W - 1) / 2, cy: (H - 1) / 2, tileW: this.iso.tileW, tileH: this.iso.tileH, step: this.iso.step };
      // Everything that projects a tile (units, rings, sigils, overlays, marks) follows the swing through tc/td/dep.
      this.swingView = view;
      this.swing?.draw(view);
      for (const u of this.state.units) this.placeUnit(u, u.pos);
      this.followBubbles();
      this.refreshOverlays();
      this.overlayDepths();
    };
    frame();
    this.swingTween = this.tweens.add({ targets: st, phi: phi1, duration: SWING_MS, ease: 'Sine.easeInOut', onUpdate: frame, onComplete: () => this.endSwing() });
  }

  /** Per-tile overlay layers (fills, hatch, lines) at their tile's draw depth for the current projection. */
  private overlayDepths(): void {
    const W = this.state.map.width;
    this.overlays.forEach((g, i) => {
      const d = this.dep(i % W, Math.floor(i / W)) * 10;
      g.setDepth(d + 1);
      this.hatches[i]?.setDepth(d + 1.1);
      this.lines[i]?.setDepth(d + 1.2);
    });
  }

  /** Speech bubbles stay with their speaker. */
  private followBubbles(): void {
    for (const [id, b] of this.bubbles) {
      const u = this.state.units.find((x) => x.id === id);
      if (!u) continue;
      const c = this.tc(u.pos.x, u.pos.y, this.drawH(u.pos));
      b.setPosition(c.x + 14, c.y - 52);
    }
  }

  private endSwing(): void {
    if (!this.swing) return;
    this.swingTween?.stop();
    this.swingTween = null;
    this.swing.hide();
    this.swing = null;
    this.swingView = null;
    this.faceRot = null;
    for (const o of [...this.mapGfx, ...this.overlays, ...this.hatches, ...this.lines]) o.setVisible(true);
    this.overlayDepths();
    this.followBubbles();
    for (const u of this.state.units) this.placeUnit(u, u.pos);
    this.refresh();
  }

  /** The world point currently at the safe-area centre (inverse of scrollToSafe). */
  private safeWorldCentre(): Vec {
    const c = this.cameras.main;
    const s = this.safeCentre();
    const ls = layoutScale();
    return { x: c.scrollX + c.width / 2 + (s.x * ls - c.width / 2) / c.zoom, y: c.scrollY + c.height / 2 + (s.y * ls - c.height / 2) / c.zoom };
  }

  /** Compass (§3): Art's needle icon, turned with the view in 90° steps only so its pixels stay crisp. */
  private drawCompass(): void {
    const d = screenDir(this.iso, DIRS.N);
    // North's screen direction snapped to the nearest of the four diagonals the board can show.
    const ang = Math.atan2(d.y, d.x) + Math.PI / 2; // 0 when north points straight up
    const step = Math.round((ang - Math.PI / 4) / (Math.PI / 2));
    if (this.compassImg?.active) { this.compassImg.setRotation(step * (Math.PI / 2)); return; }
    const g = this.compass;
    if (!g?.active) return;
    const { x: cx, y: cy } = this.compassAt;
    const len = Math.hypot(d.x, d.y);
    const nx = d.x / len, ny = d.y / len;
    g.clear();
    g.fillStyle(MARK.edge).fillCircle(cx, cy, X(8)).fillStyle(INK.ink2).fillCircle(cx, cy, X(7));
    g.fillStyle(0xc0533f).fillTriangle(cx + nx * X(6), cy + ny * X(6), cx - ny * X(2), cy + nx * X(2), cx + ny * X(2), cy - nx * X(2));
  }

  /** An ink button under an interactive rectangle, which keeps the input but stops drawing. Hover lights it. */
  private skinButton(r: Phaser.GameObjects.Rectangle, state: ButtonState): Phaser.GameObjects.NineSlice | null {
    const b = guiButton(this, r.x, r.y, r.width, r.height);
    if (!b) return null;
    b.setDepth(r.depth);
    r.setFillStyle(0x000000, 0).setStrokeStyle();
    this.setSkin(b, state);
    r.on('pointerover', () => {
      const base = b.getData('base') as ButtonState;
      if (base === 'rest') setButtonState(b, 'hover');
      else if (base === 'primary') setButtonState(b, 'primary-hover');
    });
    r.on('pointerout', () => setButtonState(b, b.getData('base') as ButtonState));
    r.once('destroy', () => b.destroy());
    return b;
  }

  private setSkin(b: Phaser.GameObjects.NineSlice, state: ButtonState): void {
    const hovered = b.getData('state') === 'hover' || b.getData('state') === 'primary-hover';
    b.setData('base', state);
    setButtonState(b, hovered && state === 'rest' ? 'hover' : hovered && state === 'primary' ? 'primary-hover' : state);
  }

  /** Units first (their bodies stand above the terrain), then tiles front to back. */
  private pick(p: Vec): Point | null {
    if (this.swing) return this.swing.pick(p);
    const units = this.state.units.filter((u) => u.status !== 'lost').sort((a, b) => this.dep(b.pos.x, b.pos.y) - this.dep(a.pos.x, a.pos.y));
    for (const u of units) {
      const c = this.tc(u.pos.x, u.pos.y, this.drawH(u.pos));
      // Unit hit box 32x56 px from the feet up (UX v2.2).
      const top = u.status === 'downed' ? c.y - 14 : c.y - 54;
      if (Math.abs(p.x - c.x) <= 16 && p.y >= top && p.y <= c.y + 2) return { ...u.pos };
    }
    return pickTile(this.iso, this.state.map.width, this.state.map.height, (x, y) => this.drawH({ x, y }), p);
  }

  private setHover(t: Point | null): void {
    this.hover = t;
    const occ = t ? occupant(this.state, t) : undefined;
    this.hoverUnitId = occ?.id ?? null;
    if (this.mode.kind === 'facing' && t && !this.autoFacing) {
      const u = activeUnit(this.state);
      if (u && !samePoint(u.pos, t)) this.mode = { kind: 'facing', facing: facingToward(u.pos, t, this.mode.facing) };
      if (u) u.facing = this.mode.facing;
    }
    this.refresh();
  }

  /**
   * Tab / Shift+Tab: step through valid targets (or move tiles), so tiles hidden behind
   * high ground can always be chosen. Enter confirms.
   */
  private cycleTarget(dir: number): void {
    const u = activeUnit(this.state);
    if (!u || u.team !== 'player') return;
    let valid: Point[] = [];
    if (this.mode.kind === 'target') valid = targetTiles(this.state, u, this.mode.abilityId);
    else if (this.mode.kind === 'move' && !this.state.moved) valid = reachableTiles(this.state, u).map((n) => n.pos).filter((p) => !samePoint(p, u.pos));
    if (!valid.length) return;
    if (this.mode.kind === 'target') {
      const order = this.targetOrder(u, valid);
      const cur = this.mode.selected ?? this.hover;
      const i = cur ? order.findIndex((p) => samePoint(p, cur)) : -1;
      const next = order[(i + dir + order.length) % order.length]!;
      this.selectTarget(next, true);
      if (this.offScreen(next)) void this.panToTile(next);
      return;
    }
    const i = this.hover ? valid.findIndex((p) => samePoint(p, this.hover!)) : -1;
    this.setHover(valid[(i + dir + valid.length) % valid.length]!);
  }

  /** Tab order (UX §3): nearest first, then clockwise from screen north. */
  private targetOrder(u: Unit, valid: Point[]): Point[] {
    const from = this.tc(u.pos.x, u.pos.y, 0);
    const angle = (p: Point) => {
      const c = this.tc(p.x, p.y, 0);
      return (Math.atan2(c.x - from.x, -(c.y - from.y)) + Math.PI * 2) % (Math.PI * 2);
    };
    const dist = (p: Point) => Math.abs(p.x - u.pos.x) + Math.abs(p.y - u.pos.y);
    // Tab skips tiles that would only hurt allies (QA #45 note); they stay clickable.
    const m = this.mode;
    const allyOnly = (p: Point) => {
      if (m.kind !== 'target') return false;
      const vs = previewAction(this.state, u, m.abilityId, p).victims;
      return vs.length > 0 && vs.every((v) => v.damage > 0 && getUnit(this.state, v.unitId).team === u.team);
    };
    const keep = valid.filter((p) => !allyOnly(p) || (m.kind === 'target' && m.selected && samePoint(p, m.selected)));
    return (keep.length ? keep : [...valid]).sort((a, b) => dist(a) - dist(b) || angle(a) - angle(b));
  }

  /** First step of targeting: select, show the preview, keep the target on screen. */
  private selectTarget(p: Point, pan = false): void {
    if (this.mode.kind !== 'target') return;
    this.mode = { ...this.mode, selected: { ...p } };
    sfx(this, 'ui_hover');
    this.hover = { ...p };
    this.hoverUnitId = occupant(this.state, p)?.id ?? null;
    if (pan) this.panTo(p);
    this.refresh();
    this.keepClear();
  }

  /** Second step: Enter, Space, the Confirm button or a click on the selection. */
  private confirmTarget(): void {
    if (this.mode.kind !== 'target') return;
    if (this.mode.selected) { void this.clickTile(this.mode.selected); return; }
    const u = activeUnit(this.state);
    if (u && this.hover && targetTiles(this.state, u, this.mode.abilityId).some((t) => samePoint(t, this.hover!))) this.selectTarget(this.hover);
  }

  /** Ease the camera to a tile only if it is off the board area (UX §3, 150 ms). */
  private panTo(p: Point): void {
    const ls = layoutScale();
    const raw = this.toScreen(this.tc(p.x, p.y, this.drawH(p)));
    const sx = raw.x / ls, sy = raw.y / ls;
    const { w: W, h: H } = screenLp();
    if (sx > 80 && sx < X(W - SAFE_RIGHT) - 80 && sy > X(this.safeTop()) + 60 && sy < X(H - SAFE_BOTTOM) - 20) return;
    const c = this.cameras.main;
    const to = this.scrollToSafe(this.tc(p.x, p.y, this.drawH(p)));
    this.tweens.add({ targets: c, scrollX: to.x, scrollY: to.y, duration: this.camMs(150), ease: 'Sine.easeOut' });
  }

  private pressAction(i: number): void {
    this.endSwing();
    const b = this.buttons[i];
    const u = activeUnit(this.state);
    if (!b || !u || u.team !== 'player' || (this.mode.kind !== 'move' && this.mode.kind !== 'target')) return;
    sfx(this, 'ui_click');
    if (b.id === 'wait') {
      this.mode = { kind: 'facing', facing: u.facing };
    } else {
      const why = this.disabledReason(b.id);
      if (why) { this.setHint(`${abilityLabel(b.id)}: ${why}`); sfx(this, 'ui_back'); return; }
      this.mode = this.mode.kind === 'target' && this.mode.abilityId === b.id ? { kind: 'move' } : { kind: 'target', abilityId: b.id };
    }
    this.refresh();
  }

  /** Step back one level; false when there was nothing to step back from (Esc then opens the menu). */
  private cancel(): boolean {
    const was = this.mode;
    if (this.mode.kind === 'target' || (this.mode.kind === 'facing' && !this.state.acted)) sfx(this, 'ui_back');
    if (this.mode.kind === 'target' && this.mode.selected) this.mode = { kind: 'target', abilityId: this.mode.abilityId }; // back one step
    else if (this.mode.kind === 'target') this.mode = { kind: 'move' };
    else if (this.mode.kind === 'facing' && !this.state.acted) this.mode = { kind: 'move' };
    else if (this.mode.kind === 'move' && this.takeBackMove()) return true;
    this.refresh();
    return this.mode !== was;
  }

  /** Move undo (Producer, Dec 18 #6): U, or Esc in move mode, puts the unit back where it started the turn. */
  private takeBackMove(): boolean {
    const u = activeUnit(this.state);
    if (!u || u.team !== 'player' || this.mode.kind !== 'move' || !canUndoMove(this.state)) return false;
    undoMove(this.state);
    this.eventCursor = Math.min(this.eventCursor, this.state.events.length);
    this.placeUnit(u, u.pos);
    this.log.push(t('ui.turn.undone', { unit: u.name }));
    this.logTimes.push(this.time.now);
    sfx(this, 'ui_back');
    this.refresh();
    return true;
  }

  private async clickTile(p: Point): Promise<void> {
    // Camera C: a click mid-swing picks from the swinging board, then lands the turn before acting on it.
    this.endSwing();
    const u = activeUnit(this.state);
    if (!u || u.team !== 'player') return;
    if (this.mode.kind === 'move' && !this.state.moved) {
      const tree = moveTree(this.state, u);
      if (samePoint(p, u.pos) || !tree.has(key(p)) || occupant(this.state, p)) return;
      this.mode = { kind: 'busy' };
      const path = moveUnit(this.state, u.id, p);
      movedOnce = true;
      await this.animateMove(u, path);
      this.mode = { kind: 'move' };
      this.refresh();
    } else if (this.mode.kind === 'target') {
      const abilityId = this.mode.abilityId;
      if (!targetTiles(this.state, u, abilityId).some((t) => samePoint(t, p))) return;
      // Two-step targeting: a click on a new target selects it; a click on the selection confirms.
      if (!this.mode.selected || !samePoint(this.mode.selected, p)) { this.selectTarget(p); return; }
      this.mode = { kind: 'busy' };
      await this.performAbility(u, abilityId, p);
      if (this.state.winner) return this.finish();
      this.afterAct(u, p);
    } else if (this.mode.kind === 'facing') {
      this.confirmFacing();
    }
  }

  /**
   * UX feel pass §4, Auto-face after acting (Settings, On by default): the turn ends facing the last target. The
   * facing step still shows for 600 ms, and an arrow key in that window lets the player pick instead.
   */
  private afterAct(u: Unit, target: Point): void {
    const f = samePoint(u.pos, target) ? u.facing : facingToward(u.pos, target, u.facing);
    u.facing = f;
    this.mode = { kind: 'facing', facing: f };
    this.refresh();
    if (!settings().autoFace) return;
    const token = ++this.autoFaceToken;
    this.autoFacing = true;
    this.time.delayedCall(600, () => {
      if (token !== this.autoFaceToken || !this.autoFacing) return;
      this.autoFacing = false;
      if (this.mode.kind === 'facing' && this.state.activeId === u.id) this.confirmFacing();
    });
  }

  private autoFaceToken = 0;
  /** True inside the 600 ms auto-face window; an arrow key clears it and hands the choice back. */
  private autoFacing = false;

  private confirmFacing(): void {
    if (this.mode.kind !== 'facing') return;
    this.autoFacing = false;
    endTurn(this.state, this.mode.facing);
    this.mode = { kind: 'busy' };
    this.nextTurn();
  }

  // ---------- turn flow ----------

  private nextTurn(): void {
    if (this.state.winner) return this.finish();
    // UX big-maps §6: the plate goes once the first player turn has ended. endTurn clears activeId, so the scene
    // remembers whose turn just ran (QA on #73).
    if (this.lastTurnTeam === 'player' && !this.objPlateGone) this.hideObjectivePlate();
    const u = startNextTurn(this.state);
    if (!u) return this.finish();
    // Villagers are on the squad's side but AI-driven (Design slice rules §1): their turns run like the enemy's.
    const ai = u.team === 'enemy' || u.civilian;
    this.lastTurnTeam = ai ? 'enemy' : 'player';
    if (!isAsleep(this.state, u)) this.manualCam = false;
    this.rebuildButtons();
    // UX big-maps §1: sleeping enemies never move the camera, and their turns pass at once.
    if (isAsleep(this.state, u)) {
      this.mode = { kind: 'busy' };
      endTurn(this.state, u.facing);
      this.time.delayedCall(0, () => this.nextTurn());
      return;
    }
    // UX feel pass §1: no pan to an enemy already inside the safe area.
    if (!ai || this.offScreen(u.pos, 24)) this.centerOnActive(true);
    if (ai) {
      this.mode = { kind: 'busy' };
      this.refresh();
      void this.runEnemy(u);
    } else {
      this.mode = { kind: 'move' };
      this.refresh();
      // QA on #77: a pause left open through the enemy turn redraws, so Quit to title is offered again.
      if (this.overlayKind === 'pause') this.openOverlay('pause');
    }
  }

  /**
   * Enemy phase pacing (UX feel pass §1): ≤ 110 ms a tile, ≤ 350 ms attack hold, the damage number still up while
   * the next actor starts. Holding Space or the ▶▶ toggle runs it at ×3. Target: ≤ 4 s for 5 enemies.
   */
  private ff(): number { return settings().enemyFast || this.spaceKey?.isDown ? 3 : 1; }
  private enemyWait(ms: number): Promise<void> { return this.wait(ms / this.ff()); }

  private async runEnemy(u: Unit): Promise<void> {
    await this.enemyWait(60);
    const plan = planTurn(this.state, u);
    console.info('[oathbound] ai', JSON.stringify(plan));
    if (!samePoint(plan.moveTo, u.pos)) {
      const path = moveUnit(this.state, u.id, plan.moveTo);
      await this.animateMove(u, path);
    }
    if (plan.action) {
      const a = ABILITIES[plan.action.abilityId]!;
      const preview = previewAction(this.state, u, plan.action.abilityId, plan.action.target);
      for (const p of a.type === 'self' ? [u.pos] : areaTiles(this.state, a, u.pos, plan.action.target)) {
        const g = this.overlays[p.y * this.state.map.width + p.x]!;
        g.fillStyle(RANGE.area, 0.35).fillPoints(this.td(p.x, p.y, this.drawH(p)), true);
      }
      this.showPanel(this.previewView(preview));
      await this.enemyWait(300);
      await this.performAbility(u, plan.action.abilityId, plan.action.target, true);
      if (this.state.winner) return this.finish();
    }
    endTurn(this.state, plan.facing);
    await this.enemyWait(40);
    this.nextTurn();
  }

  private async performAbility(u: Unit, abilityId: string, target: Point, enemy = false): Promise<void> {
    if (!enemy) this.resolving = true;
    try { await this.performAbilityInner(u, abilityId, target, enemy); } finally { this.resolving = false; }
  }

  private async performAbilityInner(u: Unit, abilityId: string, target: Point, enemy: boolean): Promise<void> {
    const cast = abilitySound(abilityId);
    if (cast) sfx(this, cast);
    // Attack pose toward the target before the result lands (pack attack strip, 4 frames).
    const av = this.views.get(u.id);
    if (av?.sprite && !samePoint(target, u.pos)) {
      this.pose(u, av, 'attack', screenDir(this.iso, { x: Math.sign(target.x - u.pos.x), y: Math.sign(target.y - u.pos.y) }));
      await (enemy ? this.enemyWait(120) : this.wait(260));
    }
    const results = useAbility(this.state, u.id, abilityId, target);
    for (const r of results) {
      const tv = this.views.get(r.unitId);
      const tu = getUnit(this.state, r.unitId);
      if (tv?.sprite && r.hit && r.damage > 0 && tu.status === 'ok') {
        this.pose(tu, tv, 'damage');
        this.time.delayedCall(350, () => { if (tu.status === 'ok') this.pose(tu, tv, 'idle'); });
      }
    }
    if (isAttack(abilityId) && results.length) {
      const hit = results.some((r) => r.hit && r.damage > 0);
      this.time.delayedCall(cast ? 180 : 0, () => sfx(this, hit ? 'atk_hit' : 'atk_miss'));
    }
    this.refresh();
    for (const r of results) {
      const t = getUnit(this.state, r.unitId);
      if (r.pushedTo) this.placeUnit(t, t.pos);
      const label = !r.hit ? 'MISS' : r.heal ? `+${r.heal}` : r.damage ? `-${r.damage}` : abilityLabel(abilityId);
      this.floatText(t, label, !r.hit ? '#b5ac97' : r.heal ? '#9fd08a' : r.damage ? BONE : '#f5c451');
    }
    // An enemy's number keeps floating while the next actor starts (UX feel pass §1).
    await (enemy ? this.enemyWait(120) : this.wait(600));
  }

  private finish(): void {
    this.refresh();
    sting(this, this.state.winner === 'player' ? 'mus_victory_sting' : 'mus_defeat_sting');
    console.info('[oathbound] battle end', JSON.stringify({ battle: this.battleId, winner: this.state.winner, turns: this.state.turnNumber, seed: this.state.seed }));
    saveResult(this.battleId, this.state.winner === 'player', this.state.turnNumber);
    // Party (gear-acquisition §1-2, §8): a first win pays out and keeps what's left in the pouches.
    const { party, award } = afterBattle(loadParty(), this.battleId, this.state);
    saveParty(party);
    if (this.state.winner === 'player') { this.time.delayedCall(1200, () => this.scene.start('Results', { state: this.state, battle: this.battleId, award })); return; }
    // A loss stays on the board (UX §5): the Writer's loss scene, then the Defeat panel.
    this.time.delayedCall(1200, () => {
      this.dialogueOn = true;
      this.setBottomHud(false);
      playDialogue(this, scene(`${this.battleId}.post.loss`), () => {
        this.dialogueOn = false;
        this.time.delayedCall(0, () => this.showDefeat());
      });
    });
  }

  // ---------- animation helpers ----------

  private wait(ms: number): Promise<void> {
    return new Promise((r) => this.time.delayedCall(ms, r));
  }

  private async animateMove(u: Unit, path: Point[]): Promise<void> {
    const v = this.views.get(u.id)!;
    let prev = path.length ? { ...path[0]! } : u.pos;
    for (const p of path) {
      const c = this.tc(p.x, p.y, this.drawH(p));
      if (!samePoint(p, prev)) this.pose(u, v, 'walk', screenDir(this.iso, { x: p.x - prev.x, y: p.y - prev.y }));
      v.root.setDepth(Math.max(this.dep(p.x, p.y), this.dep(prev.x, prev.y)) * 10 + 5);
      const ms = u.team === 'enemy' || u.civilian ? 90 / this.ff() : 120;
      await new Promise<void>((r) => this.tweens.add({ targets: [v.root, v.outline, v.sigilRoot], x: c.x, y: c.y, duration: ms, onComplete: () => r() }));
      prev = p;
    }
    this.placeUnit(u, u.pos);
    this.refresh();
    if (this.state.activeId === u.id) this.keepClear();
  }

  private floatText(u: Unit, s: string, color: string): void {
    if (!settings().damageNumbers) return;
    const c = this.tc(u.pos.x, u.pos.y, this.drawH(u.pos));
    // UX feel pass: full strength with an ink outline for 800 ms, rising, then a 300 ms fade (no early ghost grey).
    const t = text(this, c.x, c.y - 60, s, 20, color).setOrigin(0.5).setDepth(900).setStroke('#16130f', 4);
    this.tweens.add({ targets: t, y: t.y - 24, duration: 800, ease: 'Sine.easeOut' });
    this.tweens.add({ targets: t, alpha: 0, y: t.y - 32, delay: 800, duration: 300, onComplete: () => t.destroy() });
  }

  // ---------- log, debug and QA hooks ----------

  private flushEvents(): void {
    const events = this.state.events;
    for (; this.eventCursor < events.length; this.eventCursor++) {
      const e = events[this.eventCursor]!;
      const line = this.describe(e);
      if (line) { this.log.push(line); this.logTimes.push(this.time.now); }
      this.react(e);
      if (e.type === 'ability') {
        console.info('[oathbound] action', JSON.stringify({
          turn: this.state.turnNumber, actor: e.unitId, ability: e.abilityId, target: e.target, from: e.preview.from,
          preview: e.preview.victims, results: e.results,
        }));
      }
    }
    this.log = this.log.slice(-14);
    this.logTimes = this.logTimes.slice(-14);
    this.renderLog();
  }

  // ---------- barks, oaths, reactions and banners (Writing's strings) ----------

  private bubbles = new Map<string, Phaser.GameObjects.Text>();

  /** A speech bubble above a unit, in world space so it follows pan, zoom and rotation. */
  /**
   * A speech bubble (UX feel pass §3): centred above the speaker's head, at most 160 lp wide and two lines. While the
   * player is choosing or resolving a target, barks wait and play once the action has resolved.
   */
  private say(unitId: string, line: string, ms = 1800): void {
    if (this.holdBarks()) { this.heldBarks.push({ unitId, line, ms }); return; }
    const u = this.state.units.find((x) => x.id === unitId);
    if (!u || u.status === 'lost') return;
    this.bubbles.get(unitId)?.destroy();
    const c = this.tc(u.pos.x, u.pos.y, this.drawH(u.pos));
    const z = this.cameras.main.zoom / layoutScale();
    const b = text(this, c.x, c.y - this.tokenH - 22, line, 12, '#111318').setOrigin(0.5, 1).setDepth(960)
      .setBackgroundColor('#f5f0e1').setPadding(6, 4, 6, 4).setWordWrapWidth(X(160) / z - 12).setMaxLines(2).setAlign('center');
    this.bubbles.set(unitId, b);
    this.tweens.add({ targets: b, alpha: 0, delay: ms, duration: 300, onComplete: () => { b.destroy(); if (this.bubbles.get(unitId) === b) this.bubbles.delete(unitId); } });
  }

  private heldBarks: { unitId: string; line: string; ms: number }[] = [];
  private resolving = false;

  /** UX on #75: barks wait while the player picks a target or a move tile, and while the action resolves. */
  private holdBarks(): boolean {
    const u = activeUnit(this.state);
    return this.mode.kind === 'target' || this.resolving || (this.mode.kind === 'move' && !!this.hover && u?.team === 'player');
  }

  /** Play barks held during targeting, staggered, once the action has resolved. A bubble already up goes back in the queue. */
  private flushBarks(): void {
    if (this.holdBarks()) {
      for (const [id, b] of this.bubbles) { this.heldBarks.push({ unitId: id, line: b.text, ms: 1400 }); this.tweens.killTweensOf(b); b.destroy(); }
      this.bubbles.clear();
      return;
    }
    if (!this.heldBarks.length) return;
    const held = this.heldBarks.splice(0);
    held.forEach((h, i) => this.time.delayedCall(i * 600, () => this.say(h.unitId, h.line, h.ms)));
  }

  /** One random bark line for a player unit. `force` skips the chance roll; a short cooldown stops spam. */
  private barkFor(unitId: string, kind: string, force = false, chance = 0.4): void {
    const now = this.time.now;
    if (!force && (this.barkRand() > chance || now - (this.lastBarkAt[unitId] ?? -1e9) < 4000)) return;
    const line = bark(unitId, kind, this.barkRand);
    if (!line) return;
    this.lastBarkAt[unitId] = now;
    this.say(unitId, line);
  }

  /** Event banners (UX slice battles §0): a 16 lp line in a 24 lp ink band at H/2 − 80, 1.2 s each, queued. */
  private eventBanners: { s: string; color: string }[] = [];
  private bannerBusy = false;

  private eventBanner(s: string, color = BONE): void {
    this.eventBanners.push({ s, color });
    if (!this.bannerBusy) this.nextEventBanner();
  }

  private nextEventBanner(): void {
    const b = this.eventBanners.shift();
    if (!b) { this.bannerBusy = false; return; }
    this.bannerBusy = true;
    const { w: W, h: H } = screenLp();
    const y = H / 2 - 80;
    const band = this.add.rectangle(X(W / 2), X(y), X(W), X(24), INK.ink, 0.88).setDepth(2400).setAlpha(0);
    const tx = text(this, X(W / 2), X(y), b.s, 32, b.color).setOrigin(0.5).setDepth(2401).setAlpha(0);
    this.tweens.add({ targets: [band, tx], alpha: 1, duration: 150 });
    this.tweens.add({ targets: [band, tx], alpha: 0, delay: 1200, duration: 200, onComplete: () => { band.destroy(); tx.destroy(); this.nextEventBanner(); } });
  }

  /** A slice foe's bark by its stat class or name (Writing keys raider, raiderSlinger, dunmore, selka, villager). */
  private foeBark(u: Unit, kind: string): void {
    const line = bark(u.id, kind, this.barkRand) ?? bark(u.statClass ?? '', kind, this.barkRand);
    if (line) this.say(u.id, line, 1600);
  }

  /** The wave arrived: views for the new units (§2 "Raiders arrive"). */
  private addSpawned(ids: string[]): void {
    for (const id of ids) {
      const u = getUnit(this.state, id);
      u.name = battleUnitName(this.battleId, u);
      if (!this.views.has(id)) this.views.set(id, this.makeUnitView(u));
    }
  }

  private banner(s: string, color: string): void {
    const sc = this.safeCentre();
    const b = text(this, sc.x, sc.y, s, 40, color).setOrigin(0.5).setDepth(2500).setStroke('#000000', 6).setAlpha(0);
    this.tweens.add({ targets: b, alpha: 1, duration: 200, yoyo: true, hold: 900, onComplete: () => b.destroy() });
  }

  private react(e: BattleEvent): void {
    const isPlayer = (id: string) => this.state.units.find((u) => u.id === id)?.team === 'player';
    const reaction = (id: string, vow: string, kind: string) => {
      const line = lookup(`vows.${vow}.reaction.${id}.${kind}`);
      if (typeof line === 'string') this.say(id, line, 2400);
    };
    switch (e.type) {
      case 'turnStart':
        if (isPlayer(e.unitId) && this.mode.kind !== 'deploy') sfx(this, 'unit_select');
        break;
      case 'move':
        sfx(this, 'unit_move');
        break;
      case 'ability':
        if (isPlayer(e.unitId)) this.barkFor(e.unitId, 'attack');
        for (const r of e.results) if (r.hit && r.damage > 0 && isPlayer(r.unitId) && getUnit(this.state, r.unitId).status === 'ok') this.barkFor(r.unitId, 'hit', false, 0.5);
        break;
      case 'downed':
        this.time.delayedCall(220, () => sfx(this, 'unit_down'));
        if (getUnit(this.state, e.unitId).civilian) { this.eventBanner(t('ui.villagers.bannerFell'), '#b5ac97'); this.refreshObjectivePlate(); }
        if (isPlayer(e.unitId)) this.barkFor(e.unitId, 'downed', true);
        else if (e.by && isPlayer(e.by)) this.barkFor(e.by, 'kill', true);
        break;
      case 'revived':
        if (isPlayer(e.unitId)) this.barkFor(e.unitId, 'revived', true);
        break;
      case 'hpCost': case 'thorns': case 'dot': {
        const u = this.state.units.find((x) => x.id === e.unitId);
        if (u && e.damage > 0) this.floatText(u, `-${e.damage}`, e.type === 'hpCost' ? '#e7a08f' : BONE);
        break;
      }
      case 'vowProgress':
        // Held: the guard is done and the vow waits for battle end. No dedicated sound yet; a softer vow_sworn.
        if (e.vowId === 'bulwark' && e.progress >= e.goal) { reaction(e.unitId, e.vowId, 'held'); sfx(this, 'vow_sworn', 0.8); }
        break;
      case 'vowFulfilled':
        // Bulwark is judged at battle end: its reaction belongs to the Reckoning.
        if (!this.state.winner) { reaction(e.unitId, e.vowId, 'kept'); this.banner(t('ui.banner.vowKept'), '#f5c451'); sfx(this, 'vow_kept'); }
        break;
      case 'groupWake':
        void this.onGroupWake(e.groupId);
        break;
      // UX slice battles §1-2.
      case 'yield': {
        const u = getUnit(this.state, e.unitId);
        this.eventBanner(t('ui.yield.bannerYield'));
        this.foeBark(u, 'yield');
        break;
      }
      case 'fled': {
        const u = getUnit(this.state, e.unitId);
        if (e.civilian) { this.eventBanner(t('ui.villagers.bannerEscape')); this.foeBark(u, 'escape'); }
        else { this.eventBanner(t('ui.yield.bannerEscape')); this.foeBark(u, 'flee'); }
        // §1: the villager walks off and fades over 300 ms.
        const v = this.views.get(u.id);
        if (v) this.tweens.add({ targets: v.root, alpha: 0, duration: 300, onComplete: () => v.root.setVisible(false) });
        this.refreshObjectivePlate();
        break;
      }
      case 'twistAnnounce':
        this.eventBanner(twistLine(e.twistId, 'warn'));
        sfx(this, 'vow_sworn', 0.6);
        this.refreshObjectivePlate();
        { const sq = this.state.units.filter((u) => u.team === 'player' && !u.civilian && u.status === 'ok'); const who = sq[Math.floor(this.barkRand() * sq.length)]; if (who) this.barkFor(who.id, 'wave', true); }
        break;
      case 'twist':
        this.addSpawned(e.spawned);
        this.eventBanner(twistLine(e.twistId, 'fire'), '#e7a08f');
        this.refreshObjectivePlate();
        break;
      case 'vowBroken':
        reaction(e.unitId, e.vowId, 'broken');
        sfx(this, 'vow_broken');
        this.banner(t('ui.banner.vowBroken'), '#a78bfa');
        break;
      default:
    }
  }

  private describe(e: BattleEvent): string {
    const n = (id: string) => getUnit(this.state, id).name;
    switch (e.type) {
      // UX on #73: the timeline and hint bar already say whose turn it is; a log line of its own read as orphaned.
      case 'turnStart': return '';
      case 'ability': {
        const parts = e.results.map((r) => `${n(r.unitId)} ${!r.hit ? 'miss' : r.heal ? `+${r.heal}` : r.damage ? `-${r.damage}` : 'ok'}`);
        return `${n(e.unitId)}: ${abilityLabel(e.abilityId)} → ${parts.join(', ')}`;
      }
      case 'downed': return `${n(e.unitId)} is down!`;
      case 'revived': return `${n(e.unitId)} is back up`;
      case 'lost': return `${n(e.unitId)} is lost`;
      case 'morale': return `${t(e.team === 'player' ? 'ui.morale.squad' : 'ui.morale.foe')} morale ${e.delta > 0 ? '+' : ''}${e.delta} (${e.reason})`;
      case 'vowSworn': return `${n(e.unitId)} swears ${vowDef(e.vowId).name}`;
      case 'vowProgress': return `${n(e.unitId)}'s vow: ${e.progress}/${e.goal}`;
      case 'vowFulfilled': return `${n(e.unitId)} keeps ${vowDef(e.vowId).name}!`;
      case 'vowBroken': return `${n(e.unitId)} breaks ${vowDef(e.vowId).name} (${e.cause})`;
      case 'vowFrozen': return `${n(e.unitId)}'s vow is frozen`;
      case 'intercept': return `${n(e.unitId)} guards ${n(e.protectedId)}`;
      // Act 1 classes (Writing's gear-battles strings v0.13): HP costs and Spite's thorns.
      case 'hpCost': return t('ui.log.paysHp', { unit: n(e.unitId), n: e.damage });
      case 'thorns': return t('ui.log.spiteHit', { unit: n(e.unitId), n: e.damage, source: n(e.fromId) });
      // §0: every banner also leaves a log line, so a missed one can be read again.
      case 'yield': return `${n(e.unitId)}: ${t('ui.yield.bannerYield')}`;
      case 'fled': return e.civilian ? `${villagerName(this.state, getUnit(this.state, e.unitId))}: ${t('ui.villagers.bannerEscape')}` : `${n(e.unitId)}: ${t('ui.yield.bannerEscape')}`;
      case 'twistAnnounce': return twistLine(e.twistId, 'warn');
      case 'twist': return twistLine(e.twistId, 'fire');
      case 'battleEnd': return e.winner === 'player' ? 'Victory!' : 'Defeat…';
      default: return '';
    }
  }

  private toggleDebug(): void {
    this.debug = !this.debug;
    this.debugText.setVisible(this.debug);
    this.renderLog();
    this.refresh();
  }

  private debugDump(preview: ActionPreview | null): string {
    const s = this.state;
    const rows = s.units.map((u) => {
      const st = effectiveStats(s, u);
      const cds = Object.entries(u.cooldowns).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}`).join(' ');
      return `${u.id.padEnd(8)} ${u.status.padEnd(6)} hp ${String(u.hp).padStart(2)}/${u.base.hp} ct ${String(u.ct).padStart(3)}\n` +
        `   (${u.pos.x},${u.pos.y},h${heightAt(s.map, u.pos)}) ${u.facing} a${st.atk} d${st.def} r${st.res} mv${st.move} ${cds}`;
    });
    const pv = preview ? `\npreview\n${preview.victims.map((v) => ` ${v.unitId} hit ${v.hit} dmg ${v.damage} ${v.side} dh ${v.heightDiff}`).join('\n')}` : '';
    return [`seed ${s.seed}  turn ${s.turnNumber}  morale P${s.morale.player} E${s.morale.enemy}`, ...rows].join('\n') + pv;
  }

  private screenPointFor(t: Point): Vec | null {
    const c = this.tc(t.x, t.y, this.drawH(t));
    for (let dy = -46; dy <= 14; dy += 2) {
      for (let dx = -28; dx <= 28; dx += 4) {
        const p = { x: c.x + dx, y: c.y + dy };
        // Require a small margin so a click there lands on the tile, not on an edge.
        const ok = [[0, 0], [3, 3], [-3, 3], [3, -3], [-3, -3]].every(([ox, oy]) => {
          const hit = this.pick({ x: p.x + ox!, y: p.y + oy! });
          return !!hit && samePoint(hit, t);
        });
        if (!ok) continue;
        // Back to screen space: QA clicks with page coordinates.
        const cam = this.cameras.main;
        const sx = (p.x - cam.scrollX - cam.width / 2) * cam.zoom + cam.width / 2;
        const sy = (p.y - cam.scrollY - cam.height / 2) * cam.zoom + cam.height / 2;
        const ls = layoutScale();
        const L = layoutSize();
        const lx = sx / ls / LP, ly = sy / ls / LP;
        if (!this.inHud(lx, ly) && ly > 0 && ly < screenLp().h && sx >= 0 && sx / ls <= L.w) {
          // Canvas pixels to page pixels (the canvas is shown at 1/devicePixelRatio and letterboxed).
          const r = this.game.canvas.getBoundingClientRect();
          return { x: r.left + (sx * r.width) / this.game.canvas.width, y: r.top + (sy * r.height) / this.game.canvas.height };
        }
      }
    }
    return null;
  }

  private exposeForQa(): void {
    const scene = this;
    (window as unknown as Record<string, unknown>).oathbound = {
      scene,
      get state() { return scene.state; },
      preview: (actorId: string, abilityId: string, x: number, y: number) => previewAction(this.state, getUnit(this.state, actorId), abilityId, { x, y }),
      /** A screen point that picks tile (x, y), or null if it is fully hidden. For click automation. */
      screenPointFor: (x: number, y: number) => this.screenPointFor({ x, y }),
      /** Turn the view a quarter turn (1 = clockwise, -1 = counter-clockwise). */
      rotate: (dir = 1) => this.rotateView(dir),
      resetCamera: () => this.resetCamera(),
      get camera() { const c = scene.cameras.main; return { rot: scene.iso.rot ?? 0, zoom: c.zoom / layoutScale(), scale: layoutScale() * 2, scrollX: c.scrollX, scrollY: c.scrollY }; },
      /** What the enemy AI would do with this unit; QA uses it for automated runs. */
      plan: (unitId: string) => planTurn(this.state, getUnit(this.state, unitId)),
      /** What the active unit could hit from (x, y) if it moved there (#21). */
      movePreview: (x: number, y: number) => {
        const u = activeUnit(this.state);
        return u ? movePreview(this.state, u, { x, y }) : null;
      },
    };
  }
}

/** Battles 2 and 3: Writing's terrain names apply on these maps. */
const SLICE_BATTLES = { ashfordGreen: true, saltmarshChapel: true } as const;
/** Saltmarsh's chapel floor (Art's preview_slice23.py): whole-height-1 tiles in this box. */
const CHAPEL_FLOOR: Record<string, { x0: number; x1: number; y0: number; y1: number }> = { saltmarshChapel: { x0: 3, x1: 6, y0: 2, y1: 6 } };

/** Move preview palette (UX §1). */
const PV = { bone: 0xede6d3, ring: 0xc0533f };

/** Two-letter stand-in for an ability with no ui16 icon yet (QA on #83): "Point Blank" → "PB", "Ember" → "Em". */
function iconStandIn(id: string): string {
  const words = abilityShort(id).replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean);
  return words.length > 1 ? `${words[0]![0]}${words[1]![0]}`.toUpperCase() : (words[0] ?? id).slice(0, 2).replace(/^./, (c) => c.toUpperCase());
}

/** Terrain name, base Move cost to enter (null: can't enter) and its rule line, for the tile card. */
function terrainInfo(t: Tile): [string, number | null, string] {
  if (t.bridge) return ['Bridge', 1, ''];
  if (t.road) return ['Road', 1, '+1 Move for a turn that starts and ends on road'];
  switch (t.kind) {
    case 'ford': return ['Ford', RULES.movement.fordCost, `Shallow water: costs ${RULES.movement.fordCost} Move`];
    case 'water': return ['Water', null, "Can't enter; attacks cross it"];
    case 'boulder': return ['Boulder', null, "Can't enter"];
    case 'fence': return ['Fence', null, "Can't enter or climb"];
    case 'wall': return ['Wall', null, "Can't enter or climb"];
    case 'marsh': return ['Marsh', 2, 'Costs 2 Move'];
    default: return t.cost ? ['Rough ground', t.cost, `Costs ${t.cost} Move`] : ['Ground', 1, ''];
  }
}

function sideTag(t: Threat): string {
  if (t.braced) return 'Front (Braced)';
  return t.side[0]!.toUpperCase() + t.side.slice(1);
}

function describeEffect(abilityId: string): string {
  const a = ABILITIES[abilityId];
  if (!a) return '';
  if (a.buff) return [a.buff.def ? `+${a.buff.def} Def` : '', a.buff.res ? `+${a.buff.res} Res` : '', a.buff.allFront ? 'all hits count as front' : ''].filter(Boolean).join(', ');
  if (a.morale) return `+${a.morale} squad morale`;
  return abilityLabel(abilityId);
}
