import type {
  AdjudicationOutput,
  CampaignSnapshot,
  CampaignState,
  DifficultyTier,
  InventoryItem,
  NarratorAddItem,
  NarratorClockDelta,
  NarratorNpcUpdate,
  NarratorOutput,
  NpcDisposition,
  NpcRecord,
  ParseResult,
  ProseLintResult,
  RollResolution,
  RollTier,
  SceneActor,
  SceneLandmark,
  SceneTension,
  StatKey,
  TurnBeat,
  TurnTransactionParams,
  TurnTransactionResult,
  WorldCartridge,
  WorldClock,
  WoundLevel,
} from './types';

const WOUND_PENALTIES: Record<WoundLevel, number> = {
  0: 0,
  1: -5,
  2: -15,
  3: -30,
};

const VALID_STATS: ReadonlySet<StatKey> = new Set(['nerve', 'hands', 'eyes', 'talk']);
const VALID_DIFFICULTIES: ReadonlySet<DifficultyTier> = new Set([
  'routine',
  'risky',
  'desperate',
  'suicide',
]);
const VALID_DISPOSITIONS: ReadonlySet<NpcDisposition> = new Set([
  'hostile',
  'wary',
  'neutral',
  'allied',
  'dead',
]);
const VALID_TENSIONS: ReadonlySet<SceneTension> = new Set(['quiet', 'tense', 'hot']);

const MAX_UNDO_SNAPSHOTS = 20;
const MAX_CANON_FACTS = 12;
const CANON_COMPRESS_BATCH = 4;
const MAX_ARC_SUMMARY_CHARS = 480;
const MAX_SCENE_ACTORS = 5;
const MAX_SCENE_LANDMARKS = 5;
const MAX_SPATIAL_FIELD_CHARS = 90;
const DEFAULT_ELAPSED_MINUTES = 2;
const MAX_ELAPSED_MINUTES = 180;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function slugify(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 24) || 'entry';
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cloneItems(items: InventoryItem[]): InventoryItem[] {
  return items.map((item) => ({ ...item }));
}

function cloneNpcs(npcs: NpcRecord[]): NpcRecord[] {
  return npcs.map((npc) => ({ ...npc }));
}

function cloneClocks(clocks: WorldClock[]): WorldClock[] {
  return clocks.map((clock) => ({ ...clock }));
}

function cloneSceneActors(actors?: SceneActor[]): SceneActor[] {
  return Array.isArray(actors) ? actors.map((actor) => ({ ...actor })) : [];
}

function cloneSceneLandmarks(landmarks?: SceneLandmark[]): SceneLandmark[] {
  return Array.isArray(landmarks) ? landmarks.map((landmark) => ({ ...landmark })) : [];
}

function capField(text: string, maxChars = MAX_SPATIAL_FIELD_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return trimmed.slice(0, maxChars).trimEnd();
}

function normalizeLocationKey(location: string): string {
  return location
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeTension(value: unknown): SceneTension | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim().toLowerCase();
  return VALID_TENSIONS.has(cleaned as SceneTension)
    ? (cleaned as SceneTension)
    : undefined;
}

export function formatGameTime(totalMinutes: number): string {
  const safeMins = Number.isFinite(totalMinutes)
    ? Math.max(0, Math.floor(totalMinutes))
    : 0;
  const day = Math.floor(safeMins / 1440) + 1;
  const minuteOfDay = safeMins % 1440;
  const hour24 = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  const ampm = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const hh = String(hour12).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return `Day ${day} · ${hh}:${mm} ${ampm}`;
}

export function normalizeCampaignState(
  state: CampaignState,
  cartridge: WorldCartridge
): CampaignState {
  const defaultClock = cartridge.startingClockMinutes ?? 14;
  const defaultTension: SceneTension = cartridge.startingTension ?? 'tense';
  const gameClockMinutes =
    typeof state.gameClockMinutes === 'number' && Number.isFinite(state.gameClockMinutes)
      ? Math.max(0, Math.floor(state.gameClockMinutes))
      : defaultClock;
  const sceneTension = normalizeTension(state.sceneTension) ?? defaultTension;
  const sceneActors = Array.isArray(state.sceneActors)
    ? cloneSceneActors(state.sceneActors)
    : state.turn === 0
      ? cloneSceneActors(cartridge.initialSceneActors)
      : [];
  const sceneLandmarks = Array.isArray(state.sceneLandmarks)
    ? cloneSceneLandmarks(state.sceneLandmarks)
    : state.turn === 0
      ? cloneSceneLandmarks(cartridge.initialLandmarks)
      : [];

  return {
    ...state,
    gameClockMinutes,
    sceneTension,
    sceneActors,
    sceneLandmarks,
  };
}

export function computeSuggestedTension(
  state: CampaignState,
  roll?: RollResolution
): SceneTension {
  if (
    state.bleeding ||
    state.woundLevel >= 2 ||
    roll?.tier === 'fail' ||
    roll?.tier === 'crit_fail'
  ) {
    return 'hot';
  }

  const lastTwo = state.beats.slice(-2);
  const lastTwoHot =
    lastTwo.length === 2 && lastTwo.every((beat) => beat.tension === 'hot');
  const cleanOrNoRoll =
    !roll || roll.tier === 'success' || roll.tier === 'crit_success';
  if (lastTwoHot && cleanOrNoRoll) {
    return 'quiet';
  }

  const actorCount = Array.isArray(state.sceneActors) ? state.sceneActors.length : 0;
  if (actorCount === 0 && !roll) {
    return 'quiet';
  }

  return 'tense';
}

function cloneBeats(beats: TurnBeat[]): TurnBeat[] {
  return beats.map((beat) => ({
    ...beat,
    roll: beat.roll ? { ...beat.roll } : undefined,
    deltaSummary: [...beat.deltaSummary],
  }));
}

