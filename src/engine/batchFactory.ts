import {
  DifficultyTier,
  DomainSkin,
  ProjectionStandard,
  RenderTier,
  RenderedSheetArtifact,
  VoxelGrid,
} from './types';
import {
  compileFamilyA,
  compileFamilyB,
  compileFamilyCAndControlD,
  compileRung1,
  compileRung2,
} from './taskFactory';
import { SeededPrng, sha256Hex } from './solidGen';
import { buildDeterministicZip, ZipEntryInput } from './zipBuilder';
import { BatchAuditReport } from '../types/enterprise';

export interface BatchCompileProgress {
  completedTasks: number;
  totalTasks: number;
  currentLabel: string;
}

export interface CompiledBatchBundle {
  auditReport: BatchAuditReport;
  tasksJsonl: string;
  answerKeyJsonl: string;
  images: Array<{
    uuidFilename: string;
    taskId: string;
    sha256: string;
    cleanPngBytes: Uint8Array;
  }>;
}

const CRITICAL_PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);

function computeImageInkDensity(
  imageData: ImageData,
  renderTier: RenderTier
): number {
  const { data } = imageData;
  const totalPixels = imageData.width * imageData.height;
  if (totalPixels === 0) return 0;
  const darkBg = renderTier === 'CLEAN_CAD_DARK';
  let inkPixels = 0;

  // Step by 4 bytes (RGBA) across every pixel for exact ink density
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    if (darkBg ? lum > 128 : lum < 128) {
      inkPixels++;
    }
  }
  return inkPixels / totalPixels;
}

function computeRenderedEdgeCount(artifact: RenderedSheetArtifact): number {
  let count = 0;
  for (const box of artifact.edgeBoxes) {
    if (box.state !== 'BLANK') count++;
  }
  return count;
}

function computePearsonR(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }

  const denom = Math.sqrt(denX * denY);
  if (denom < 1e-12) return 0;
  return Number((num / denom).toFixed(4));
}

function extractVoxelCoords(voxels: VoxelGrid): Array<[number, number, number]> {
  const coords: Array<[number, number, number]> = [];
  const N = voxels.length;
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      for (let z = 0; z < N; z++) {
        if (voxels[x][y][z] === 1) coords.push([x, y, z]);
      }
    }
  }
  return coords;
}

function countNonCriticalChunks(chunks: string[]): number {
  return chunks.filter((c) => !CRITICAL_PNG_CHUNKS.has(c)).length;
}

/**
 * Compiles a strictly deterministic, certified benchmark batch spanning all 4 rungs,
 * all 3 task families (A/B/C), both ASME/ISO projection standards, and both Mechanical
 * and Architectural skins, returning full Anti-Shortcut audit statistics and export artifacts.
 */
