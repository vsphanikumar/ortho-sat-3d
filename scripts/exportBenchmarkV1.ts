import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { registerNodeSvgRasterizer } from './nodeRasterizer';
import {
  compileAmbiguousTask,
  compileFamilyA,
  compileUniqueTask,
} from '../src/engine/taskFactory';
import {
  THREE_REGIME_PROMPT_ARCH,
  THREE_REGIME_PROMPT_MECH,
} from '../src/engine/evalBatchCompiler';
import type {
  DifficultyTier,
  DomainSkin,
  OrthographicProjection,
  ProjectionStandard,
  RenderTier,
  ViewEdgeMatrix,
  VoxelGrid,
} from '../src/engine/types';

type BenchmarkRegime = 'UNIQUE' | 'AMBIGUOUS' | 'UNSAT';

interface CliOptions {
  baseSeed: number;
  outDir: string;
}

function parseCliArgs(argv: string[]): CliOptions {
  let baseSeed = 42;
  let outDir = 'outputs/benchmark_v1';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--seed' || arg === '-s') && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isInteger(parsed) && parsed >= 0) {
        baseSeed = parsed;
      }
    } else if ((arg === '--out' || arg === '-o') && argv[i + 1]) {
      outDir = argv[++i];
    }
  }

  return { baseSeed, outDir };
}

function countSolidVoxels(voxels: VoxelGrid): number {
  let count = 0;
  for (let x = 0; x < voxels.length; x++) {
    for (let y = 0; y < voxels[x].length; y++) {
      for (let z = 0; z < voxels[x][y].length; z++) {
        if (voxels[x][y][z] === 1) count++;
      }
    }
  }
  return count;
}

function countDashedInView(view: ViewEdgeMatrix): number {
  let count = 0;
  for (const row of view.hEdges) {
    for (const edge of row) {
      if (edge === 'DASHED') count++;
    }
  }
  for (const row of view.vEdges) {
    for (const edge of row) {
      if (edge === 'DASHED') count++;
    }
  }
  return count;
}

function countDashedHiddenEdges(proj: OrthographicProjection): number {
  return (
    countDashedInView(proj.front) +
    countDashedInView(proj.top) +
    countDashedInView(proj.side)
  );
}

function promptForDomain(domainSkin: DomainSkin): string {
  return domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION'
    ? THREE_REGIME_PROMPT_ARCH
    : THREE_REGIME_PROMPT_MECH;
}

function deterministicVariations(slotIndex: number): {
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
} {
  const projectionStandard: ProjectionStandard =
    slotIndex % 2 === 0 ? 'ASME_THIRD_ANGLE' : 'ISO_FIRST_ANGLE';
  const domainSkin: DomainSkin =
    Math.floor(slotIndex / 2) % 2 === 0
      ? 'MECHANICAL_CAD'
      : 'ARCHITECTURAL_PLAN_ELEVATION';
  return { projectionStandard, domainSkin };
}

