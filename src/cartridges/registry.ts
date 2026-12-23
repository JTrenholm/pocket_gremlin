import { CALDERA_BAY_CARTRIDGE } from './calderaBay';
import type {
  DifficultyTier,
  InventoryItem,
  NpcDisposition,
  NpcRecord,
  SceneActor,
  SceneLandmark,
  SceneTension,
  StatKey,
  WorldCartridge,
  WorldClock,
  WoundLevel,
} from '../engine/types';

export const CUSTOM_CARTRIDGES_STORAGE_KEY = 'pocket_gremlin_custom_cartridges_v1';
export const ACTIVE_CARTRIDGE_STORAGE_KEY = 'pocket_gremlin_active_cartridge_v1';

const BUILT_IN_CARTRIDGES: readonly WorldCartridge[] = [CALDERA_BAY_CARTRIDGE];

const REQUIRED_DIFFICULTIES: readonly DifficultyTier[] = [
  'routine',
  'risky',
  'desperate',
  'suicide',
];

const REQUIRED_STATS: readonly StatKey[] = ['nerve', 'hands', 'eyes', 'talk'];

const REQUIRED_WOUND_LEVELS: readonly WoundLevel[] = [0, 1, 2, 3];

const VALID_DISPOSITIONS: ReadonlySet<NpcDisposition> = new Set([
  'hostile',
  'wary',
  'neutral',
  'allied',
  'dead',
]);

const VALID_TENSIONS: ReadonlySet<SceneTension> = new Set([
  'quiet',
  'tense',
  'hot',
]);

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

