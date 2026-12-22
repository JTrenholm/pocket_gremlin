import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const MODEL_ID_REGEX = /^[a-zA-Z0-9._-]{2,64}$/;
const MAX_SYSTEM_CHARS = 16000;
const MAX_USER_CHARS = 24000;
const MAX_CASCADE_MODELS = 6;
const RETRYABLE_STATUSES = new Set([404, 429, 500, 503]);
const FATAL_AUTH_OR_BAD_REQUEST_STATUSES = new Set([400, 401, 403]);
const MODEL_LIST_TIMEOUT_MS = 15000;
const SINGLE_MODEL_TIMEOUT_MS = 45000;
const CASCADE_MODEL_TIMEOUT_MS = 22000;

const NO_TEMPERATURE_MODELS = new Set([
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-4-carbon',
]);

const MINIMAL_THINKING_MODELS = new Set([
  'gemini-3.5-flash-lite',
  'gemini-helium',
]);

const EXCLUDED_MODEL_SUBSTRINGS = [
  'embedding',
  'aqa',
  'vision',
  'tts',
  'image',
  'omni',
  'transcribe',
  'live',
  'lyria',
  'nano-banana',
  'decision',
  'genie',
  'gemini-1.5',
  'gemini-2.0',
  'gemini-2.5',
  'gemini-3.6',
  'gemini-3.7',
  'gemini-3.8',
  'gemini-pro',
];

const PREFERRED_MODEL_ORDER = [
  'gemini-3.5-flash-lite',
  'gemini-helium',
  'gemini-4-hydrogen',
];

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) return null;
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function extractStatusCode(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null;
  const rec = err as Record<string, unknown>;
  if (typeof rec.status === 'number') return rec.status;
  if (typeof rec.code === 'number') return rec.code;
  if (typeof rec.message === 'string') {
    const match = rec.message.match(/\b(400|401|403|404|429|500|503)\b/);
    if (match) return Number(match[1]);
  }
  return null;
}

function sanitizeUpstreamMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Upstream Gemini request failed.';
  const withoutKeys = raw.replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[redacted]');
  return withoutKeys.replace(/\s+/g, ' ').trim().slice(0, 220);
}

class RequestTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`Request timed out (${Math.round(timeoutMs / 1000)}s)`);
    this.name = 'RequestTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new RequestTimeoutError(timeoutMs)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function rankGeminiModel(modelId: string): number {
  const exactIdx = PREFERRED_MODEL_ORDER.indexOf(modelId);
  if (exactIdx !== -1) return exactIdx;
  const lower = modelId.toLowerCase();
  if (lower.includes('flash-lite')) return 10;
  if (lower.includes('flash')) return 20;
  if (lower.includes('helium')) return 25;
  if (lower.includes('hydrogen')) return 30;
  return 50;
}

const app = express();
app.use(express.json({ limit: '256kb' }));

app.get('/api/gemini/models', async (_req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'HTTP 503: Gemini API key is not configured on the server. Check Settings > Secrets.',
    });
    return;
  }

  try {
    const models = await withTimeout(
      (async () => {
        const pager = await ai.models.list();
        const seen = new Set<string>();
        const collected: string[] = [];
        for await (const entry of pager) {
          const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
          if (!rawName) continue;
          const id = rawName.replace(/^models\//, '');
          const lower = id.toLowerCase();
          if (!lower.includes('gemini')) continue;
          if (EXCLUDED_MODEL_SUBSTRINGS.some((bad) => lower.includes(bad))) continue;
          if (!MODEL_ID_REGEX.test(id) || seen.has(id)) continue;

          const actions = Array.isArray((entry as { supportedActions?: unknown }).supportedActions)
            ? ((entry as { supportedActions?: unknown[] }).supportedActions ?? [])
            : [];
          if (
            actions.length > 0 &&
            !actions.some(
              (a) => typeof a === 'string' && a.toLowerCase().includes('generatecontent')
            )
          ) {
            continue;
          }

          seen.add(id);
          collected.push(id);
        }
        return collected;
      })(),
      MODEL_LIST_TIMEOUT_MS
    );

    // Ensure our verified core fast text models are always discoverable and ranked first.
    const merged = Array.from(new Set([...models, ...PREFERRED_MODEL_ORDER])).sort((a, b) => {
      const rankDiff = rankGeminiModel(a) - rankGeminiModel(b);
      return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
    });

    res.json({ models: merged });
  } catch (err) {
    const status = extractStatusCode(err) ?? (err instanceof RequestTimeoutError ? 504 : 502);
    const msg = sanitizeUpstreamMessage(err);
    res.status(status >= 400 && status < 600 ? status : 502).json({
      error: `HTTP ${status}: ${msg}`,
    });
  }
});