interface ManifestRecord {
  task_id: string;
  regime: BenchmarkRegime;
  seed: number;
  sub_nonce: number;
  complexity: {
    tier: DifficultyTier;
    grid_n: 3 | 4 | 5;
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
  solver_verdict: BenchmarkRegime;
  ground_truth: {
    verdict: 'UNIQUE' | 'AMBIGUOUS' | 'IMPOSSIBLE';
    solution_count: 0 | 1 | 2;
    witness_1: VoxelGrid | null;
    witness_2_if_ambiguous: VoxelGrid | null;
  };
  proof_metadata: Record<string, unknown>;
}

const MAX_OUTER_NONCE_STEPS = 40;
const NONCE_STRIDE = 8;

async function main() {
  const { baseSeed, outDir } = parseCliArgs(process.argv.slice(2));
  const resolvedOutDir = path.resolve(process.cwd(), outDir);
  const imagesDir = path.join(resolvedOutDir, 'images');
  const svgsDir = path.join(resolvedOutDir, 'svgs');
  const renderTier: RenderTier = 'CLEAN_CAD_LIGHT';

  console.log('===================================================================');
  console.log(' ORTHO-SAT v2 — Benchmark v1 Deterministic 45-Task Export');
  console.log('===================================================================');
  console.log(`Base Seed  : ${baseSeed}`);
  console.log(`Output Dir : ${resolvedOutDir}`);
  console.log('Target     : 45 certified tasks (15 UNIQUE / 15 AMBIGUOUS / 15 UNSAT)');
  console.log('');

  registerNodeSvgRasterizer();

  fs.rmSync(resolvedOutDir, { recursive: true, force: true });
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.mkdirSync(svgsDir, { recursive: true });

  const regimes: BenchmarkRegime[] = ['UNIQUE', 'AMBIGUOUS', 'UNSAT'];
  const tiers: DifficultyTier[] = [1, 2, 3];
  const tasksPerTierPerRegime = 5;

  const manifestRows: ManifestRecord[] = [];
  const seenImageHashes = new Set<string>();
  const startedAt = Date.now();
  let globalIndex = 0;

  for (const regime of regimes) {
    const prefix = regime === 'UNIQUE' ? 'UNIQ' : regime === 'AMBIGUOUS' ? 'AMBG' : 'UNSAT';
    for (const tier of tiers) {
      for (let slot = 0; slot < tasksPerTierPerRegime; slot++) {
        globalIndex++;
        const idxLabel = String(globalIndex).padStart(2, '0');
        const taskId = `${prefix}-T${tier}-S${baseSeed}-${idxLabel}`;
        const taskSeed = baseSeed + (globalIndex - 1) * 13;
        const { projectionStandard, domainSkin } = deterministicVariations(globalIndex - 1);

        let compiledRecord: ManifestRecord | null = null;
        let pngBytes: Uint8Array | null = null;
        let svgString: string | null = null;
        let lastError: unknown = null;

        const UNIQUE_HASH_ATTEMPTS = 12;

        for (let attempt = 0; attempt < MAX_OUTER_NONCE_STEPS; attempt++) {
          const requireUniqueHash = attempt < UNIQUE_HASH_ATTEMPTS;
          const candidateNonce = attempt * NONCE_STRIDE;
          try {
            if (regime === 'UNIQUE') {
              const task = await compileUniqueTask({
                seed: taskSeed,
                subNonce: candidateNonce,
                tier,
                projectionStandard,
                domainSkin,
                renderTier,
              });
              if (
                task.audit.status !== 'PASS' ||
                task.regimeProof.regime !== 'UNIQUE' ||
                !task.forwardCrossCheckPassed ||
                (requireUniqueHash && seenImageHashes.has(task.rendered.sha256))
              ) {
                continue;
              }
              seenImageHashes.add(task.rendered.sha256);
              pngBytes = task.rendered.cleanPngBytes;
              svgString = task.rendered.svgString;
              compiledRecord = {
                task_id: taskId,
                regime: 'UNIQUE',
                seed: task.seed,
                sub_nonce: task.subNonce,
                complexity: {
                  tier: task.solid.tier,
                  grid_n: task.solid.gridN,
                  voxel_count: countSolidVoxels(task.witness1),
                  projection_standard: task.projectionStandard,
                  domain_skin: task.domainSkin,
                  render_tier: task.renderTier,
                  dashed_hidden_edges: countDashedHiddenEdges(task.projection),
                },
                prompt: promptForDomain(task.domainSkin),
                blueprint_png: `images/${taskId}.png`,
                blueprint_svg: `svgs/${taskId}.svg`,
                image_sha256: task.rendered.sha256,
                solver_verdict: 'UNIQUE',
                ground_truth: {
                  verdict: 'UNIQUE',
                  solution_count: 1,
                  witness_1: task.witness1,
                  witness_2_if_ambiguous: null,
                },
                proof_metadata: {
                  regime_proof: task.regimeProof,
                  local_sat: task.localSat,
                  forward_cross_check_passed: task.forwardCrossCheckPassed,
                  pixel_audit: task.audit,
                },
              };
              break;
            } else if (regime === 'AMBIGUOUS') {
              const task = await compileAmbiguousTask({
                seed: taskSeed,
                subNonce: candidateNonce,
                tier,
                projectionStandard,
                domainSkin,
                renderTier,
              });
              if (
                task.audit.status !== 'PASS' ||
                task.regimeProof.regime !== 'AMBIGUOUS' ||
                !task.bothWitnessesCrossChecked ||
                (requireUniqueHash && seenImageHashes.has(task.rendered.sha256))
              ) {
                continue;
              }
              seenImageHashes.add(task.rendered.sha256);
              pngBytes = task.rendered.cleanPngBytes;
              svgString = task.rendered.svgString;
              compiledRecord = {
                task_id: taskId,
                regime: 'AMBIGUOUS',
                seed: task.seed,
                sub_nonce: task.subNonce,
                complexity: {
                  tier: task.solid.tier,
                  grid_n: task.solid.gridN,
                  voxel_count: countSolidVoxels(task.witness1),
                  projection_standard: task.projectionStandard,
                  domain_skin: task.domainSkin,
                  render_tier: task.renderTier,
                  dashed_hidden_edges: countDashedHiddenEdges(task.projection),
                },
                prompt: promptForDomain(task.domainSkin),
                blueprint_png: `images/${taskId}.png`,
                blueprint_svg: `svgs/${taskId}.svg`,
                image_sha256: task.rendered.sha256,
                solver_verdict: 'AMBIGUOUS',
                ground_truth: {
                  verdict: 'AMBIGUOUS',
                  solution_count: 2,
                  witness_1: task.witness1,
                  witness_2_if_ambiguous: task.witness2,
                },
                proof_metadata: {
                  regime_proof: task.regimeProof,
                  diff_voxels: task.diffVoxels,
                  witness1_only_voxels: task.witness1OnlyVoxels,
                  witness2_only_voxels: task.witness2OnlyVoxels,
                  local_sat: task.localSat,
                  both_witnesses_cross_checked: task.bothWitnessesCrossChecked,
                  pixel_audit: task.audit,
                },
              };
              break;
            } else {
              const task = await compileFamilyA({
                seed: taskSeed,
                subNonce: candidateNonce,
                tier,
                projectionStandard,
                domainSkin,
                renderTier,
              });
              const twinB = task.twinB;
              if (
                twinB.label !== 'IMPOSSIBLE' ||
                twinB.audit.status !== 'PASS' ||
                twinB.globalSat.status !== 'UNSAT' ||
                twinB.localSat.FRONT.status !== 'SAT' ||
                twinB.localSat.TOP.status !== 'SAT' ||
                twinB.localSat.SIDE.status !== 'SAT' ||
                (requireUniqueHash && seenImageHashes.has(twinB.rendered.sha256))
              ) {
                continue;
              }
              seenImageHashes.add(twinB.rendered.sha256);
              pngBytes = twinB.rendered.cleanPngBytes;
              svgString = twinB.rendered.svgString;
              compiledRecord = {
                task_id: taskId,
                regime: 'UNSAT',
                seed: task.seed,
                sub_nonce: task.subNonce,
                complexity: {
                  tier: task.solid.tier,
                  grid_n: task.solid.gridN,
                  voxel_count: countSolidVoxels(task.solid.voxels),
                  projection_standard: task.projectionStandard,
                  domain_skin: task.domainSkin,
                  render_tier: task.renderTier,
                  dashed_hidden_edges: countDashedHiddenEdges(twinB.projection),
                },
                prompt: promptForDomain(task.domainSkin),
                blueprint_png: `images/${taskId}.png`,
                blueprint_svg: `svgs/${taskId}.svg`,
                image_sha256: twinB.rendered.sha256,
                solver_verdict: 'UNSAT',
                ground_truth: {
                  verdict: 'IMPOSSIBLE',
                  solution_count: 0,
                  witness_1: null,
                  witness_2_if_ambiguous: null,
                },
                proof_metadata: {
                  global_sat: twinB.globalSat,
                  local_sat: twinB.localSat,
                  mutation: twinB.mutation,
                  mus_edges: twinB.mus.musEdges,
                  mus_explanation: twinB.mus.explanation,
                  pixel_audit: twinB.audit,
                },
              };
              break;
            }
          } catch (err) {
            lastError = err;
          }
        }

        if (!compiledRecord || !pngBytes || !svgString) {
          throw new Error(
            `Failed to compile certified task ${taskId} (seed=${taskSeed}, tier=${tier}) after ${MAX_OUTER_NONCE_STEPS} sub-nonce blocks: ${
              lastError instanceof Error ? lastError.message : String(lastError)
            }`
          );
        }

        fs.writeFileSync(path.join(imagesDir, `${taskId}.png`), pngBytes);
        fs.writeFileSync(path.join(svgsDir, `${taskId}.svg`), svgString, 'utf8');
        manifestRows.push(compiledRecord);

        console.log(
          `  [${idxLabel}/45] ${taskId} | ${compiledRecord.complexity.grid_n}^3 | ${
            compiledRecord.complexity.projection_standard === 'ASME_THIRD_ANGLE' ? 'ASME' : 'ISO'
          } | ${
            compiledRecord.complexity.domain_skin === 'MECHANICAL_CAD' ? 'MECH' : 'ARCH'
          } | dashed=${compiledRecord.complexity.dashed_hidden_edges} | sha=${compiledRecord.image_sha256.slice(0, 12)}`
        );
      }
    }
  }

  const manifestJsonl = `${manifestRows.map((row) => JSON.stringify(row)).join('\n')}\n`;
  fs.writeFileSync(path.join(resolvedOutDir, 'manifest.jsonl'), manifestJsonl, 'utf8');

  const manifestSha256 = crypto
    .createHash('sha256')
    .update(manifestJsonl, 'utf8')
    .digest('hex');

  const countBy = (pred: (r: ManifestRecord) => boolean) => manifestRows.filter(pred).length;
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);

