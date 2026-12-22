import { buildAdjudicatorPrompt, buildNarratorPrompt } from './contextBuilder';
import { lintProse, parseAdjudication, parseNarrator } from './gatekeeper';
import type { ProviderSettings } from './storage';
import type {
  AdjudicationOutput,
  CampaignState,
  NarratorOutput,
  RollResolution,
  WorldCartridge,
  WorldClock,
} from './types';

export interface AiCallMeta {
  modelUsed: string;
  fellBackFrom?: string;
  estimatedTokens: number;
  linterRewrote?: boolean;
  lintWarnings: string[];
}

export type AdjudicateResult =
  | { ok: true; adjudication: AdjudicationOutput; meta: AiCallMeta }
  | { ok: false; error: string };

export type NarrateResult =
  | { ok: true; narrator: NarratorOutput; meta: AiCallMeta }
  | { ok: false; error: string };

export interface RunNarratorOptions {
  avoidProse?: string;
}

interface LowLevelCallSuccess {
  ok: true;
  text: string;
  modelUsed: string;
  fellBackFrom?: string;
  truncated?: boolean;
}

type LowLevelCallResult = LowLevelCallSuccess | { ok: false; error: string };

type ModelStage = 'adjudicator' | 'narrator';

interface GeminiCallConfig {
  maxOutputTokens?: number;
  responseSchema?: Record<string, unknown>;
  disableThinkingIfSupported?: boolean;
}

const REQUEST_TIMEOUT_MS = 55000;
const MODEL_DISCOVERY_TIMEOUT_MS = 15000;

export const ADJUDICATION_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  propertyOrdering: [
    'impossibleReason',
    'requiresRoll',
    'stat',
    'difficulty',
    'stakes',
    'clockTickIds',
  ],
  required: [
    'impossibleReason',
    'requiresRoll',
    'stat',
    'difficulty',
    'stakes',
    'clockTickIds',
  ],
  properties: {
    impossibleReason: { type: 'STRING' },
    requiresRoll: { type: 'BOOLEAN' },
    stat: { type: 'STRING', enum: ['nerve', 'hands', 'eyes', 'talk'] },
    difficulty: {
      type: 'STRING',
      enum: ['routine', 'risky', 'desperate', 'suicide'],
    },
    stakes: { type: 'STRING' },
    clockTickIds: { type: 'ARRAY', items: { type: 'STRING' } },
  },
};

export const NARRATOR_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  propertyOrdering: [
    'physicalFacts',
    'location',
    'minutesElapsed',
    'sceneTension',
    'sceneActors',
    'sceneLandmarks',
    'prose',
    'sceneHook',
    'currencyDirtyDelta',
    'currencyCleanDelta',
    'heatDelta',
    'woundDelta',
    'setBleeding',
    'addItems',
    'removeItemNames',
    'clockDeltas',
    'npcUpdates',
    'newCanonFact',
  ],
  required: [
    'physicalFacts',
    'location',
    'minutesElapsed',
    'sceneTension',
    'sceneActors',
    'sceneLandmarks',
    'prose',
    'sceneHook',
    'currencyDirtyDelta',
    'currencyCleanDelta',
    'heatDelta',
    'woundDelta',
    'setBleeding',
    'addItems',
    'removeItemNames',
    'clockDeltas',
    'npcUpdates',
    'newCanonFact',
  ],
  properties: {
    physicalFacts: { type: 'STRING' },
    location: { type: 'STRING' },
    minutesElapsed: { type: 'INTEGER' },
    sceneTension: { type: 'STRING', enum: ['quiet', 'tense', 'hot'] },
    sceneActors: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['name', 'position', 'doing', 'motive'],
        properties: {
          name: { type: 'STRING' },
          position: { type: 'STRING' },
          doing: { type: 'STRING' },
          motive: { type: 'STRING' },
        },
      },
    },
    sceneLandmarks: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['name', 'distance', 'state'],
        properties: {
          name: { type: 'STRING' },
          distance: { type: 'STRING' },
          state: { type: 'STRING' },
        },
      },
    },
    prose: { type: 'STRING' },
    sceneHook: { type: 'STRING' },
    currencyDirtyDelta: { type: 'INTEGER' },
    currencyCleanDelta: { type: 'INTEGER' },
    heatDelta: { type: 'INTEGER' },
    woundDelta: { type: 'INTEGER' },
    setBleeding: { type: 'STRING', enum: ['none', 'start', 'stop'] },
    addItems: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['name', 'slots', 'note'],
        properties: {
          name: { type: 'STRING' },
          slots: { type: 'INTEGER' },
          note: { type: 'STRING' },
        },
      },
    },
    removeItemNames: { type: 'ARRAY', items: { type: 'STRING' } },
    clockDeltas: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['id', 'delta'],
        properties: {
          id: { type: 'STRING' },
          delta: { type: 'INTEGER' },
        },
      },
    },
    npcUpdates: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['name', 'role', 'wants', 'fears', 'leverage', 'disposition'],
        properties: {
          name: { type: 'STRING' },
          role: { type: 'STRING' },
          wants: { type: 'STRING' },
          fears: { type: 'STRING' },
          leverage: { type: 'STRING' },
          disposition: {
            type: 'STRING',
            enum: ['hostile', 'wary', 'neutral', 'allied', 'dead'],
          },
        },
      },
    },
    newCanonFact: { type: 'STRING' },
  },
};