export async function compileReproducibleBatch(
  requestedTaskCount: number,
  baseSeed: number,
  onProgress?: (p: BatchCompileProgress) => void
): Promise<CompiledBatchBundle> {
  const startedAt = performance.now();
  const tasksRows: Array<Record<string, unknown>> = [];
  const answerRows: Array<Record<string, unknown>> = [];
  const images: CompiledBatchBundle['images'] = [];
  const dropReasons: Array<{ seed: number; family: string; reason: string }> = [];

  let possibleCount = 0;
  let impossibleCount = 0;
  const familyBDistribution: Record<'A' | 'B' | 'C' | 'D', number> = {
    A: 0,
    B: 0,
    C: 0,
    D: 0,
  };
  const familyCDistribution: Record<'E1' | 'E2' | 'E3' | 'E4', number> = {
    E1: 0,
    E2: 0,
    E3: 0,
    E4: 0,
  };

  const binaryInkDensities: number[] = [];
  const binaryEdgeCounts: number[] = [];
  const binaryLabels: number[] = []; // 1 = POSSIBLE, 0 = IMPOSSIBLE
  let metadataLeakCount = 0;

  // Deterministic cycle across all 4 rungs & families:
  // Slot pattern (10-task repeating unit):
  //   0,1: Family A Pair (Twin A POSSIBLE + Twin B IMPOSSIBLE -> 2 tasks)
  //   2:   Family B (4-Way Missing View -> 1 task)
  //   3,4: Family C + Control D pair on identical PNG (Rung 3 + Rung 0 -> 2 tasks)
  //   5,6: Rung 1 Pair (Valid POSSIBLE + Invalid IMPOSSIBLE -> 2 tasks)
  //   7,8: Rung 2 Pair (Valid POSSIBLE + Invalid IMPOSSIBLE -> 2 tasks)
  //   9:   Family B (additional 4-Way balance -> 1 task)
  let slotIdx = 0;
  let seedCursor = baseSeed;
  let opaqueSeq = 1;
  const nextOpaqueTaskId = () => `ORTHO-${String(opaqueSeq++).padStart(4, '0')}`;

  const pushProgress = (label: string) => {
    onProgress?.({
      completedTasks: Math.min(tasksRows.length, requestedTaskCount),
      totalTasks: requestedTaskCount,
      currentLabel: label,
    });
  };

  while (tasksRows.length < requestedTaskCount) {
    const remaining = requestedTaskCount - tasksRows.length;
    const tier: DifficultyTier = ((slotIdx % 3) + 1) as DifficultyTier;
    const projectionStandard: ProjectionStandard =
      slotIdx % 2 === 0 ? 'ASME_THIRD_ANGLE' : 'ISO_FIRST_ANGLE';
    const domainSkin: DomainSkin =
      slotIdx % 3 === 2 ? 'ARCHITECTURAL_PLAN_ELEVATION' : 'MECHANICAL_CAD';
    const renderTier: RenderTier = 'CLEAN_CAD_LIGHT';
    const seed = seedCursor;
    seedCursor += 7;

    const pattern = slotIdx % 6;
    slotIdx++;

    try {
      if ((pattern === 0 || pattern === 3) && remaining >= 2) {
        pushProgress(`Compiling Family A Counterfactual Twins (Seed ${seed})...`);
        const famA = await compileFamilyA({
          seed,
          tier,
          projectionStandard,
          domainSkin,
          renderTier,
        });
        for (const d of famA.droppedAttempts) {
          dropReasons.push({ seed, family: 'FAMILY_A', reason: d.reason });
        }

        const orderPrng = new SeededPrng(baseSeed, seed * 31 + 101);
        const pairItems = orderPrng.shuffle([
          {
            label: 'POSSIBLE' as const,
            rendered: famA.twinA.rendered,
            audit: famA.twinA.audit,
            satStatus: famA.twinA.globalSat.status,
            mus: null,
            witness: extractVoxelCoords(famA.twinA.globalSat.witnessV ?? famA.solid.voxels),
          },
          {
            label: 'IMPOSSIBLE' as const,
            rendered: famA.twinB.rendered,
            audit: famA.twinB.audit,
            satStatus: famA.twinB.globalSat.status,
            mus: famA.twinB.mus,
            witness: null,
          },
        ]);

        for (const item of pairItems) {
          const taskId = nextOpaqueTaskId();
          const imgPath = `images/${item.rendered.uuidFilename}`;
          images.push({
            uuidFilename: item.rendered.uuidFilename,
            taskId,
            sha256: item.rendered.sha256,
            cleanPngBytes: item.rendered.cleanPngBytes,
          });
          metadataLeakCount += countNonCriticalChunks(item.audit.remainingPngChunks);

          const isPos = item.label === 'POSSIBLE';
          if (isPos) possibleCount++;
          else impossibleCount++;
          binaryInkDensities.push(computeImageInkDensity(item.rendered.imageData, renderTier));
          binaryEdgeCounts.push(computeRenderedEdgeCount(item.rendered));
          binaryLabels.push(isPos ? 1 : 0);

          tasksRows.push({
            task_id: taskId,
            rung: 3,
            task_family: 'FAMILY_A',
            tier,
            projection_standard: projectionStandard,
            domain_skin: domainSkin,
            render_tier: renderTier,
            image_path: imgPath,
            image_sha256: item.rendered.sha256,
            prompt_question:
              'Is there a single connected 3D solid that produces this exact three-view orthographic drawing? Respond with POSSIBLE or IMPOSSIBLE.',
            schema_key: 'verdict',
            allowed_values: ['POSSIBLE', 'IMPOSSIBLE'],
            needs_vision: true,
            verified: true,
          });

          answerRows.push({
            task_id: taskId,
            pair_group: `FAMA-S${seed}`,
            seed,
            ground_truth: item.label,
            dual_sat_status: item.satStatus,
            outside_roi_max_pixel_diff: famA.pairAudit.outsideRoiMaxPixelDiff,
            mus_edges: item.mus ? item.mus.musEdges : [],
            mus_explanation: item.mus ? item.mus.explanation : null,
            witness_voxels: item.witness,
          });
        }
      } else if (pattern === 1 && remaining >= 2) {
        pushProgress(`Compiling Family C + Rung 0 Control D Pair (Seed ${seed})...`);
        const { familyC, controlD } = await compileFamilyCAndControlD({
          seed,
          tier,
          projectionStandard,
          domainSkin,
          renderTier,
        });
        const sharedUuid = familyC.rendered.uuidFilename;
        const imgPath = `images/${sharedUuid}`;
        const famCTaskId = nextOpaqueTaskId();
        const ctrlDTaskId = nextOpaqueTaskId();
        images.push({
          uuidFilename: sharedUuid,
          taskId: famCTaskId,
          sha256: familyC.rendered.sha256,
          cleanPngBytes: familyC.rendered.cleanPngBytes,
        });
        metadataLeakCount += countNonCriticalChunks(familyC.audit.remainingPngChunks);
        familyCDistribution[familyC.correctLabel]++;

        // Rung 3 Family C task
        tasksRows.push({
          task_id: famCTaskId,
          rung: 3,
          task_family: 'FAMILY_C',
          tier,
          projection_standard: projectionStandard,
          domain_skin: domainSkin,
          render_tier: renderTier,
          image_path: imgPath,
          image_sha256: familyC.rendered.sha256,
          prompt_question:
            'This drawing is IMPOSSIBLE (Global-UNSAT). Exactly one labeled edge (E1, E2, E3, or E4) can be repaired to restore Global-SAT. Which edge is it?',
          schema_key: 'edge',
          allowed_values: ['E1', 'E2', 'E3', 'E4'],
          needs_vision: true,
          verified: true,
        });
        answerRows.push({
          task_id: famCTaskId,
          seed,
          ground_truth: familyC.correctLabel,
          dual_sat_status: familyC.globalSat.status,
          mus_edges: familyC.mus.musEdges,
          mus_explanation: familyC.mus.explanation,
          witness_voxels: extractVoxelCoords(familyC.solid.voxels),
        });

        // Rung 0 Control D task sharing exact byte-identical PNG
        tasksRows.push({
          task_id: ctrlDTaskId,
          rung: 0,
          task_family: 'CONTROL_D',
          tier,
          projection_standard: projectionStandard,
          domain_skin: domainSkin,
          render_tier: renderTier,
          image_path: imgPath,
          image_sha256: controlD.rendered.sha256,
          prompt_question: controlD.promptQuestion,
          schema_key: 'style',
          allowed_values: ['SOLID', 'DASHED', 'BLANK'],
          needs_vision: true,
          verified: true,
        });
        answerRows.push({
          task_id: ctrlDTaskId,
          seed,
          ground_truth: controlD.groundTruthState,
          dual_sat_status: 'CONTROL_D_PIXEL_EXACT',
          shared_family_c_sha256: controlD.sharedFamilyCSha256,
          mus_edges: [],
          mus_explanation: null,
          witness_voxels: null,
        });
      } else if (pattern === 2 || remaining === 1) {
        pushProgress(`Compiling Family B 4-Way Missing View (Seed ${seed})...`);
        const famB = await compileFamilyB({
          seed,
          tier,
          projectionStandard,
          domainSkin,
          renderTier,
        });
        const taskId = nextOpaqueTaskId();
        const imgPath = `images/${famB.rendered.uuidFilename}`;
        images.push({
          uuidFilename: famB.rendered.uuidFilename,
          taskId,
          sha256: famB.rendered.sha256,
          cleanPngBytes: famB.rendered.cleanPngBytes,
        });
        metadataLeakCount += countNonCriticalChunks(famB.audit.remainingPngChunks);
        familyBDistribution[famB.correctOption]++;

        tasksRows.push({
          task_id: taskId,
          rung: 3,
          task_family: 'FAMILY_B',
          tier,
          projection_standard: projectionStandard,
          domain_skin: domainSkin,
          render_tier: renderTier,
          image_path: imgPath,
          image_sha256: famB.rendered.sha256,
          prompt_question:
            'Given the Front and Top views, which candidate Side view (A, B, C, or D) forms a valid 3D solid?',
          schema_key: 'choice',
          allowed_values: ['A', 'B', 'C', 'D'],
          needs_vision: true,
          verified: true,
        });
        answerRows.push({
          task_id: taskId,
          seed,
          ground_truth: famB.correctOption,
          dual_sat_status: 'SAT',
          mus_edges: [],
          mus_explanation: null,
          witness_voxels: extractVoxelCoords(famB.solid.voxels),
        });
      } else if (pattern === 4 && remaining >= 2) {
        pushProgress(`Compiling Rung 1 2-View Alignment Pair (Seed ${seed})...`);
        const r1 = await compileRung1({
          seed,
          tier,
          projectionStandard,
          domainSkin,
          renderTier,
        });
        const orderPrng = new SeededPrng(baseSeed, seed * 37 + 202);
        const r1Items = orderPrng.shuffle([
          { label: 'POSSIBLE' as const, rendered: r1.renderedValid, sat: r1.validSat },
          { label: 'IMPOSSIBLE' as const, rendered: r1.renderedInvalid, sat: r1.invalidSat },
        ]);
        metadataLeakCount += countNonCriticalChunks(r1.audit.remainingPngChunks);

        for (const item of r1Items) {
          const taskId = nextOpaqueTaskId();
          const imgPath = `images/${item.rendered.uuidFilename}`;
          images.push({
            uuidFilename: item.rendered.uuidFilename,
            taskId,
            sha256: item.rendered.sha256,
            cleanPngBytes: item.rendered.cleanPngBytes,
          });
          const isPos = item.label === 'POSSIBLE';
          if (isPos) possibleCount++;
          else impossibleCount++;
          binaryInkDensities.push(computeImageInkDensity(item.rendered.imageData, renderTier));
          binaryEdgeCounts.push(computeRenderedEdgeCount(item.rendered));
          binaryLabels.push(isPos ? 1 : 0);

          tasksRows.push({
            task_id: taskId,
            rung: 1,
            task_family: 'RUNG_1',
            tier,
            projection_standard: projectionStandard,
            domain_skin: domainSkin,
            render_tier: renderTier,
            image_path: imgPath,
            image_sha256: item.rendered.sha256,
            prompt_question:
              'Are these two orthographic views (Front and Top) mutually consistent for a single 3D solid? Respond POSSIBLE or IMPOSSIBLE.',
            schema_key: 'verdict',
            allowed_values: ['POSSIBLE', 'IMPOSSIBLE'],
            needs_vision: true,
            verified: true,
          });
          answerRows.push({
            task_id: taskId,
            pair_group: `R1-S${seed}`,
            seed,
            ground_truth: item.label,
            dual_sat_status: item.sat.status,
            mus_edges: [],
            mus_explanation: null,
            witness_voxels: isPos ? extractVoxelCoords(r1.solid.voxels) : null,
          });
        }
      } else {
        pushProgress(`Compiling Rung 2 Visible 3D Pair (Seed ${seed})...`);
        const r2 = await compileRung2({
          seed,
          tier,
          projectionStandard,
          domainSkin,
          renderTier,
        });
        const orderPrng = new SeededPrng(baseSeed, seed * 41 + 303);
        const r2Items = orderPrng.shuffle([
          { label: 'POSSIBLE' as const, rendered: r2.renderedValid, sat: r2.validSat },
          { label: 'IMPOSSIBLE' as const, rendered: r2.renderedInvalid, sat: r2.invalidSat },
        ]);
        metadataLeakCount += countNonCriticalChunks(r2.audit.remainingPngChunks);

        for (const item of r2Items) {
          const taskId = nextOpaqueTaskId();
          const imgPath = `images/${item.rendered.uuidFilename}`;
          images.push({
            uuidFilename: item.rendered.uuidFilename,
            taskId,
            sha256: item.rendered.sha256,
            cleanPngBytes: item.rendered.cleanPngBytes,
          });
          const isPos = item.label === 'POSSIBLE';
          if (isPos) possibleCount++;
          else impossibleCount++;
          binaryInkDensities.push(computeImageInkDensity(item.rendered.imageData, renderTier));
          binaryEdgeCounts.push(computeRenderedEdgeCount(item.rendered));
          binaryLabels.push(isPos ? 1 : 0);

          tasksRows.push({
            task_id: taskId,
            rung: 2,
            task_family: 'RUNG_2',
            tier,
            projection_standard: projectionStandard,
            domain_skin: domainSkin,
            render_tier: renderTier,
            image_path: imgPath,
            image_sha256: item.rendered.sha256,
            prompt_question:
              'Is this three-view visible-only orthographic projection geometrically POSSIBLE or IMPOSSIBLE?',
            schema_key: 'verdict',
            allowed_values: ['POSSIBLE', 'IMPOSSIBLE'],
            needs_vision: true,
            verified: true,
          });
          answerRows.push({
            task_id: taskId,
            pair_group: `R2-S${seed}`,
            seed,
            ground_truth: item.label,
            dual_sat_status: item.sat.status,
            mus_edges: [],
            mus_explanation: null,
            witness_voxels: isPos ? extractVoxelCoords(r2.solid.voxels) : null,
          });
        }
      }
    } catch (err) {
      // Strict DROP-NEVER-EDIT policy: record drop reason and deterministically advance seedCursor
      dropReasons.push({
        seed,
        family: `SLOT_${pattern}`,
        reason: err instanceof Error ? err.message : String(err),
      });
    }

    // Yield briefly to keep UI responsive during larger 50/100-task compilations
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const tasksJsonl = tasksRows.map((row) => JSON.stringify(row)).join('\n');
  const answerKeyJsonl = answerRows.map((row) => JSON.stringify(row)).join('\n');

  const imageChecksums = images.map((img) => ({
    uuidFilename: img.uuidFilename,
    taskId: img.taskId,
    sha256: img.sha256,
  }));

  const manifestPayload = JSON.stringify({
    baseSeed,
    requestedTaskCount,
    tasksJsonl,
    answerKeyJsonl,
    imageChecksums,
  });
  const manifestSha256 = sha256Hex(new TextEncoder().encode(manifestPayload));

  const totalBinary = possibleCount + impossibleCount;
  const possiblePct =
    totalBinary > 0 ? Number(((possibleCount / totalBinary) * 100).toFixed(1)) : 0;
  const impossiblePct =
    totalBinary > 0 ? Number(((impossibleCount / totalBinary) * 100).toFixed(1)) : 0;

  const inkR = computePearsonR(binaryInkDensities, binaryLabels);
  const edgeR = computePearsonR(binaryEdgeCounts, binaryLabels);

  const auditReport: BatchAuditReport = {
    schemaVersion: 'ortho-sat-batch-v2',
    baseSeed,
    requestedTaskCount,
    acceptedCount: tasksRows.length,
    droppedCount: dropReasons.length,
    dropReasons,
    compileMs: Number((performance.now() - startedAt).toFixed(1)),
    manifestSha256,
    classBalance: {
      possibleCount,
      impossibleCount,
      possiblePct,
      impossiblePct,
      balancedPass: totalBinary > 0 && Math.abs(possiblePct - 50) <= 2,
    },
    familyBDistribution,
    familyCDistribution,
    inkDensityCorrelation: {
      pearsonR: inkR,
      sampleSize: binaryLabels.length,
      passed: Math.abs(inkR) < 0.05,
    },
    edgeCountCorrelation: {
      pearsonR: edgeR,
      sampleSize: binaryLabels.length,
      passed: Math.abs(edgeR) < 0.05,
    },
    metadataLeakCount,
    imageChecksums,
  };

  pushProgress('Certified batch complete');
  return {
    auditReport,
    tasksJsonl,
    answerKeyJsonl,
    images,
  };
}

export function buildSubmissionZipBytes(bundle: CompiledBatchBundle): Uint8Array {
  const entries: ZipEntryInput[] = [
    { path: 'tasks.jsonl', data: bundle.tasksJsonl + '\n' },
    { path: 'answer_key.jsonl', data: bundle.answerKeyJsonl + '\n' },
    {
      path: 'audit_report.json',
      data: JSON.stringify(bundle.auditReport, null, 2) + '\n',
    },
  ];

  // Deduplicate image paths (Control D shares byte-identical PNG with Family C)
  const addedPaths = new Set<string>();
  for (const img of bundle.images) {
    const zipPath = `images/${img.uuidFilename}`;
    if (!addedPaths.has(zipPath)) {
      addedPaths.add(zipPath);
      entries.push({ path: zipPath, data: img.cleanPngBytes });
    }
  }

  return buildDeterministicZip(entries);
}
