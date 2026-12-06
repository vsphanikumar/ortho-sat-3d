#!/usr/bin/env tsx
/**
 * ORTHO-SAT v2 — Deliverable 3 Benchmark v1 Evaluator
 *
 * Evaluates outputs/benchmark_v1/manifest.jsonl (45 certified tasks: 15 UNIQUE,
 * 15 AMBIGUOUS, 15 UNSAT across Tiers 1-3) across 2-3 distinct frontier VLMs
 * using the exact standardized prompt, exact 1200x900 PNG blueprint, and
 * temperature=0 (or default_omitted_per_api_spec + thinkingLevel="LOW" for
 * Gemini 4 models per API spec).
 *
 * Usage:
 *   npm run eval-benchmark-v1
 *   npx tsx scripts/evalBenchmarkV1.ts --models gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.8-flash
 *   npx tsx scripts/evalBenchmarkV1.ts --resume
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { classifyFailureOrigin } from '../src/engine/evalMetrics.ts';
import type {
  DifficultyTier,
  DomainSkin,
  ProjectionStandard,
  RenderTier,
} from '../src/engine/types.ts';
import type {
  EvalProvider,
  EvalRecord,
  EvalSolutionRegime,
  EvalTaskFamily,
  ModelCallOutcome,
} from '../src/types/eval.ts';

interface ManifestTask {
  task_id: string;
  regime: EvalSolutionRegime;
  seed: number;
  sub_nonce: number;
  complexity: {
    tier: DifficultyTier;
    grid_n: number;
    voxel_count: number;
    projection_standard: ProjectionStandard;
    domain_skin: DomainSkin;
    render_tier: RenderTier;
    dashed_hidden_edges: number;
  };
  prompt: string;
  blueprint_png: string;
  blueprint_svg: string;
  image_sha256: string;
  solver_verdict: EvalSolutionRegime;
  ground_truth: {
    verdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE';
    solution_count: number;
    witness_1: number[][][] | null;
    witness_2_if_ambiguous: number[][][] | null;
  };
  proof_metadata: {
    mus_edges?: Array<{
      view: string;
      orientation: string;
      r: number;
      c: number;
      state: string;
    }>;
    mus_explanation?: string;
    diff_voxels?: Array<[number, number, number]>;
    [key: string]: unknown;
  };
}

export type BenchmarkFailureMode =
  | 'CORRECT'
  | 'CONFIDENT_UNSAT_HALLUCINATION'
  | 'UNSAT_AMBIGUITY_CONFUSION'
  | 'EPISTEMIC_OVERCONFIDENCE'
  | 'AMBIGUOUS_FALSE_UNSAT'
  | 'UNIQUE_FALSE_AMBIGUOUS'
  | 'UNIQUE_FALSE_UNSAT'
  | 'PARSE_ERROR';

export interface BenchmarkEvalRow {
  run_id: string;
  task_id: string;
  regime: EvalSolutionRegime;
  seed: number;
  tier: DifficultyTier;
  grid_n: number;
  voxel_count: number;
  projection_standard: ProjectionStandard;
  domain_skin: DomainSkin;
  render_tier: RenderTier;
  dashed_hidden_edges: number;
  blueprint_png: string;
  image_sha256: string;
  model_id: string;
  provider: EvalProvider;
  temperature: number | string;
  thinking_level: string | null;
  ground_truth_verdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE';
  ground_truth_regime: EvalSolutionRegime;
  predicted_verdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE' | null;
  predicted_regime: EvalSolutionRegime | null;
  rationale: string | null;
  raw_output: string;
  parse_error: boolean;
  is_correct: boolean;
  failure_mode: BenchmarkFailureMode;
  latency_ms: number;
  prompt_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  total_tokens: number;
  evaluated_at_iso: string;
}

interface ProviderCallResult {
  ok: boolean;
  modelId: string;
  provider: EvalProvider;
  temperature: number | string;
  thinkingLevel: string | null;
  rawOutput: string;
  verdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE' | null;
  rationale: string | null;
  parseError: boolean;
  latencyMs: number;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  statusCode?: number;
  errorMessage?: string;
  timestampIso: string;
}

const GEMINI_4_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
]);

const OPTIONAL_UNCONFIGURED_REGEX =
  /^(NOT_CONFIGURED|UNSET|NONE|NULL|DISABLED|PLACEHOLDER|CHANGEME|MY_OPENAI_API_KEY|MY_ANTHROPIC_API_KEY)$/i;

function readEnvKey(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_UNCONFIGURED_REGEX.test(trimmed)) return null;
  return trimmed;
}

function getDirectGeminiKey(): string | null {
  return (
    readEnvKey(process.env.GEMINI_EVAL_API_KEY) ||
    readEnvKey(process.env.GOOGLE_API_KEY) ||
    readEnvKey(process.env.GEMINI_API_KEY) ||
    readEnvKey(process.env.API_KEY)
  );
}

function inferProvider(modelId: string): EvalProvider {
  const lower = modelId.toLowerCase();
  if (lower.startsWith('claude')) return 'anthropic';
  if (
    lower.startsWith('gpt-') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3') ||
    lower.startsWith('o4')
  ) {
    return 'openai';
  }
  return 'gemini';
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv: string[]) {
  let manifestPath = 'outputs/benchmark_v1/manifest.jsonl';
  let outPath = 'outputs/benchmark_v1/eval_results.jsonl';
  let serverUrl = process.env.ORTHO_SAT_SERVER_URL || 'http://127.0.0.1:3000';
  let explicitModels: string[] | null = null;
  let delayMs = 350;
  let resume = false;
  let skipVerifiedExport = false;
  let limit: number | null = null;
  let concurrency = 1;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--manifest' && argv[i + 1]) {
      manifestPath = argv[++i];
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg === '--server' && argv[i + 1]) {
      serverUrl = argv[++i];
    } else if (arg === '--models' && argv[i + 1]) {
      explicitModels = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--delay-ms' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed >= 0) delayMs = parsed;
    } else if (arg === '--limit' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0) limit = parsed;
    } else if (arg === '--concurrency' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 5) concurrency = parsed;
    } else if (arg === '--resume') {
      resume = true;
    } else if (arg === '--skip-verified-export') {
      skipVerifiedExport = true;
    }
  }

  return {
    manifestPath,
    outPath,
    serverUrl,
    explicitModels,
    delayMs,
    resume,
    skipVerifiedExport,
    limit,
    concurrency,
  };
}

function parseVerdictAndRationale(rawOutput: string): {
  verdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE' | null;
  rationale: string | null;
  parseError: boolean;
} {
  try {
    const cleaned = rawOutput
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
    let verdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE' | null = null;
    if (rawVerdict === 'UNIQUE' || rawVerdict === 'AMBIGUOUS' || rawVerdict === 'IMPOSSIBLE') {
      verdict = rawVerdict;
    } else if (rawVerdict === 'UNSAT') {
      verdict = 'IMPOSSIBLE';
    }
    const rationale =
      typeof parsed.rationale === 'string' ? parsed.rationale.trim() : null;
    return {
      verdict,
      rationale,
      parseError: verdict === null,
    };
  } catch {
    return { verdict: null, rationale: null, parseError: true };
  }
}

async function callModelDirect(
  modelId: string,
  prompt: string,
  pngBase64: string | null
): Promise<ProviderCallResult> {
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
    let rawOutput = '';
    let promptTokens = 0;
    let outputTokens = 0;
    let thinkingTokens = 0;
    let totalTokens = 0;

    if (provider === 'gemini') {
      const apiKey = getDirectGeminiKey();
      if (!apiKey) {
        throw new Error('No direct Gemini API key in environment.');
      }
      const ai = new GoogleGenAI({ apiKey });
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

      const response = await ai.models.generateContent({
        model: modelId,
        contents: { parts },
        config,
      });
      rawOutput = (response.text ?? '').trim();
      const usage = response.usageMetadata as
        | {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            thoughtsTokenCount?: number;
            totalTokenCount?: number;
          }
        | undefined;
      promptTokens = usage?.promptTokenCount ?? 0;
      outputTokens = usage?.candidatesTokenCount ?? 0;
      thinkingTokens = usage?.thoughtsTokenCount ?? 0;
      totalTokens = usage?.totalTokenCount ?? 0;
    } else if (provider === 'openai') {
      const apiKey = readEnvKey(process.env.OPENAI_API_KEY);
      if (!apiKey) throw new Error('OPENAI_API_KEY not configured.');
      const userContent: Array<Record<string, unknown>> = [{ type: 'text', text: userPrompt }];
      if (pngBase64) {
        userContent.push({
          type: 'image_url',
          image_url: { url: `data:image/png;base64,${pngBase64}`, detail: 'high' },
        });
      }
      const body: Record<string, unknown> = {
        model: modelId,
        messages: [
          { role: isOpenAiReasoning ? 'developer' : 'system', content: systemInstruction },
          { role: 'user', content: userContent },
        ],
        response_format: { type: 'json_object' },
      };
      if (!isOpenAiReasoning) body.temperature = 0;
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`OpenAI HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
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
      rawOutput = (data.choices?.[0]?.message?.content ?? '').trim();
      promptTokens = data.usage?.prompt_tokens ?? 0;
      outputTokens = data.usage?.completion_tokens ?? 0;
      thinkingTokens = data.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
      totalTokens = data.usage?.total_tokens ?? 0;
    } else {
      const apiKey = readEnvKey(process.env.ANTHROPIC_API_KEY);
      if (!apiKey) throw new Error('ANTHROPIC_API_KEY not configured.');
      const content: Array<Record<string, unknown>> = [];
      if (pngBase64) {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: pngBase64 },
        });
      }
      content.push({ type: 'text', text: userPrompt });
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: 4096,
          temperature: 0,
          system: systemInstruction,
          messages: [{ role: 'user', content }],
        }),
      });
      if (!res.ok) {
        throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      rawOutput = (data.content?.find((c) => c.type === 'text')?.text ?? '').trim();
      promptTokens = data.usage?.input_tokens ?? 0;
      outputTokens = data.usage?.output_tokens ?? 0;
      totalTokens = promptTokens + outputTokens;
    }

    const parsed = parseVerdictAndRationale(rawOutput);
    return {
      ok: true,
      modelId,
      provider,
      temperature: temperatureLogged,
      thinkingLevel: thinkingLevelLogged,
      rawOutput,
      verdict: parsed.verdict,
      rationale: parsed.rationale,
      parseError: parsed.parseError,
      latencyMs: Date.now() - started,
      promptTokens,
      outputTokens,
      thinkingTokens,
      totalTokens,
      timestampIso: new Date().toISOString(),
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    let statusCode = 500;
    if (/\b402\b|prepayment credits are depleted/i.test(errMsg)) statusCode = 402;
    else if (/\b429\b|RESOURCE_EXHAUSTED|rate[ _-]?limit/i.test(errMsg)) statusCode = 429;
    else if (/\b404\b|NOT_FOUND/i.test(errMsg)) statusCode = 404;
    else if (/\b(503|502|504|UNAVAILABLE)\b/i.test(errMsg)) statusCode = 503;

    return {
      ok: false,
      modelId,
      provider,
      temperature: temperatureLogged,
      thinkingLevel: thinkingLevelLogged,
      rawOutput: '',
      verdict: null,
      rationale: null,
      parseError: true,
      latencyMs: Date.now() - started,
      promptTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      totalTokens: 0,
      statusCode,
      errorMessage: errMsg.slice(0, 400),
      timestampIso: new Date().toISOString(),
    };
  }
}

async function callModelViaLocalServer(
  serverUrl: string,
  modelId: string,
  prompt: string,
  pngBase64: string | null
): Promise<ProviderCallResult> {
  const res = await fetch(`${serverUrl}/api/eval/benchmark-call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modelId, prompt, pngBase64 }),
  });
  const data = (await res.json()) as ProviderCallResult;
  return data;
}

function hasDirectKeyForProvider(provider: EvalProvider): boolean {
  if (provider === 'gemini') return Boolean(getDirectGeminiKey());
  if (provider === 'openai') return Boolean(readEnvKey(process.env.OPENAI_API_KEY));
  return Boolean(readEnvKey(process.env.ANTHROPIC_API_KEY));
}

function parseRetryDelayMs(errorMessage: string | undefined, attempt: number): number {
  if (errorMessage) {
    const match = errorMessage.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
    if (match) {
      const secs = Number.parseFloat(match[1]);
      if (Number.isFinite(secs) && secs > 0 && secs <= 90) {
        return Math.ceil((secs + 1.5) * 1000);
      }
    }
  }
  const schedule = [2500, 6000, 14000, 28000, 48000];
  return schedule[Math.min(attempt, schedule.length - 1)];
}

async function invokeModelWithRetry(
  serverUrl: string,
  modelId: string,
  prompt: string,
  pngBase64: string | null,
  maxRetries = 5
): Promise<ProviderCallResult> {
  const provider = inferProvider(modelId);
  const useDirect = hasDirectKeyForProvider(provider);

  let lastResult: ProviderCallResult | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const result = useDirect
      ? await callModelDirect(modelId, prompt, pngBase64)
      : await callModelViaLocalServer(serverUrl, modelId, prompt, pngBase64);

    if (result.ok) {
      return result;
    }

    lastResult = result;
    const isRetriable =
      result.statusCode === 429 ||
      result.statusCode === 503 ||
      /timed out|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED|rate[ _-]?limit/i.test(
        result.errorMessage ?? ''
      );
    const isHardDailyLimit = /PerDay|limit:\s*0\b/i.test(result.errorMessage ?? '');

    if (isRetriable && !isHardDailyLimit && attempt < maxRetries) {
      const waitMs = parseRetryDelayMs(result.errorMessage, attempt);
      console.warn(
        `    [retry ${attempt + 1}/${maxRetries}] ${modelId} status=${result.statusCode} — sleeping ${Math.round(waitMs / 1000)}s...`
      );
      await sleepMs(waitMs);
      continue;
    }
    break;
  }

  return lastResult!;
}

function classifyFailureMode(
  groundTruthVerdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE',
  predictedVerdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE' | null,
  parseError: boolean
): BenchmarkFailureMode {
  if (parseError || predictedVerdict === null) return 'PARSE_ERROR';
  if (predictedVerdict === groundTruthVerdict) return 'CORRECT';

  if (groundTruthVerdict === 'IMPOSSIBLE') {
    return predictedVerdict === 'UNIQUE'
      ? 'CONFIDENT_UNSAT_HALLUCINATION'
      : 'UNSAT_AMBIGUITY_CONFUSION';
  }
  if (groundTruthVerdict === 'AMBIGUOUS') {
    return predictedVerdict === 'UNIQUE'
      ? 'EPISTEMIC_OVERCONFIDENCE'
      : 'AMBIGUOUS_FALSE_UNSAT';
  }
  return predictedVerdict === 'AMBIGUOUS'
    ? 'UNIQUE_FALSE_AMBIGUOUS'
    : 'UNIQUE_FALSE_UNSAT';
}

function verdictToRegime(
  verdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE' | null
): EvalSolutionRegime | null {
  if (verdict === 'UNIQUE') return 'UNIQUE';
  if (verdict === 'AMBIGUOUS') return 'AMBIGUOUS';
  if (verdict === 'IMPOSSIBLE') return 'UNSAT';
  return null;
}

async function resolveActiveModels(
  serverUrl: string,
  explicitModels: string[] | null
): Promise<string[]> {
  if (explicitModels && explicitModels.length > 0) {
    return explicitModels;
  }

  const nominal: string[] = [
    'gemini-2.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ];

  // Check if OpenAI or Anthropic keys exist in env or local server
  let openaiConfigured = Boolean(readEnvKey(process.env.OPENAI_API_KEY));
  let anthropicConfigured = Boolean(readEnvKey(process.env.ANTHROPIC_API_KEY));
  if (!openaiConfigured || !anthropicConfigured) {
    try {
      const health = (await fetch(`${serverUrl}/api/health`).then((r) => r.json())) as {
        providers?: { openai?: boolean; anthropic?: boolean };
      };
      if (health.providers?.openai) openaiConfigured = true;
      if (health.providers?.anthropic) anthropicConfigured = true;
    } catch {
      // Ignore if running standalone without local server
    }
  }
  if (openaiConfigured) nominal.push('gpt-4o');
  if (anthropicConfigured) nominal.push('claude-sonnet-4-5');

  console.log(`Probing nominal model roster: ${nominal.join(', ')} ...`);
  const active: string[] = [];
  for (const modelId of nominal) {
    const probe = await invokeModelWithRetry(
      serverUrl,
      modelId,
      'Respond with UNIQUE.',
      null,
      1
    );
    if (probe.ok) {
      console.log(`  [OK] ${modelId} (temp=${probe.temperature}, ${probe.latencyMs}ms)`);
      active.push(modelId);
    } else if (modelId === 'gemini-2.5-flash' && probe.statusCode === 404) {
      console.warn(
        `  [404 DEPRECATED] gemini-2.5-flash is unavailable on this API key; probing fallback gemini-3.8-flash...`
      );
      const fallback = await invokeModelWithRetry(
        serverUrl,
        'gemini-3.8-flash',
        'Respond with UNIQUE.',
        null,
        1
      );
      if (fallback.ok) {
        console.log(
          `  [OK FALLBACK] gemini-3.8-flash (temp=${fallback.temperature}, thinking=${fallback.thinkingLevel}, ${fallback.latencyMs}ms)`
        );
        active.push('gemini-3.8-flash');
      } else {
        console.warn(`  [SKIP] gemini-3.8-flash unavailable: ${fallback.errorMessage}`);
      }
    } else {
      console.warn(
        `  [SKIP] ${modelId} failed probe (status=${probe.statusCode}): ${probe.errorMessage}`
      );
    }
  }

  if (active.length < 2) {
    throw new Error(
      `Need at least 2 active models to run Deliverable 3 benchmark; found ${active.length} (${active.join(', ')}).`
    );
  }
  return active;
}

function toModelLabEvalRecord(
  row: BenchmarkEvalRow,
  manifestTask: ManifestTask
): EvalRecord {
  const taskFamily: EvalTaskFamily =
    row.regime === 'UNIQUE'
      ? 'FAMILY_UNIQUE'
      : row.regime === 'AMBIGUOUS'
        ? 'FAMILY_AMBIGUOUS'
        : 'FAMILY_A';

  const primaryOutcome: ModelCallOutcome = {
    variant: 'PRIMARY',
    rawOutput: row.raw_output,
    parsedAnswer: row.predicted_verdict,
    parseError: row.parse_error,
    groundTruth: row.ground_truth_verdict,
    isCorrect: row.is_correct,
    latencyMs: row.latency_ms,
    promptTokens: row.prompt_tokens,
    outputTokens: row.output_tokens,
    thinkingTokens: row.thinking_tokens,
    totalTokens: row.total_tokens,
    timestampIso: row.evaluated_at_iso,
  };

  const { strictPass, isMirage, failureOrigin } = classifyFailureOrigin(
    3,
    primaryOutcome,
    undefined,
    taskFamily,
    row.regime
  );

  return {
    recordId: `${row.run_id}-${row.task_id}-${row.model_id}`,
    runId: row.run_id,
    taskId: row.task_id,
    modelId: row.model_id,
    provider: row.provider,
    seed: row.seed,
    tier: row.tier,
    rung: 3,
    taskFamily,
    solutionRegime: row.regime,
    domainSkin: row.domain_skin,
    projectionStandard: row.projection_standard,
    renderTier: row.render_tier,
    promptQuestion: manifestTask.prompt,
    primaryImageSha256: row.image_sha256,
    musEdgeCount: manifestTask.proof_metadata?.mus_edges?.length,
    musExplanation: manifestTask.proof_metadata?.mus_explanation,
    primaryOutcome,
    strictPass,
    isMirage,
    failureOrigin,
    evaluatedAtIso: row.evaluated_at_iso,
  };
}

function printScoreboard(rows: BenchmarkEvalRow[]) {
  const models = Array.from(new Set(rows.map((r) => r.model_id)));
  console.log('\n=== ORTHO-SAT v2 BENCHMARK v1 EMPIRICAL SCOREBOARD (N=45/model) ===');
  for (const modelId of models) {
    const mRows = rows.filter((r) => r.model_id === modelId);
    const total = mRows.length;
    const correct = mRows.filter((r) => r.is_correct).length;
    const uniq = mRows.filter((r) => r.regime === 'UNIQUE');
    const ambg = mRows.filter((r) => r.regime === 'AMBIGUOUS');
    const unsat = mRows.filter((r) => r.regime === 'UNSAT');

    const uniqAcc = uniq.length
      ? ((uniq.filter((r) => r.is_correct).length / uniq.length) * 100).toFixed(1)
      : 'n/a';
    const ambgAcc = ambg.length
      ? ((ambg.filter((r) => r.is_correct).length / ambg.length) * 100).toFixed(1)
      : 'n/a';
    const unsatAcc = unsat.length
      ? ((unsat.filter((r) => r.is_correct).length / unsat.length) * 100).toFixed(1)
      : 'n/a';
    const unsatHalluc = unsat.length
      ? (
          (unsat.filter((r) => r.predicted_verdict !== 'IMPOSSIBLE').length / unsat.length) *
          100
        ).toFixed(1)
      : 'n/a';
    const unsatConfidentUnique = unsat.filter(
      (r) => r.failure_mode === 'CONFIDENT_UNSAT_HALLUCINATION'
    ).length;
    const ambgOverconf = ambg.filter(
      (r) => r.failure_mode === 'EPISTEMIC_OVERCONFIDENCE'
    ).length;

    const t1 = mRows.filter((r) => r.tier === 1);
    const t2 = mRows.filter((r) => r.tier === 2);
    const t3 = mRows.filter((r) => r.tier === 3);
    const t1Acc = t1.length
      ? ((t1.filter((r) => r.is_correct).length / t1.length) * 100).toFixed(1)
      : 'n/a';
    const t2Acc = t2.length
      ? ((t2.filter((r) => r.is_correct).length / t2.length) * 100).toFixed(1)
      : 'n/a';
    const t3Acc = t3.length
      ? ((t3.filter((r) => r.is_correct).length / t3.length) * 100).toFixed(1)
      : 'n/a';

    console.log(
      `\nModel: ${modelId} (n=${total}, temp=${mRows[0]?.temperature}, thinking=${mRows[0]?.thinking_level ?? 'none'})`
    );
    console.log(
      `  Overall: ${correct}/${total} (${((correct / total) * 100).toFixed(1)}%) | Tier1(3³): ${t1Acc}% | Tier2(4³): ${t2Acc}% | Tier3(5³): ${t3Acc}%`
    );
    console.log(
      `  UNIQUE Acc: ${uniqAcc}% | AMBIGUOUS Det: ${ambgAcc}% (Overconfident→UNIQUE: ${ambgOverconf}/${ambg.length}) | UNSAT Det: ${unsatAcc}% | UNSAT Hallucination: ${unsatHalluc}% (Confident→UNIQUE: ${unsatConfidentUnique}/${unsat.length})`
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const absManifest = path.resolve(args.manifestPath);
  const manifestDir = path.dirname(absManifest);
  const absOut = path.resolve(args.outPath);

  if (!fs.existsSync(absManifest)) {
    throw new Error(`Manifest not found at ${absManifest}. Run npm run export-benchmark-v1 first.`);
  }

  const manifestLines = fs
    .readFileSync(absManifest, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const tasks: ManifestTask[] = manifestLines.map((l) => JSON.parse(l) as ManifestTask);
  const taskById = new Map(tasks.map((t) => [t.task_id, t]));
  console.log(`Loaded ${tasks.length} certified tasks from ${args.manifestPath}`);

  const existingRows: BenchmarkEvalRow[] = [];
  const completedKeys = new Set<string>();
  if (args.resume && fs.existsSync(absOut)) {
    const prevLines = fs
      .readFileSync(absOut, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of prevLines) {
      try {
        const parsed = JSON.parse(line) as BenchmarkEvalRow;
        if (parsed.task_id && parsed.model_id && !parsed.parse_error && parsed.predicted_verdict) {
          existingRows.push(parsed);
          completedKeys.add(`${parsed.model_id}::${parsed.task_id}`);
        }
      } catch {
        // Ignore malformed partial line
      }
    }
    console.log(`Resuming: loaded ${existingRows.length} previously completed evaluations.`);
  }

  const activeModels = await resolveActiveModels(args.serverUrl, args.explicitModels);
  console.log(`Active benchmark models (${activeModels.length}): ${activeModels.join(', ')}`);

  const runId = `benchmark-v1-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  const allRows: BenchmarkEvalRow[] = [...existingRows];

  const flushResults = () => {
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(
      absOut,
      allRows.map((r) => JSON.stringify(r)).join('\n') + (allRows.length > 0 ? '\n' : ''),
      'utf8'
    );
  };

  for (const modelId of activeModels) {
    console.log(
      `\n--- Evaluating ${modelId} across ${tasks.length} tasks (concurrency=${args.concurrency}${args.limit ? `, limit=${args.limit}` : ''}) ---`
    );
    let modelAborted = false;
    const pendingEntries = tasks
      .map((task, idx) => ({ task, idx }))
      .filter(({ task }) => !completedKeys.has(`${modelId}::${task.task_id}`));
    const batchEntries =
      args.limit !== null ? pendingEntries.slice(0, args.limit) : pendingEntries;

    let cursor = 0;
    const worker = async () => {
      while (!modelAborted) {
        const myPos = cursor++;
        if (myPos >= batchEntries.length) break;
        const { task, idx } = batchEntries[myPos];
        const key = `${modelId}::${task.task_id}`;

        const pngPath = path.resolve(manifestDir, task.blueprint_png);
        const pngBase64 = fs.readFileSync(pngPath).toString('base64');

        const res = await invokeModelWithRetry(
          args.serverUrl,
          modelId,
          task.prompt,
          pngBase64,
          5
        );

        if (!res.ok) {
          console.error(
            `  [FATAL ERROR] ${modelId} on ${task.task_id} (status=${res.statusCode}): ${res.errorMessage}`
          );
          modelAborted = true;
          break;
        }

        const isCorrect =
          !res.parseError && res.verdict === task.ground_truth.verdict;
        const failureMode = classifyFailureMode(
          task.ground_truth.verdict,
          res.verdict,
          res.parseError
        );

        const row: BenchmarkEvalRow = {
          run_id: runId,
          task_id: task.task_id,
          regime: task.regime,
          seed: task.seed,
          tier: task.complexity.tier,
          grid_n: task.complexity.grid_n,
          voxel_count: task.complexity.voxel_count,
          projection_standard: task.complexity.projection_standard,
          domain_skin: task.complexity.domain_skin,
          render_tier: task.complexity.render_tier,
          dashed_hidden_edges: task.complexity.dashed_hidden_edges,
          blueprint_png: task.blueprint_png,
          image_sha256: task.image_sha256,
          model_id: modelId,
          provider: res.provider,
          temperature: res.temperature,
          thinking_level: res.thinkingLevel,
          ground_truth_verdict: task.ground_truth.verdict,
          ground_truth_regime: task.regime,
          predicted_verdict: res.verdict,
          predicted_regime: verdictToRegime(res.verdict),
          rationale: res.rationale,
          raw_output: res.rawOutput,
          parse_error: res.parseError,
          is_correct: isCorrect,
          failure_mode: failureMode,
          latency_ms: res.latencyMs,
          prompt_tokens: res.promptTokens,
          output_tokens: res.outputTokens,
          thinking_tokens: res.thinkingTokens,
          total_tokens: res.totalTokens,
          evaluated_at_iso: res.timestampIso,
        };

        allRows.push(row);
        completedKeys.add(key);
        flushResults();

        const mark = isCorrect ? 'PASS' : 'FAIL';
        console.log(
          `  [${String(idx + 1).padStart(2, '0')}/${tasks.length}] ${task.task_id} (${task.regime}/T${task.complexity.tier}) => pred=${res.verdict} truth=${task.ground_truth.verdict} [${mark}] (${res.latencyMs}ms, think=${res.thinkingTokens})`
        );

        if (args.delayMs > 0 && myPos < batchEntries.length - 1) {
          await sleepMs(args.delayMs);
        }
      }
    };

    const workerCount = Math.min(args.concurrency, Math.max(1, batchEntries.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const modelRows = allRows.filter((r) => r.model_id === modelId);
    const modelCorrect = modelRows.filter((r) => r.is_correct).length;
    if (modelAborted && args.limit === null) {
      console.warn(
        `Model ${modelId} encountered a fatal error at ${modelRows.length}/${tasks.length}. Keeping checkpointed rows for --resume inspection.`
      );
    } else {
      console.log(
        `Progress for ${modelId}: ${modelCorrect}/${modelRows.length} correct (${modelRows.length}/${tasks.length} tasks recorded)`
      );
    }
  }

  flushResults();
  printScoreboard(allRows);

  if (!args.skipVerifiedExport && allRows.length > 0) {
    const evalRecords: EvalRecord[] = [];
    for (const row of allRows) {
      const mTask = taskById.get(row.task_id);
      if (!mTask) continue;
      evalRecords.push(toModelLabEvalRecord(row, mTask));
    }
    const verifiedPath = path.resolve('public/data/verified_eval_run.jsonl');
    fs.mkdirSync(path.dirname(verifiedPath), { recursive: true });
    fs.writeFileSync(
      verifiedPath,
      evalRecords.map((r) => JSON.stringify(r)).join('\n') + '\n',
      'utf8'
    );
    console.log(
      `\nSynced ${evalRecords.length} verified records to public/data/verified_eval_run.jsonl`
    );
  }
}

main().catch((err) => {
  console.error('Benchmark v1 evaluation failed:', err);
  process.exit(1);
});