const ADJUDICATION_KEY_CHECKLIST = [
  'EXACT JSON KEYS REQUIRED (dead-flat object, no markdown fences):',
  '- impossibleReason (string: empty "" if legal, non-empty if impossible)',
  '- requiresRoll (boolean)',
  '- stat ("nerve" | "hands" | "eyes" | "talk")',
  '- difficulty ("routine" | "risky" | "desperate" | "suicide")',
  '- stakes (string: 1 sharp sentence if requiresRoll is true)',
  '- clockTickIds (string[]: active clock IDs to tick +1, or [])',
].join('\n');

const NARRATOR_KEY_CHECKLIST = [
  'EXACT STATE-BEFORE-PROSE JSON CONTRACT (dead-flat object, no markdown fences — write physical state keys FIRST, then prose):',
  '{"physicalFacts":"...","location":"...","minutesElapsed":2,"sceneTension":"quiet|tense|hot","sceneActors":[{"name":"...","position":"...","doing":"...","motive":"..."}],"sceneLandmarks":[{"name":"...","distance":"...","state":"..."}],"prose":"2-3 short paragraphs separated by \\n\\n","sceneHook":"...","currencyDirtyDelta":0,"currencyCleanDelta":0,"heatDelta":0,"woundDelta":0,"setBleeding":"none","addItems":[],"removeItemNames":[],"clockDeltas":[],"npcUpdates":[],"newCanonFact":""}',
].join('\n');

const GEMINI_PROSE_PARAGRAPH_NOTE = 'Separate prose paragraphs with \\n\\n.';

export function stripPropertyOrdering<T>(schema: T): T {
  if (Array.isArray(schema)) {
    return schema.map((item) => stripPropertyOrdering(item)) as unknown as T;
  }
  if (schema !== null && typeof schema === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
      if (key === 'propertyOrdering') continue;
      out[key] = stripPropertyOrdering(value);
    }
    return out as T;
  }
  return schema;
}

