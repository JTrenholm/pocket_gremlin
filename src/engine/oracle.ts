import { nextInt } from './gatekeeper';
import type {
  CampaignSnapshot,
  CampaignState,
  DifficultyTier,
  RollResolution,
  RollTier,
  TurnBeat,
} from './types';

export type OracleLikelihood = 'unlikely' | 'even' | 'likely';

export type OracleVerdict =
  | 'YES, AND'
  | 'YES'
  | 'YES, BUT'
  | 'NO, BUT'
  | 'NO'
  | 'NO, AND';

export interface OracleResult {
  question: string;
  likelihood: OracleLikelihood;
  target: number;
  roll: RollResolution;
  verdict: OracleVerdict;
  sparkVerb: string;
  sparkNoun: string;
  nextRngState: number;
}

export interface ManualJournalBeatParams {
  playerAction: string;
  prose: string;
  sceneHook?: string;
  location?: string;
  newCanonFact?: string;
  roll?: RollResolution;
  noteTag?: string;
  nextRngState?: number;
  timestamp?: number;
}

export const ORACLE_LIKELIHOOD_TARGETS: Record<OracleLikelihood, number> = {
  unlikely: 25,
  even: 50,
  likely: 75,
};

const LIKELIHOOD_DIFFICULTY: Record<OracleLikelihood, DifficultyTier> = {
  unlikely: 'desperate',
  even: 'risky',
  likely: 'routine',
};

export const ORACLE_VERBS: readonly string[] = [
  'BETRAY',
  'CONCEAL',
  'INTERCEPT',
  'EXTORT',
  'SMUGGLE',
  'SEVER',
  'UNEARTH',
  'JAM',
  'FORGE',
  'PURSUE',
  'BRIBE',
  'COLLAPSE',
  'BAIT',
  'CRACK',
  'TORCH',
  'SHADOW',
  'RANSOM',
  'CORNER',
  'PLANT',
  'SCATTER',
  'LOCKDOWN',
  'TIP-OFF',
  'BLEED',
  'PIVOT',
];

export const ORACLE_NOUNS: readonly string[] = [
  'ALIBI',
  'LEDGER',
  'WITNESS',
  'KEYCARD',
  'DETOUR',
  'SNITCH',
  'BLACKOUT',
  'DEBT',
  'SIREN',
  'CAMERA',
  'LOCKER',
  'RIVAL',
  'ESCAPE',
  'CONTRABAND',
  'SIGNAL',
  'VAULT',
  'FAVOR',
  'AMBUSH',
  'RECEIPT',
  'FERRY',
  'STASH',
  'BADGE',
  'DISGUISE',
  'DEADLINE',
];

const MAX_UNDO_SNAPSHOTS = 20;
const MAX_CANON_FACTS = 12;
const CANON_COMPRESS_BATCH = 4;
const MAX_ARC_SUMMARY_CHARS = 480;

function createManualSnapshot(state: CampaignState): CampaignSnapshot {
  return {
    turn: state.turn,
    rngState: state.rngState,
    alive: state.alive,
    deathCause: state.deathCause,
    location: state.location,
    dirtyCurrency: state.dirtyCurrency,
    cleanCurrency: state.cleanCurrency,
    heat: state.heat,
    woundLevel: state.woundLevel,
    bleeding: state.bleeding,
    bleedCounter: state.bleedCounter,
    stats: { ...state.stats },
    inventory: state.inventory.map((i) => ({ ...i })),
    npcs: state.npcs.map((n) => ({ ...n })),
    clocks: state.clocks.map((c) => ({ ...c })),
    arcSummary: state.arcSummary,
    canonFacts: [...state.canonFacts],
    beats: state.beats.map((b) => ({
      ...b,
      roll: b.roll ? { ...b.roll } : undefined,
      deltaSummary: [...b.deltaSummary],
    })),
    updatedAt: state.updatedAt,
  };
}

