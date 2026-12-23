import type { CampaignState, WoundLevel } from './types';

export type ProviderMode = 'gemini' | 'ollama' | 'clipboard';
export type ReaderFontSize = 'sm' | 'md' | 'lg';

export interface ProviderSettings {
  mode: ProviderMode;
  geminiApiKey: string;
  primaryModel: string;
  refereeModel: string;
  writerModel: string;
  fallbackModels: string[];
  enableAutoFallback: boolean;
  ollamaBaseUrl: string;
  ollamaModel: string;
  pureBookMode: boolean;
  readerFontSize: ReaderFontSize;
}

export const SETTINGS_STORAGE_KEY = 'pocket_gremlin_settings_v1';

const CURRENT_SETTINGS_REV = 4;

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  mode: 'gemini',
  geminiApiKey: '',
  primaryModel: 'gemini-2.5-flash',
  refereeModel: 'gemini-2.5-flash-lite',
  writerModel: 'gemini-2.5-flash',
  fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.0-flash'],
  enableAutoFallback: true,
  ollamaBaseUrl: 'http://localhost:11434',
  ollamaModel: 'qwen2.5-coder:latest',
  pureBookMode: false,
  readerFontSize: 'md',
};

const VALID_MODES: ReadonlySet<ProviderMode> = new Set(['gemini', 'ollama', 'clipboard']);
const VALID_FONT_SIZES: ReadonlySet<ReaderFontSize> = new Set(['sm', 'md', 'lg']);

const LEGACY_INVALID_GEMINI_MODELS: ReadonlySet<string> = new Set([
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
]);

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function getCampaignSaveKey(cartridgeId: string): string {
  return `pocket_gremlin_v1::${cartridgeId}`;
}

function isUsableGeminiModel(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !LEGACY_INVALID_GEMINI_MODELS.has(trimmed);
}

export function loadProviderSettings(): ProviderSettings {
  const storage = getStorage();
  if (!storage) {
    return {
      ...DEFAULT_PROVIDER_SETTINGS,
      fallbackModels: [...DEFAULT_PROVIDER_SETTINGS.fallbackModels],
    };
  }

  try {
    const raw = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_PROVIDER_SETTINGS,
        fallbackModels: [...DEFAULT_PROVIDER_SETTINGS.fallbackModels],
      };
    }

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {
        ...DEFAULT_PROVIDER_SETTINGS,
        fallbackModels: [...DEFAULT_PROVIDER_SETTINGS.fallbackModels],
      };
    }

    const rec = parsed as Record<string, unknown>;
    let migrated = false;

    const mode =
      typeof rec.mode === 'string' && VALID_MODES.has(rec.mode as ProviderMode)
        ? (rec.mode as ProviderMode)
        : DEFAULT_PROVIDER_SETTINGS.mode;

    const geminiApiKey =
      typeof rec.geminiApiKey === 'string'
        ? rec.geminiApiKey
        : DEFAULT_PROVIDER_SETTINGS.geminiApiKey;

    const rawPrimary = typeof rec.primaryModel === 'string' ? rec.primaryModel.trim() : '';
    const rawWriter = typeof rec.writerModel === 'string' ? rec.writerModel.trim() : '';
    const rawReferee = typeof rec.refereeModel === 'string' ? rec.refereeModel.trim() : '';

    // Determine Writer Model (Stage B Narrator)
    let writerModel: string;
    if (isUsableGeminiModel(rawWriter)) {
      writerModel = rawWriter;
    } else if (isUsableGeminiModel(rawPrimary)) {
      writerModel = rawPrimary;
      migrated = true;
    } else {
      writerModel = DEFAULT_PROVIDER_SETTINGS.writerModel;
      migrated = true;
    }

    // Determine Referee Model (Stage A Adjudicator)
    let refereeModel: string;
    if (isUsableGeminiModel(rawReferee)) {
      refereeModel = rawReferee;
    } else {
      refereeModel = DEFAULT_PROVIDER_SETTINGS.refereeModel;
      migrated = true;
    }

    // Keep primaryModel synced with writerModel for backward compatibility
    const primaryModel = writerModel;
    if (rawPrimary !== primaryModel) {
      migrated = true;
    }

    const rawFallbacks = Array.isArray(rec.fallbackModels)
      ? rec.fallbackModels
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : [];

    const filteredFallbacks = rawFallbacks.filter((m) => {
      const invalid = LEGACY_INVALID_GEMINI_MODELS.has(m);
      if (invalid) migrated = true;
      return !invalid && m !== writerModel;
    });

    // Ensure refereeModel is in the fallback cascade for reliability under transient 503s
    let fallbackModels =
      filteredFallbacks.length > 0
        ? Array.from(new Set([refereeModel, ...filteredFallbacks])).filter((m) => m !== writerModel)
        : DEFAULT_PROVIDER_SETTINGS.fallbackModels.filter((m) => m !== writerModel);

    if (fallbackModels.length === 0) {
      fallbackModels = [...DEFAULT_PROVIDER_SETTINGS.fallbackModels];
    }

    if (rawFallbacks.length !== fallbackModels.length) {
      migrated = true;
    }

    const pureBookMode =
      typeof rec.pureBookMode === 'boolean'
        ? rec.pureBookMode
        : DEFAULT_PROVIDER_SETTINGS.pureBookMode;

    const readerFontSize: ReaderFontSize =
      typeof rec.readerFontSize === 'string' &&
      VALID_FONT_SIZES.has(rec.readerFontSize as ReaderFontSize)
        ? (rec.readerFontSize as ReaderFontSize)
        : DEFAULT_PROVIDER_SETTINGS.readerFontSize;

    const loaded: ProviderSettings = {
      mode,
      geminiApiKey,
      primaryModel,
      refereeModel,
      writerModel,
      fallbackModels,
      enableAutoFallback:
        typeof rec.enableAutoFallback === 'boolean'
          ? rec.enableAutoFallback
          : DEFAULT_PROVIDER_SETTINGS.enableAutoFallback,
      ollamaBaseUrl:
        typeof rec.ollamaBaseUrl === 'string' && rec.ollamaBaseUrl.trim().length > 0
          ? rec.ollamaBaseUrl.trim()
          : DEFAULT_PROVIDER_SETTINGS.ollamaBaseUrl,
      ollamaModel:
        typeof rec.ollamaModel === 'string' && rec.ollamaModel.trim().length > 0
          ? rec.ollamaModel.trim()
          : DEFAULT_PROVIDER_SETTINGS.ollamaModel,
      pureBookMode,
      readerFontSize,
    };

    if (migrated || rec.settingsRev !== CURRENT_SETTINGS_REV) {
      try {
        storage.setItem(
          SETTINGS_STORAGE_KEY,
          JSON.stringify({ ...loaded, settingsRev: CURRENT_SETTINGS_REV })
        );
      } catch {
        // Ignore storage write failures gracefully.
      }
    }

    return loaded;
  } catch {
    return {
      ...DEFAULT_PROVIDER_SETTINGS,
      fallbackModels: [...DEFAULT_PROVIDER_SETTINGS.fallbackModels],
    };
  }
}