function createSnapshot(state: CampaignState): CampaignSnapshot {
  return {
    turn: state.turn,
    rngState: state.rngState,
    alive: state.alive,
    deathCause: state.deathCause,
    location: state.location,
    gameClockMinutes: Number.isFinite(state.gameClockMinutes)
      ? state.gameClockMinutes
      : 14,
    sceneTension: normalizeTension(state.sceneTension) ?? 'tense',
    dirtyCurrency: state.dirtyCurrency,
    cleanCurrency: state.cleanCurrency,
    heat: state.heat,
    woundLevel: state.woundLevel,
    bleeding: state.bleeding,
    bleedCounter: state.bleedCounter,
    stats: { ...state.stats },
    inventory: cloneItems(state.inventory),
    npcs: cloneNpcs(state.npcs),
    clocks: cloneClocks(state.clocks),
    sceneActors: cloneSceneActors(state.sceneActors),
    sceneLandmarks: cloneSceneLandmarks(state.sceneLandmarks),
    arcSummary: state.arcSummary,
    canonFacts: [...state.canonFacts],
    beats: cloneBeats(state.beats),
    updatedAt: state.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// 1. Deterministic PRNG (Mulberry32) & Roll Math
// ---------------------------------------------------------------------------

export function nextRandom(seedState: number): { value: number; nextState: number } {
  const s = (Math.trunc(seedState) + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextState: s >>> 0 };
}

export function nextInt(
  seedState: number,
  min: number,
  max: number
): { value: number; nextState: number } {
  const low = Math.ceil(Math.min(min, max));
  const high = Math.floor(Math.max(min, max));
  const { value, nextState } = nextRandom(seedState);
  const span = high - low + 1;
  const rolled = low + Math.floor(value * span);
  return { value: Math.min(high, rolled), nextState };
}

export function rollDeterministicD100(
  state: CampaignState,
  cartridge: WorldCartridge,
  adj: AdjudicationOutput
): { resolution: RollResolution; nextRngState: number } {
  const baseTarget = cartridge.rules.difficultyTargets[adj.difficulty];
  const statBonus = state.stats[adj.stat];
  const woundPenalty = WOUND_PENALTIES[state.woundLevel];
  const target = clamp(baseTarget + statBonus + woundPenalty, 5, 95);

  const { value: roll, nextState: nextRngState } = nextInt(state.rngState, 1, 100);
  const tens = roll === 100 ? 0 : Math.floor(roll / 10) * 10;
  const ones = roll % 10;

  let tier: RollTier;
  if (roll <= 5) {
    tier = 'crit_success';
  } else if (roll >= 96) {
    tier = 'crit_fail';
  } else if (roll <= target) {
    tier = 'success';
  } else if (roll <= Math.min(95, target + 12)) {
    tier = 'partial';
  } else {
    tier = 'fail';
  }

  return {
    resolution: {
      roll,
      tens,
      ones,
      stat: adj.stat,
      difficulty: adj.difficulty,
      baseTarget,
      statBonus,
      woundPenalty,
      target,
      tier,
      stakes: adj.stakes,
    },
    nextRngState,
  };
}

// ---------------------------------------------------------------------------
// 2. Small-Model JSON Repair & Strict Parsers
// ---------------------------------------------------------------------------

function extractOutermostObject(text: string): string {
  const start = text.indexOf('{');
  if (start === -1) return text;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  const lastBrace = text.lastIndexOf('}');
  if (lastBrace > start) {
    return text.slice(start, lastBrace + 1);
  }
  return text.slice(start);
}

function stripTrailingCommasOutsideStrings(jsonText: string): string {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < jsonText.length; i += 1) {
    const ch = jsonText[i];
    if (inString) {
      result += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < jsonText.length && /\s/.test(jsonText[j])) {
        j += 1;
      }
      if (j < jsonText.length && (jsonText[j] === '}' || jsonText[j] === ']')) {
        continue;
      }
    }

    result += ch;
  }

  return result;
}