export function validateWorldCartridge(
  raw: unknown
): { ok: true; cartridge: WorldCartridge } | { ok: false; errors: string[] } {
  const errors: string[] = [];

  if (!isRecord(raw)) {
    return { ok: false, errors: ['Cartridge root must be a JSON object.'] };
  }

  if (raw.schemaVersion !== 1) {
    errors.push('schemaVersion must equal 1.');
  }

  const id = isNonEmptyString(raw.id) ? raw.id.trim() : '';
  if (!id) {
    errors.push('id must be a non-empty string.');
  } else if (!/^[a-z0-9][a-z0-9-_]{1,47}$/i.test(id)) {
    errors.push('id must be 2–48 alphanumeric, dash, or underscore characters.');
  }

  const title = isNonEmptyString(raw.title) ? raw.title.trim() : '';
  if (!title) errors.push('title must be a non-empty string.');

  const genreTag = isNonEmptyString(raw.genreTag) ? raw.genreTag.trim() : '';
  if (!genreTag) errors.push('genreTag must be a non-empty string.');

  const version = isNonEmptyString(raw.version) ? raw.version.trim() : '';
  if (!version) errors.push('version must be a non-empty string.');

  const settingBrief = isNonEmptyString(raw.settingBrief) ? raw.settingBrief.trim() : '';
  if (!settingBrief) errors.push('settingBrief must be a non-empty string.');

  const toneRules: string[] = [];
  if (!Array.isArray(raw.toneRules) || raw.toneRules.length === 0) {
    errors.push('toneRules must be a non-empty array of strings.');
  } else {
    for (let i = 0; i < raw.toneRules.length; i += 1) {
      if (isNonEmptyString(raw.toneRules[i])) {
        toneRules.push((raw.toneRules[i] as string).trim());
      } else {
        errors.push(`toneRules[${i}] must be a non-empty string.`);
      }
    }
  }

  // Lexicon validation
  let lexicon: WorldCartridge['lexicon'] | null = null;
  if (!isRecord(raw.lexicon)) {
    errors.push('lexicon must be an object.');
  } else {
    const lex = raw.lexicon;
    const dirtyCurrency = isNonEmptyString(lex.dirtyCurrency)
      ? lex.dirtyCurrency.trim()
      : '';
    const cleanCurrency = isNonEmptyString(lex.cleanCurrency)
      ? lex.cleanCurrency.trim()
      : '';
    const currencySymbol = isNonEmptyString(lex.currencySymbol)
      ? lex.currencySymbol.trim()
      : '';
    const heatLabel = isNonEmptyString(lex.heatLabel) ? lex.heatLabel.trim() : '';

    if (!dirtyCurrency) errors.push('lexicon.dirtyCurrency must be a non-empty string.');
    if (!cleanCurrency) errors.push('lexicon.cleanCurrency must be a non-empty string.');
    if (!currencySymbol) errors.push('lexicon.currencySymbol must be a non-empty string.');
    if (!heatLabel) errors.push('lexicon.heatLabel must be a non-empty string.');

    const woundLabels: Partial<Record<WoundLevel, string>> = {};
    if (!isRecord(lex.woundLabels)) {
      errors.push('lexicon.woundLabels must be an object with keys 0, 1, 2, 3.');
    } else {
      for (const lvl of REQUIRED_WOUND_LEVELS) {
        const val = lex.woundLabels[String(lvl)];
        if (isNonEmptyString(val)) {
          woundLabels[lvl] = val.trim();
        } else {
          errors.push(`lexicon.woundLabels[${lvl}] must be a non-empty string.`);
        }
      }
    }

    const statLabels: Partial<Record<StatKey, string>> = {};
    if (!isRecord(lex.statLabels)) {
      errors.push('lexicon.statLabels must be an object with nerve, hands, eyes, talk.');
    } else {
      for (const key of REQUIRED_STATS) {
        const val = lex.statLabels[key];
        if (isNonEmptyString(val)) {
          statLabels[key] = val.trim();
        } else {
          errors.push(`lexicon.statLabels.${key} must be a non-empty string.`);
        }
      }
    }

    if (
      dirtyCurrency &&
      cleanCurrency &&
      currencySymbol &&
      heatLabel &&
      REQUIRED_WOUND_LEVELS.every((l) => Boolean(woundLabels[l])) &&
      REQUIRED_STATS.every((k) => Boolean(statLabels[k]))
    ) {
      lexicon = {
        dirtyCurrency,
        cleanCurrency,
        currencySymbol,
        heatLabel,
        woundLabels: woundLabels as Record<WoundLevel, string>,
        statLabels: statLabels as Record<StatKey, string>,
      };
    }
  }

  // Rules validation
  let rules: WorldCartridge['rules'] | null = null;
  if (!isRecord(raw.rules)) {
    errors.push('rules must be an object.');
  } else {
    const r = raw.rules;
    const carrySlotCap = isFiniteNumber(r.carrySlotCap) ? Math.floor(r.carrySlotCap) : NaN;
    if (!Number.isFinite(carrySlotCap) || carrySlotCap < 1 || carrySlotCap > 40) {
      errors.push('rules.carrySlotCap must be a number between 1 and 40.');
    }

    const launderRate = isFiniteNumber(r.launderRate) ? r.launderRate : NaN;
    if (!Number.isFinite(launderRate) || launderRate <= 0 || launderRate > 1) {
      errors.push('rules.launderRate must be a number in (0, 1].');
    }

    const healCostClean = isFiniteNumber(r.healCostClean)
      ? Math.round(r.healCostClean)
      : NaN;
    if (!Number.isFinite(healCostClean) || healCostClean < 0) {
      errors.push('rules.healCostClean must be a non-negative number.');
    }

    const maxHeat = isFiniteNumber(r.maxHeat) ? Math.round(r.maxHeat) : NaN;
    if (!Number.isFinite(maxHeat) || maxHeat < 10 || maxHeat > 1000) {
      errors.push('rules.maxHeat must be a number between 10 and 1000.');
    }

    const maxSingleTurnDirtyGain = isFiniteNumber(r.maxSingleTurnDirtyGain)
      ? Math.round(r.maxSingleTurnDirtyGain)
      : NaN;
    if (!Number.isFinite(maxSingleTurnDirtyGain) || maxSingleTurnDirtyGain < 0) {
      errors.push('rules.maxSingleTurnDirtyGain must be a non-negative number.');
    }

    const maxSingleTurnCleanGain = isFiniteNumber(r.maxSingleTurnCleanGain)
      ? Math.round(r.maxSingleTurnCleanGain)
      : NaN;
    if (!Number.isFinite(maxSingleTurnCleanGain) || maxSingleTurnCleanGain < 0) {
      errors.push('rules.maxSingleTurnCleanGain must be a non-negative number.');
    }

    const bleedEveryNTurns = isFiniteNumber(r.bleedEveryNTurns)
      ? Math.floor(r.bleedEveryNTurns)
      : NaN;
    if (!Number.isFinite(bleedEveryNTurns) || bleedEveryNTurns < 1) {
      errors.push('rules.bleedEveryNTurns must be an integer >= 1.');
    }

    const permadeath = typeof r.permadeath === 'boolean' ? r.permadeath : null;
    if (permadeath === null) {
      errors.push('rules.permadeath must be a boolean.');
    }

    const difficultyTargets: Partial<Record<DifficultyTier, number>> = {};
    if (!isRecord(r.difficultyTargets)) {
      errors.push('rules.difficultyTargets must be an object.');
    } else {
      for (const tier of REQUIRED_DIFFICULTIES) {
        const val = r.difficultyTargets[tier];
        if (isFiniteNumber(val) && val >= 5 && val <= 95) {
          difficultyTargets[tier] = Math.round(val);
        } else {
          errors.push(`rules.difficultyTargets.${tier} must be a number between 5 and 95.`);
        }
      }
    }

    const baseStats: Partial<Record<StatKey, number>> = {};
    if (!isRecord(r.baseStats)) {
      errors.push('rules.baseStats must be an object.');
    } else {
      for (const stat of REQUIRED_STATS) {
        const val = r.baseStats[stat];
        if (isFiniteNumber(val) && val >= -50 && val <= 50) {
          baseStats[stat] = Math.round(val);
        } else {
          errors.push(`rules.baseStats.${stat} must be a number between -50 and 50.`);
        }
      }
    }

    if (
      permadeath !== null &&
      Number.isFinite(carrySlotCap) &&
      Number.isFinite(launderRate) &&
      Number.isFinite(healCostClean) &&
      Number.isFinite(maxHeat) &&
      Number.isFinite(maxSingleTurnDirtyGain) &&
      Number.isFinite(maxSingleTurnCleanGain) &&
      Number.isFinite(bleedEveryNTurns) &&
      REQUIRED_DIFFICULTIES.every((t) => difficultyTargets[t] !== undefined) &&
      REQUIRED_STATS.every((s) => baseStats[s] !== undefined)
    ) {
      rules = {
        carrySlotCap,
        launderRate,
        healCostClean,
        maxHeat,
        maxSingleTurnDirtyGain,
        maxSingleTurnCleanGain,
        bleedEveryNTurns,
        permadeath,
        difficultyTargets: difficultyTargets as Record<DifficultyTier, number>,
        baseStats: baseStats as Record<StatKey, number>,
      };
    }
  }

  const startingLocation = isNonEmptyString(raw.startingLocation)
    ? raw.startingLocation.trim()
    : '';
  if (!startingLocation) errors.push('startingLocation must be a non-empty string.');

  const startingDirty = isFiniteNumber(raw.startingDirty)
    ? Math.max(0, Math.round(raw.startingDirty))
    : NaN;
  if (!Number.isFinite(startingDirty)) {
    errors.push('startingDirty must be a finite number >= 0.');
  }

  const startingClean = isFiniteNumber(raw.startingClean)
    ? Math.max(0, Math.round(raw.startingClean))
    : NaN;
  if (!Number.isFinite(startingClean)) {
    errors.push('startingClean must be a finite number >= 0.');
  }

  const openingProse = isNonEmptyString(raw.openingProse) ? raw.openingProse.trim() : '';
  if (!openingProse) errors.push('openingProse must be a non-empty string.');

  const openingHook = isNonEmptyString(raw.openingHook) ? raw.openingHook.trim() : '';
  if (!openingHook) errors.push('openingHook must be a non-empty string.');

  // Starting items
  const startingItems: InventoryItem[] = [];
  if (!Array.isArray(raw.startingItems)) {
    errors.push('startingItems must be an array.');
  } else {
    raw.startingItems.forEach((entry, index) => {
      if (!isRecord(entry)) {
        errors.push(`startingItems[${index}] must be an object.`);
        return;
      }
      if (!isNonEmptyString(entry.id) || !isNonEmptyString(entry.name)) {
        errors.push(`startingItems[${index}] requires non-empty id and name.`);
        return;
      }
      if (!isFiniteNumber(entry.slots) || entry.slots < 0 || entry.slots > 10) {
        errors.push(`startingItems[${index}].slots must be between 0 and 10.`);
        return;
      }
      startingItems.push({
        id: entry.id.trim(),
        name: entry.name.trim(),
        slots: Math.round(entry.slots),
        note: typeof entry.note === 'string' ? entry.note.trim() : '',
        concealable: Boolean(entry.concealable),
      });
    });
  }

  // Initial NPCs
  const initialNpcs: NpcRecord[] = [];
  if (!Array.isArray(raw.initialNpcs)) {
    errors.push('initialNpcs must be an array.');
  } else {
    raw.initialNpcs.forEach((entry, index) => {
      if (!isRecord(entry)) {
        errors.push(`initialNpcs[${index}] must be an object.`);
        return;
      }
      if (!isNonEmptyString(entry.id) || !isNonEmptyString(entry.name)) {
        errors.push(`initialNpcs[${index}] requires non-empty id and name.`);
        return;
      }
      const disp =
        typeof entry.disposition === 'string' &&
        VALID_DISPOSITIONS.has(entry.disposition as NpcDisposition)
          ? (entry.disposition as NpcDisposition)
          : null;
      if (!disp) {
        errors.push(
          `initialNpcs[${index}].disposition must be hostile|wary|neutral|allied|dead.`
        );
        return;
      }
      initialNpcs.push({
        id: entry.id.trim(),
        name: entry.name.trim(),
        role: isNonEmptyString(entry.role) ? entry.role.trim() : 'Contact',
        wants: typeof entry.wants === 'string' ? entry.wants.trim() : '',
        fears: typeof entry.fears === 'string' ? entry.fears.trim() : '',
        leverage: typeof entry.leverage === 'string' ? entry.leverage.trim() : '',
        disposition: disp,
        lastSeen: isNonEmptyString(entry.lastSeen)
          ? entry.lastSeen.trim()
          : startingLocation || 'Unknown',
      });
    });
  }

  // Initial clocks
  const initialClocks: WorldClock[] = [];
  if (!Array.isArray(raw.initialClocks)) {
    errors.push('initialClocks must be an array.');
  } else {
    raw.initialClocks.forEach((entry, index) => {
      if (!isRecord(entry)) {
        errors.push(`initialClocks[${index}] must be an object.`);
        return;
      }
      if (!isNonEmptyString(entry.id) || !isNonEmptyString(entry.label)) {
        errors.push(`initialClocks[${index}] requires non-empty id and label.`);
        return;
      }
      if (!isFiniteNumber(entry.max) || entry.max < 2 || entry.max > 12) {
        errors.push(`initialClocks[${index}].max must be between 2 and 12.`);
        return;
      }
      const max = Math.round(entry.max);
      const filled = isFiniteNumber(entry.filled)
        ? Math.min(max, Math.max(0, Math.round(entry.filled)))
        : 0;
      initialClocks.push({
        id: entry.id.trim(),
        label: entry.label.trim(),
        filled,
        max,
        onFullPrompt: isNonEmptyString(entry.onFullPrompt)
          ? entry.onFullPrompt.trim()
          : 'Consequences escalate immediately.',
        triggered: Boolean(entry.triggered) || filled >= max,
      });
    });
  }

  // Optional Pass 5A world fields (preserved cleanly when valid)
  const startingClockMinutes =
    isFiniteNumber(raw.startingClockMinutes) && raw.startingClockMinutes >= 0
      ? Math.round(raw.startingClockMinutes)
      : undefined;

  const startingTension =
    typeof raw.startingTension === 'string' &&
    VALID_TENSIONS.has(raw.startingTension as SceneTension)
      ? (raw.startingTension as SceneTension)
      : undefined;

  let initialSceneActors: SceneActor[] | undefined;
  if (Array.isArray(raw.initialSceneActors)) {
    initialSceneActors = [];
    for (const entry of raw.initialSceneActors) {
      if (initialSceneActors.length >= 6) break;
      if (!isRecord(entry)) continue;
      if (
        isNonEmptyString(entry.name) &&
        isNonEmptyString(entry.position) &&
        isNonEmptyString(entry.doing) &&
        isNonEmptyString(entry.motive)
      ) {
        initialSceneActors.push({
          name: entry.name.trim(),
          position: entry.position.trim(),
          doing: entry.doing.trim(),
          motive: entry.motive.trim(),
        });
      }
    }
  }

  let initialLandmarks: SceneLandmark[] | undefined;
  if (Array.isArray(raw.initialLandmarks)) {
    initialLandmarks = [];
    for (const entry of raw.initialLandmarks) {
      if (initialLandmarks.length >= 6) break;
      if (!isRecord(entry)) continue;
      if (
        isNonEmptyString(entry.name) &&
        isNonEmptyString(entry.distance) &&
        isNonEmptyString(entry.state)
      ) {
        initialLandmarks.push({
          name: entry.name.trim(),
          distance: entry.distance.trim(),
          state: entry.state.trim(),
        });
      }
    }
  }

  if (errors.length > 0 || !lexicon || !rules) {
    return { ok: false, errors };
  }

  const cartridge: WorldCartridge = {
    schemaVersion: 1,
    id,
    title,
    genreTag,
    version,
    settingBrief,
    toneRules,
    lexicon,
    rules,
    startingLocation,
    startingDirty,
    startingClean,
    startingItems,
    openingProse,
    openingHook,
    initialNpcs,
    initialClocks,
    ...(startingClockMinutes !== undefined ? { startingClockMinutes } : {}),
    ...(startingTension !== undefined ? { startingTension } : {}),
    ...(initialSceneActors !== undefined ? { initialSceneActors } : {}),
    ...(initialLandmarks !== undefined ? { initialLandmarks } : {}),
  };

  return {
    ok: true,
    cartridge,
  };
}