export function saveProviderSettings(settings: ProviderSettings): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const synced: ProviderSettings = {
      ...settings,
      primaryModel: settings.writerModel.trim() || settings.primaryModel.trim() || DEFAULT_PROVIDER_SETTINGS.writerModel,
    };
    storage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ ...synced, settingsRev: CURRENT_SETTINGS_REV })
    );
  } catch {
    // Ignore storage quota / private-browsing write failures cleanly.
  }
}

function isValidWoundLevel(value: unknown): value is WoundLevel {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

function validateCampaignState(
  candidate: unknown,
  expectedCartridgeId: string
): { ok: true; state: CampaignState } | { ok: false; error: string } {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    return { ok: false, error: 'Save file must be a JSON object.' };
  }

  const obj = candidate as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    return { ok: false, error: 'Unsupported save schemaVersion (expected 1).' };
  }

  if (obj.cartridgeId !== expectedCartridgeId) {
    return {
      ok: false,
      error: `Save belongs to cartridge "${String(obj.cartridgeId ?? 'unknown')}", expected "${expectedCartridgeId}".`,
    };
  }

  if (
    typeof obj.operatorName !== 'string' ||
    typeof obj.turn !== 'number' ||
    !Number.isFinite(obj.turn) ||
    typeof obj.rngState !== 'number' ||
    !Number.isFinite(obj.rngState) ||
    typeof obj.alive !== 'boolean' ||
    typeof obj.location !== 'string' ||
    typeof obj.dirtyCurrency !== 'number' ||
    !Number.isFinite(obj.dirtyCurrency) ||
    typeof obj.cleanCurrency !== 'number' ||
    !Number.isFinite(obj.cleanCurrency) ||
    typeof obj.heat !== 'number' ||
    !Number.isFinite(obj.heat) ||
    !isValidWoundLevel(obj.woundLevel) ||
    typeof obj.bleeding !== 'boolean' ||
    typeof obj.bleedCounter !== 'number' ||
    !Number.isFinite(obj.bleedCounter) ||
    typeof obj.stats !== 'object' ||
    obj.stats === null ||
    !Array.isArray(obj.inventory) ||
    !Array.isArray(obj.npcs) ||
    !Array.isArray(obj.clocks) ||
    !Array.isArray(obj.canonFacts) ||
    !Array.isArray(obj.beats) ||
    !Array.isArray(obj.undoStack)
  ) {
    return { ok: false, error: 'Save file is missing required campaign fields.' };
  }

  return { ok: true, state: candidate as CampaignState };
}

export function saveCampaign(state: CampaignState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(getCampaignSaveKey(state.cartridgeId), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

export function loadCampaign(cartridgeId: string): CampaignState | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(getCampaignSaveKey(cartridgeId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    const validated = validateCampaignState(parsed, cartridgeId);
    return validated.ok ? validated.state : null;
  } catch {
    return null;
  }
}

export function deleteCampaign(cartridgeId: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(getCampaignSaveKey(cartridgeId));
  } catch {
    // Ignore storage removal errors.
  }
}

export function exportCampaignJson(state: CampaignState): string {
  return JSON.stringify(state, null, 2);
}

export function importCampaignJson(
  rawJson: string,
  expectedCartridgeId: string
): { ok: true; state: CampaignState } | { ok: false; error: string } {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, error: 'Paste a valid Pocket Gremlin JSON save first.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : 'Parse error'}`,
    };
  }

  return validateCampaignState(parsed, expectedCartridgeId);
}
