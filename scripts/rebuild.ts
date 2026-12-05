import fs from 'fs';
import path from 'path';
import { compileReproducibleBatch } from '../src/engine/batchFactory';
import { registerNodeSvgRasterizer } from './nodeRasterizer';

interface CliOptions {
  taskCount: number;
  baseSeed: number;
  outDir: string;
}

function parseCliArgs(argv: string[]): CliOptions {
  let taskCount = 48;
  let baseSeed = 42;
  let outDir = 'dist-dataset';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--count' || arg === '-n') && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isInteger(parsed) && parsed >= 2 && parsed <= 500) {
        taskCount = parsed;
      }
    } else if ((arg === '--seed' || arg === '-s') && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isInteger(parsed) && parsed >= 0) {
        baseSeed = parsed;
      }
    } else if ((arg === '--out' || arg === '-o') && argv[i + 1]) {
      outDir = argv[++i];
    }
  }

  return { taskCount, baseSeed, outDir };
}

async function main() {
  const { taskCount, baseSeed, outDir } = parseCliArgs(process.argv.slice(2));
  const resolvedOutDir = path.resolve(process.cwd(), outDir);
  const imagesDir = path.join(resolvedOutDir, 'images');

  console.log('===================================================================');
  console.log(' ORTHO-SAT v2 — Deterministic Headless Benchmark Rebuild CLI');
  console.log('===================================================================');
  console.log(`Target Tasks : ${taskCount} certified tasks (Rungs 0-3, Families A/B/C, ASME/ISO, Mech/Arch)`);
  console.log(`Base Seed    : ${baseSeed}`);
  console.log(`Output Dir   : ${resolvedOutDir}`);
  console.log('');

  registerNodeSvgRasterizer();

  const bundle = await compileReproducibleBatch(taskCount, baseSeed, (progress) => {
    if (progress.completedTasks % 6 === 0 || progress.completedTasks === progress.totalTasks) {
      console.log(
        `  [${String(progress.completedTasks).padStart(2, '0')}/${progress.totalTasks}] ${progress.currentLabel}`
      );
    }
  });

  // Clean and write deterministic output directory
  fs.rmSync(resolvedOutDir, { recursive: true, force: true });
  fs.mkdirSync(imagesDir, { recursive: true });

  fs.writeFileSync(path.join(resolvedOutDir, 'tasks.jsonl'), `${bundle.tasksJsonl}\n`, 'utf8');
  fs.writeFileSync(
    path.join(resolvedOutDir, 'answer_key.jsonl'),
    `${bundle.answerKeyJsonl}\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(resolvedOutDir, 'audit_report.json'),
    `${JSON.stringify(bundle.auditReport, null, 2)}\n`,
    'utf8'
  );

  const writtenFiles = new Set<string>();
  for (const img of bundle.images) {
    if (writtenFiles.has(img.uuidFilename)) continue;
    writtenFiles.add(img.uuidFilename);
    fs.writeFileSync(path.join(imagesDir, img.uuidFilename), img.cleanPngBytes);
  }

  const r = bundle.auditReport;
  console.log('');
  console.log('--- CERTIFICATION & ANTI-SHORTCUT AUDIT SUMMARY ---');
  console.log(`Accepted Tasks         : ${r.acceptedCount} / ${r.requestedTaskCount}`);
  console.log(`Dropped (Drop-Never-Edit): ${r.droppedCount}`);
  console.log(`Unique Clean PNGs      : ${writtenFiles.size} (metadata leaks: ${r.metadataLeakCount})`);
  console.log(
    `Binary Class Balance   : ${r.classBalance.possiblePct}% POSSIBLE / ${r.classBalance.impossiblePct}% IMPOSSIBLE (${r.classBalance.balancedPass ? 'PASS' : 'WARN'})`
  );
  console.log(
    `Ink Density Pearson r  : ${r.inkDensityCorrelation.pearsonR.toFixed(4)} (n=${r.inkDensityCorrelation.sampleSize}, ${r.inkDensityCorrelation.passed ? 'PASS |r|<0.05' : 'CHECK'})`
  );
  console.log(
    `Edge Count Pearson r   : ${r.edgeCountCorrelation.pearsonR.toFixed(4)} (n=${r.edgeCountCorrelation.sampleSize})`
  );
  console.log(`Family B Distribution  : ${JSON.stringify(r.familyBDistribution)}`);
  console.log(`Family C Distribution  : ${JSON.stringify(r.familyCDistribution)}`);
  console.log(`Total Compile Time     : ${r.compileMs} ms`);
  console.log(`MANIFEST SHA-256       : ${r.manifestSha256}`);
  console.log('===================================================================');

  if (r.metadataLeakCount > 0) {
    console.error('FATAL: Non-critical PNG metadata chunk detected in exported images.');
    process.exit(1);
  }
  if (r.acceptedCount !== r.requestedTaskCount) {
    console.error(`FATAL: Expected ${r.requestedTaskCount} accepted tasks, got ${r.acceptedCount}.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('ORTHO-SAT rebuild failed:', err);
  process.exit(1);
});