function loadCustomCartridges(): WorldCartridge[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_CARTRIDGES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const builtInIds = new Set(BUILT_IN_CARTRIDGES.map((c) => c.id));
    const valid: WorldCartridge[] = [];
    for (const item of parsed) {
      const checked = validateWorldCartridge(item);
      if (checked.ok && !builtInIds.has(checked.cartridge.id)) {
        valid.push(checked.cartridge);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

function saveCustomCartridges(cartridges: WorldCartridge[]): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(
      CUSTOM_CARTRIDGES_STORAGE_KEY,
      JSON.stringify(cartridges)
    );
  } catch {
    // Ignore storage quota errors silently
  }
}

export function getBuiltInCartridges(): WorldCartridge[] {
  return [...BUILT_IN_CARTRIDGES];
}

export function isBuiltInCartridge(id: string): boolean {
  return BUILT_IN_CARTRIDGES.some((c) => c.id === id);
}

export function getAllCartridges(): WorldCartridge[] {
  return [...BUILT_IN_CARTRIDGES, ...loadCustomCartridges()];
}

export function getCartridgeById(id: string): WorldCartridge {
  const all = getAllCartridges();
  return all.find((c) => c.id === id) ?? CALDERA_BAY_CARTRIDGE;
}

export function getSavedActiveCartridgeId(): string {
  if (!hasLocalStorage()) return CALDERA_BAY_CARTRIDGE.id;
  try {
    const saved = window.localStorage.getItem(ACTIVE_CARTRIDGE_STORAGE_KEY);
    if (saved && getAllCartridges().some((c) => c.id === saved)) {
      return saved;
    }
  } catch {
    // Fall back to default built-in cartridge
  }
  return CALDERA_BAY_CARTRIDGE.id;
}

export function setSavedActiveCartridgeId(id: string): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(ACTIVE_CARTRIDGE_STORAGE_KEY, id);
  } catch {
    // Ignore storage errors
  }
}