export function repairJsonText(raw: string): string {
  const withoutFences = raw
    .replace(/```(?:json|JSON)?\s*/g, '')
    .replace(/```/g, '')
    .trim();

  const extracted = extractOutermostObject(withoutFences);
  return stripTrailingCommasOutsideStrings(extracted).trim();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toFiniteNumber(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeStat(value: unknown): StatKey {
  const raw = toTrimmedString(value).toLowerCase();
  if (VALID_STATS.has(raw as StatKey)) {
    return raw as StatKey;
  }
  if (raw.includes('hand') || raw.includes('dex') || raw.includes('sleight')) return 'hands';
  if (raw.includes('eye') || raw.includes('spot') || raw.includes('percep')) return 'eyes';
  if (raw.includes('talk') || raw.includes('char') || raw.includes('bluff')) return 'talk';
  return 'nerve';
}

function normalizeDifficulty(value: unknown): DifficultyTier {
  const raw = toTrimmedString(value).toLowerCase();
  if (VALID_DIFFICULTIES.has(raw as DifficultyTier)) {
    return raw as DifficultyTier;
  }
  if (raw.includes('easy') || raw.includes('safe') || raw.includes('low')) return 'routine';
  if (raw.includes('hard') || raw.includes('desp') || raw.includes('dire')) return 'desperate';
  if (raw.includes('suic') || raw.includes('extreme') || raw.includes('imposs')) return 'suicide';
  return 'risky';
}

function normalizeDisposition(value: unknown, fallback: NpcDisposition = 'neutral'): NpcDisposition {
  const raw = toTrimmedString(value).toLowerCase();
  if (VALID_DISPOSITIONS.has(raw as NpcDisposition)) {
    return raw as NpcDisposition;
  }
  return fallback;
}

export function parseAdjudication(raw: string): ParseResult<AdjudicationOutput> {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, error: 'Empty adjudication payload.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(repairJsonText(raw));
  } catch (err) {
    return {
      ok: false,
      error: `Failed to parse adjudication JSON: ${err instanceof Error ? err.message : 'Syntax error'}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Adjudication payload must be a JSON object.' };
  }

  const requiresRollRaw = parsed.requiresRoll;
  const requiresRoll =
    typeof requiresRollRaw === 'boolean'
      ? requiresRollRaw
      : typeof requiresRollRaw === 'string'
        ? requiresRollRaw.trim().toLowerCase() === 'true'
        : Boolean(requiresRollRaw);

  const clockTickIds = Array.isArray(parsed.clockTickIds)
    ? parsed.clockTickIds
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    : [];

  return {
    ok: true,
    value: {
      requiresRoll,
      stat: normalizeStat(parsed.stat),
      difficulty: normalizeDifficulty(parsed.difficulty),
      stakes: toTrimmedString(parsed.stakes),
      impossibleReason: toTrimmedString(parsed.impossibleReason),
      clockTickIds,
    },
  };
}

export function parseNarrator(raw: string): ParseResult<NarratorOutput> {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, error: 'Empty narrator payload.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(repairJsonText(raw));
  } catch (err) {
    return {
      ok: false,
      error: `Failed to parse narrator JSON: ${err instanceof Error ? err.message : 'Syntax error'}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Narrator payload must be a JSON object.' };
  }

  const prose = toTrimmedString(parsed.prose);
  if (prose.length === 0) {
    return { ok: false, error: 'Narrator payload is missing non-empty prose.' };
  }

  const rawBleeding = toTrimmedString(parsed.setBleeding).toLowerCase();
  const setBleeding: 'none' | 'start' | 'stop' =
    rawBleeding === 'start' || rawBleeding === 'stop' ? rawBleeding : 'none';

  const addItems: NarratorAddItem[] = Array.isArray(parsed.addItems)
    ? parsed.addItems
        .filter((entry): entry is Record<string, unknown> => isPlainObject(entry))
        .map((entry) => ({
          name: toTrimmedString(entry.name),
          slots: toFiniteNumber(entry.slots),
          note: toTrimmedString(entry.note),
        }))
        .filter((item) => item.name.length > 0)
    : [];

  const removeItemNames: string[] = Array.isArray(parsed.removeItemNames)
    ? parsed.removeItemNames
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    : [];

  const clockDeltas: NarratorClockDelta[] = Array.isArray(parsed.clockDeltas)
    ? parsed.clockDeltas
        .filter((entry): entry is Record<string, unknown> => isPlainObject(entry))
        .map((entry) => ({
          id: toTrimmedString(entry.id),
          delta: toFiniteNumber(entry.delta),
        }))
        .filter((entry) => entry.id.length > 0)
    : [];

  const npcUpdates: NarratorNpcUpdate[] = Array.isArray(parsed.npcUpdates)
    ? parsed.npcUpdates
        .filter((entry): entry is Record<string, unknown> => isPlainObject(entry))
        .map((entry) => ({
          name: toTrimmedString(entry.name),
          role: toTrimmedString(entry.role),
          wants: toTrimmedString(entry.wants),
          fears: toTrimmedString(entry.fears),
          leverage: toTrimmedString(entry.leverage),
          disposition: normalizeDisposition(entry.disposition),
        }))
        .filter((npc) => npc.name.length > 0)
    : [];

  const physicalFacts = toTrimmedString(parsed.physicalFacts);

  let minutesElapsed: number | undefined;
  if (typeof parsed.minutesElapsed === 'number' && Number.isFinite(parsed.minutesElapsed)) {
    minutesElapsed = parsed.minutesElapsed;
  } else if (
    typeof parsed.minutesElapsed === 'string' &&
    parsed.minutesElapsed.trim() !== ''
  ) {
    const num = Number(parsed.minutesElapsed);
    if (Number.isFinite(num)) {
      minutesElapsed = num;
    }
  }

  const sceneTension = normalizeTension(parsed.sceneTension);

  const sceneActors: SceneActor[] | undefined = Array.isArray(parsed.sceneActors)
    ? parsed.sceneActors
        .filter((entry): entry is Record<string, unknown> => isPlainObject(entry))
        .map((entry) => ({
          name: capField(toTrimmedString(entry.name)),
          position: capField(toTrimmedString(entry.position)),
          doing: capField(toTrimmedString(entry.doing) || 'Present in scene'),
          motive: capField(toTrimmedString(entry.motive) || 'Unstated'),
        }))
        .filter((actor) => actor.name.length > 0 && actor.position.length > 0)
        .slice(0, MAX_SCENE_ACTORS)
    : undefined;

  const sceneLandmarks: SceneLandmark[] | undefined = Array.isArray(parsed.sceneLandmarks)
    ? parsed.sceneLandmarks
        .filter((entry): entry is Record<string, unknown> => isPlainObject(entry))
        .map((entry) => ({
          name: capField(toTrimmedString(entry.name)),
          distance: capField(toTrimmedString(entry.distance) || 'Nearby'),
          state: capField(toTrimmedString(entry.state) || 'Unchanged'),
        }))
        .filter((landmark) => landmark.name.length > 0)
        .slice(0, MAX_SCENE_LANDMARKS)
    : undefined;

  return {
    ok: true,
    value: {
      ...(physicalFacts ? { physicalFacts } : {}),
      location: toTrimmedString(parsed.location),
      ...(minutesElapsed !== undefined ? { minutesElapsed } : {}),
      ...(sceneTension !== undefined ? { sceneTension } : {}),
      ...(sceneActors !== undefined ? { sceneActors } : {}),
      ...(sceneLandmarks !== undefined ? { sceneLandmarks } : {}),
      prose,
      sceneHook: toTrimmedString(parsed.sceneHook),
      currencyDirtyDelta: toFiniteNumber(parsed.currencyDirtyDelta),
      currencyCleanDelta: toFiniteNumber(parsed.currencyCleanDelta),
      heatDelta: toFiniteNumber(parsed.heatDelta),
      woundDelta: toFiniteNumber(parsed.woundDelta),
      setBleeding,
      addItems,
      removeItemNames,
      clockDeltas,
      npcUpdates,
      newCanonFact: toTrimmedString(parsed.newCanonFact),
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Hardcoded Anti-Slop Prose Linter
// ---------------------------------------------------------------------------

const TRAILING_META_PATTERNS: RegExp[] = [
  /(?:\s|^)what do you do(?: next)?\??\s*$/i,
  /(?:\s|^)the choice is yours\.?\s*$/i,
  /(?:\s|^)your move\.?\s*$/i,
];

export const BANNED_PHRASES: Array<{ label: string; pattern: RegExp }> = [
  { label: 'cliche:shiver_down_spine', pattern: /shiver down (your|his|her) spine/i },
  { label: 'cliche:palpable_tension', pattern: /palpable tension/i },
  { label: 'cliche:testament_to', pattern: /\ba testament to\b/i },
  { label: 'cliche:eyes_narrow', pattern: /eyes narrow(ed|s)?\b/i },
  { label: 'cliche:smirk_darkly', pattern: /smirk(s|ed)? darkly/i },
  { label: 'cliche:neon_drenched', pattern: /neon[- ]drenched/i },
  { label: 'cliche:symphony_of', pattern: /\bsymphony of\b/i },
  { label: 'cliche:dance_of_shadows', pattern: /dance of shadows/i },
  { label: 'cliche:unspoken_tension', pattern: /unspoken (promise|threat|tension)/i },
  { label: 'cliche:blood_runs_cold', pattern: /blood runs cold/i },
  { label: 'cliche:air_crackles', pattern: /air crackles with/i },
  { label: 'cliche:hot_crimson', pattern: /\bhot crimson\b/i },
  { label: 'cliche:deafening_roar', pattern: /\bdeafening roar\b/i },
  { label: 'cliche:sharp_cascade', pattern: /\bsharp cascade\b/i },
  { label: 'cliche:blinding_sheet', pattern: /\bblinding sheet\b/i },
  { label: 'cliche:piercing_gaze', pattern: /\bpiercing gaze\b/i },
  { label: 'cliche:cold_sweat', pattern: /\bcold sweat\b/i },
  { label: 'cliche:heart_hammers', pattern: /\bheart hammers\b/i },
  { label: 'cliche:adrenaline_surges', pattern: /\badrenaline surges\b/i },
  { label: 'cliche:like_a_predator', pattern: /\blike a predator\b/i },
  { label: 'cliche:in_the_shadows_of', pattern: /\bin the shadows of\b/i },
  { label: 'meta:what_do_you_do', pattern: /what do you do( next)?\??$/i },
  { label: 'meta:choice_is_yours', pattern: /the choice is yours\.?$/i },
  { label: 'meta:your_move', pattern: /your move\.?$/i },
  { label: 'leak:stat_delta', pattern: /[-+]\d+\s*(hp|health|heat|wound)\b/i },
  { label: 'leak:rolled_number', pattern: /\brolled a \d+\b/i },
  { label: 'leak:d100_reference', pattern: /\bd100\b/i },
];

const THIRD_PERSON_VERBS =
  'walks|grabs|pulls|looks|runs|steps|reaches|ducks|slips|draws|checks|opens|flips|drops';

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function extractLeadingWords(text: string, count = 4): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9]+/g);
  return matches ? matches.slice(0, count) : [];
}

export function lintProse(
  prose: string,
  operatorName: string,
  previousBeatProse?: string
): ProseLintResult {
  // Preserve intentional paragraph breaks (\n\n) while normalizing line endings and trimming lines.
  let cleanedProse = prose
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Deterministically scrub stacked trailing meta-questions/prompts.
  let scrubbed = true;
  while (scrubbed) {
    scrubbed = false;
    for (const pattern of TRAILING_META_PATTERNS) {
      if (pattern.test(cleanedProse)) {
        cleanedProse = cleanedProse.replace(pattern, '').trim();
        scrubbed = true;
      }
    }
  }

  const violations: string[] = [];

  for (const rule of BANNED_PHRASES) {
    if (rule.pattern.test(cleanedProse)) {
      violations.push(rule.label);
    }
  }

  const trimmedOperator = operatorName.trim();
  if (trimmedOperator.length >= 2) {
    const thirdPersonRegex = new RegExp(
      `\\b${escapeRegExp(trimmedOperator)}\\s+(?:${THIRD_PERSON_VERBS})\\b`,
      'i'
    );
    if (thirdPersonRegex.test(cleanedProse)) {
      violations.push('pov:third_person_drift');
    }
  }

  if (typeof previousBeatProse === 'string' && previousBeatProse.trim().length > 0) {
    const curStart = extractLeadingWords(cleanedProse, 4);
    const prevStart = extractLeadingWords(previousBeatProse, 4);
    if (
      curStart.length === 4 &&
      prevStart.length === 4 &&
      curStart.every((word, idx) => word === prevStart[idx])
    ) {
      violations.push('Opening echoes previous beat verbatim');
    }
  }

  const wordCount = countWords(cleanedProse);
  if (wordCount < 50) {
    violations.push(`length:too_short(${wordCount})`);
  } else if (wordCount > 215) {
    violations.push(`length:too_long(${wordCount})`);
  }

  return {
    cleanedProse,
    violations,
    wordCount,
    needsRewrite: violations.length > 0,
  };
}

// ---------------------------------------------------------------------------
// 4. Atomic Transaction Commit Gate & Lossless Undo
// ---------------------------------------------------------------------------

export function createNewCampaign(
  cartridge: WorldCartridge,
  operatorName: string,
  seed = 0x51a7c0de,
  timestamp = Date.now()
): CampaignState {
  const cleanName = operatorName.trim() || 'Operator';
  const startingClock = cartridge.startingClockMinutes ?? 14;
  const startingTension: SceneTension = cartridge.startingTension ?? 'tense';
  const openingBeat: TurnBeat = {
    id: 'beat_0',
    turn: 0,
    playerAction: 'Campaign Start',
    prose: cartridge.openingProse,
    sceneHook: cartridge.openingHook,
    location: cartridge.startingLocation,
    gameClockMinutes: startingClock,
    tension: startingTension,
    deltaSummary: [],
    timestamp,
  };

  return {
    schemaVersion: 1,
    cartridgeId: cartridge.id,
    operatorName: cleanName,
    turn: 0,
    rngState: seed >>> 0,
    alive: true,
    deathCause: '',
    location: cartridge.startingLocation,
    gameClockMinutes: startingClock,
    sceneTension: startingTension,
    dirtyCurrency: cartridge.startingDirty,
    cleanCurrency: cartridge.startingClean,
    heat: 0,
    woundLevel: 0,
    bleeding: false,
    bleedCounter: 0,
    stats: { ...cartridge.rules.baseStats },
    inventory: cloneItems(cartridge.startingItems),
    npcs: cloneNpcs(cartridge.initialNpcs),
    clocks: cloneClocks(cartridge.initialClocks),
    sceneActors: cloneSceneActors(cartridge.initialSceneActors),
    sceneLandmarks: cloneSceneLandmarks(cartridge.initialLandmarks),
    arcSummary: '',
    canonFacts: [],
    beats: [openingBeat],
    undoStack: [],
    updatedAt: timestamp,
  };
}

function appendToArcSummary(existing: string, compressedFacts: string[]): string {
  const merged = existing
    ? `${existing} ${compressedFacts.join(' ')}`
    : compressedFacts.join(' ');
  const normalized = merged.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_ARC_SUMMARY_CHARS) {
    return normalized;
  }
  const tail = normalized.slice(-(MAX_ARC_SUMMARY_CHARS - 4));
  const firstSpace = tail.indexOf(' ');
  const cleanTail = firstSpace > 0 ? tail.slice(firstSpace + 1) : tail;
  return `... ${cleanTail}`;
}

export function applyTurnTransaction(
  state: CampaignState,
  cartridge: WorldCartridge,
  params: TurnTransactionParams
): TurnTransactionResult {
  const warnings: string[] = [];
  const triggeredClocks: WorldClock[] = [];
  const deltaSummary: string[] = [];

  const curClock =
    typeof state.gameClockMinutes === 'number' && Number.isFinite(state.gameClockMinutes)
      ? Math.max(0, Math.floor(state.gameClockMinutes))
      : (cartridge.startingClockMinutes ?? 14);
  const curTension: SceneTension =
    normalizeTension(state.sceneTension) ?? cartridge.startingTension ?? 'tense';
  const curActors = cloneSceneActors(state.sceneActors);
  const curLandmarks = cloneSceneLandmarks(state.sceneLandmarks);

  const normalizedForSnapshot: CampaignState = {
    ...state,
    gameClockMinutes: curClock,
    sceneTension: curTension,
    sceneActors: curActors,
    sceneLandmarks: curLandmarks,
  };
  const snapshot = createSnapshot(normalizedForSnapshot);
  const nextUndoStack = [...state.undoStack, snapshot].slice(-MAX_UNDO_SNAPSHOTS);
  const nextTurn = state.turn + 1;
  const nextRngState =
    typeof params.nextRngState === 'number' && Number.isFinite(params.nextRngState)
      ? params.nextRngState >>> 0
      : state.rngState;
  const now = params.timestamp ?? Date.now();
  const { narrator, adjudication, roll } = params;
  const sym = cartridge.lexicon.currencySymbol;

  let nextAlive = state.alive;
  let nextDeathCause = state.deathCause;
  let nextDirty = state.dirtyCurrency;
  let nextClean = state.cleanCurrency;
  let nextHeat = state.heat;
  let nextWound: WoundLevel = state.woundLevel;
  let nextBleeding = state.bleeding;
  let nextBleedCounter = state.bleedCounter;
  let nextLocation = state.location;
  const nextInventory = cloneItems(state.inventory);
  const nextClocks = cloneClocks(state.clocks);
  const nextNpcs = cloneNpcs(state.npcs);
  let nextSceneActors = cloneSceneActors(curActors);
  let nextSceneLandmarks = cloneSceneLandmarks(curLandmarks);
  const nextCanonFacts = [...state.canonFacts];
  let nextArcSummary = state.arcSummary;

  if (!state.alive) {
    warnings.push('Operator is dead; resurrection and state mutations blocked.');
    const deadBeat: TurnBeat = {
      id: `beat_${nextTurn}`,
      turn: nextTurn,
      playerAction: params.playerAction,
      prose: narrator.prose,
      sceneHook: narrator.sceneHook,
      location: nextLocation,
      gameClockMinutes: curClock,
      tension: curTension,
      roll: roll ? { ...roll } : undefined,
      deltaSummary: ['Operator deceased — state locked'],
      timestamp: now,
    };

    return {
      nextState: {
        ...state,
        turn: nextTurn,
        rngState: nextRngState,
        alive: false,
        woundLevel: 3,
        deathCause: nextDeathCause,
        gameClockMinutes: curClock,
        sceneTension: curTension,
        stats: { ...state.stats },
        inventory: nextInventory,
        npcs: nextNpcs,
        clocks: nextClocks,
        sceneActors: nextSceneActors,
        sceneLandmarks: nextSceneLandmarks,
        canonFacts: nextCanonFacts,
        beats: [...cloneBeats(state.beats), deadBeat],
        undoStack: nextUndoStack,
        updatedAt: now,
      },
      warnings,
      triggeredClocks,
    };
  }

  // Location normalization & Spatial Permanence Guard
  const trimmedLocation = narrator.location.trim();
  const locationChanged =
    trimmedLocation.length > 0 &&
    normalizeLocationKey(trimmedLocation) !== normalizeLocationKey(state.location);
  if (trimmedLocation.length > 0) {
    nextLocation = trimmedLocation;
  }

  if (Array.isArray(narrator.sceneActors)) {
    nextSceneActors = narrator.sceneActors
      .map((actor) => ({
        name: capField(toTrimmedString(actor.name)),
        position: capField(toTrimmedString(actor.position)),
        doing: capField(toTrimmedString(actor.doing) || 'Present in scene'),
        motive: capField(toTrimmedString(actor.motive) || 'Unstated'),
      }))
      .filter((actor) => actor.name.length > 0 && actor.position.length > 0)
      .slice(0, MAX_SCENE_ACTORS);
  } else if (locationChanged) {
    nextSceneActors = [];
  }

  if (Array.isArray(narrator.sceneLandmarks)) {
    nextSceneLandmarks = narrator.sceneLandmarks
      .map((landmark) => ({
        name: capField(toTrimmedString(landmark.name)),
        distance: capField(toTrimmedString(landmark.distance) || 'Nearby'),
        state: capField(toTrimmedString(landmark.state) || 'Unchanged'),
      }))
      .filter((landmark) => landmark.name.length > 0)
      .slice(0, MAX_SCENE_LANDMARKS);
  } else if (locationChanged) {
    nextSceneLandmarks = [];
  }

  // In-game Clock Clamping (0..180 minutes; default +2 when omitted)
  let elapsedMinutes = DEFAULT_ELAPSED_MINUTES;
  if (narrator.minutesElapsed !== undefined) {
    if (!Number.isFinite(narrator.minutesElapsed)) {
      warnings.push('Non-finite minutesElapsed defaulted to 2 minutes.');
      elapsedMinutes = DEFAULT_ELAPSED_MINUTES;
    } else {
      const rounded = Math.round(narrator.minutesElapsed);
      const clamped = clamp(rounded, 0, MAX_ELAPSED_MINUTES);
      if (rounded !== clamped) {
        warnings.push(`minutesElapsed ${rounded} clamped to ${clamped}.`);
      }
      elapsedMinutes = clamped;
    }
  }
  const nextClock = curClock + elapsedMinutes;
  const nextTension: SceneTension =
    normalizeTension(narrator.sceneTension) ??
    computeSuggestedTension(normalizedForSnapshot, roll);

  // Dirty currency delta clamp
  let rawDirtyDelta = narrator.currencyDirtyDelta;
  if (!Number.isFinite(rawDirtyDelta)) {
    warnings.push('Non-finite dirty currency delta clamped to 0.');
    rawDirtyDelta = 0;
  }
  const minDirtyDelta = -state.dirtyCurrency;
  const maxDirtyDelta = cartridge.rules.maxSingleTurnDirtyGain;
  const clampedDirtyDelta = Math.round(clamp(rawDirtyDelta, minDirtyDelta, maxDirtyDelta));
  if (rawDirtyDelta !== clampedDirtyDelta) {
    warnings.push(
      `Dirty currency delta ${rawDirtyDelta} clamped to ${clampedDirtyDelta}.`
    );
  }
  nextDirty = Math.max(0, state.dirtyCurrency + clampedDirtyDelta);
  if (clampedDirtyDelta !== 0) {
    const sign = clampedDirtyDelta > 0 ? '+' : '-';
    deltaSummary.push(
      `${sign}${sym}${Math.abs(clampedDirtyDelta)} ${cartridge.lexicon.dirtyCurrency}`
    );
  }

  // Clean currency delta clamp
  let rawCleanDelta = narrator.currencyCleanDelta;
  if (!Number.isFinite(rawCleanDelta)) {
    warnings.push('Non-finite clean currency delta clamped to 0.');
    rawCleanDelta = 0;
  }
  const minCleanDelta = -state.cleanCurrency;
  const maxCleanDelta = cartridge.rules.maxSingleTurnCleanGain;
  const clampedCleanDelta = Math.round(clamp(rawCleanDelta, minCleanDelta, maxCleanDelta));
  if (rawCleanDelta !== clampedCleanDelta) {
    warnings.push(
      `Clean currency delta ${rawCleanDelta} clamped to ${clampedCleanDelta}.`
    );
  }
  nextClean = Math.max(0, state.cleanCurrency + clampedCleanDelta);
  if (clampedCleanDelta !== 0) {
    const sign = clampedCleanDelta > 0 ? '+' : '-';
    deltaSummary.push(
      `${sign}${sym}${Math.abs(clampedCleanDelta)} ${cartridge.lexicon.cleanCurrency}`
    );
  }

  // Heat delta clamp
  let rawHeatDelta = narrator.heatDelta;
  if (!Number.isFinite(rawHeatDelta)) {
    warnings.push('Non-finite heat delta clamped to 0.');
    rawHeatDelta = 0;
  }
  const unclampedHeat = Math.round(state.heat + rawHeatDelta);
  nextHeat = clamp(unclampedHeat, 0, cartridge.rules.maxHeat);
  if (unclampedHeat !== nextHeat) {
    warnings.push(`Heat ${unclampedHeat} clamped to ${nextHeat}.`);
  }
  const actualHeatChange = nextHeat - state.heat;
  if (actualHeatChange !== 0) {
    const sign = actualHeatChange > 0 ? '+' : '';
    deltaSummary.push(`${cartridge.lexicon.heatLabel} ${sign}${actualHeatChange}`);
  }

  // Wounds, Bleeding & Permadeath
  let rawWoundDelta = narrator.woundDelta;
  if (!Number.isFinite(rawWoundDelta)) {
    warnings.push('Non-finite wound delta clamped to 0.');
    rawWoundDelta = 0;
  }
  const clampedWoundDelta = Math.round(clamp(rawWoundDelta, -1, 2));
  if (rawWoundDelta !== clampedWoundDelta) {
    warnings.push(`Wound delta ${rawWoundDelta} clamped to ${clampedWoundDelta}.`);
  }

  let candidateWound = state.woundLevel + clampedWoundDelta;
  if (candidateWound < 0) {
    warnings.push('Wound level floored at 0.');
    candidateWound = 0;
  }

  if (narrator.setBleeding === 'start') {
    if (!nextBleeding) {
      nextBleeding = true;
      nextBleedCounter = 0;
      deltaSummary.push('Bleeding started');
    }
  } else if (narrator.setBleeding === 'stop') {
    if (nextBleeding) {
      deltaSummary.push('Bleeding stopped');
    }
    nextBleeding = false;
    nextBleedCounter = 0;
  }

  let bleedInflicted = false;
  if (nextBleeding) {
    nextBleedCounter += 1;
    if (nextBleedCounter >= cartridge.rules.bleedEveryNTurns) {
      candidateWound += 1;
      nextBleedCounter = 0;
      bleedInflicted = true;
      deltaSummary.push('Bleed +1 Wound');
    }
  }

  if (candidateWound > 3 && cartridge.rules.permadeath) {
    nextAlive = false;
    nextWound = 3;
    nextDeathCause = bleedInflicted
      ? 'Bled out from untreated wounds.'
      : roll?.stakes || adjudication?.stakes || 'Succumbed to fatal trauma.';
    deltaSummary.push('FATAL: Operator killed');
  } else {
    if (candidateWound > 3) {
      warnings.push('Wound level capped at 3.');
    }
    nextWound = clamp(candidateWound, 0, 3) as WoundLevel;
    const woundDiff = nextWound - state.woundLevel;
    if (woundDiff > 0) {
      deltaSummary.push(`Wound +${woundDiff} (${cartridge.lexicon.woundLabels[nextWound]})`);
    } else if (woundDiff < 0) {
      deltaSummary.push(`Healed (${cartridge.lexicon.woundLabels[nextWound]})`);
    }
  }

  // Inventory removals (only items actually owned)
  for (const rawName of narrator.removeItemNames) {
    const targetName = rawName.trim().toLowerCase();
    if (!targetName) continue;
    const idx = nextInventory.findIndex(
      (item) => item.name.trim().toLowerCase() === targetName
    );
    if (idx === -1) {
      warnings.push(`Blocked hallucinated item removal: "${rawName.trim()}".`);
    } else {
      const [removed] = nextInventory.splice(idx, 1);
      deltaSummary.push(`Lost: ${removed.name}`);
    }
  }

  // Inventory additions (slot clamp 0..3 & carrySlotCap enforcement)
  let usedSlots = nextInventory.reduce((sum, item) => sum + item.slots, 0);
  for (let i = 0; i < narrator.addItems.length; i += 1) {
    const incoming = narrator.addItems[i];
    const itemName = incoming.name.trim();
    if (!itemName) continue;

    let rawSlots = incoming.slots;
    if (!Number.isFinite(rawSlots)) {
      warnings.push(`Non-finite slot weight for "${itemName}" clamped to 1.`);
      rawSlots = 1;
    }
    const clampedSlots = Math.round(clamp(rawSlots, 0, 3));
    if (rawSlots !== clampedSlots) {
      warnings.push(
        `Item "${itemName}" slots ${rawSlots} clamped to ${clampedSlots}.`
      );
    }

    if (usedSlots + clampedSlots > cartridge.rules.carrySlotCap) {
      warnings.push(`Carry slots full: rejected "${itemName}" (${clampedSlots} slots).`);
      continue;
    }

    const newItem: InventoryItem = {
      id: `item_${nextTurn}_${i}_${slugify(itemName)}`,
      name: itemName,
      slots: clampedSlots,
      note: incoming.note.trim() || 'Acquired in the field.',
      concealable: clampedSlots <= 1,
    };
    nextInventory.push(newItem);
    usedSlots += clampedSlots;
    deltaSummary.push(`Picked up: ${itemName}`);
  }

  // World Clocks (adjudication ticks + narrator deltas — deduplicated per clock ID)
  const adjClockIds = new Set<string>();
  if (adjudication) {
    for (const clockId of adjudication.clockTickIds) {
      const trimmedId = clockId.trim();
      if (trimmedId) {
        adjClockIds.add(trimmedId);
      }
    }
  }

  const narratorClockMap = new Map<string, number>();
  for (const entry of narrator.clockDeltas) {
    const trimmedId = entry.id.trim();
    if (!trimmedId) continue;
    let rawDelta = entry.delta;
    if (!Number.isFinite(rawDelta)) {
      warnings.push(`Non-finite clock delta for "${trimmedId}" clamped to 0.`);
      rawDelta = 0;
    }
    const clampedDelta = Math.round(clamp(rawDelta, -2, 2));
    if (rawDelta !== clampedDelta) {
      warnings.push(
        `Clock "${trimmedId}" delta ${rawDelta} clamped to ${clampedDelta}.`
      );
    }
    const prev = narratorClockMap.get(trimmedId) ?? 0;
    narratorClockMap.set(trimmedId, clamp(prev + clampedDelta, -2, 2));
  }

  const clockDeltaMap = new Map<string, number>();
  const allClockIds = new Set<string>([...adjClockIds, ...narratorClockMap.keys()]);
  const maxPositivePerTurn = roll
    ? roll.tier === 'crit_fail'
      ? 2
      : 1
    : 2;

  for (const clockId of allClockIds) {
    const hasAdjTick = adjClockIds.has(clockId);
    const hasNarDelta = narratorClockMap.has(clockId);
    const narDelta = narratorClockMap.get(clockId) ?? 0;

    let netDelta: number;
    if (hasAdjTick && hasNarDelta) {
      if (narDelta > 0) {
        // Deduplicate positive ticks from both stages; never double-tick +1/+1 into +2.
        netDelta = !roll && narDelta >= 2 ? 1 + narDelta : Math.max(1, narDelta);
      } else {
        netDelta = 1 + narDelta;
      }
    } else if (hasAdjTick) {
      netDelta = 1;
    } else {
      netDelta = narDelta;
    }

    if (roll) {
      const capped = clamp(netDelta, -2, maxPositivePerTurn);
      if (capped !== netDelta) {
        warnings.push(
          `Clock "${clockId}" net delta ${netDelta} capped to ${capped} for ${roll.tier}.`
        );
      }
      netDelta = capped;
    } else {
      netDelta = clamp(netDelta, -2, hasAdjTick && narDelta >= 2 ? 3 : maxPositivePerTurn);
    }

    clockDeltaMap.set(clockId, netDelta);
  }

  for (const [clockId, totalDelta] of clockDeltaMap.entries()) {
    const clock = nextClocks.find((c) => c.id === clockId);
    if (!clock) {
      warnings.push(`Unknown clock ID ignored: "${clockId}".`);
      continue;
    }
    const prevFilled = clock.filled;
    clock.filled = clamp(clock.filled + totalDelta, 0, clock.max);
    const applied = clock.filled - prevFilled;
    if (applied !== 0) {
      const sign = applied > 0 ? '+' : '';
      deltaSummary.push(`${clock.label} ${sign}${applied}`);
    }
    if (clock.filled >= clock.max && !clock.triggered) {
      clock.triggered = true;
      triggeredClocks.push({ ...clock });
      deltaSummary.push(`Clock Triggered: ${clock.label}`);
    }
  }

  // Living Cast NPC upsert by case-insensitive name
  for (let i = 0; i < narrator.npcUpdates.length; i += 1) {
    const upd = narrator.npcUpdates[i];
    const cleanName = upd.name.trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    const existing = nextNpcs.find((npc) => npc.name.trim().toLowerCase() === key);
    if (existing) {
      if (upd.role.trim()) existing.role = upd.role.trim();
      if (upd.wants.trim()) existing.wants = upd.wants.trim();
      if (upd.fears.trim()) existing.fears = upd.fears.trim();
      if (upd.leverage.trim()) existing.leverage = upd.leverage.trim();
      existing.disposition = normalizeDisposition(upd.disposition, existing.disposition);
      existing.lastSeen = nextLocation;
    } else {
      nextNpcs.push({
        id: `npc_${slugify(cleanName)}_${nextTurn}_${i}`,
        name: cleanName,
        role: upd.role.trim() || 'Local Contact',
        wants: upd.wants.trim() || 'Self-preservation.',
        fears: upd.fears.trim() || 'Exposure.',
        leverage: upd.leverage.trim() || 'Unknown.',
        disposition: normalizeDisposition(upd.disposition, 'neutral'),
        lastSeen: nextLocation,
      });
      deltaSummary.push(`Met: ${cleanName}`);
    }
  }

  // Tier 2 Memory: canonFacts capped at 12, oldest 4 compressed into arcSummary
  const fact = narrator.newCanonFact.trim();
  if (fact.length > 0) {
    nextCanonFacts.push(fact);
    while (nextCanonFacts.length > MAX_CANON_FACTS) {
      const oldest = nextCanonFacts.splice(0, CANON_COMPRESS_BATCH);
      nextArcSummary = appendToArcSummary(nextArcSummary, oldest);
    }
  }

  const newBeat: TurnBeat = {
    id: `beat_${nextTurn}`,
    turn: nextTurn,
    playerAction: params.playerAction,
    prose: narrator.prose,
    sceneHook: narrator.sceneHook,
    location: nextLocation,
    gameClockMinutes: nextClock,
    tension: nextTension,
    roll: roll ? { ...roll } : undefined,
    deltaSummary,
    timestamp: now,
  };

  const nextState: CampaignState = {
    schemaVersion: 1,
    cartridgeId: state.cartridgeId,
    operatorName: state.operatorName,
    turn: nextTurn,
    rngState: nextRngState,
    alive: nextAlive,
    deathCause: nextDeathCause,
    location: nextLocation,
    gameClockMinutes: nextClock,
    sceneTension: nextTension,
    dirtyCurrency: nextDirty,
    cleanCurrency: nextClean,
    heat: nextHeat,
    woundLevel: nextWound,
    bleeding: nextBleeding,
    bleedCounter: nextBleedCounter,
    stats: { ...state.stats },
    inventory: nextInventory,
    npcs: nextNpcs,
    clocks: nextClocks,
    sceneActors: nextSceneActors,
    sceneLandmarks: nextSceneLandmarks,
    arcSummary: nextArcSummary,
    canonFacts: nextCanonFacts,
    beats: [...cloneBeats(state.beats), newBeat],
    undoStack: nextUndoStack,
    updatedAt: now,
  };

  return { nextState, warnings, triggeredClocks };
}

export function undoLastTurn(state: CampaignState): CampaignState | null {
  if (state.undoStack.length === 0) {
    return null;
  }

  const latest = state.undoStack[state.undoStack.length - 1];
  const remainingUndo = state.undoStack.slice(0, -1);

  return {
    schemaVersion: 1,
    cartridgeId: state.cartridgeId,
    operatorName: state.operatorName,
    turn: latest.turn,
    rngState: latest.rngState,
    alive: latest.alive,
    deathCause: latest.deathCause,
    location: latest.location,
    gameClockMinutes:
      typeof latest.gameClockMinutes === 'number' &&
      Number.isFinite(latest.gameClockMinutes)
        ? latest.gameClockMinutes
        : state.gameClockMinutes,
    sceneTension:
      normalizeTension(latest.sceneTension) ??
      normalizeTension(state.sceneTension) ??
      'tense',
    dirtyCurrency: latest.dirtyCurrency,
    cleanCurrency: latest.cleanCurrency,
    heat: latest.heat,
    woundLevel: latest.woundLevel,
    bleeding: latest.bleeding,
    bleedCounter: latest.bleedCounter,
    stats: { ...latest.stats },
    inventory: cloneItems(latest.inventory),
    npcs: cloneNpcs(latest.npcs),
    clocks: cloneClocks(latest.clocks),
    sceneActors:
      latest.sceneActors !== undefined
        ? cloneSceneActors(latest.sceneActors)
        : cloneSceneActors(state.sceneActors),
    sceneLandmarks:
      latest.sceneLandmarks !== undefined
        ? cloneSceneLandmarks(latest.sceneLandmarks)
        : cloneSceneLandmarks(state.sceneLandmarks),
    arcSummary: latest.arcSummary,
    canonFacts: [...latest.canonFacts],
    beats: cloneBeats(latest.beats),
    undoStack: remainingUndo,
    updatedAt: latest.updatedAt,
  };
}
