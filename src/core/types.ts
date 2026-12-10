// Core battle types. Nothing in src/core imports Phaser, so it can be unit tested in Node.
// Rules follow the Game Design prototype spec; section numbers (§) refer to it.

export type Team = 'player' | 'enemy';
export type Facing = 'N' | 'E' | 'S' | 'W';
export type Side = 'front' | 'side' | 'back';

export interface Point { x: number; y: number }

/** fence and wall are impassable with no climbing; marsh costs extra Move to enter (slice spec §5-6). */
export type TileKind = 'ground' | 'ford' | 'water' | 'boulder' | 'fence' | 'wall' | 'marsh';

export interface Tile {
  kind: TileKind;
  /** Height in levels, 0 to 3. */
  height: number;
  /** Drawn as a bridge (map code B); plays as ordinary ground. */
  bridge?: boolean;
  /** Display terrain id (Writer's ui.battle.terrain keys), when it differs from kind. */
  terrain?: string;
  /** Road (map code R, gear spec A2.4): plays as ground; +1 Move for a turn that starts and ends on road. */
  road?: boolean;
  /** Move cost to enter, when a map's legend sets one (trees: 2). Climbing still adds. */
  cost?: number;
}

export interface GridMap {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Row-major: tiles[y * width + x]. */
  tiles: Tile[];
  /** Per-map props (gear spec A3), for Art. A prop that blocks move also makes its tile impassable. */
  props?: Prop[];
}

export interface Prop { id: string; pos: Point; blocks: 'move' | 'none'; height: number }

export interface Stats {
  hp: number;
  atk: number;
  mag: number;
  def: number;
  res: number;
  spd: number;
  move: number;
  jump: number;
  eva: number;
  /** floor(DEX / 2), added to the base hit chance (§19). Absent on hand-written test stats. */
  hitBonus?: number;
}

/** debuff: an enemy-targeted status that always lands (Challenge). */
export type AbilityType = 'phys' | 'magic' | 'heal' | 'buff' | 'self' | 'passive' | 'debuff';
export type AreaShape = 'plus' | 'perpendicularLine3';
/** ownNextTurnEnd: through the end of the caster's next turn (Frenzy). */
export type Expiry = 'ownNextTurn' | 'ownNextTurnEnd' | 'casterNextTurnStart' | 'targetNextTurnEnd' | 'targetNextTurnStart';

/** Status tags for the HUD (gear spec Part D; Act 1 classes §3). */
export type StatusTag = 'bleeding' | 'marked' | 'frenzied' | 'spite' | 'sanctuary' | 'blessed';

export interface AbilityDef {
  id: string;
  type: AbilityType;
  /** Weapon types the actor must hold (Design ruling on #83: bow abilities need a bow or sling). */
  requiresWeapon?: string[];
  power?: number;
  range?: [number, number];
  cd?: number;
  melee?: boolean;
  straightLine?: boolean;
  area?: AreaShape;
  hitsAllies?: boolean;
  hitBonus?: number;
  push?: number;
  blockedBonus?: number;
  fallBonus?: number;
  fallMinDrop?: number;
  revives?: boolean;
  oncePerBattle?: boolean;
  morale?: number;
  buff?: { def?: number; res?: number; atk?: number; eva?: number; hit?: number; thorns?: number; damageTakenMult?: number; allFront?: boolean; guardReach?: number; until: Expiry };
  /** taunt: the target must attack the caster on its next turn if it can (Challenge). */
  debuff?: { move?: number; noWaitBonus?: boolean; taunt?: boolean; vulnerable?: number; until: Expiry };
  /** Lunge: move along the line to the tile next to the target (every tile on the way free), then strike from there. */
  lunge?: boolean;
  /** Act 1 classes (act1-classes-kits.md §3). HP paid on use, before the roll; never below 1. */
  hpCost?: number;
  /** Snapped Oath: share of max HP paid (never below 1), and a buff for the rest of the battle. */
  hpCostPct?: number;
  surge?: { atk?: number; move?: number };
  /** HUD status this ability's effect shows as. */
  status?: StatusTag;
  /** Harvest: CT the user keeps after a defeat this ability causes. */
  ctOnKill?: number;
  /** Sentence: extra power against a target at or below pct% of max HP. */
  bonusPowerBelowPct?: { pct: number; power: number };
  /** Collect: heal the user for the damage dealt. */
  drain?: boolean;
  /** Final Word: a target at or below this % of max HP is defeated outright. */
  executeBelowPct?: number;
  notLeaders?: boolean;
  /** Passives: Wrath (+atk per full 25% of max HP missing), Red Tally (+atk per defeat), both capped. */
  atkPerMissingHp25?: number;
  atkPerDefeat?: number;
  cap?: number;
  /** Grim Toll: heal when a foe within radius is defeated. */
  healOnNearbyDefeat?: { radius: number; hp: number };
  /** Vigil: downed allies within radius count down to Lost only every Nth turn. */
  slowReviveCountdown?: { radius: number; everyNthTurn: number };
  /** Measured Cut: extra hit with no ally adjacent to the attacker. */
  hitBonusAlone?: number;
  /** Feint: on a hit, the target turns to face away from the attacker. */
  turnsTarget?: boolean;
  /** Ember: damage at the start of the target's next turns. */
  dot?: { damage: number; turns: number };
  /** Consumables (gear spec C): the item this ability spends, and its effects. */
  item?: string;
  healFixed?: number;
  revivePct?: number;
  downedOnly?: boolean;
  /** 'debuffs' strips every debuff; a list strips only those statuses (Absolve). */
  cleanse?: 'debuffs' | string[];
  /** Thrown at a foe: rolls to hit with ranged rules but deals no damage itself. */
  thrown?: boolean;
  /** Passive (Sure Footing). */
  jump?: number;
  freeClimb?: boolean;
}

