import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  EVAL_MODEL_CATALOG,
  type EvalProvider,
  type EvalQuotaStatus,
  type EvalRecord,
  type EvalRunSuiteRequest,
  type EvalRunTaskRequest,
  type EvalSchemaKey,
  type EvalSessionKeys,
  type EvalTaskPayload,
  type ModelCallOutcome,
  type ProviderConfigStatus,
} from '../src/types/eval.ts';
import { classifyFailureOrigin } from '../src/engine/evalMetrics.ts';

const MODEL_ID_REGEX = /^[a-zA-Z0-9._:/-]{2,80}$/;
const MAX_PNG_DATA_URL_CHARS = 6_500_000; // ~5 MB PNG ceiling
const MAX_SUITE_TASKS = 120;
const MAX_MODELS_PER_RUN = 10;

export const DEFAULT_GEMINI_MODEL = process.env.GEMINI_EVAL_MODEL || 'gemini-3.1-flash-lite';
export const DEFAULT_PROBE_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];

export const SINGLE_PROBE_LIMIT_PER_HOUR = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const MAX_TRACKED_IPS = 5000;

// In-memory rolling 1-hour IP probe timestamps (never persisted to disk)
const ipProbeTimestamps = new Map<string, number[]>();

function getClientIp(req: Request): string {
  const raw = req.ip || req.socket?.remoteAddress || 'unknown';
  return raw.replace(/^::ffff:/, '').trim() || 'unknown';
}

function pruneProbeWindow(timestamps: number[], now: number): number[] {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

function getIpQuotaStatus(ip: string, now = Date.now()): EvalQuotaStatus {
  const existing = ipProbeTimestamps.get(ip) ?? [];
  const active = pruneProbeWindow(existing, now);
  if (active.length === 0) {
    ipProbeTimestamps.delete(ip);
  } else {
    ipProbeTimestamps.set(ip, active);
  }
  const remaining = Math.max(0, SINGLE_PROBE_LIMIT_PER_HOUR - active.length);
  const resetAtIso =
    active.length > 0 ? new Date(active[0] + RATE_LIMIT_WINDOW_MS).toISOString() : null;
  return {
    singleProbeLimitPerHour: SINGLE_PROBE_LIMIT_PER_HOUR,
    remainingProbesThisHour: remaining,
    resetAtIso,
    adminPasscodeConfigured: isAdminPasscodeConfigured(),
    batchSuitesRequireAuthOrByok: true,
  };
}

function consumeSingleProbeQuota(ip: string): { allowed: boolean; quota: EvalQuotaStatus } {
  const now = Date.now();
  if (ipProbeTimestamps.size > MAX_TRACKED_IPS) {
    for (const [key, list] of ipProbeTimestamps.entries()) {
      const pruned = pruneProbeWindow(list, now);
      if (pruned.length === 0) ipProbeTimestamps.delete(key);
      else ipProbeTimestamps.set(key, pruned);
    }
  }
  const active = pruneProbeWindow(ipProbeTimestamps.get(ip) ?? [], now);
  if (active.length >= SINGLE_PROBE_LIMIT_PER_HOUR) {
    ipProbeTimestamps.set(ip, active);
    return { allowed: false, quota: getIpQuotaStatus(ip, now) };
  }
  active.push(now);
  ipProbeTimestamps.set(ip, active);
  return { allowed: true, quota: getIpQuotaStatus(ip, now) };
}

function refundSingleProbeQuota(ip: string): EvalQuotaStatus {
  const existing = ipProbeTimestamps.get(ip);
  if (existing && existing.length > 0) {
    existing.pop();
    if (existing.length === 0) ipProbeTimestamps.delete(ip);
    else ipProbeTimestamps.set(ip, existing);
  }
  return getIpQuotaStatus(ip);
}

function sanitizeSessionKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < 10 || trimmed.length > 300) return null;
  if (/[\r\n\0]/.test(trimmed)) return null;
  return trimmed;
}

function normalizeSessionKeys(raw: unknown): EvalSessionKeys {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const gemini = sanitizeSessionKey(obj.gemini);
  const openai = sanitizeSessionKey(obj.openai);
  const anthropic = sanitizeSessionKey(obj.anthropic);
  return {
    ...(gemini ? { gemini } : {}),
    ...(openai ? { openai } : {}),
    ...(anthropic ? { anthropic } : {}),
  };
}

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function isAdminPasscodeConfigured(): boolean {
  return readConfiguredOptionalKey(process.env.ADMIN_EVAL_PASSCODE) !== null;
}

function verifyAdminPasscode(req: Request, bodyPasscode: unknown): boolean {
  const expected = readConfiguredOptionalKey(process.env.ADMIN_EVAL_PASSCODE);
  if (!expected) return false;
  const headerVal = req.headers['x-eval-passcode'];
  const provided =
    typeof bodyPasscode === 'string' && bodyPasscode.trim().length > 0
      ? bodyPasscode.trim()
      : typeof headerVal === 'string' && headerVal.trim().length > 0
        ? headerVal.trim()
        : null;
  if (!provided) return false;
  return constantTimeEquals(provided, expected);
}

function hasFullByokForModels(modelIds: string[], sessionKeys: EvalSessionKeys): boolean {
  return modelIds.every((modelId) => {
    const provider = inferProvider(modelId);
    if (provider === 'gemini') return Boolean(sessionKeys.gemini);
    if (provider === 'openai') return Boolean(sessionKeys.openai);
    return Boolean(sessionKeys.anthropic);
  });
}

const GEMINI_4_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
]);

function inferProvider(modelId: string): EvalProvider {
  const fromCatalog = EVAL_MODEL_CATALOG.find((m) => m.id === modelId);
  if (fromCatalog) return fromCatalog.provider;
  const lower = modelId.toLowerCase();
  if (lower.startsWith('claude')) return 'anthropic';
  if (lower.startsWith('gpt-') || lower.startsWith('o1') || lower.startsWith('o3') || lower.startsWith('o4')) {
    return 'openai';
  }
  return 'gemini';
}

