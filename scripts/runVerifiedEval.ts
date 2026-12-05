/**
 * Headless Multi-Task Empirical Evaluation Runner for ORTHO-SAT v2
 *
 * Compiles a certified PILOT_16 or BENCHMARK_48 suite (Unique, Ambiguous, UNSAT,
 * Twin A/B, Rungs 0-3, and Blind Control), evaluates it against live funded API keys,
 * and writes the verified empirical records to public/data/verified_eval_run.jsonl.
 *
 * Usage:
 *   GEMINI_API_KEY=<funded-key> npx tsx scripts/runVerifiedEval.ts --suite PILOT_16 --seed 42
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { registerNodeSvgRasterizer } from './nodeRasterizer.ts';
import { compileEvalBatch } from '../src/engine/evalBatchCompiler.ts';
import { serializeEvalRecordsToJsonl } from '../src/engine/evalMetrics.ts';
import type { EvalRecord, EvalSuiteSize } from '../src/types/eval.ts';

function parseArgs(argv: string[]) {
  let suite: EvalSuiteSize = 'PILOT_16';
  let seed = 42;
  const defaultModel = process.env.GEMINI_EVAL_MODEL?.trim() || 'gemini-2.5-flash';
  let models = [defaultModel];
  let outPath = 'public/data/verified_eval_run.jsonl';
  let serverUrl = 'http://127.0.0.1:3000';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--suite' && argv[i + 1]) {
      const val = argv[++i].toUpperCase();
      if (val === 'PILOT_16' || val === 'BENCHMARK_48') suite = val;
    } else if (arg === '--seed' && argv[i + 1]) {
      seed = Number(argv[++i]) || 42;
    } else if (arg === '--models' && argv[i + 1]) {
      models = argv[++i]
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean);
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg === '--server' && argv[i + 1]) {
      serverUrl = argv[++i];
    }
  }
  return { suite, seed, models, outPath, serverUrl };
}

async function main() {
  const { suite, seed, models, outPath, serverUrl } = parseArgs(process.argv.slice(2));
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
  const adminPasscode = process.env.ADMIN_EVAL_PASSCODE?.trim();

  registerNodeSvgRasterizer();
  console.log(`Compiling ${suite} suite (seed=${seed}) across models: ${models.join(', ')}...`);
  const tasks = await compileEvalBatch(suite, seed);
  console.log(`Compiled ${tasks.length} certified tasks. Executing live evaluations via ${serverUrl}...`);

  const records: EvalRecord[] = [];
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const res = await fetch(`${serverUrl}/api/eval/run-task`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runId: `verified-${suite.toLowerCase()}-s${seed}`,
        task,
        modelIds: models,
        includeBlindControl: true,
        ...(adminPasscode ? { adminPasscode } : {}),
        ...(geminiKey || openaiKey || anthropicKey
          ? {
              sessionKeys: {
                ...(geminiKey ? { gemini: geminiKey } : {}),
                ...(openaiKey ? { openai: openaiKey } : {}),
                ...(anthropicKey ? { anthropic: anthropicKey } : {}),
              },
            }
          : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok || data.quotaExhausted || data.skipped) {
      throw new Error(
        `Evaluation halted on ${task.taskId} (HTTP ${data.statusCode ?? res.status}): ${data.message || data.error || JSON.stringify(data)}`
      );
    }
    records.push(...((data.records ?? []) as EvalRecord[]));
    console.log(`  [${i + 1}/${tasks.length}] ${task.taskId} (${task.taskFamily}) completed`);
  }

  const serialized = `${serializeEvalRecordsToJsonl(records)}\n`;
  if (serialized.includes('"code":402') || serialized.includes('prepayment credits are depleted')) {
    throw new Error('Refusing to write verified_eval_run.jsonl containing HTTP 402 rows.');
  }

  const resolved = path.resolve(process.cwd(), outPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, serialized, 'utf8');
  console.log(`Wrote ${records.length} verified empirical records to ${resolved}`);
}

main().catch((err) => {
  console.error('Verified eval run failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