export function extractGeminiText(data: unknown): { text: string; truncated: boolean } {
  if (typeof data !== 'object' || data === null) {
    return { text: '', truncated: false };
  }
  const rec = data as Record<string, unknown>;

  // Direct server proxy format ({ text, finishReason? })
  if (typeof rec.text === 'string') {
    const truncated = rec.finishReason === 'MAX_TOKENS';
    return { text: rec.text.trim(), truncated };
  }

  // Raw Gemini REST candidates format
  const candidates = Array.isArray(rec.candidates) ? rec.candidates : [];
  const first = candidates[0] as Record<string, unknown> | undefined;
  if (!first || typeof first !== 'object') {
    return { text: '', truncated: false };
  }

  const truncated = first.finishReason === 'MAX_TOKENS';
  const content = first.content as Record<string, unknown> | undefined;
  const parts = Array.isArray(content?.parts) ? content.parts : [];

  const nonThoughtTexts: string[] = [];
  let lastTextFallback = '';

  for (const rawPart of parts) {
    if (typeof rawPart !== 'object' || rawPart === null) continue;
    const part = rawPart as Record<string, unknown>;
    if (typeof part.text !== 'string') continue;
    lastTextFallback = part.text;
    if (part.thought === true) continue;
    nonThoughtTexts.push(part.text);
  }

  const joined =
    nonThoughtTexts.length > 0 ? nonThoughtTexts.join('').trim() : lastTextFallback.trim();
  return { text: joined, truncated };
}

function isFeatureRejection400(status: number, message: string): boolean {
  if (status !== 400) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('thinking') ||
    lower.includes('propertyordering') ||
    lower.includes('response_schema') ||
    lower.includes('responseschema') ||
    lower.includes('unknown name')
  );
}

function buildGenerationConfig(
  model: string,
  temperature: number,
  config: GeminiCallConfig | undefined,
  featureLevel: 0 | 1 | 2
): Record<string, unknown> {
  const genConfig: Record<string, unknown> = {
    temperature,
    responseMimeType: 'application/json',
  };

  if (config?.maxOutputTokens && Number.isFinite(config.maxOutputTokens)) {
    genConfig.maxOutputTokens = config.maxOutputTokens;
  }

  // Level 0: full responseSchema (with propertyOrdering) + thinkingConfig on 2.5-flash when requested
  // Level 1: strip thinkingConfig and propertyOrdering
  // Level 2: strip responseSchema entirely (keep responseMimeType: 'application/json')
  if (featureLevel === 0) {
    if (config?.responseSchema) {
      genConfig.responseSchema = config.responseSchema;
    }
    if (
      config?.disableThinkingIfSupported === true &&
      model.toLowerCase().includes('2.5-flash')
    ) {
      genConfig.thinkingConfig = { thinkingBudget: 0 };
    }
  } else if (featureLevel === 1) {
    if (config?.responseSchema) {
      genConfig.responseSchema = stripPropertyOrdering(config.responseSchema);
    }
  }

  return genConfig;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function listAvailableGeminiModels(): Promise<
  { ok: true; models: string[] } | { ok: false; error: string }
> {
  try {
    const response = await fetchWithTimeout(
      '/api/gemini/models',
      { method: 'GET' },
      MODEL_DISCOVERY_TIMEOUT_MS
    );
    const data = (await response.json().catch(() => null)) as {
      models?: unknown;
      error?: unknown;
    } | null;

    if (!response.ok) {
      const msg =
        typeof data?.error === 'string' && data.error.trim().length > 0
          ? data.error.trim()
          : `HTTP ${response.status}: Failed to fetch live Gemini models.`;
      return { ok: false, error: msg };
    }

    const models = Array.isArray(data?.models)
      ? data.models
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : [];

    if (models.length === 0) {
      return {
        ok: false,
        error: 'HTTP 200: Server returned no text-capable Gemini models.',
      };
    }

    return { ok: true, models };
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? `Request timed out (${Math.round(MODEL_DISCOVERY_TIMEOUT_MS / 1000)}s)`
        : err instanceof Error
          ? err.message
          : 'Network error';
    return { ok: false, error: `Connection check failed: ${reason}` };
  }
}

function buildGeminiModelCascade(
  settings: ProviderSettings,
  stage: ModelStage = 'narrator'
): string[] {
  const writer = (settings.writerModel || settings.primaryModel).trim();
  const referee = (settings.refereeModel || settings.primaryModel).trim();

  const rawList =
    stage === 'adjudicator'
      ? [
          referee,
          ...(settings.enableAutoFallback ? [writer, ...settings.fallbackModels] : []),
        ]
      : [
          writer,
          ...(settings.enableAutoFallback ? [...settings.fallbackModels, referee] : []),
        ];

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const model of rawList) {
    const cleaned = model.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    unique.push(cleaned);
  }
  return unique;
}