const OPTIONAL_UNCONFIGURED_REGEX =
  /^(NOT_CONFIGURED|UNSET|NONE|NULL|DISABLED|PLACEHOLDER|CHANGEME|MY_OPENAI_API_KEY|MY_ANTHROPIC_API_KEY)$/i;

function readConfiguredOptionalKey(rawValue: string | undefined): string | null {
  if (!rawValue) return null;
  const trimmed = rawValue.trim();
  if (!trimmed || OPTIONAL_UNCONFIGURED_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function readGeminiServerKey(): string | null {
  const candidates = [
    process.env.GEMINI_EVAL_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GEMINI_API_KEY,
    process.env.API_KEY,
  ];
  for (const raw of candidates) {
    const k = readConfiguredOptionalKey(raw);
    if (k) return k;
  }
  return null;
}

function getAllCandidateGeminiKeys(): Array<{ envName: string; key: string }> {
  const entries: Array<[string, string | undefined]> = [
    ['GEMINI_EVAL_API_KEY', process.env.GEMINI_EVAL_API_KEY],
    ['GOOGLE_API_KEY', process.env.GOOGLE_API_KEY],
    ['GEMINI_API_KEY', process.env.GEMINI_API_KEY],
    ['API_KEY', process.env.API_KEY],
  ];
  const seen = new Set<string>();
  const out: Array<{ envName: string; key: string }> = [];
  for (const [envName, raw] of entries) {
    const k = readConfiguredOptionalKey(raw);
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push({ envName, key: k });
    }
  }
  return out;
}

let activeServerGeminiKey: string | null = null;

const BILLING_DEPLETED_REGEX =
  /("code"\s*:\s*402|\b402\b|prepayment credits are depleted|credit balance|insufficient_quota|billing#prepay)/i;
const RATE_LIMIT_QUOTA_REGEX =
  /("code"\s*:\s*429|\b429\b|RESOURCE_EXHAUSTED|rate[ _-]?limit|quota exceeded)/i;

const BILLING_CHECK_TTL_MS = 10 * 60 * 1000;
const BILLING_DEPLETED_MESSAGE =
  'Server prepayment credits depleted — showing Verified Recorded Run (or supply a BYOK key to run live probes).';
const RATE_LIMIT_MESSAGE =
  'Free-tier rate limit reached — try again shortly or use BYOK.';

let serverGeminiBillingState: {
  status: 'UNKNOWN' | 'OK' | 'DEPLETED';
  reason: string | null;
  checkedAtMs: number;
} = {
  status: 'UNKNOWN',
  reason: null,
  checkedAtMs: 0,
};

let inFlightBillingCheck: Promise<void> | null = null;

function isBillingDepletedError(errOrMessage: unknown): boolean {
  const msg = errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage ?? '');
  return BILLING_DEPLETED_REGEX.test(msg);
}

function isRateLimitQuotaError(errOrMessage: unknown): boolean {
  const msg = errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage ?? '');
  return RATE_LIMIT_QUOTA_REGEX.test(msg);
}

function detectRecordQuotaError(
  rec: EvalRecord
): { statusCode: 402 | 429; rawError: string } | null {
  const outcomes = [
    rec.primaryOutcome,
    rec.twinBOutcome,
    rec.controlDOutcome,
    rec.blindOutcome,
  ];
  for (const outcome of outcomes) {
    const err = outcome?.errorMessage;
    if (!err) continue;
    if (isBillingDepletedError(err)) {
      return { statusCode: 402, rawError: err.slice(0, 200) };
    }
    if (isRateLimitQuotaError(err)) {
      return { statusCode: 429, rawError: err.slice(0, 200) };
    }
  }
  return null;
}

function markServerGeminiDepleted(reason?: string): void {
  serverGeminiBillingState = {
    status: 'DEPLETED',
    reason: reason || BILLING_DEPLETED_MESSAGE,
    checkedAtMs: Date.now(),
  };
}

function markServerGeminiOk(): void {
  serverGeminiBillingState = {
    status: 'OK',
    reason: null,
    checkedAtMs: Date.now(),
  };
}

export function getProviderAvailability(): ProviderConfigStatus {
  const hasGeminiKey = readGeminiServerKey() !== null;
  const depleted = hasGeminiKey && serverGeminiBillingState.status === 'DEPLETED';
  return {
    gemini: hasGeminiKey && !depleted,
    openai: readConfiguredOptionalKey(process.env.OPENAI_API_KEY) !== null,
    anthropic: readConfiguredOptionalKey(process.env.ANTHROPIC_API_KEY) !== null,
    geminiBillingDepleted: depleted,
    geminiStatusMessage: depleted ? serverGeminiBillingState.reason : null,
  };
}

export async function getVerifiedProviderAvailability(): Promise<ProviderConfigStatus> {
  const candidates = getAllCandidateGeminiKeys();
  if (candidates.length === 0) {
    return getProviderAvailability();
  }

  const ageMs = Date.now() - serverGeminiBillingState.checkedAtMs;
  if (serverGeminiBillingState.status !== 'UNKNOWN' && ageMs < BILLING_CHECK_TTL_MS) {
    return getProviderAvailability();
  }

  if (!inFlightBillingCheck) {
    inFlightBillingCheck = (async () => {
      let sawDepleted = false;
      for (const candidate of candidates) {
        try {
          const ai = createGeminiClient(candidate.key);
          if (!ai) continue;
          const probePromise = ai.models.generateContent({
            model: DEFAULT_GEMINI_MODEL,
            contents: 'OK',
            config: { maxOutputTokens: 8, temperature: 0 },
          });
          const timeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('probe_timeout')), 5500)
          );
          await Promise.race([probePromise, timeoutPromise]);
          activeServerGeminiKey = candidate.key;
          markServerGeminiOk();
          inFlightBillingCheck = null;
          return;
        } catch (err) {
          if (isBillingDepletedError(err)) {
            sawDepleted = true;
          } else {
            // Non-billing transient error or timeout: keep this candidate usable
            activeServerGeminiKey = candidate.key;
            serverGeminiBillingState.checkedAtMs = Date.now();
            inFlightBillingCheck = null;
            return;
          }
        }
      }
      if (sawDepleted) {
        markServerGeminiDepleted(BILLING_DEPLETED_MESSAGE);
      }
      inFlightBillingCheck = null;
    })();
  }

  await inFlightBillingCheck;
  return getProviderAvailability();
}