export interface Modifier {
  def?: number;
  res?: number;
  move?: number;
  atk?: number;
  hit?: number;
  eva?: number;
  /** Spite: exact damage back to a melee attacker that hits. */
  thorns?: number;
  /** Mark: extra damage taken from every source. */
  vulnerable?: number;
  /** Sanctuary: damage taken is multiplied by this, rounding down. */
  damageTakenMult?: number;
  status?: StatusTag;
  /** Expiry events to let pass before this ends (Frenzy lasts through the caster's next turn). */
  skip?: number;
  allFront?: boolean;
  /** Torch: the unit's next Wait gives no extra CT. */
  noWaitBonus?: boolean;
  /** Hold the Line: Guard reach bonus. */
  guardReach?: number;
  /** Challenge: must attack this unit if it can. */
  tauntBy?: string;
  /** Ember: damage per tick, ticks left, and who cast it. */
  dot?: { damage: number; left: number; by: string };
  /** When it ends: at the start or end of a given unit's turn, or at battle end (vow surges). */
  endsOn: 'turnStart' | 'turnEnd' | 'battleEnd';
  endsWithUnit: string;
  source: string;
}

export type VowId = 'bulwark' | 'loneBlade' | 'mercy';
export type VowStatus = 'intact' | 'fulfilled' | 'broken' | 'lapsed';

export interface VowState {
  vowId: VowId;
  status: VowStatus;
  progress: number;
  goal: number;
  /** Downed while intact: no more progress or breaks; resolves at battle end (§13.3). */
  frozen: boolean;
}

export type UnitStatus = 'ok' | 'downed' | 'lost';

export interface Unit {
  id: string;
  name: string;
  team: Team;
  /** Player class id, or null for enemy stat blocks. */
  classId: string | null;
  leader: boolean;
  base: Stats;
  abilities: string[];
  hp: number;
  pos: Point;
  facing: Facing;
  ct: number;
  status: UnitStatus;
  reviveCounter: number;
  /** Vigil: downed turns spent under a Pilgrim's watch, for its every-Nth-turn countdown. */
  vigilTurns?: number;
  /** Turns left before each ability can be used again. */
  cooldowns: Record<string, number>;
  usedOnce: string[];
  modifiers: Modifier[];
  xp: number;
  defeats: number;
  /** Shaken's Move penalty, fixed at the start of the unit's turn (§13.5). */
  moraleMove: number;
  /** Data-file order (players, then enemies); breaks every tie (§13.2). */
  order: number;
  ai?: { holdUntilWithin?: number; prefersHeight?: number; healBelow?: number };
  /** Trait slot contents (job system §9.4). Passives here work like the class's own. */
  traits: string[];
  /** Job system A4: where the secondary class's actives start in the ability list. */
  secondary?: { classId: string; from: number };
  /** Yield (slice spec §4): checked at turn start; yields at or below floor(max HP × this). */
  yieldBelow?: number;
  yielding: boolean;
  /** Left the map alive (a yielding foe fled, or a civilian escaped). Status is 'lost' too. */
  fled: boolean;
  /** Villagers: on the squad's side, AI-driven, not needed for the win (slice spec §5). */
  civilian: boolean;
  /** Map edge a civilian escapes by. */
  escapeEdge?: Facing;
  /** Enemy AI target preferences (Raiders: civilians, then the back line). */
  prefers?: ('civilian' | 'backLine')[];
  /** Enemy group (gear spec A2.2). A unit in a sleeping group holds position. */
  group?: string;
  /** Consumables left (gear spec C1). */
  pouch: string[];
  /** Stat class, level and gear, for the unit sheet's stat breakdown (absent on hand-written test units). */
  statClass?: string;
  level?: number;
  loadout?: { weapon?: string; armor?: string; accessory?: string | null };
  /** Oathstone (B4): 'ready' prevents the first vow break, then 'cracked'. */
  oathstone?: 'ready' | 'cracked';
}

/** What wakes a sleeping group early, besides a player unit coming within its radius or a member taking damage. */
export type WakeTrigger = { turn: number } | { tiles: Point[] } | { groupWiped: string };

