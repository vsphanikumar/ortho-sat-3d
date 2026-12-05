import { beforeAll, describe, expect, it } from 'vitest';
import { registerNodeSvgRasterizer } from '../scripts/nodeRasterizer';
import {
  compileAmbiguousTask,
  compileFamilyA,
  compileUniqueTask,
} from '../src/engine/taskFactory';
import {
  checkEdgeSubsetSat,
  checkGlobalSat,
  checkLocalSat,
  classifySolutionRegime,
  extractMUS,
} from '../src/engine/dualSatSolver';
import { projectSolid, projectionsEqual } from '../src/engine/forwardProjector';
import { stripPngMetadata } from '../src/engine/renderer';
import {
  DifficultyTier,
  SideAxisMode,
  ViewEdgeMatrix,
} from '../src/engine/types';

const CRITICAL_PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);

function cloneViewMatrix(m: ViewEdgeMatrix): ViewEdgeMatrix {
  return {
    gridN: m.gridN,
    hEdges: m.hEdges.map((row) => [...row]),
    vEdges: m.vEdges.map((row) => [...row]),
  };
}

describe('ORTHO-SAT v2 Formal Verification & Anti-Shortcut Suite', () => {
  beforeAll(() => {
    registerNodeSvgRasterizer();
  });

  it('1. Bitwise repeatability: compiling Seed 42 twice yields identical SHA-256 hashes and MUS proofs', async () => {
    const config = {
      seed: 42,
      tier: 2 as DifficultyTier,
      projectionStandard: 'ASME_THIRD_ANGLE' as const,
      domainSkin: 'MECHANICAL_CAD' as const,
      renderTier: 'CLEAN_CAD_LIGHT' as const,
    };

    const run1 = await compileFamilyA(config);
    const run2 = await compileFamilyA(config);

    expect(run1.twinA.rendered.sha256).toBe(run2.twinA.rendered.sha256);
    expect(run1.twinB.rendered.sha256).toBe(run2.twinB.rendered.sha256);
    expect(run1.twinA.rendered.sha256).not.toBe(run1.twinB.rendered.sha256);
    expect(run1.twinA.rendered.svgString).toBe(run2.twinA.rendered.svgString);
    expect(run1.twinB.rendered.svgString).toBe(run2.twinB.rendered.svgString);
    expect(run1.twinB.mus.musEdges).toEqual(run2.twinB.mus.musEdges);
    expect(run1.twinA.rendered.cleanPngBytes).toEqual(run2.twinA.rendered.cleanPngBytes);
    expect(run1.twinB.rendered.cleanPngBytes).toEqual(run2.twinB.rendered.cleanPngBytes);
  }, 30_000);

  it('2. Dual-SAT mathematical soundness: Twin B is Global-UNSAT while all 3 individual views pass Local-SAT', async () => {
    const task = await compileFamilyA({
      seed: 42,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    });

    const sideAxis: SideAxisMode = 'RIGHT';
    const globalCheckB = checkGlobalSat(
      task.twinB.projection.front,
      task.twinB.projection.top,
      task.twinB.projection.side,
      sideAxis,
      800
    );
    expect(globalCheckB.status).toBe('UNSAT');
    expect(globalCheckB.witnessV).toBeUndefined();

    // Every single individual view of Twin B must still be 3D-realizable in isolation (Local-SAT)
    const frontLocal = checkLocalSat(task.twinB.projection.front, 'FRONT', sideAxis, 500);
    const topLocal = checkLocalSat(task.twinB.projection.top, 'TOP', sideAxis, 500);
    const sideLocal = checkLocalSat(task.twinB.projection.side, 'SIDE', sideAxis, 500);

    expect(frontLocal.status).toBe('SAT');
    expect(topLocal.status).toBe('SAT');
    expect(sideLocal.status).toBe('SAT');
  }, 30_000);

  it('3. Independent oracle agreement: every SAT witness solid projected by forwardProjector matches 100% of solver constraints', async () => {
    const testCases: Array<{
      seed: number;
      tier: DifficultyTier;
      standard: 'ASME_THIRD_ANGLE' | 'ISO_FIRST_ANGLE';
    }> = [
      { seed: 42, tier: 1, standard: 'ASME_THIRD_ANGLE' },
      { seed: 42, tier: 2, standard: 'ASME_THIRD_ANGLE' },
      { seed: 77, tier: 2, standard: 'ISO_FIRST_ANGLE' },
    ];

    for (const tc of testCases) {
      const task = await compileFamilyA({
        seed: tc.seed,
        tier: tc.tier,
        projectionStandard: tc.standard,
        domainSkin: 'MECHANICAL_CAD',
        renderTier: 'CLEAN_CAD_LIGHT',
      });

      const sideAxis: SideAxisMode = tc.standard === 'ASME_THIRD_ANGLE' ? 'RIGHT' : 'LEFT';
      expect(task.twinA.globalSat.status).toBe('SAT');
      expect(task.twinA.globalSat.witnessV).toBeDefined();

      const witnessV = task.twinA.globalSat.witnessV!;
      const reprojected = projectSolid(witnessV, sideAxis);

      expect(projectionsEqual(reprojected, task.twinA.projection)).toBe(true);
    }
  }, 45_000);

  it('4. Anti-shortcut integrity: Twin A vs. Twin B have outsideRoiMaxPixelDiff === 0 and zero leaked metadata chunks', async () => {
    const task = await compileFamilyA({
      seed: 42,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    });

    // Verified on real 1200x900 rasterized ImageData
    expect(task.pairAudit.status).toBe('PASS');
    expect(task.pairAudit.outsideRoiMaxPixelDiff).toBe(0);
    expect(task.pairAudit.insideRoiChangedPixels ?? 0).toBeGreaterThan(0);

    // Inspect PNG chunk headers directly on exported byte buffers
    const chunksA = stripPngMetadata(task.twinA.rendered.cleanPngBytes);
    const chunksB = stripPngMetadata(task.twinB.rendered.cleanPngBytes);
    expect(chunksA.strippedCount).toBe(0);
    expect(chunksB.strippedCount).toBe(0);
    expect(chunksA.remainingChunks.every((c) => CRITICAL_PNG_CHUNKS.has(c))).toBe(true);
    expect(chunksB.remainingChunks.every((c) => CRITICAL_PNG_CHUNKS.has(c))).toBe(true);
  }, 30_000);

  it('5. MUS minimality: full MUS is UNSAT and removing ANY single edge from the extracted MUS turns the subset back to SAT', async () => {
    const task = await compileFamilyA({
      seed: 42,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    });

    const sideAxis: SideAxisMode = 'RIGHT';
    const mut = task.twinB.mutation;
    const mus = extractMUS(
      task.twinB.projection.front,
      task.twinB.projection.top,
      task.twinB.projection.side,
      sideAxis,
      1500,
      { view: mut.view, orientation: mut.orientation, r: mut.r, c: mut.c }
    );

    expect(mus.musEdges.length).toBeGreaterThanOrEqual(2);
    expect(mus.isMinimalVerified).toBe(true);

    // Full MUS subset itself must be UNSAT
    const fullMusStatus = checkEdgeSubsetSat(
      task.twinB.projection.front,
      task.twinB.projection.top,
      task.twinB.projection.side,
      mus.musEdges,
      sideAxis,
      800
    );
    expect(fullMusStatus.status).toBe('UNSAT');

    // Removing ANY single edge i from the MUS MUST turn the subset back to SAT
    for (let i = 0; i < mus.musEdges.length; i++) {
      const reducedSubset = mus.musEdges.filter((_, idx) => idx !== i);
      const reducedStatus = checkEdgeSubsetSat(
        task.twinB.projection.front,
        task.twinB.projection.top,
        task.twinB.projection.side,
        reducedSubset,
        sideAxis,
        800
      );
      expect(reducedStatus.status).toBe('SAT');
    }

    // Confirm repairing the corrupted edge on the full 3-view sheet also restores Global-SAT
    const repairedFront = cloneViewMatrix(task.twinB.projection.front);
    const repairedTop = cloneViewMatrix(task.twinB.projection.top);
    const repairedSide = cloneViewMatrix(task.twinB.projection.side);
    const targetMat =
      mut.view === 'FRONT'
        ? repairedFront
        : mut.view === 'TOP'
          ? repairedTop
          : repairedSide;

    if (mut.orientation === 'H') {
      targetMat.hEdges[mut.r][mut.c] = mut.fromState;
    } else {
      targetMat.vEdges[mut.r][mut.c] = mut.fromState;
    }

    const repairedCheck = checkGlobalSat(repairedFront, repairedTop, repairedSide, sideAxis, 800);
    expect(repairedCheck.status).toBe('SAT');
  }, 30_000);

  it('6. Three-Regime Ambiguity Proof (SAT >= 2): certifies two distinct 6-connected 3D solids with 100% identical CAD projections', async () => {
    const task = await compileAmbiguousTask({
      seed: 42,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    });

    expect(task.regime).toBe('AMBIGUOUS');
    expect(task.regimeProof.regime).toBe('AMBIGUOUS');
    expect(task.diffVoxels.length).toBeGreaterThanOrEqual(1);
    expect(task.bothWitnessesCrossChecked).toBe(true);
    expect(task.audit.status).toBe('PASS');

    // Independent forwardProjector oracle check on BOTH distinct 3D solids
    const proj1 = projectSolid(task.witness1, 'RIGHT');
    const proj2 = projectSolid(task.witness2, 'RIGHT');
    expect(projectionsEqual(proj1, task.projection)).toBe(true);
    expect(projectionsEqual(proj2, task.projection)).toBe(true);
    expect(projectionsEqual(proj1, proj2)).toBe(true);

    // Confirm witness1 and witness2 actually differ at every reported diffVoxel coordinate
    for (const [x, y, z] of task.diffVoxels) {
      expect(task.witness1[x][y][z]).not.toBe(task.witness2[x][y][z]);
    }

    // Re-running classifySolutionRegime directly confirms AMBIGUOUS
    const recheck = classifySolutionRegime(
      task.projection.front,
      task.projection.top,
      task.projection.side,
      'RIGHT',
      800
    );
    expect(recheck.regime).toBe('AMBIGUOUS');
  }, 30_000);

  it('7. Three-Regime Uniqueness Proof (SAT = 1): blocking witness1 makes the system UNSAT and forwardProjector matches 100%', async () => {
    const task = await compileUniqueTask({
      seed: 42,
      tier: 2,
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    });

    expect(task.regime).toBe('UNIQUE');
    expect(task.regimeProof.regime).toBe('UNIQUE');
    expect(task.regimeProof.secondSat?.status).toBe('UNSAT');
    expect(task.forwardCrossCheckPassed).toBe(true);
    expect(task.audit.status).toBe('PASS');

    const proj1 = projectSolid(task.witness1, 'RIGHT');
    expect(projectionsEqual(proj1, task.projection)).toBe(true);

    const recheck = classifySolutionRegime(
      task.projection.front,
      task.projection.top,
      task.projection.side,
      'RIGHT',
      800
    );
    expect(recheck.regime).toBe('UNIQUE');
    expect(recheck.secondSat?.status).toBe('UNSAT');
  }, 30_000);
});