app.post('/api/gemini', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets, or switch to Local Ollama / Clipboard Bridge.',
    });
    return;
  }

  const body = req.body as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Invalid request body.' });
    return;
  }

  const system = typeof body.system === 'string' ? body.system.trim() : '';
  const user = typeof body.user === 'string' ? body.user.trim() : '';

  if (!system || system.length > MAX_SYSTEM_CHARS) {
    res.status(400).json({ error: 'Invalid system instruction length.' });
    return;
  }
  if (!user || user.length > MAX_USER_CHARS) {
    res.status(400).json({ error: 'Invalid user prompt length.' });
    return;
  }

  const rawModels = Array.isArray(body.models) ? body.models : ['gemini-3.5-flash-lite'];
  const models: string[] = [];
  const seen = new Set<string>();
  for (const item of rawModels) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!MODEL_ID_REGEX.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    models.push(trimmed);
    if (models.length >= MAX_CASCADE_MODELS) break;
  }

  if (models.length === 0) {
    res.status(400).json({ error: 'At least one valid Gemini model ID is required.' });
    return;
  }

  const rawTemp = body.temperature;
  const temperature =
    typeof rawTemp === 'number' && Number.isFinite(rawTemp)
      ? Math.max(0, Math.min(2, rawTemp))
      : undefined;

  const primaryModel = models[0];
  const attemptTrace: string[] = [];
  let lastStatus = 502;

  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    const hasMoreFallbacks = i < models.length - 1;
    const perModelTimeoutMs = hasMoreFallbacks
      ? CASCADE_MODEL_TIMEOUT_MS
      : SINGLE_MODEL_TIMEOUT_MS;

    const generationConfig: Record<string, unknown> = {};
    if (MINIMAL_THINKING_MODELS.has(model)) {
      generationConfig.thinking_level = 'minimal';
    } else if (NO_TEMPERATURE_MODELS.has(model)) {
      generationConfig.thinking_level = 'low';
    }
    if (temperature !== undefined && !NO_TEMPERATURE_MODELS.has(model)) {
      generationConfig.temperature = temperature;
    }

    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model,
          input: user,
          system_instruction: system,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
          },
          ...(Object.keys(generationConfig).length > 0
            ? { generation_config: generationConfig }
            : {}),
        }),
        perModelTimeoutMs
      );

      const text = interaction.output_text?.trim() ?? '';
      if (!text) {
        attemptTrace.push(`${model}: empty response`);
        lastStatus = 502;
        if (hasMoreFallbacks) continue;
        res.status(502).json({
          error: `Gemini failed — ${attemptTrace.join(' | ')}`,
          attemptTrace,
        });
        return;
      }

      res.json({
        text,
        modelUsed: model,
        ...(model !== primaryModel ? { fellBackFrom: primaryModel } : {}),
      });
      return;
    } catch (err) {
      const isTimeout = err instanceof RequestTimeoutError;
      const status = isTimeout ? 504 : extractStatusCode(err);
      const msg = sanitizeUpstreamMessage(err);
      const traceReason = isTimeout
        ? msg
        : status !== null
          ? `HTTP ${status} (${msg})`
          : msg;
      attemptTrace.push(`${model}: ${traceReason}`);
      lastStatus = status ?? 502;

      if (status !== null && FATAL_AUTH_OR_BAD_REQUEST_STATUSES.has(status)) {
        res.status(status).json({
          error: `Gemini failed — ${attemptTrace.join(' | ')}`,
          attemptTrace,
        });
        return;
      }

      const isRetryable = isTimeout || status === null || RETRYABLE_STATUSES.has(status);
      if (isRetryable && hasMoreFallbacks) {
        continue;
      }

      res.status(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502).json({
        error: `Gemini failed — ${attemptTrace.join(' | ')}`,
        attemptTrace,
      });
      return;
    }
  }

  res.status(lastStatus).json({
    error: `Gemini failed — ${attemptTrace.join(' | ') || 'No models succeeded.'}`,
    attemptTrace,
  });
});

async function startServer() {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Pocket Gremlin server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Pocket Gremlin server:', err);
  process.exit(1);
});