export async function callModelJson(
  system: string,
  user: string,
  settings: ProviderSettings,
  temperature: number,
  stage: ModelStage = 'narrator',
  geminiConfig?: GeminiCallConfig
): Promise<LowLevelCallResult> {
  if (settings.mode === 'clipboard') {
    return {
      ok: false,
      error: 'Clipboard Bridge mode does not call an external API.',
    };
  }

  if (settings.mode === 'gemini') {
    const models = buildGeminiModelCascade(settings, stage);
    if (models.length === 0) {
      return { ok: false, error: 'No Gemini model configured.' };
    }

    const featureLevels: Array<0 | 1 | 2> = [0, 1, 2];

    for (const featureLevel of featureLevels) {
      const generationConfig = buildGenerationConfig(
        models[0],
        temperature,
        geminiConfig,
        featureLevel
      );

      try {
        const response = await fetchWithTimeout(
          '/api/gemini',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              system,
              user,
              models,
              temperature,
              generationConfig,
            }),
          },
          REQUEST_TIMEOUT_MS
        );

        const data = (await response.json().catch(() => null)) as {
          text?: unknown;
          candidates?: unknown;
          finishReason?: unknown;
          modelUsed?: unknown;
          fellBackFrom?: unknown;
          error?: unknown;
          attemptTrace?: unknown;
        } | null;

        if (!response.ok) {
          const traceList = Array.isArray(data?.attemptTrace)
            ? data.attemptTrace.filter((item): item is string => typeof item === 'string')
            : [];
          const message =
            typeof data?.error === 'string' && data.error.trim().length > 0
              ? data.error.trim()
              : traceList.length > 0
                ? `Gemini failed — ${traceList.join(' | ')}`
                : `Gemini server error (HTTP ${response.status}) while trying ${models.join(' → ')}.`;

          if (featureLevel < 2 && isFeatureRejection400(response.status, message)) {
            continue;
          }

          return { ok: false, error: message };
        }

        const extracted = extractGeminiText(data);
        if (!extracted.text) {
          return {
            ok: false,
            error: extracted.truncated
              ? 'Gemini hit MAX_TOKENS before producing output text.'
              : 'Gemini returned an empty response.',
          };
        }

        const modelUsed =
          typeof data?.modelUsed === 'string' && data.modelUsed.trim().length > 0
            ? data.modelUsed.trim()
            : models[0];
        const fellBackFrom =
          typeof data?.fellBackFrom === 'string' && data.fellBackFrom.trim().length > 0
            ? data.fellBackFrom.trim()
            : undefined;

        return {
          ok: true,
          text: extracted.text,
          modelUsed,
          fellBackFrom,
          truncated: extracted.truncated,
        };
      } catch (err) {
        const message =
          err instanceof Error && err.name === 'AbortError'
            ? `Request timed out (${Math.round(REQUEST_TIMEOUT_MS / 1000)}s) while trying ${models.join(' → ')}`
            : err instanceof Error
              ? err.message
              : 'Network error';
        return { ok: false, error: `Gemini server connection failed — ${message}` };
      }
    }

    return { ok: false, error: 'Gemini request failed after compatibility retries.' };
  }

  // Local Ollama Mode
  const baseUrl = settings.ollamaBaseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) {
    return {
      ok: false,
      error: 'Ollama Base URL must start with http:// or https://.',
    };
  }
  const ollamaModel = settings.ollamaModel.trim();
  if (!ollamaModel) {
    return { ok: false, error: 'Ollama model name cannot be empty.' };
  }

  try {
    const response = await fetchWithTimeout(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: ollamaModel,
        stream: false,
        format: 'json',
        options: { temperature },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });

    if (!response.ok) {
      return {
        ok: false,
        error: `Ollama HTTP ${response.status} from ${baseUrl} (model: ${ollamaModel}).`,
      };
    }

    const data = (await response.json()) as {
      message?: { content?: unknown };
    };
    const text = typeof data?.message?.content === 'string' ? data.message.content.trim() : '';
    if (!text) {
      return { ok: false, error: `Ollama model "${ollamaModel}" returned empty content.` };
    }

    return {
      ok: true,
      text,
      modelUsed: `ollama/${ollamaModel}`,
    };
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? 'Request timed out'
        : err instanceof Error
          ? err.message
          : 'Network error';
    return {
      ok: false,
      error: `Could not reach Ollama at ${baseUrl} (${reason}). Confirm Ollama is running with CORS enabled (OLLAMA_ORIGINS=*).`,
    };
  }
}

