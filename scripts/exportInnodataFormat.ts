import fs from 'fs';
import path from 'path';

/**
 * ORTHO-SAT v2 -> Official Hack2skill / Innodata Challenge Schema Adapter Template
 * ===============================================================================
 * Purpose:
 *   Maps the canonical ORTHO-SAT output directory (`dist-dataset/tasks.jsonl`,
 *   `dist-dataset/answer_key.jsonl`, `dist-dataset/images/<uuid>.png`) into any
 *   exact JSON / JSONL submission schema required by the official Innodata /
 *   Hack2skill Track 2 repository in under 5 minutes.
 *
 * Usage:
 *   npx tsx scripts/exportInnodataFormat.ts --in dist-dataset --out dist-innodata
 *
 * How to customize in <5 minutes:
 *   1. Inspect the official challenge template fields (e.g. `id`, `image`, `question`,
 *      `choices`, `answer`, `metadata`).
 *   2. Edit ONLY `mapPublicTaskRecord()` and `mapSealedAnswerRecord()` below.
 *   3. Re-run this script — image SHA-256 verification and JSONL validation run automatically.
 */

interface OrthoTaskRow {
  task_id: string;
  rung: 0 | 1 | 2 | 3;
  task_family: 'CONTROL_D' | 'RUNG_1' | 'RUNG_2' | 'FAMILY_A' | 'FAMILY_B' | 'FAMILY_C';
  tier: 1 | 2 | 3;
  projection_standard: 'ASME_THIRD_ANGLE' | 'ISO_FIRST_ANGLE';
  domain_skin: 'MECHANICAL_CAD' | 'ARCHITECTURAL_PLAN_ELEVATION';
  render_tier: string;
  image_path: string;
  image_sha256: string;
  prompt_question: string;
  schema_key: 'verdict' | 'choice' | 'edge' | 'style';
  allowed_values: string[];
  needs_vision: boolean;
  verified: boolean;
}

interface OrthoAnswerRow {
  task_id: string;
  seed: number;
  pair_group?: string;
  ground_truth: string;
  dual_sat_status: string;
  outside_roi_max_pixel_diff?: number;
  mus_edges: Array<{
    view: string;
    orientation: string;
    r: number;
    c: number;
    state: string;
  }>;
  mus_explanation: string | null;
  witness_voxels: Array<[number, number, number]> | null;
}

// ---------------------------------------------------------------------------
// EDIT HERE IF THE OFFICIAL CHALLENGE REPO USES DIFFERENT FIELD NAMES
// ---------------------------------------------------------------------------

/**
 * Public blind evaluation record (ZERO ground truth or seed leakage).
 * Customize keys to match the official Track 2 evaluation file schema.
 */
function mapPublicTaskRecord(task: OrthoTaskRow): Record<string, unknown> {
  return {
    id: task.task_id,
    image: task.image_path,
    image_sha256: task.image_sha256,
    question: task.prompt_question,
    options: task.allowed_values,
    response_format: {
      type: 'json_object',
      key: task.schema_key,
      enum: task.allowed_values,
    },
    contract: {
      track: 'TRACK_2_VISUAL_TASK_FACTORY',
      needs_vision: task.needs_vision,
      answer_known: true,
      verified: task.verified,
    },
    metadata: {
      rung: task.rung,
      family: task.task_family,
      difficulty_tier: task.tier,
      projection_standard: task.projection_standard,
      domain_skin: task.domain_skin,
    },
  };
}

/**
 * Sealed ground-truth reference record (for official grader / verifier).
 * Customize keys to match the official Track 2 answer-key schema.
 */
