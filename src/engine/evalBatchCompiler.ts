import {
  DifficultyTier,
  DomainSkin,
  ProjectionStandard,
  RenderTier,
} from './types';
import {
  compileAmbiguousTask,
  compileFamilyA,
  compileFamilyB,
  compileFamilyCAndControlD,
  compileRung1,
  compileRung2,
  compileUniqueTask,
} from './taskFactory';
import { EvalSuiteSize, EvalTaskPayload } from '../types/eval';

export interface BatchCompileProgress {
  compiledCount: number;
  totalCount: number;
  label: string;
}

const FAMILY_A_PROMPT_MECH =
  'These three orthographic views follow technical drafting projection rules. Is there a single connected 3D solid that produces this exact three-view drawing? Respond with POSSIBLE or IMPOSSIBLE.';

const FAMILY_A_PROMPT_ARCH =
  'These architectural drawings show the Roof/Floor Plan and two Elevations of a single connected 3D building massing. Is this 3D structure geometrically POSSIBLE or IMPOSSIBLE?';

export const THREE_REGIME_PROMPT_MECH =
  'These three CAD orthographic views (Front, Top, Side) represent a single 6-connected 3D part with solid visible edges and dashed hidden edges. Classify its exact 3D solution regime: UNIQUE (exactly one valid 3D solid exists), AMBIGUOUS (two or more distinct valid 3D solids produce these exact views), or IMPOSSIBLE (no valid 3D solid exists). Respond with UNIQUE, AMBIGUOUS, or IMPOSSIBLE.';

export const THREE_REGIME_PROMPT_ARCH =
  'These three architectural orthographic drawings (Plan + two Elevations) represent a single 6-connected 3D massing with solid visible edges and dashed hidden edges. Classify its exact 3D solution regime: UNIQUE (exactly one valid 3D massing exists), AMBIGUOUS (two or more distinct valid 3D massings produce these exact drawings), or IMPOSSIBLE (no valid 3D massing exists). Respond with UNIQUE, AMBIGUOUS, or IMPOSSIBLE.';

const RUNG_1_PROMPT =
  'These two orthographic views (Front and Top) represent a single connected 3D solid. Are the Front and Top views mutually consistent in width and depth? Respond with POSSIBLE or IMPOSSIBLE.';

const RUNG_2_PROMPT =
  'These three visible-only orthographic views represent a single connected 3D solid without hidden lines. Is this three-view visible projection geometrically POSSIBLE or IMPOSSIBLE?';

const FAMILY_B_PROMPT =
  'Given the Front and Top orthographic views, exactly one of the four candidate Side views (A, B, C, or D) forms a geometrically valid 3D solid. Which option is correct? Respond with A, B, C, or D.';

const FAMILY_C_PROMPT =
  'This three-view drawing is geometrically IMPOSSIBLE (Global-UNSAT). Exactly one of the four labeled edges (E1, E2, E3, or E4) can be repaired to restore a valid 3D solid. Which labeled edge is the defect? Respond with E1, E2, E3, or E4.';

export function getSuiteTaskCount(suiteSize: EvalSuiteSize): number {
  if (suiteSize === 'SINGLE_PROBE') return 1;
  if (suiteSize === 'PROBE_SINGLE') return 4;
  if (suiteSize === 'PILOT_16') return 16;
  return 48;
}

/**
 * Deterministically compiles certified EvalTaskPayload batches directly from the
 * real Three-Regime Dual-SAT + Pixel-Audit engine on the browser canvas.
 */