export async function runAdjudicator(
  state: CampaignState,
  cartridge: WorldCartridge,
  playerAction: string,
  settings: ProviderSettings
): Promise<AdjudicateResult> {
  const packet = buildAdjudicatorPrompt(state, cartridge, playerAction);
  const system = `${packet.system}\n\n${ADJUDICATION_KEY_CHECKLIST}`;
  const adjConfig: GeminiCallConfig = {
    maxOutputTokens: 1024,
    responseSchema: ADJUDICATION_SCHEMA,
    disableThinkingIfSupported: true,
  };

  const firstCall = await callModelJson(
    system,
    packet.user,
    settings,
    0.2,
    'adjudicator',
    adjConfig
  );
  if (!firstCall.ok) {
    return { ok: false, error: firstCall.error };
  }

  let parsed = parseAdjudication(firstCall.text);
  let activeCall: LowLevelCallSuccess = firstCall;

  if (!parsed.ok) {
    const truncatedHint = firstCall.truncated
      ? ' (previous output hit MAX_TOKENS and was truncated)'
      : '';
    const repairUser = [
      packet.user,
      '',
      `PREVIOUS OUTPUT WAS INVALID JSON${truncatedHint}: ${parsed.error}.`,
      'Output ONLY a single raw JSON object with keys: impossibleReason, requiresRoll, stat, difficulty, stakes, clockTickIds.',
    ].join('\n');

    const retryCall = await callModelJson(
      system,
      repairUser,
      settings,
      0.1,
      'adjudicator',
      adjConfig
    );
    if (!retryCall.ok) {
      return { ok: false, error: retryCall.error };
    }
    activeCall = retryCall;
    parsed = parseAdjudication(retryCall.text);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Adjudicator returned malformed JSON after retry${retryCall.truncated ? ' (MAX_TOKENS truncation)' : ''}: ${parsed.error}`,
      };
    }
  }

  return {
    ok: true,
    adjudication: parsed.value,
    meta: {
      modelUsed: activeCall.modelUsed,
      fellBackFrom: activeCall.fellBackFrom,
      estimatedTokens: packet.estimatedTokens,
      lintWarnings: [],
    },
  };
}

export async function runNarrator(
  state: CampaignState,
  cartridge: WorldCartridge,
  playerAction: string,
  roll: RollResolution | null,
  pendingClockEvents: WorldClock[],
  settings: ProviderSettings,
  options?: RunNarratorOptions
): Promise<NarrateResult> {
  const packet = buildNarratorPrompt(
    state,
    cartridge,
    playerAction,
    roll,
    pendingClockEvents
  );

  const system =
    settings.mode === 'gemini'
      ? `${packet.system}\n\n${GEMINI_PROSE_PARAGRAPH_NOTE}\n${NARRATOR_KEY_CHECKLIST}`
      : `${packet.system}\n\n${NARRATOR_KEY_CHECKLIST}`;

  const avoidSnippet = options?.avoidProse?.replace(/\s+/g, ' ').trim().slice(0, 240);
  const userPayload = avoidSnippet
    ? [
        packet.user,
        '',
        'LOCKED-DICE REWRITE: Craft a fresh, sharper paperback take with different phrasing and stronger verbs while honoring the exact same locked dice outcome and physical reality.',
        `AVOID REPEATING THIS PRIOR DRAFT: "${avoidSnippet}"`,
      ].join('\n')
    : packet.user;

  const narratorConfig: GeminiCallConfig = {
    maxOutputTokens: 4096,
    responseSchema: NARRATOR_SCHEMA,
    disableThinkingIfSupported: false,
  };

  const firstCall = await callModelJson(
    system,
    userPayload,
    settings,
    0.78,
    'narrator',
    narratorConfig
  );
  if (!firstCall.ok) {
    return { ok: false, error: firstCall.error };
  }

  let parsed = parseNarrator(firstCall.text);
  let activeCall: LowLevelCallSuccess = firstCall;

  if (!parsed.ok) {
    const truncatedHint = firstCall.truncated
      ? ' (previous output hit MAX_TOKENS and was truncated)'
      : '';
    const repairUser = [
      userPayload,
      '',
      `PREVIOUS OUTPUT WAS INVALID JSON${truncatedHint}: ${parsed.error}.`,
      'Output ONLY a single raw JSON object in exact State-Before-Prose key order with non-empty prose.',
    ].join('\n');

    const retryCall = await callModelJson(
      system,
      repairUser,
      settings,
      0.35,
      'narrator',
      narratorConfig
    );
    if (!retryCall.ok) {
      return { ok: false, error: retryCall.error };
    }
    activeCall = retryCall;
    parsed = parseNarrator(retryCall.text);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Narrator returned malformed JSON after retry${retryCall.truncated ? ' (MAX_TOKENS truncation)' : ''}: ${parsed.error}`,
      };
    }
  }

  let narrator: NarratorOutput = parsed.value;
  const previousBeatProse = state.beats[state.beats.length - 1]?.prose;
  let lint = lintProse(narrator.prose, state.operatorName, previousBeatProse);
  let linterRewrote = false;

  if (lint.needsRewrite) {
    const rewriteUser = [
      userPayload,
      '',
      `REWRITE DIRECTIVE: Fix ONLY these prose violations: ${lint.violations.join('; ')}.`,
      'Preserve the locked physicalFacts, sceneActors, sceneLandmarks, and all numeric deltas verbatim.',
      'Keep 2-3 short paperback paragraphs separated by \\n\\n, strip excess purple adjectives, do not echo the previous beat opening words, and return the exact State-Before-Prose JSON schema.',
      '',
      `DRAFT JSON TO FIX:\n${JSON.stringify(narrator)}`,
    ].join('\n');

    const rewriteCall = await callModelJson(
      system,
      rewriteUser,
      settings,
      0.65,
      'narrator',
      narratorConfig
    );
    if (rewriteCall.ok) {
      const reparsed = parseNarrator(rewriteCall.text);
      if (reparsed.ok) {
        const rewriteLint = lintProse(
          reparsed.value.prose,
          state.operatorName,
          previousBeatProse
        );
        narrator = {
          ...reparsed.value,
          prose: rewriteLint.cleanedProse,
        };
        lint = rewriteLint;
        linterRewrote = true;
        activeCall = rewriteCall;
      } else {
        narrator = { ...narrator, prose: lint.cleanedProse };
      }
    } else {
      narrator = { ...narrator, prose: lint.cleanedProse };
    }
  } else {
    narrator = { ...narrator, prose: lint.cleanedProse };
  }

  return {
    ok: true,
    narrator,
    meta: {
      modelUsed: activeCall.modelUsed,
      fellBackFrom: activeCall.fellBackFrom,
      estimatedTokens: packet.estimatedTokens,
      linterRewrote,
      lintWarnings: lint.violations,
    },
  };
}