/** An enemy group with a wake rule (gear spec A2.2). */
export interface GroupDef {
  id: string;
  /** Starts awake (default false). */
  awake?: boolean;
  /** Manhattan distance from any member that wakes it when a player unit ends a move there (default 6). */
  wakeRadius?: number;
  /** Any member taking damage wakes it (default true). */
  wakeOnDamage?: boolean;
  /** Any one of these wakes it. */
  triggers?: WakeTrigger[];
}

/**
 * A map objective (gear spec A2.5). reach: any squad unit (or `unit`) ends a turn on one of the tiles.
 * escort: like reach, for `unit`; the battle is lost if that unit is lost. hold: a squad unit is on the tiles
 * at the end of `turns` squad turns in a row. defeat: enemy `unit` is downed or gone.
 * Required objectives decide the win; optional ones are scored. Required objectives sharing an `anyOf` id
 * count as one: any of them done completes it, and it fails only when all of them fail.
 */
export interface ObjectiveDef {
  id: string;
  kind: 'reach' | 'hold' | 'escort' | 'defeat';
  tiles: Point[];
  unit?: string;
  turns?: number;
  required: boolean;
  anyOf?: string;
}

export interface ObjectiveState { def: ObjectiveDef; progress: number; done: boolean; failed: boolean }

export interface VictimPreview {
  unitId: string;
  /** Percent, 0 to 100. */
  hit: number;
  damage: number;
  heal: number;
  hpAfter: number;
  side: Side;
  /** Attacker height minus target height. */
  heightDiff: number;
  downs: boolean;
  revives: boolean;
  /** Shove: where the target ends up, if it moves. */
  pushedTo?: Point;
  /** Shove into something: the bonus damage (already in `damage`) and what stopped it (fence, wall, unit, edge, cliff). */
  blocked?: { bonus: number; by: string };
  /** A trait keeps the target standing (Hard to Kill: "survives at 1"). */
  survives?: string;
}

export interface ActionPreview {
  actorId: string;
  abilityId: string;
  from: Point;
  target: Point;
  victims: VictimPreview[];
  /** Bulwark Guard: the unit that takes the attack instead of the one targeted. */
  interceptedBy?: string;
  /** The actor's own vow would break if this action downs someone (Lone Blade). */
  breaksVow: boolean;
}

export type BattleEvent =
  | { type: 'turnStart'; unitId: string }
  | { type: 'move'; unitId: string; path: Point[] }
  | { type: 'ability'; unitId: string; abilityId: string; target: Point; preview: ActionPreview; results: VictimResult[] }
  | { type: 'oathstone'; unitId: string; vowId: VowId }
  | { type: 'downed'; unitId: string; by: string | null }
  | { type: 'revived'; unitId: string; by: string }
  | { type: 'lost'; unitId: string }
  | { type: 'reviveTick'; unitId: string; counter: number }
  | { type: 'morale'; team: Team; delta: number; value: number; reason: string }
  | { type: 'turnEnd'; unitId: string; facing: Facing; ct: number }
  | { type: 'vowSworn'; unitId: string; vowId: VowId }
  | { type: 'vowProgress'; unitId: string; vowId: VowId; progress: number; goal: number }
  | { type: 'vowFulfilled'; unitId: string; vowId: VowId }
  | { type: 'vowBroken'; unitId: string; vowId: VowId; cause: string }
  | { type: 'vowFrozen'; unitId: string; vowId: VowId }
  | { type: 'intercept'; unitId: string; protectedId: string; attackerId: string }
  | { type: 'trait'; unitId: string; traitId: string; heal?: number }
  | { type: 'yield'; unitId: string }
  | { type: 'dot'; unitId: string; damage: number; hpAfter: number }
  | { type: 'thorns'; unitId: string; fromId: string; damage: number; hpAfter: number }
  | { type: 'hpCost'; unitId: string; abilityId: string; damage: number; hpAfter: number }
  | { type: 'fled'; unitId: string; civilian: boolean }
  | { type: 'twistAnnounce'; twistId: string; firesAtTurn: number; tiles: Point[] }
  | { type: 'twist'; twistId: string; spawned: string[] }
  | { type: 'groupWake'; groupId: string; reason: 'near' | 'damage' | 'turn' | 'tile' | 'groupWiped' }
  | { type: 'objective'; objectiveId: string; done: boolean; failed: boolean }
  | { type: 'battleEnd'; winner: Team };

export interface VictimResult {
  unitId: string;
  hit: boolean;
  damage: number;
  heal: number;
  hpAfter: number;
  pushedTo?: Point;
}

/** A scripted battle event at a fixed battle turn (slice spec §10). */
export interface TwistDef {
  id: string;
  /** Fires at the start of this battle turn (every unit's turn counts). */
  firesAtTurn: number;
  /** The announce event comes at the start of turn firesAtTurn - announceTurnsAhead. */
  announceTurnsAhead: number;
  effect: 'spawn';
}

export interface TwistState {
  def: TwistDef;
  announced: boolean;
  fired: boolean;
}
