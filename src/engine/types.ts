export type StatKey = 'nerve' | 'hands' | 'eyes' | 'talk';

export type DifficultyTier = 'routine' | 'risky' | 'desperate' | 'suicide';

export type WoundLevel = 0 | 1 | 2 | 3;

export type RollTier = 'crit_success' | 'success' | 'partial' | 'fail' | 'crit_fail';

export type NpcDisposition = 'hostile' | 'wary' | 'neutral' | 'allied' | 'dead';

export interface InventoryItem {
  id: string;
  name: string;
  slots: number;
  note: string;
  concealable: boolean;
}

export interface NpcRecord {
  id: string;
  name: string;
  role: string;
  wants: string;
  fears: string;
  leverage: string;
  disposition: NpcDisposition;
  lastSeen: string;
}

export type SceneTension = 'quiet' | 'tense' | 'hot';

export interface SceneActor {
  name: string;
  position: string;
  doing: string;
  motive: string;
}

export interface SceneLandmark {
  name: string;
  distance: string;
  state: string;
}

export interface WorldClock {
  id: string;
  label: string;
  filled: number;
  max: number;
  onFullPrompt: string;
  triggered: boolean;
}

export interface CartridgeRules {
  carrySlotCap: number;
  launderRate: number;
  healCostClean: number;
  maxHeat: number;
  maxSingleTurnDirtyGain: number;
  maxSingleTurnCleanGain: number;
  bleedEveryNTurns: number;
  permadeath: boolean;
  difficultyTargets: Record<DifficultyTier, number>;
  baseStats: Record<StatKey, number>;
}

export interface CartridgeLexicon {
  dirtyCurrency: string;
  cleanCurrency: string;
  currencySymbol: string;
  heatLabel: string;
  woundLabels: Record<WoundLevel, string>;
  statLabels: Record<StatKey, string>;
}

export interface WorldCartridge {
  schemaVersion: 1;
  id: string;
  title: string;
  genreTag: string;
  version: string;
  settingBrief: string;
  toneRules: string[];
  lexicon: CartridgeLexicon;
  rules: CartridgeRules;
  startingLocation: string;
  startingDirty: number;
  startingClean: number;
  startingItems: InventoryItem[];
  openingProse: string;
  openingHook: string;
  startingClockMinutes?: number;
  startingTension?: SceneTension;
  initialNpcs: NpcRecord[];
  initialClocks: WorldClock[];
  initialSceneActors?: SceneActor[];
  initialLandmarks?: SceneLandmark[];
}

export interface AdjudicationOutput {
  requiresRoll: boolean;
  stat: StatKey;
  difficulty: DifficultyTier;
  stakes: string;
  impossibleReason: string;
  clockTickIds: string[];
}

export interface NarratorAddItem {
  name: string;
  slots: number;
  note: string;
}

export interface NarratorClockDelta {
  id: string;
  delta: number;
}

export interface NarratorNpcUpdate {
  name: string;
  role: string;
  wants: string;
  fears: string;
  leverage: string;
  disposition: NpcDisposition;
}

export interface NarratorOutput {
  physicalFacts?: string;
  location: string;
  minutesElapsed?: number;
  sceneTension?: SceneTension;
  sceneActors?: SceneActor[];
  sceneLandmarks?: SceneLandmark[];
  prose: string;
  sceneHook: string;
  currencyDirtyDelta: number;
  currencyCleanDelta: number;
  heatDelta: number;
  woundDelta: number;
  setBleeding: 'none' | 'start' | 'stop';
  addItems: NarratorAddItem[];
  removeItemNames: string[];
  clockDeltas: NarratorClockDelta[];
  npcUpdates: NarratorNpcUpdate[];
  newCanonFact: string;
}

export interface RollResolution {
  roll: number;
  tens: number;
  ones: number;
  stat: StatKey;
  difficulty: DifficultyTier;
  baseTarget: number;
  statBonus: number;
  woundPenalty: number;
  target: number;
  tier: RollTier;
  stakes: string;
}

export interface TurnBeat {
  id: string;
  turn: number;
  playerAction: string;
  prose: string;
  sceneHook: string;
  location: string;
  gameClockMinutes?: number;
  tension?: SceneTension;
  roll?: RollResolution;
  deltaSummary: string[];
  timestamp: number;
}

export interface CampaignSnapshot {
  turn: number;
  rngState: number;
  alive: boolean;
  deathCause: string;
  location: string;
  gameClockMinutes?: number;
  sceneTension?: SceneTension;
  dirtyCurrency: number;
  cleanCurrency: number;
  heat: number;
  woundLevel: WoundLevel;
  bleeding: boolean;
  bleedCounter: number;
  stats: Record<StatKey, number>;
  inventory: InventoryItem[];
  npcs: NpcRecord[];
  clocks: WorldClock[];
  sceneActors?: SceneActor[];
  sceneLandmarks?: SceneLandmark[];
  arcSummary: string;
  canonFacts: string[];
  beats: TurnBeat[];
  updatedAt: number;
}

export interface CampaignState {
  schemaVersion: 1;
  cartridgeId: string;
  operatorName: string;
  turn: number;
  rngState: number;
  alive: boolean;
  deathCause: string;
  location: string;
  gameClockMinutes: number;
  sceneTension: SceneTension;
  dirtyCurrency: number;
  cleanCurrency: number;
  heat: number;
  woundLevel: WoundLevel;
  bleeding: boolean;
  bleedCounter: number;
  stats: Record<StatKey, number>;
  inventory: InventoryItem[];
  npcs: NpcRecord[];
  clocks: WorldClock[];
  sceneActors: SceneActor[];
  sceneLandmarks: SceneLandmark[];
  arcSummary: string;
  canonFacts: string[];
  beats: TurnBeat[];
  undoStack: CampaignSnapshot[];
  updatedAt: number;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface ProseLintResult {
  cleanedProse: string;
  violations: string[];
  wordCount: number;
  needsRewrite: boolean;
}

export interface TurnTransactionParams {
  playerAction: string;
  adjudication?: AdjudicationOutput;
  roll?: RollResolution;
  nextRngState?: number;
  narrator: NarratorOutput;
  timestamp?: number;
}

export interface TurnTransactionResult {
  nextState: CampaignState;
  warnings: string[];
  triggeredClocks: WorldClock[];
}

export interface PromptPacket {
  system: string;
  user: string;
  estimatedTokens: number;
}