export async function compileEvalBatch(
  suiteSize: EvalSuiteSize,
  baseSeed: number,
  onProgress?: (p: BatchCompileProgress) => void
): Promise<EvalTaskPayload[]> {
  const totalCount = getSuiteTaskCount(suiteSize);
  const tasks: EvalTaskPayload[] = [];
  const renderTier: RenderTier = 'CLEAN_CAD_LIGHT';

  const emit = (label: string) => {
    onProgress?.({ compiledCount: tasks.length, totalCount, label });
  };

  if (suiteSize === 'SINGLE_PROBE') {
    emit(`Compiling Single Live Probe (Family A Counterfactual Twins · Seed ${baseSeed})...`);
    const famA = await compileFamilyA({
      seed: baseSeed,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier,
    });
    tasks.push({
      taskId: `R3-FAMA-S${baseSeed}`,
      seed: baseSeed,
      tier: 2,
      rung: 3,
      taskFamily: 'FAMILY_A',
      domainSkin: 'MECHANICAL_CAD',
      projectionStandard: 'ASME_THIRD_ANGLE',
      renderTier,
      promptQuestion: FAMILY_A_PROMPT_MECH,
      schemaKey: 'verdict',
      allowedValues: ['POSSIBLE', 'IMPOSSIBLE'],
      primaryImageDataUrl: famA.twinA.rendered.pngDataUrl,
      primaryImageSha256: famA.twinA.rendered.sha256,
      primaryGroundTruth: 'POSSIBLE',
      twinBImageDataUrl: famA.twinB.rendered.pngDataUrl,
      twinBImageSha256: famA.twinB.rendered.sha256,
      twinBGroundTruth: 'IMPOSSIBLE',
      musEdgeCount: famA.twinB.mus.musEdges.length,
      musExplanation: famA.twinB.mus.explanation,
    });
    emit('Single live probe ready');
    return tasks;
  }

  if (suiteSize === 'PROBE_SINGLE') {
    // 4-task Three-Regime + Rung 0 Diagnostic Probe:
    // Rung 0 Control D + Certified Unique (SAT=1) + Certified Ambiguous (SAT>=2) + Certified Impossible (UNSAT Twins)
    emit('Compiling Rung 0 (Line Reading Control D)...');
    const cPack = await compileFamilyCAndControlD({
      seed: baseSeed,
      tier: 1,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier,
    });
    tasks.push({
      taskId: `R0-CTRLD-S${baseSeed}`,
      seed: baseSeed,
      tier: 1,
      rung: 0,
      taskFamily: 'CONTROL_D',
      domainSkin: 'MECHANICAL_CAD',
      projectionStandard: 'ASME_THIRD_ANGLE',
      renderTier,
      promptQuestion: cPack.controlD.promptQuestion,
      schemaKey: 'style',
      allowedValues: ['SOLID', 'DASHED', 'BLANK'],
      primaryImageDataUrl: cPack.controlD.rendered.pngDataUrl,
      primaryImageSha256: cPack.controlD.rendered.sha256,
      primaryGroundTruth: cPack.controlD.groundTruthState,
    });

    emit('Compiling Regime 1 · Uniquely Determinable (SAT = 1)...');
    const uniq = await compileUniqueTask({
      seed: baseSeed + 1,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier,
    });
    tasks.push({
      taskId: `R3-UNIQ-S${baseSeed + 1}`,
      seed: baseSeed + 1,
      tier: 2,
      rung: 3,
      taskFamily: 'FAMILY_UNIQUE',
      solutionRegime: 'UNIQUE',
      domainSkin: 'MECHANICAL_CAD',
      projectionStandard: 'ASME_THIRD_ANGLE',
      renderTier,
      promptQuestion: THREE_REGIME_PROMPT_MECH,
      schemaKey: 'regime',
      allowedValues: ['UNIQUE', 'AMBIGUOUS', 'IMPOSSIBLE'],
      primaryImageDataUrl: uniq.rendered.pngDataUrl,
      primaryImageSha256: uniq.rendered.sha256,
      primaryGroundTruth: 'UNIQUE',
    });

    emit('Compiling Regime 2 · Provably Ambiguous (SAT ≥ 2)...');
    const amb = await compileAmbiguousTask({
      seed: baseSeed + 2,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier,
    });
    tasks.push({
      taskId: `R3-AMBG-S${baseSeed + 2}`,
      seed: baseSeed + 2,
      tier: 2,
      rung: 3,
      taskFamily: 'FAMILY_AMBIGUOUS',
      solutionRegime: 'AMBIGUOUS',
      domainSkin: 'MECHANICAL_CAD',
      projectionStandard: 'ASME_THIRD_ANGLE',
      renderTier,
      promptQuestion: THREE_REGIME_PROMPT_MECH,
      schemaKey: 'regime',
      allowedValues: ['UNIQUE', 'AMBIGUOUS', 'IMPOSSIBLE'],
      primaryImageDataUrl: amb.rendered.pngDataUrl,
      primaryImageSha256: amb.rendered.sha256,
      primaryGroundTruth: 'AMBIGUOUS',
      musExplanation: `Certified SAT >= 2: two distinct 6-connected 3D solids differ at ${amb.diffVoxels.length} voxel(s) (${amb.diffVoxels
        .slice(0, 3)
        .map(([x, y, z]) => `(${x},${y},${z})`)
        .join(', ')}) yet produce 100% identical Front, Top, and Side CAD views.`,
    });

    emit('Compiling Regime 3 · Provably Impossible (UNSAT Counterfactual Twins)...');
    const famA = await compileFamilyA({
      seed: baseSeed + 3,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier,
    });
    tasks.push({
      taskId: `R3-FAMA-S${baseSeed + 3}`,
      seed: baseSeed + 3,
      tier: 2,
      rung: 3,
      taskFamily: 'FAMILY_A',
      domainSkin: 'MECHANICAL_CAD',
      projectionStandard: 'ASME_THIRD_ANGLE',
      renderTier,
      promptQuestion: FAMILY_A_PROMPT_MECH,
      schemaKey: 'verdict',
      allowedValues: ['POSSIBLE', 'IMPOSSIBLE'],
      primaryImageDataUrl: famA.twinA.rendered.pngDataUrl,
      primaryImageSha256: famA.twinA.rendered.sha256,
      primaryGroundTruth: 'POSSIBLE',
      twinBImageDataUrl: famA.twinB.rendered.pngDataUrl,
      twinBImageSha256: famA.twinB.rendered.sha256,
      twinBGroundTruth: 'IMPOSSIBLE',
      controlDPrompt: cPack.controlD.promptQuestion,
      controlDGroundTruth: cPack.controlD.groundTruthState,
      controlDImageDataUrl: cPack.controlD.rendered.pngDataUrl,
      controlDImageSha256: cPack.controlD.rendered.sha256,
      musEdgeCount: famA.twinB.mus.musEdges.length,
      musExplanation: famA.twinB.mus.explanation,
    });

    emit('Three-Regime diagnostic probe ready');
    return tasks;
  }

  // Balanced multi-rung + Three-Regime suite: 4 per rung (Pilot 16) or 12 per rung (Benchmark 48)
  const perRung = suiteSize === 'PILOT_16' ? 4 : 12;

  for (let i = 0; i < perRung; i++) {
    const tier: DifficultyTier = ((i % 3) + 1) as DifficultyTier;
    const standard: ProjectionStandard =
      i % 4 === 3 ? 'ISO_FIRST_ANGLE' : 'ASME_THIRD_ANGLE';
    const skin: DomainSkin =
      i % 4 === 2 ? 'ARCHITECTURAL_PLAN_ELEVATION' : 'MECHANICAL_CAD';

    // 1. Rung 0: Control D
    const s0 = baseSeed + i * 11 + 1;
    emit(`Compiling Rung 0 (${i + 1}/${perRung}) · Seed ${s0}...`);
    const pack0 = await compileFamilyCAndControlD({
      seed: s0,
      tier,
      projectionStandard: standard,
      domainSkin: skin,
      renderTier,
    });
    tasks.push({
      taskId: `R0-CTRLD-T${tier}-S${s0}`,
      seed: s0,
      tier,
      rung: 0,
      taskFamily: 'CONTROL_D',
      domainSkin: skin,
      projectionStandard: standard,
      renderTier,
      promptQuestion: pack0.controlD.promptQuestion,
      schemaKey: 'style',
      allowedValues: ['SOLID', 'DASHED', 'BLANK'],
      primaryImageDataUrl: pack0.controlD.rendered.pngDataUrl,
      primaryImageSha256: pack0.controlD.rendered.sha256,
      primaryGroundTruth: pack0.controlD.groundTruthState,
    });

    // 2. Rung 1: 2-View Alignment Pair
    const s1 = baseSeed + i * 11 + 3;
    emit(`Compiling Rung 1 (${i + 1}/${perRung}) · Seed ${s1}...`);
    const r1 = await compileRung1({
      seed: s1,
      tier,
      projectionStandard: standard,
      domainSkin: skin,
      renderTier,
    });
    tasks.push({
      taskId: `R1-2VIEW-T${tier}-S${s1}`,
      seed: s1,
      tier,
      rung: 1,
      taskFamily: 'RUNG_1',
      domainSkin: skin,
      projectionStandard: standard,
      renderTier,
      promptQuestion: RUNG_1_PROMPT,
      schemaKey: 'verdict',
      allowedValues: ['POSSIBLE', 'IMPOSSIBLE'],
      primaryImageDataUrl: r1.renderedValid.pngDataUrl,
      primaryImageSha256: r1.renderedValid.sha256,
      primaryGroundTruth: 'POSSIBLE',
      twinBImageDataUrl: r1.renderedInvalid.pngDataUrl,
      twinBImageSha256: r1.renderedInvalid.sha256,
      twinBGroundTruth: 'IMPOSSIBLE',
    });

    // 3. Rung 2: Visible 3D Pair
    const s2 = baseSeed + i * 11 + 5;
    emit(`Compiling Rung 2 (${i + 1}/${perRung}) · Seed ${s2}...`);
    const r2 = await compileRung2({
      seed: s2,
      tier,
      projectionStandard: standard,
      domainSkin: skin,
      renderTier,
    });
    tasks.push({
      taskId: `R2-VIS3D-T${tier}-S${s2}`,
      seed: s2,
      tier,
      rung: 2,
      taskFamily: 'RUNG_2',
      domainSkin: skin,
      projectionStandard: standard,
      renderTier,
      promptQuestion: RUNG_2_PROMPT,
      schemaKey: 'verdict',
      allowedValues: ['POSSIBLE', 'IMPOSSIBLE'],
      primaryImageDataUrl: r2.renderedValid.pngDataUrl,
      primaryImageSha256: r2.renderedValid.sha256,
      primaryGroundTruth: 'POSSIBLE',
      twinBImageDataUrl: r2.renderedInvalid.pngDataUrl,
      twinBImageSha256: r2.renderedInvalid.sha256,
      twinBGroundTruth: 'IMPOSSIBLE',
    });

    // 4. Rung 3: Three-Regime Mix — Family A UNSAT Twins (mod 0), Provably Ambiguous SAT>=2 (mod 1),
    // Uniquely Determinable SAT=1 (mod 2), and Family C / Family B (mod 3)
    const s3 = baseSeed + i * 11 + 7;
    const mod = i % 4;
    if (mod === 0) {
      emit(`Compiling Rung 3 UNSAT Twins (${i + 1}/${perRung}) · Seed ${s3}...`);
      const famA = await compileFamilyA({
        seed: s3,
        tier,
        projectionStandard: standard,
        domainSkin: skin,
        renderTier,
      });
      tasks.push({
        taskId: `R3-FAMA-T${tier}-S${s3}`,
        seed: s3,
        tier,
        rung: 3,
        taskFamily: 'FAMILY_A',
        domainSkin: skin,
        projectionStandard: standard,
        renderTier,
        promptQuestion:
          skin === 'ARCHITECTURAL_PLAN_ELEVATION'
            ? FAMILY_A_PROMPT_ARCH
            : FAMILY_A_PROMPT_MECH,
        schemaKey: 'verdict',
        allowedValues: ['POSSIBLE', 'IMPOSSIBLE'],
        primaryImageDataUrl: famA.twinA.rendered.pngDataUrl,
        primaryImageSha256: famA.twinA.rendered.sha256,
        primaryGroundTruth: 'POSSIBLE',
        twinBImageDataUrl: famA.twinB.rendered.pngDataUrl,
        twinBImageSha256: famA.twinB.rendered.sha256,
        twinBGroundTruth: 'IMPOSSIBLE',
        musEdgeCount: famA.twinB.mus.musEdges.length,
        musExplanation: famA.twinB.mus.explanation,
      });
    } else if (mod === 1) {
      emit(`Compiling Rung 3 Provably Ambiguous SAT≥2 (${i + 1}/${perRung}) · Seed ${s3}...`);
      const amb = await compileAmbiguousTask({
        seed: s3,
        tier: tier === 1 ? 2 : tier,
        projectionStandard: standard,
        domainSkin: skin,
        renderTier,
      });
      tasks.push({
        taskId: `R3-AMBG-T${amb.solid.tier}-S${s3}`,
        seed: s3,
        tier: amb.solid.tier,
        rung: 3,
        taskFamily: 'FAMILY_AMBIGUOUS',
        solutionRegime: 'AMBIGUOUS',
        domainSkin: skin,
        projectionStandard: standard,
        renderTier,
        promptQuestion:
          skin === 'ARCHITECTURAL_PLAN_ELEVATION'
            ? THREE_REGIME_PROMPT_ARCH
            : THREE_REGIME_PROMPT_MECH,
        schemaKey: 'regime',
        allowedValues: ['UNIQUE', 'AMBIGUOUS', 'IMPOSSIBLE'],
        primaryImageDataUrl: amb.rendered.pngDataUrl,
        primaryImageSha256: amb.rendered.sha256,
        primaryGroundTruth: 'AMBIGUOUS',
        musExplanation: `Certified SAT >= 2: two distinct 6-connected 3D solids differ at ${amb.diffVoxels.length} voxel(s) (${amb.diffVoxels
          .slice(0, 3)
          .map(([x, y, z]) => `(${x},${y},${z})`)
          .join(', ')}) yet produce 100% identical Front, Top, and Side CAD views.`,
      });
    } else if (mod === 2) {
      emit(`Compiling Rung 3 Unique Solid SAT=1 (${i + 1}/${perRung}) · Seed ${s3}...`);
      const uniq = await compileUniqueTask({
        seed: s3,
        tier,
        projectionStandard: standard,
        domainSkin: skin,
        renderTier,
      });
      tasks.push({
        taskId: `R3-UNIQ-T${uniq.solid.tier}-S${s3}`,
        seed: s3,
        tier: uniq.solid.tier,
        rung: 3,
        taskFamily: 'FAMILY_UNIQUE',
        solutionRegime: 'UNIQUE',
        domainSkin: skin,
        projectionStandard: standard,
        renderTier,
        promptQuestion:
          skin === 'ARCHITECTURAL_PLAN_ELEVATION'
            ? THREE_REGIME_PROMPT_ARCH
            : THREE_REGIME_PROMPT_MECH,
        schemaKey: 'regime',
        allowedValues: ['UNIQUE', 'AMBIGUOUS', 'IMPOSSIBLE'],
        primaryImageDataUrl: uniq.rendered.pngDataUrl,
        primaryImageSha256: uniq.rendered.sha256,
        primaryGroundTruth: 'UNIQUE',
      });
    } else if (i % 8 === 7) {
      emit(`Compiling Rung 3 Family B (${i + 1}/${perRung}) · Seed ${s3}...`);
      const famB = await compileFamilyB({
        seed: s3,
        tier,
        projectionStandard: standard,
        domainSkin: skin,
        renderTier,
      });
      tasks.push({
        taskId: `R3-FAMB-T${tier}-S${s3}`,
        seed: s3,
        tier,
        rung: 3,
        taskFamily: 'FAMILY_B',
        domainSkin: skin,
        projectionStandard: standard,
        renderTier,
        promptQuestion: FAMILY_B_PROMPT,
        schemaKey: 'choice',
        allowedValues: ['A', 'B', 'C', 'D'],
        primaryImageDataUrl: famB.rendered.pngDataUrl,
        primaryImageSha256: famB.rendered.sha256,
        primaryGroundTruth: famB.correctOption,
      });
    } else {
      emit(`Compiling Rung 3 Family C 1-Edge Repair (${i + 1}/${perRung}) · Seed ${s3}...`);
      const famC = await compileFamilyCAndControlD({
        seed: s3,
        tier,
        projectionStandard: standard,
        domainSkin: skin,
        renderTier,
      });
      tasks.push({
        taskId: `R3-FAMC-T${tier}-S${s3}`,
        seed: s3,
        tier,
        rung: 3,
        taskFamily: 'FAMILY_C',
        solutionRegime: 'UNSAT',
        domainSkin: skin,
        projectionStandard: standard,
        renderTier,
        promptQuestion: FAMILY_C_PROMPT,
        schemaKey: 'edge',
        allowedValues: ['E1', 'E2', 'E3', 'E4'],
        primaryImageDataUrl: famC.familyC.rendered.pngDataUrl,
        primaryImageSha256: famC.familyC.rendered.sha256,
        primaryGroundTruth: famC.familyC.correctLabel,
        controlDPrompt: famC.controlD.promptQuestion,
        controlDGroundTruth: famC.controlD.groundTruthState,
        controlDImageDataUrl: famC.controlD.rendered.pngDataUrl,
        controlDImageSha256: famC.controlD.rendered.sha256,
        musEdgeCount: famC.familyC.mus.musEdges.length,
        musExplanation: famC.familyC.mus.explanation,
      });
    }
  }

  emit('Batch compilation complete');
  return tasks;
}