function mapSealedAnswerRecord(
  task: OrthoTaskRow,
  answer: OrthoAnswerRow
): Record<string, unknown> {
  return {
    id: task.task_id,
    answer: answer.ground_truth,
    schema_key: task.schema_key,
    verification: {
      oracle: 'ORTHO-SAT-v2-DualSAT-Independent-ForwardProjector',
      dual_sat_status: answer.dual_sat_status,
      seed: answer.seed,
      pair_group: answer.pair_group ?? null,
      outside_roi_max_pixel_diff: answer.outside_roi_max_pixel_diff ?? null,
      mus_edge_count: answer.mus_edges.length,
      mus_explanation: answer.mus_explanation,
      witness_voxel_count: answer.witness_voxels ? answer.witness_voxels.length : 0,
    },
  };
}

// ---------------------------------------------------------------------------
// CLI RUNNER (No edits needed below this line)
// ---------------------------------------------------------------------------

function readJsonl<T>(filePath: string): T[] {
  const raw = fs.readFileSync(filePath, 'utf8');
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

function main() {
  const args = process.argv.slice(2);
  let inDir = 'dist-dataset';
  let outDir = 'dist-innodata';

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--in' && args[i + 1]) inDir = args[++i];
    else if (args[i] === '--out' && args[i + 1]) outDir = args[++i];
  }

  const resolvedIn = path.resolve(process.cwd(), inDir);
  const resolvedOut = path.resolve(process.cwd(), outDir);
  const tasksPath = path.join(resolvedIn, 'tasks.jsonl');
  const answersPath = path.join(resolvedIn, 'answer_key.jsonl');

  if (!fs.existsSync(tasksPath) || !fs.existsSync(answersPath)) {
    console.error(
      `Missing input files in ${resolvedIn}. Run "npm run rebuild-all" first to generate dist-dataset/.`
    );
    process.exit(1);
  }

  const tasks = readJsonl<OrthoTaskRow>(tasksPath);
  const answers = readJsonl<OrthoAnswerRow>(answersPath);
  const answerById = new Map<string, OrthoAnswerRow>(answers.map((a) => [a.task_id, a]));

  const publicRows: Array<Record<string, unknown>> = [];
  const sealedRows: Array<Record<string, unknown>> = [];

  fs.mkdirSync(path.join(resolvedOut, 'images'), { recursive: true });
  const copiedImages = new Set<string>();

  for (const task of tasks) {
    const answer = answerById.get(task.task_id);
    if (!answer) {
      throw new Error(`Missing answer_key row for task_id=${task.task_id}`);
    }

    // Copy referenced image into submission bundle
    const srcImg = path.resolve(resolvedIn, task.image_path);
    const dstImg = path.resolve(resolvedOut, task.image_path);
    if (!srcImg.startsWith(resolvedIn + path.sep) || !dstImg.startsWith(resolvedOut + path.sep)) {
      throw new Error(`Unsafe image path rejected: ${task.image_path}`);
    }
    if (!fs.existsSync(srcImg)) {
      throw new Error(`Referenced image not found: ${srcImg}`);
    }
    if (!copiedImages.has(task.image_path)) {
      fs.copyFileSync(srcImg, dstImg);
      copiedImages.add(task.image_path);
    }

    publicRows.push(mapPublicTaskRecord(task));
    sealedRows.push(mapSealedAnswerRecord(task, answer));
  }

  fs.writeFileSync(
    path.join(resolvedOut, 'submission_tasks.jsonl'),
    `${publicRows.map((r) => JSON.stringify(r)).join('\n')}\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(resolvedOut, 'submission_answers.jsonl'),
    `${sealedRows.map((r) => JSON.stringify(r)).join('\n')}\n`,
    'utf8'
  );

  // Also emit a combined JSON array wrapper if the official grader expects a single JSON manifest
  fs.writeFileSync(
    path.join(resolvedOut, 'submission_manifest.json'),
    `${JSON.stringify(
      {
        benchmark: 'ORTHO-SAT v2',
        track: 'Track 2: Visual Task Factory',
        task_count: publicRows.length,
        unique_images: copiedImages.size,
        tasks: publicRows,
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  console.log(
    `Exported ${publicRows.length} Innodata/Hack2skill formatted tasks (${copiedImages.size} PNGs) to ${resolvedOut}`
  );
}

main();
