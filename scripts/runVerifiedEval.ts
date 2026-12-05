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
  const defaultModels = process.env.GEMINI_EVAL_MODEL?.trim()
    ? process.env.GEMINI_EVAL_MODEL.trim().split(',').map((m) => m.trim()).filter(Boolean)
    : ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
  let models = defaultModels;
  let outPath = 'public/data/verified_eval_run.jsonl';
  let serverUrl = 'http://127.0.0.1:3000';
  let start = 0;
  let limit = 0;
  let append = false;
  let delayMs = 2000;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--suite' && argv[i + 1]) {
      const val = argv[++i].toUpperCase();
      if (val === 'PROBE_SINGLE' || val === 'PILOT_16' || val === 'BENCHMARK_48') suite = val;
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
    } else if (arg === '--start' && argv[i + 1]) {
      start = Math.max(0, Number(argv[++i]) || 0);
    } else if (arg === '--limit' && argv[i + 1]) {
      limit = Math.max(0, Number(argv[++i]) || 0);
    } else if (arg === '--append') {
      append = true;
    } else if (arg === '--delay-ms' && argv[i + 1]) {
      delayMs = Math.max(0, Number(argv[++i]) || 0);
    }
  }
  return { suite, seed, models, outPath, serverUrl, start, limit, append, delayMs };
}

async function main() {
  const { suite, seed, models, outPath, serverUrl, start, limit, append, delayMs } = parseArgs(
    process.argv.slice(2)
  );
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
  const adminPasscode = process.env.ADMIN_EVAL_PASSCODE?.trim();

  registerNodeSvgRasterizer();
  console.log(`Compiling ${suite} suite (seed=${seed}) across models: ${models.join(', ')}...`);
  const allTasks = await compileEvalBatch(suite, seed);
  const tasks = limit > 0 ? allTasks.slice(start, start + limit) : allTasks.slice(start);
  console.log(
    `Compiled ${allTasks.length} certified tasks (running ${tasks.length} from index ${start}). Executing live evaluations via ${serverUrl}...`
  );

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
    const batchRecords = (data.records ?? []) as EvalRecord[];
    records.push(...batchRecords);
    const summary = batchRecords
      .map(
        (r) =>
          `${r.modelId}=${r.strictPass ? 'PASS' : r.failureOrigin} (${r.primaryOutcome.parsedAnswer ?? 'ERR'}/${r.primaryOutcome.groundTruth})`
      )
      .join(' | ');
    console.log(`  [${i + 1}/${tasks.length}] ${task.taskId} (${task.taskFamily}) -> ${summary}`);
    if (delayMs > 0 && i < tasks.length - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  const serialized = `${serializeEvalRecordsToJsonl(records)}\n`;
  if (serialized.includes('"code":402') || serialized.includes('prepayment credits are depleted')) {
    throw new Error('Refusing to write verified_eval_run.jsonl containing HTTP 402 rows.');
  }

  const resolved = path.resolve(process.cwd(), outPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  if (append && fs.existsSync(resolved)) {
    fs.appendFileSync(resolved, serialized, 'utf8');
    console.log(`Appended ${records.length} verified empirical records to ${resolved}`);
  } else {
    fs.writeFileSync(resolved, serialized, 'utf8');
    console.log(`Wrote ${records.length} verified empirical records to ${resolved}`);
  }
}

main().catch((err) => {
  console.error('Verified eval run failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