  const readmeContent = `# ORTHO-SAT v2 — Certified Benchmark v1 (\`outputs/benchmark_v1/\`)

Deterministic, formally verified 45-task Three-Regime 3D orthographic reasoning benchmark generated directly by \`scripts/exportBenchmarkV1.ts\` (base seed \`${baseSeed}\`). Every blueprint PNG is \`1200×900\`, stripped of non-critical PNG metadata chunks, audited pixel-by-pixel via \`pixelAudit.ts\`, and backed by an exact Dual-SAT proof (\`SAT = 1\`, \`SAT ≥ 2\`, or \`Global-UNSAT + Local-SAT 3/3 + MUS\`).

- **Total Tasks:** \`${manifestRows.length}\`
- **Audited Blueprint PNGs:** \`${manifestRows.length}\` (\`images/<task_id>.png\`, \`${seenImageHashes.size}\` distinct SHA-256 hashes)
- **Vector CAD Sheets:** \`${manifestRows.length}\` (\`svgs/<task_id>.svg\`)
- **Manifest SHA-256:** \`${manifestSha256}\`

---

## 1. 45-Task Distribution

| Regime | Ground Truth Verdict | Tier 1 (\`3×3×3\`) | Tier 2 (\`4×4×4\`) | Tier 3 (\`5×5×5\`) | Total |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Uniquely Determinable (\`SAT = 1\`)** | \`UNIQUE\` | ${countBy((r) => r.regime === 'UNIQUE' && r.complexity.tier === 1)} | ${countBy((r) => r.regime === 'UNIQUE' && r.complexity.tier === 2)} | ${countBy((r) => r.regime === 'UNIQUE' && r.complexity.tier === 3)} | **${countBy((r) => r.regime === 'UNIQUE')}** |
| **Provably Ambiguous (\`SAT ≥ 2\`)** | \`AMBIGUOUS\` | ${countBy((r) => r.regime === 'AMBIGUOUS' && r.complexity.tier === 1)} | ${countBy((r) => r.regime === 'AMBIGUOUS' && r.complexity.tier === 2)} | ${countBy((r) => r.regime === 'AMBIGUOUS' && r.complexity.tier === 3)} | **${countBy((r) => r.regime === 'AMBIGUOUS')}** |
| **Provably Impossible (\`UNSAT\`)** | \`IMPOSSIBLE\` | ${countBy((r) => r.regime === 'UNSAT' && r.complexity.tier === 1)} | ${countBy((r) => r.regime === 'UNSAT' && r.complexity.tier === 2)} | ${countBy((r) => r.regime === 'UNSAT' && r.complexity.tier === 3)} | **${countBy((r) => r.regime === 'UNSAT')}** |
| **Total** | — | **${countBy((r) => r.complexity.tier === 1)}** | **${countBy((r) => r.complexity.tier === 2)}** | **${countBy((r) => r.complexity.tier === 3)}** | **${manifestRows.length}** |

### Projection Standards & Domain Skins
- **ASME Third-Angle:** ${countBy((r) => r.complexity.projection_standard === 'ASME_THIRD_ANGLE')} tasks · **ISO First-Angle:** ${countBy((r) => r.complexity.projection_standard === 'ISO_FIRST_ANGLE')} tasks
- **Mechanical CAD:** ${countBy((r) => r.complexity.domain_skin === 'MECHANICAL_CAD')} tasks · **Architectural Plan & Elevation:** ${countBy((r) => r.complexity.domain_skin === 'ARCHITECTURAL_PLAN_ELEVATION')} tasks
- **Render Tier:** \`CLEAN_CAD_LIGHT\` (100% \`pixelAudit.status === "PASS"\`)

---

## 2. \`manifest.jsonl\` Schema

Each of the 45 lines in \`manifest.jsonl\` is a self-contained JSON record:

| Field | Type / Description |
| :--- | :--- |
| \`task_id\` | Stable deterministic ID (\`UNIQ-T{tier}-S${baseSeed}-01\` .. \`UNSAT-T{tier}-S${baseSeed}-45\`) |
| \`regime\` | \`"UNIQUE"\` \\| \`"AMBIGUOUS"\` \\| \`"UNSAT"\` |
| \`seed\`, \`sub_nonce\` | Exact deterministic PRNG seed and certified sub-nonce |
| \`complexity\` | \`{ tier, grid_n, voxel_count, projection_standard, domain_skin, render_tier, dashed_hidden_edges }\` |
| \`prompt\` | Standardized Three-Regime VLM prompt from \`src/engine/evalBatchCompiler.ts\` matching \`domain_skin\` |
| \`blueprint_png\` | Relative path to audited \`1200×900\` PNG (\`images/<task_id>.png\`) |
| \`blueprint_svg\` | Relative path to vector CAD drawing (\`svgs/<task_id>.svg\`) |
| \`image_sha256\` | SHA-256 digest of the clean PNG bytes |
| \`solver_verdict\` | Formal Dual-SAT verdict (\`"UNIQUE"\` \\| \`"AMBIGUOUS"\` \\| \`"UNSAT"\`) |
| \`ground_truth\` | \`{ verdict: "UNIQUE" | "AMBIGUOUS" | "IMPOSSIBLE", solution_count (0 / 1 / 2 lower bound), witness_1, witness_2_if_ambiguous }\` |
| \`proof_metadata\` | Regime-specific formal certificate: \`UNIQUE\` (\`regime_proof\`, \`local_sat\`, \`forward_cross_check_passed\`, \`pixel_audit\`); \`AMBIGUOUS\` (\`regime_proof\`, \`diff_voxels\`, \`witness1_only_voxels\`, \`witness2_only_voxels\`, \`local_sat\`, \`both_witnesses_cross_checked\`, \`pixel_audit\`); \`UNSAT\` (\`global_sat\`, \`local_sat\`, \`mutation\`, \`mus_edges\`, \`mus_explanation\`, \`pixel_audit\`) |

---

## 3. Exact Regeneration Command

Re-run from the repository root to reproduce this exact 45-task bundle deterministically:

\`\`\`bash
npm run export-benchmark-v1 -- --seed ${baseSeed} --out ${outDir}
\`\`\`
`;

  fs.writeFileSync(path.join(resolvedOutDir, 'README.md'), readmeContent, 'utf8');

  console.log('');
  console.log('--- BENCHMARK V1 EXPORT COMPLETE ---');
  console.log(`Tasks Exported : ${manifestRows.length} (15 UNIQUE / 15 AMBIGUOUS / 15 UNSAT)`);
  console.log(`PNGs / SVGs    : ${manifestRows.length} PNGs (${seenImageHashes.size} distinct SHA-256), ${manifestRows.length} SVGs`);
  console.log(`Elapsed        : ${elapsedSec} s`);
  console.log(`Manifest SHA256: ${manifestSha256}`);
  console.log('===================================================================');
}

main().catch((err) => {
  console.error('exportBenchmarkV1 failed:', err);
  process.exit(1);
});