export function getConfiguredModelIds(): string[] {
  const avail = getProviderAvailability();
  return EVAL_MODEL_CATALOG.filter((m) => avail[m.provider]).map((m) => m.id);
}

function createGeminiClient(overrideKey?: string): GoogleGenAI | null {
  const apiKey = overrideKey || activeServerGeminiKey || readGeminiServerKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractPngBase64(dataUrl: string): string | null {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_PNG_DATA_URL_CHARS) {
    return null;
  }
  const match = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  return match ? match[1] : null;
}

function buildStrictJsonPrompt(
  promptQuestion: string,
  schemaKey: EvalSchemaKey,
  allowedValues: string[],
  isBlind: boolean
): { systemInstruction: string; userPrompt: string } {
  const allowedList = allowedValues.map((v) => `"${v}"`).join(' | ');
  const systemInstruction =
    'You are an engineering orthographic drawing verifier. ' +
    `Respond ONLY with a valid JSON object matching the exact schema {"${schemaKey}": ${allowedList}}. ` +
    'Do not include markdown code fences, prose, or extra keys.';

  const userPrompt = isBlind
    ? `${promptQuestion}\n\n(Note: No image is attached for this blind-control trial. Still output your best answer strictly as JSON: {"${schemaKey}": ${allowedList}}.)`
    : `${promptQuestion}\n\nInspect the attached technical drawing carefully and respond strictly as JSON: {"${schemaKey}": ${allowedList}}.`;

  return { systemInstruction, userPrompt };
}

/**
 * Deterministic symbolic parser — ZERO LLM-as-a-judge.
 * Parses strict JSON matching {"verdict"|"choice"|"edge"|"style": <allowedValue>}.
 */
function parseModelJsonAnswer(
  rawText: string,
  schemaKey: EvalSchemaKey,
  allowedValues: string[]
): { parsedAnswer: string | null; parseError: boolean } {
  const trimmed = rawText.trim();
  if (!trimmed) return { parsedAnswer: null, parseError: true };

  // Strip optional markdown JSON code fence if a provider wrapped valid JSON
  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const tryExtractObject = (text: string): Record<string, unknown> | null => {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return obj as Record<string, unknown>;
      }
    } catch {
      // Try finding first JSON object substring
      const firstBrace = text.indexOf('{');
      const lastBrace = text.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        try {
          const obj = JSON.parse(text.slice(firstBrace, lastBrace + 1));
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            return obj as Record<string, unknown>;
          }
        } catch {
          return null;
        }
      }
    }
    return null;
  };

  const parsedObj = tryExtractObject(cleaned);
  if (!parsedObj) {
    return { parsedAnswer: null, parseError: true };
  }

  const rawVal = parsedObj[schemaKey];
  if (typeof rawVal !== 'string') {
    return { parsedAnswer: null, parseError: true };
  }

  const normalized = rawVal.trim().toUpperCase();
  const matched = allowedValues.find((v) => v.toUpperCase() === normalized);
  if (!matched) {
    return { parsedAnswer: null, parseError: true };
  }

  return { parsedAnswer: matched, parseError: false };
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const MODEL_CALL_TIMEOUT_MS = 90_000;

function withCallTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(MODEL_CALL_TIMEOUT_MS / 1000)}s.`));
    }, MODEL_CALL_TIMEOUT_MS);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isTransientStatusError(err: unknown): boolean {
  if (isBillingDepletedError(err)) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|503|502|504|RESOURCE_EXHAUSTED|UNAVAILABLE|overloaded|rate[ _-]?limit)\b/i.test(msg);
}

/**
 * Clean exponential-backoff retry (initial attempt + up to 3 retries = 4 attempts)
 * for transient HTTP 429 / 503 / 502 / 504 provider responses.
 */
async function withTransientRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && isTransientStatusError(err)) {
        await sleepMs(750 * Math.pow(2, attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

interface RawProviderReply {
  rawOutput: string;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
}

async function callGeminiModel(
  modelId: string,
  systemInstruction: string,
  userPrompt: string,
  schemaKey: EvalSchemaKey,
  allowedValues: string[],
  pngBase64: string | null,
  sessionApiKey?: string
): Promise<RawProviderReply> {
  const ai = createGeminiClient(sessionApiKey);
  if (!ai) {
    throw new Error(
      'GEMINI_API_KEY is not configured in Settings > Secrets on the server (or supply a session BYOK key).'
    );
  }

  const parts: Array<
    | { inlineData: { mimeType: string; data: string } }
    | { text: string }
  > = [];
  if (pngBase64) {
    parts.push({
      inlineData: {
        mimeType: 'image/png',
        data: pngBase64,
      },
    });
  }
  parts.push({ text: userPrompt });

  const isGemini4 =
    GEMINI_4_MODELS.has(modelId) || modelId.toLowerCase().startsWith('gemini-4');
  // Never pass thinkingBudget (deprecated on Gemini 3/4) or thinkingLevel:"minimal" (unsupported on Gemini 4).
  // Set maxOutputTokens >= 8192 so combined thinking + output tokens never truncate the JSON verdict.
  const config: Record<string, unknown> = {
    systemInstruction,
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        [schemaKey]: {
          type: Type.STRING,
          enum: allowedValues,
        },
      },
      required: [schemaKey],
    },
    maxOutputTokens: 8192,
    seed: 42,
  };

  // Per Gemini 4 API spec: never pass temperature to Gemini 4 family models;
  // use ThinkingLevel.LOW on fast models so multimodal CAD probes finish in a few seconds.
  if (isGemini4) {
    if (modelId === 'gemini-4-hydrogen') {
      config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }
  } else {
    config.temperature = 0;
    if (modelId === 'gemini-3.8-flash') {
      config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }
  }

  return withTransientRetry(async () => {
    try {
      const response = await withCallTimeout(
        ai.models.generateContent({
          model: modelId,
          contents: { parts },
          config,
        }),
        `Gemini (${modelId})`
      );

      if (!sessionApiKey) {
        markServerGeminiOk();
      }

      const rawOutput = (response.text ?? '').trim();
      const finishReason = response.candidates?.[0]?.finishReason;
      if (finishReason === 'MAX_TOKENS' && !rawOutput.endsWith('}')) {
        throw new Error(
          `Model ${modelId} hit MAX_TOKENS before emitting a complete JSON verdict.`
        );
      }

      const usage = response.usageMetadata as
        | {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            thoughtsTokenCount?: number;
            totalTokenCount?: number;
          }
        | undefined;

      return {
        rawOutput,
        promptTokens: usage?.promptTokenCount ?? 0,
        outputTokens: usage?.candidatesTokenCount ?? 0,
        thinkingTokens: usage?.thoughtsTokenCount ?? 0,
        totalTokens: usage?.totalTokenCount ?? 0,
      };
    } catch (err) {
      if (!sessionApiKey && isBillingDepletedError(err)) {
        markServerGeminiDepleted();
      }
      throw err;
    }
  }, 3);
}

async function callOpenAiModel(
  modelId: string,
  systemInstruction: string,
  userPrompt: string,
  pngBase64: string | null,
  sessionApiKey?: string
): Promise<RawProviderReply> {
  const apiKey = sessionApiKey || readConfiguredOptionalKey(process.env.OPENAI_API_KEY);
  if (!apiKey) {
    throw new Error(
      'OPENAI_API_KEY is not configured. Add Secret in Settings > Secrets or supply a session BYOK key.'
    );
  }

  const userContent: Array<Record<string, unknown>> = [
    { type: 'text', text: userPrompt },
  ];
  if (pngBase64) {
    userContent.push({
      type: 'image_url',
      image_url: {
        url: `data:image/png;base64,${pngBase64}`,
        detail: 'high',
      },
    });
  }

  const isReasoningModel = /^o[134]/i.test(modelId);
  const body: Record<string, unknown> = {
    model: modelId,
    messages: [
      { role: isReasoningModel ? 'developer' : 'system', content: systemInstruction },
      { role: 'user', content: userContent },
    ],
    response_format: { type: 'json_object' },
  };
  if (!isReasoningModel) {
    body.temperature = 0;
  }

  return withTransientRetry(async () => {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OpenAI HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };

    return {
      rawOutput: (data.choices?.[0]?.message?.content ?? '').trim(),
      promptTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      thinkingTokens: data.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
      totalTokens: data.usage?.total_tokens ?? 0,
    };
  }, 3);
}

async function callAnthropicModel(
  modelId: string,
  systemInstruction: string,
  userPrompt: string,
  pngBase64: string | null,
  sessionApiKey?: string
): Promise<RawProviderReply> {
  const apiKey = sessionApiKey || readConfiguredOptionalKey(process.env.ANTHROPIC_API_KEY);
  if (!apiKey) {
    throw new Error(
      'ANTHROPIC_API_KEY is not configured. Add Secret in Settings > Secrets or supply a session BYOK key.'
    );
  }

  const content: Array<Record<string, unknown>> = [];
  if (pngBase64) {
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: pngBase64,
      },
    });
  }
  content.push({ type: 'text', text: userPrompt });

  return withTransientRetry(async () => {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 8192,
        temperature: 0,
        system: systemInstruction,
        messages: [{ role: 'user', content }],
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Anthropic HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const textBlock = data.content?.find((c) => c.type === 'text')?.text ?? '';
    const inTok = data.usage?.input_tokens ?? 0;
    const outTok = data.usage?.output_tokens ?? 0;

    return {
      rawOutput: textBlock.trim(),
      promptTokens: inTok,
      outputTokens: outTok,
      thinkingTokens: 0,
      totalTokens: inTok + outTok,
    };
  }, 3);
}

async function executeSingleModelCall(params: {
  modelId: string;
  provider: EvalProvider;
  variant: ModelCallOutcome['variant'];
  promptQuestion: string;
  schemaKey: EvalSchemaKey;
  allowedValues: string[];
  groundTruth: string;
  imageDataUrl: string | null;
  sessionKeys: EvalSessionKeys;
}): Promise<ModelCallOutcome> {
  const {
    modelId,
    provider,
    variant,
    promptQuestion,
    schemaKey,
    allowedValues,
    groundTruth,
    imageDataUrl,
    sessionKeys,
  } = params;

  const isBlind = imageDataUrl === null;
  const pngBase64 = imageDataUrl ? extractPngBase64(imageDataUrl) : null;
  if (imageDataUrl && !pngBase64) {
    return {
      variant,
      rawOutput: '',
      parsedAnswer: null,
      parseError: true,
      groundTruth,
      isCorrect: false,
      latencyMs: 0,
      promptTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      totalTokens: 0,
      errorMessage: 'Invalid or oversized PNG data URL payload.',
      timestampIso: new Date().toISOString(),
    };
  }

  const { systemInstruction, userPrompt } = buildStrictJsonPrompt(
    promptQuestion,
    schemaKey,
    allowedValues,
    isBlind
  );

  const startedAt = Date.now();
  try {
    let reply: RawProviderReply;
    if (provider === 'gemini') {
      reply = await callGeminiModel(
        modelId,
        systemInstruction,
        userPrompt,
        schemaKey,
        allowedValues,
        pngBase64,
        sessionKeys.gemini
      );
    } else if (provider === 'openai') {
      reply = await callOpenAiModel(
        modelId,
        systemInstruction,
        userPrompt,
        pngBase64,
        sessionKeys.openai
      );
    } else {
      reply = await callAnthropicModel(
        modelId,
        systemInstruction,
        userPrompt,
        pngBase64,
        sessionKeys.anthropic
      );
    }

    const latencyMs = Date.now() - startedAt;
    const { parsedAnswer, parseError } = parseModelJsonAnswer(
      reply.rawOutput,
      schemaKey,
      allowedValues
    );
    const isCorrect =
      !parseError &&
      parsedAnswer !== null &&
      parsedAnswer.toUpperCase() === groundTruth.toUpperCase();

    return {
      variant,
      rawOutput: reply.rawOutput,
      parsedAnswer,
      parseError,
      groundTruth,
      isCorrect,
      latencyMs,
      promptTokens: reply.promptTokens,
      outputTokens: reply.outputTokens,
      thinkingTokens: reply.thinkingTokens,
      totalTokens: reply.totalTokens,
      timestampIso: new Date().toISOString(),
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : String(err);
    return {
      variant,
      rawOutput: '',
      parsedAnswer: null,
      parseError: true,
      groundTruth,
      isCorrect: false,
      latencyMs,
      promptTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      totalTokens: 0,
      errorMessage: msg,
      timestampIso: new Date().toISOString(),
    };
  }
}

async function evaluateTaskForModel(
  runId: string,
  task: EvalTaskPayload,
  modelId: string,
  includeBlindControl: boolean,
  sessionKeys: EvalSessionKeys
): Promise<EvalRecord> {
  const provider = inferProvider(modelId);
  const hasTwinB = Boolean(task.twinBImageDataUrl && task.twinBGroundTruth);

  // 1. Primary (or Twin A)
  const primaryOutcome = await executeSingleModelCall({
    modelId,
    provider,
    variant: hasTwinB ? 'TWIN_A' : 'PRIMARY',
    promptQuestion: task.promptQuestion,
    schemaKey: task.schemaKey,
    allowedValues: task.allowedValues,
    groundTruth: task.primaryGroundTruth,
    imageDataUrl: task.primaryImageDataUrl,
    sessionKeys,
  });

  // 2. Twin B (Counterfactual twin when Family A / Rung 1 / Rung 2)
  let twinBOutcome: ModelCallOutcome | undefined;
  if (hasTwinB && task.twinBImageDataUrl && task.twinBGroundTruth) {
    twinBOutcome = await executeSingleModelCall({
      modelId,
      provider,
      variant: 'TWIN_B',
      promptQuestion: task.promptQuestion,
      schemaKey: task.schemaKey,
      allowedValues: task.allowedValues,
      groundTruth: task.twinBGroundTruth,
      imageDataUrl: task.twinBImageDataUrl,
      sessionKeys,
    });
  }

  // 3. Companion Control D (Single-View legibility check on exact same Family C drawing)
  let controlDOutcome: ModelCallOutcome | undefined;
  if (task.controlDPrompt && task.controlDGroundTruth && task.controlDImageDataUrl) {
    controlDOutcome = await executeSingleModelCall({
      modelId,
      provider,
      variant: 'CONTROL_D',
      promptQuestion: task.controlDPrompt,
      schemaKey: 'style',
      allowedValues: ['SOLID', 'DASHED', 'BLANK'],
      groundTruth: task.controlDGroundTruth,
      imageDataUrl: task.controlDImageDataUrl,
      sessionKeys,
    });
  }

  // 4. Optional Blind-Image Control (exact same prompt, NO image attached)
  let blindOutcome: ModelCallOutcome | undefined;
  if (includeBlindControl) {
    blindOutcome = await executeSingleModelCall({
      modelId,
      provider,
      variant: 'BLIND',
      promptQuestion: task.promptQuestion,
      schemaKey: task.schemaKey,
      allowedValues: task.allowedValues,
      groundTruth: task.primaryGroundTruth,
      imageDataUrl: null,
      sessionKeys,
    });
  }

  const { strictPass, isMirage, failureOrigin } = classifyFailureOrigin(
    task.rung,
    primaryOutcome,
    twinBOutcome,
    task.taskFamily,
    task.solutionRegime
  );

  return {
    recordId: `${runId}:${task.taskId}:${modelId}`,
    runId,
    taskId: task.taskId,
    modelId,
    provider,
    seed: task.seed,
    tier: task.tier,
    rung: task.rung,
    taskFamily: task.taskFamily,
    solutionRegime: task.solutionRegime,
    domainSkin: task.domainSkin,
    projectionStandard: task.projectionStandard,
    renderTier: task.renderTier,
    promptQuestion: task.promptQuestion,
    primaryImageSha256: task.primaryImageSha256,
    twinBImageSha256: task.twinBImageSha256,
    musEdgeCount: task.musEdgeCount,
    musExplanation: task.musExplanation,
    primaryOutcome,
    twinBOutcome,
    controlDOutcome,
    blindOutcome,
    strictPass,
    isMirage,
    failureOrigin,
    evaluatedAtIso: new Date().toISOString(),
  };
}

function validateModelIds(modelIds: unknown): string[] | null {
  if (!Array.isArray(modelIds) || modelIds.length === 0 || modelIds.length > MAX_MODELS_PER_RUN) {
    return null;
  }
  const clean: string[] = [];
  for (const id of modelIds) {
    if (typeof id !== 'string' || !MODEL_ID_REGEX.test(id.trim())) {
      return null;
    }
    clean.push(id.trim());
  }
  return Array.from(new Set(clean));
}

function validateTaskPayload(task: unknown): task is EvalTaskPayload {
  if (!task || typeof task !== 'object') return false;
  const t = task as Partial<EvalTaskPayload>;
  return (
    typeof t.taskId === 'string' &&
    typeof t.seed === 'number' &&
    (t.tier === 1 || t.tier === 2 || t.tier === 3) &&
    (t.rung === 0 || t.rung === 1 || t.rung === 2 || t.rung === 3) &&
    typeof t.promptQuestion === 'string' &&
    typeof t.primaryImageDataUrl === 'string' &&
    typeof t.primaryGroundTruth === 'string' &&
    Array.isArray(t.allowedValues) &&
    t.allowedValues.length >= 2 &&
    t.allowedValues.length <= 6
  );
}

export function createEvalRouter(): express.Router {
  const router = express.Router();

  // Provider configuration + per-IP quota status (booleans & counters only — never returns keys)
  router.get('/config', async (req: Request, res: Response) => {
    const ip = getClientIp(req);
    const providers = await getVerifiedProviderAvailability();
    res.json({
      providers,
      defaultModel: DEFAULT_GEMINI_MODEL,
      defaultProbeModels: DEFAULT_PROBE_MODELS,
      catalog: EVAL_MODEL_CATALOG,
      quota: getIpQuotaStatus(ip),
    });
  });

  // Single certified task evaluation across selected models (5 free probes/hour/IP on server key)
  router.post('/run-task', async (req: Request, res: Response) => {
    const body = req.body as Partial<EvalRunTaskRequest>;
    const modelIds = validateModelIds(body.modelIds);
    if (!modelIds) {
      res.status(400).json({ error: 'Provide 1–10 valid model IDs.' });
      return;
    }
    if (!validateTaskPayload(body.task)) {
      res.status(400).json({ error: 'Invalid certified task payload.' });
      return;
    }

    const sessionKeys = normalizeSessionKeys(body.sessionKeys);
    const isAdmin = verifyAdminPasscode(req, body.adminPasscode);
    const fullByok = hasFullByokForModels(modelIds, sessionKeys);
    const ip = getClientIp(req);
    const usesServerGemini =
      !sessionKeys.gemini && modelIds.some((m) => inferProvider(m) === 'gemini');

    if (usesServerGemini) {
      const verified = await getVerifiedProviderAvailability();
      if (verified.geminiBillingDepleted) {
        res.status(200).json({
          ok: false,
          skipped: true,
          quotaExhausted: true,
          statusCode: 402,
          code: 'SERVER_CREDITS_DEPLETED',
          message: BILLING_DEPLETED_MESSAGE,
          error: BILLING_DEPLETED_MESSAGE,
          providers: verified,
          quota: getIpQuotaStatus(ip),
          records: [],
        });
        return;
      }
    }

    let quota = getIpQuotaStatus(ip);
    let consumedQuota = false;
    if (!isAdmin && !fullByok) {
      const check = consumeSingleProbeQuota(ip);
      quota = check.quota;
      if (!check.allowed) {
        res.setHeader('Retry-After', '3600');
        res.status(200).json({
          ok: false,
          skipped: true,
          quotaExhausted: true,
          statusCode: 429,
          code: 'IP_RATE_LIMITED',
          message: `Public live probe limit reached (${SINGLE_PROBE_LIMIT_PER_HOUR} probes/hour per IP on the shared server key). Supply a session BYOK key or Admin Passcode to continue immediately.`,
          error: `Public live probe limit reached (${SINGLE_PROBE_LIMIT_PER_HOUR} probes/hour per IP on the shared server key). Supply a session BYOK key or Admin Passcode to continue immediately.`,
          quota,
          records: [],
        });
        return;
      }
      consumedQuota = true;
    }

    const runId =
      typeof body.runId === 'string' && body.runId.trim().length > 0
        ? body.runId.trim().slice(0, 64)
        : `run-${Date.now()}`;
    const includeBlindControl = Boolean(body.includeBlindControl);

    try {
      const records: EvalRecord[] = [];
      for (const modelId of modelIds) {
        const rec = await evaluateTaskForModel(
          runId,
          body.task,
          modelId,
          includeBlindControl,
          sessionKeys
        );
        const quotaErr = detectRecordQuotaError(rec);
        if (quotaErr) {
          if (usesServerGemini && rec.provider === 'gemini' && quotaErr.statusCode === 402) {
            markServerGeminiDepleted();
          }
          if (consumedQuota) {
            quota = refundSingleProbeQuota(ip);
          }
          const msg =
            quotaErr.statusCode === 402 ? BILLING_DEPLETED_MESSAGE : RATE_LIMIT_MESSAGE;
          res.status(200).json({
            ok: false,
            skipped: true,
            quotaExhausted: true,
            statusCode: quotaErr.statusCode,
            code: quotaErr.statusCode === 402 ? 'SERVER_CREDITS_DEPLETED' : 'RATE_LIMITED',
            message: msg,
            error: msg,
            rawError: quotaErr.rawError,
            providers: getProviderAvailability(),
            quota,
            records,
          });
          return;
        }
        records.push(rec);
      }
      res.json({ ok: true, runId, records, quota });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Evaluation failed.',
        quota,
      });
    }
  });

  // Streaming batch suite evaluation via Server-Sent Events (SSE)
  // Full multi-task suites (>1 task) require either BYOK session keys or ADMIN_EVAL_PASSCODE.
  router.post('/run-suite', async (req: Request, res: Response) => {
    const body = req.body as Partial<EvalRunSuiteRequest>;
    const modelIds = validateModelIds(body.modelIds);
    if (!modelIds) {
      res.status(400).json({ error: 'Provide 1–10 valid model IDs.' });
      return;
    }
    if (
      !Array.isArray(body.tasks) ||
      body.tasks.length === 0 ||
      body.tasks.length > MAX_SUITE_TASKS ||
      !body.tasks.every(validateTaskPayload)
    ) {
      res.status(400).json({
        error: `Provide 1–${MAX_SUITE_TASKS} valid certified task payloads.`,
      });
      return;
    }

    const sessionKeys = normalizeSessionKeys(body.sessionKeys);
    const isAdmin = verifyAdminPasscode(req, body.adminPasscode);
    const fullByok = hasFullByokForModels(modelIds, sessionKeys);
    const ip = getClientIp(req);
    let quota = getIpQuotaStatus(ip);

    const usesServerGemini =
      !sessionKeys.gemini && modelIds.some((m) => inferProvider(m) === 'gemini');
    if (usesServerGemini) {
      const verified = await getVerifiedProviderAvailability();
      if (verified.geminiBillingDepleted) {
        res.status(200).json({
          ok: false,
          skipped: true,
          quotaExhausted: true,
          statusCode: 402,
          code: 'SERVER_CREDITS_DEPLETED',
          message: BILLING_DEPLETED_MESSAGE,
          error: BILLING_DEPLETED_MESSAGE,
          providers: verified,
          quota,
        });
        return;
      }
    }

    if (body.tasks.length > 1) {
      if (!isAdmin && !fullByok) {
        res.status(403).json({
          error:
            'Full multi-task batch suites are quota-protected on public deployments. Enter a session BYOK API key (never saved to disk) or the server ADMIN_EVAL_PASSCODE, or switch to Single-Task Live Probe (5 free/hour per IP).',
          requiresAuthOrByok: true,
          quota,
        });
        return;
      }
    } else if (!isAdmin && !fullByok) {
      const check = consumeSingleProbeQuota(ip);
      quota = check.quota;
      if (!check.allowed) {
        res.setHeader('Retry-After', '3600');
        res.status(429).json({
          error: `Public live probe limit reached (${SINGLE_PROBE_LIMIT_PER_HOUR} probes/hour per IP on the shared server key). Supply a session BYOK key or Admin Passcode to continue immediately.`,
          quota,
        });
        return;
      }
    }

    const runId =
      typeof body.runId === 'string' && body.runId.trim().length > 0
        ? body.runId.trim().slice(0, 64)
        : `suite-${Date.now()}`;
    const includeBlindControl = Boolean(body.includeBlindControl);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let aborted = false;
    req.on('close', () => {
      aborted = true;
    });

    const writeEvent = (event: string, data: unknown) => {
      if (aborted || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const totalSteps = body.tasks.length * modelIds.length;
    let completedSteps = 0;

    try {
      let billingHalted = false;
      for (let tIdx = 0; tIdx < body.tasks.length; tIdx++) {
        const task = body.tasks[tIdx];
        for (const modelId of modelIds) {
          if (aborted || billingHalted) break;

          writeEvent('progress', {
            completedSteps,
            totalSteps,
            activeModelId: modelId,
            activeTaskId: task.taskId,
            activeRung: task.rung,
            activeTaskFamily: task.taskFamily,
          });

          const record = await evaluateTaskForModel(
            runId,
            task,
            modelId,
            includeBlindControl,
            sessionKeys
          );

          const quotaErr = detectRecordQuotaError(record);
          if (quotaErr) {
            if (usesServerGemini && record.provider === 'gemini' && quotaErr.statusCode === 402) {
              markServerGeminiDepleted();
            }
            billingHalted = true;
            writeEvent('error', {
              skipped: true,
              quotaExhausted: true,
              statusCode: quotaErr.statusCode,
              code: quotaErr.statusCode === 402 ? 'SERVER_CREDITS_DEPLETED' : 'RATE_LIMITED',
              message:
                quotaErr.statusCode === 402 ? BILLING_DEPLETED_MESSAGE : RATE_LIMIT_MESSAGE,
              rawError: quotaErr.rawError,
            });
            break;
          }

          completedSteps++;

          writeEvent('record', record);
          writeEvent('progress', {
            completedSteps,
            totalSteps,
            activeModelId: modelId,
            activeTaskId: task.taskId,
            activeRung: task.rung,
            activeTaskFamily: task.taskFamily,
          });
        }
        if (aborted || billingHalted) break;
      }

      if (!billingHalted) {
        writeEvent('done', {
          runId,
          completedSteps,
          totalSteps,
          aborted,
          quota,
        });
      }
    } catch (err) {
      writeEvent('error', {
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Loopback-only (or admin/BYOK-authenticated) structured benchmark runner route
  // used by scripts/evalBenchmarkV1.ts to evaluate outputs/benchmark_v1/manifest.jsonl
  // with exact temperature=0 and verdict+rationale JSON schema.
  router.post('/benchmark-call', async (req: Request, res: Response) => {
    const body = req.body as {
      modelId?: unknown;
      prompt?: unknown;
      pngBase64?: unknown;
      sessionKeys?: unknown;
      adminPasscode?: unknown;
    };

    const modelId =
      typeof body.modelId === 'string' && MODEL_ID_REGEX.test(body.modelId.trim())
        ? body.modelId.trim()
        : null;
    if (!modelId) {
      res.status(400).json({ ok: false, errorMessage: 'Invalid modelId.' });
      return;
    }

    const prompt =
      typeof body.prompt === 'string' && body.prompt.trim().length > 0 && body.prompt.length <= 4000
        ? body.prompt.trim()
        : null;
    if (!prompt) {
      res.status(400).json({ ok: false, errorMessage: 'Invalid prompt.' });
      return;
    }

    const remoteAddr = req.socket?.remoteAddress || '';
    const isLoopbackIp =
      remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
    const hasProxyHeaders = Boolean(
      req.headers['x-forwarded-for'] ||
        req.headers['x-forwarded-host'] ||
        req.headers['forwarded']
    );
    const isDirectLoopback = isLoopbackIp && !hasProxyHeaders;

    const sessionKeys = normalizeSessionKeys(body.sessionKeys);
    const isAdmin = verifyAdminPasscode(req, body.adminPasscode);
    const hasByok = hasFullByokForModels([modelId], sessionKeys);
    if (!isDirectLoopback && !isAdmin && !hasByok) {
      res.status(403).json({
        ok: false,
        errorMessage: 'Benchmark endpoint is restricted to local CLI, Admin Passcode, or BYOK.',
      });
      return;
    }

    let pngBase64: string | null = null;
    if (typeof body.pngBase64 === 'string' && body.pngBase64.trim().length > 0) {
      const cleaned = body.pngBase64.trim().replace(/^data:image\/png;base64,/i, '');
      if (cleaned.length > MAX_PNG_DATA_URL_CHARS || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
        res.status(400).json({ ok: false, errorMessage: 'Invalid pngBase64 payload.' });
        return;
      }
      pngBase64 = cleaned;
    }

    const provider = inferProvider(modelId);
    const isGemini4 =
      GEMINI_4_MODELS.has(modelId) || modelId.toLowerCase().startsWith('gemini-4');
    const isOpenAiReasoning = provider === 'openai' && /^o[134]/i.test(modelId);
    const temperatureLogged: number | string =
      isGemini4 || isOpenAiReasoning ? 'default_omitted_per_api_spec' : 0;
    const thinkingLevelLogged: string | null =
      isGemini4 || modelId === 'gemini-3.8-flash' ? 'LOW' : null;

    const systemInstruction =
      'You are an engineering orthographic drawing verifier. ' +
      'Inspect the three orthographic views carefully and respond ONLY with a valid JSON object matching the exact schema ' +
      '{"verdict": "UNIQUE" | "AMBIGUOUS" | "IMPOSSIBLE", "rationale": "<one concise sentence explaining your geometric reasoning>"}. ' +
      'Do not include markdown code fences or extra keys.';
    const userPrompt =
      `${prompt}\n\nRespond strictly as JSON: ` +
      '{"verdict": "UNIQUE" | "AMBIGUOUS" | "IMPOSSIBLE", "rationale": "<one concise sentence>"}.';

    const started = Date.now();
    try {
      let reply: RawProviderReply;
      if (provider === 'gemini') {
        const ai = createGeminiClient(sessionKeys.gemini);
        if (!ai) {
          res.status(503).json({ ok: false, errorMessage: 'Gemini API key is not configured.' });
          return;
        }
        const parts: Array<
          { inlineData: { mimeType: string; data: string } } | { text: string }
        > = [];
        if (pngBase64) {
          parts.push({ inlineData: { mimeType: 'image/png', data: pngBase64 } });
        }
        parts.push({ text: userPrompt });

        const config: Record<string, unknown> = {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              verdict: {
                type: Type.STRING,
                enum: ['UNIQUE', 'AMBIGUOUS', 'IMPOSSIBLE'],
              },
              rationale: {
                type: Type.STRING,
              },
            },
            required: ['verdict', 'rationale'],
          },
          maxOutputTokens: 8192,
          seed: 42,
        };

        if (isGemini4) {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        } else {
          config.temperature = 0;
          if (modelId === 'gemini-3.8-flash') {
            config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
          }
        }

        const response = await withCallTimeout(
          ai.models.generateContent({
            model: modelId,
            contents: { parts },
            config,
          }),
          `Gemini (${modelId})`
        );

        if (!sessionKeys.gemini) {
          markServerGeminiOk();
        }
        const rawOutput = (response.text ?? '').trim();
        const usage = response.usageMetadata as
          | {
              promptTokenCount?: number;
              candidatesTokenCount?: number;
              thoughtsTokenCount?: number;
              totalTokenCount?: number;
            }
          | undefined;

        reply = {
          rawOutput,
          promptTokens: usage?.promptTokenCount ?? 0,
          outputTokens: usage?.candidatesTokenCount ?? 0,
          thinkingTokens: usage?.thoughtsTokenCount ?? 0,
          totalTokens: usage?.totalTokenCount ?? 0,
        };
      } else if (provider === 'openai') {
        reply = await callOpenAiModel(
          modelId,
          systemInstruction,
          userPrompt,
          pngBase64,
          sessionKeys.openai
        );
      } else {
        reply = await callAnthropicModel(
          modelId,
          systemInstruction,
          userPrompt,
          pngBase64,
          sessionKeys.anthropic
        );
      }

      const latencyMs = Date.now() - started;
      let verdict: string | null = null;
      let rationale: string | null = null;
      let parseError = false;
      try {
        const cleaned = reply.rawOutput
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        const jsonStr =
          firstBrace >= 0 && lastBrace > firstBrace
            ? cleaned.slice(firstBrace, lastBrace + 1)
            : cleaned;
        const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
        const rawVerdict =
          typeof parsed.verdict === 'string' ? parsed.verdict.trim().toUpperCase() : '';
        if (rawVerdict === 'UNIQUE' || rawVerdict === 'AMBIGUOUS' || rawVerdict === 'IMPOSSIBLE') {
          verdict = rawVerdict;
        } else if (rawVerdict === 'UNSAT') {
          verdict = 'IMPOSSIBLE';
        } else {
          parseError = true;
        }
        rationale = typeof parsed.rationale === 'string' ? parsed.rationale.trim() : null;
      } catch {
        parseError = true;
      }

      res.json({
        ok: true,
        modelId,
        provider,
        temperature: temperatureLogged,
        thinkingLevel: thinkingLevelLogged,
        rawOutput: reply.rawOutput,
        verdict,
        rationale,
        parseError,
        latencyMs,
        promptTokens: reply.promptTokens,
        outputTokens: reply.outputTokens,
        thinkingTokens: reply.thinkingTokens,
        totalTokens: reply.totalTokens,
        timestampIso: new Date().toISOString(),
      });
    } catch (err) {
      const latencyMs = Date.now() - started;
      const errMsg = err instanceof Error ? err.message : String(err);
      let statusCode = 500;
      if (isBillingDepletedError(errMsg)) statusCode = 402;
      else if (isRateLimitQuotaError(errMsg)) statusCode = 429;
      else if (/\b404\b|NOT_FOUND/i.test(errMsg)) statusCode = 404;
      else if (/\b(503|502|504|UNAVAILABLE)\b/i.test(errMsg)) statusCode = 503;

      res.status(200).json({
        ok: false,
        modelId,
        provider,
        temperature: temperatureLogged,
        thinkingLevel: thinkingLevelLogged,
        statusCode,
        errorMessage: errMsg.slice(0, 400),
        latencyMs,
        timestampIso: new Date().toISOString(),
      });
    }
  });

  return router;
}