export function mountCustomCartridgeJson(
  rawJson: string
): { ok: true; cartridge: WorldCartridge } | { ok: false; errors: string[] } {
  const cleaned = extractJsonObject(rawJson);
  if (!cleaned) {
    return { ok: false, errors: ['Empty cartridge JSON payload.'] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      errors: [
        `Invalid JSON syntax: ${err instanceof Error ? err.message : 'Unable to parse.'}`,
      ],
    };
  }

  const validated = validateWorldCartridge(parsed);
  if (!validated.ok) {
    return validated;
  }

  if (isBuiltInCartridge(validated.cartridge.id)) {
    return {
      ok: false,
      errors: [
        `Cannot overwrite built-in cartridge ID "${validated.cartridge.id}". Choose a unique custom id.`,
      ],
    };
  }

  const existing = loadCustomCartridges().filter(
    (c) => c.id !== validated.cartridge.id
  );
  saveCustomCartridges([...existing, validated.cartridge]);

  return { ok: true, cartridge: validated.cartridge };
}

export function removeCustomCartridge(id: string): boolean {
  if (isBuiltInCartridge(id)) return false;
  const current = loadCustomCartridges();
  const next = current.filter((c) => c.id !== id);
  if (next.length === current.length) return false;
  const wasActive = getSavedActiveCartridgeId() === id;
  saveCustomCartridges(next);
  if (hasLocalStorage()) {
    try {
      window.localStorage.removeItem(`pocket_gremlin_v1::${id}`);
    } catch {
      // Ignore storage removal errors
    }
  }
  if (wasActive) {
    setSavedActiveCartridgeId(CALDERA_BAY_CARTRIDGE.id);
  }
  return true;
}

export function exportCartridgeJson(cartridge: WorldCartridge): string {
  return JSON.stringify(cartridge, null, 2);
}