export function rollFateOracle(
  rngState: number,
  question: string,
  likelihood: OracleLikelihood
): OracleResult {
  const target = ORACLE_LIKELIHOOD_TARGETS[likelihood];
  const cleanQuestion = question.trim() || 'Fate Oracle check';

  const d100 = nextInt(rngState, 1, 100);
  const rolled = d100.value;
  const tens = rolled === 100 ? 0 : Math.floor(rolled / 10) * 10;
  const ones = rolled % 10;

  const verbPick = nextInt(d100.nextState, 0, ORACLE_VERBS.length - 1);
  const nounPick = nextInt(verbPick.nextState, 0, ORACLE_NOUNS.length - 1);

  let verdict: OracleVerdict;
  let tier: RollTier;

  if (rolled <= 5) {
    verdict = 'YES, AND';
    tier = 'crit_success';
  } else if (rolled <= target - 10) {
    verdict = 'YES';
    tier = 'success';
  } else if (rolled <= target) {
    verdict = 'YES, BUT';
    tier = 'partial';
  } else if (rolled <= Math.min(95, target + 12)) {
    verdict = 'NO, BUT';
    tier = 'partial';
  } else if (rolled < 96) {
    verdict = 'NO';
    tier = 'fail';
  } else {
    verdict = 'NO, AND';
    tier = 'crit_fail';
  }

  const roll: RollResolution = {
    roll: rolled,
    tens,
    ones,
    stat: 'eyes',
    difficulty: LIKELIHOOD_DIFFICULTY[likelihood],
    baseTarget: target,
    statBonus: 0,
    woundPenalty: 0,
    target,
    tier,
    stakes: cleanQuestion,
  };

  return {
    question: cleanQuestion,
    likelihood,
    target,
    roll,
    verdict,
    sparkVerb: ORACLE_VERBS[verbPick.value],
    sparkNoun: ORACLE_NOUNS[nounPick.value],
    nextRngState: nounPick.nextState,
  };
}

export function rerollStorySpark(rngState: number): {
  sparkVerb: string;
  sparkNoun: string;
  nextRngState: number;
} {
  const verbPick = nextInt(rngState, 0, ORACLE_VERBS.length - 1);
  const nounPick = nextInt(verbPick.nextState, 0, ORACLE_NOUNS.length - 1);
  return {
    sparkVerb: ORACLE_VERBS[verbPick.value],
    sparkNoun: ORACLE_NOUNS[nounPick.value],
    nextRngState: nounPick.nextState,
  };
}

export function commitManualJournalBeat(
  state: CampaignState,
  params: ManualJournalBeatParams
): CampaignState {
  const timestamp = params.timestamp ?? Date.now();
  const nextTurn = state.turn + 1;
  const snapshot = createManualSnapshot(state);
  const nextUndo = [...state.undoStack, snapshot].slice(-MAX_UNDO_SNAPSHOTS);

  const nextLocation = params.location?.trim() || state.location;
  const cleanAction = params.playerAction.trim() || 'Solo Oracle Journal';
  const cleanProse = params.prose.trim();
  const cleanHook = params.sceneHook?.trim() ?? '';

  const deltaSummary: string[] = [];
  if (params.noteTag?.trim()) {
    deltaSummary.push(params.noteTag.trim());
  } else {
    deltaSummary.push('Offline Journal');
  }

  if (nextLocation !== state.location) {
    deltaSummary.push(`Moved → ${nextLocation}`);
  }

  let nextCanonFacts = [...state.canonFacts];
  let nextArcSummary = state.arcSummary;

  const trimmedCanon = params.newCanonFact?.trim() ?? '';
  if (trimmedCanon) {
    nextCanonFacts.push(trimmedCanon);
    deltaSummary.push(`Canon: ${trimmedCanon.slice(0, 48)}`);

    if (nextCanonFacts.length > MAX_CANON_FACTS) {
      const oldest = nextCanonFacts.slice(0, CANON_COMPRESS_BATCH);
      nextCanonFacts = nextCanonFacts.slice(CANON_COMPRESS_BATCH);
      const merged = [nextArcSummary, oldest.join(' ')]
        .filter((part) => part.trim().length > 0)
        .join(' ');
      nextArcSummary =
        merged.length > MAX_ARC_SUMMARY_CHARS
          ? merged.slice(merged.length - MAX_ARC_SUMMARY_CHARS).trimStart()
          : merged;
    }
  }

  const newBeat: TurnBeat = {
    id: `beat-${nextTurn}-${timestamp}`,
    turn: nextTurn,
    playerAction: cleanAction,
    prose: cleanProse,
    sceneHook: cleanHook,
    location: nextLocation,
    roll: params.roll ? { ...params.roll } : undefined,
    deltaSummary,
    timestamp,
  };

  return {
    ...state,
    turn: nextTurn,
    rngState: params.nextRngState ?? state.rngState,
    location: nextLocation,
    arcSummary: nextArcSummary,
    canonFacts: nextCanonFacts,
    beats: [...state.beats, newBeat],
    undoStack: nextUndo,
    updatedAt: timestamp,
  };
}
