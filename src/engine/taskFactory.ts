import {
  AmbiguousTask,
  CalloutSpec,
  ControlDTask,
  EdgeMutation,
  EdgeOrientation,
  EdgeRef,
  EdgeState,
  FactoryConfig,
  FamilyATask,
  FamilyBOption,
  FamilyBTask,
  FamilyCCandidateProof,
  FamilyCTask,
  LocalSatResult,
  MutationKind,
  OrthographicProjection,
  Rung1Task,
  Rung2Task,
  SideAxisMode,
  TierDiagnosticBundle,
  UniqueTask,
  ViewEdgeMatrix,
  ViewKey,
  VoxelGrid,
} from './types';
import {
  SeededPrng,
  cloneVoxels,
  defaultGridForTier,
  generateMachinableSolid,
  isSingleConnectedComponent,
} from './solidGen';
import {
  cloneProjection,
  cloneViewEdgeMatrix,
  projectSingleView,
  projectSolid,
  projectionsEqual,
  viewMatricesEqual,
} from './forwardProjector';
import {
  checkGlobalSat,
  checkLocalSat,
  classifySolutionRegime,
  extractMUS,
} from './dualSatSolver';
import {
  projectionSideAxis,
  renderFamilyBSheet,
  renderOrthographicSheet,
} from './renderer';
import { auditCounterfactualTwinPair, auditSingleSheet } from './pixelAudit';

/**
 * Module 4: Surgical Task & 4-Rung Factory Compiler.
 * Compiles Rung 0 (Control D), Rung 1, Rung 2, and Rung 3 (Families A, B, C)
 * with Dual-SAT certification, independent forwardProjector cross-check,
 * and strict Module 6 DROP-NEVER-EDIT enforcement.
 */

const ALL_STATES: readonly EdgeState[] = ['SOLID', 'DASHED', 'BLANK'];
const MAX_SUB_NONCE_RETRIES = 24;

function getEdgeState(matrix: ViewEdgeMatrix, orientation: EdgeOrientation, r: number, c: number): EdgeState {
  return orientation === 'H' ? matrix.hEdges[r][c] : matrix.vEdges[r][c];
}

function setEdgeState(
  matrix: ViewEdgeMatrix,
  orientation: EdgeOrientation,
  r: number,
  c: number,
  state: EdgeState
): void {
  if (orientation === 'H') {
    matrix.hEdges[r][c] = state;
  } else {
    matrix.vEdges[r][c] = state;
  }
}

function getViewMatrix(proj: OrthographicProjection, view: ViewKey): ViewEdgeMatrix {
  if (view === 'FRONT') return proj.front;
  if (view === 'TOP') return proj.top;
  return proj.side;
}

function classifyMutation(fromState: EdgeState, toState: EdgeState): MutationKind {
  if (fromState === 'BLANK' && toState !== 'BLANK') return 'ADD';
  if (fromState !== 'BLANK' && toState === 'BLANK') return 'DELETE';
  return 'SWAP';
}

function applyEdgeMutation(
  proj: OrthographicProjection,
  mutation: Pick<EdgeMutation, 'view' | 'orientation' | 'r' | 'c' | 'toState'>
): OrthographicProjection {
  const cloned = cloneProjection(proj);
  setEdgeState(
    getViewMatrix(cloned, mutation.view),
    mutation.orientation,
    mutation.r,
    mutation.c,
    mutation.toState
  );
  return cloned;
}

/**
 * Independent Forward-Projector Witness Cross-Check (Mandatory Invariant).
 * Verifies every SAT witness V* independently projects to the exact edge matrices
 * AND is 6-connected.
 */
function crossCheckWitness3View(
  witnessV: VoxelGrid | undefined,
  expected: OrthographicProjection
): boolean {
  if (!witnessV) return false;
  if (!isSingleConnectedComponent(witnessV)) return false;
  const rederived = projectSolid(witnessV, expected.sideAxis);
  return projectionsEqual(rederived, expected);
}

function crossCheckWitness2View(
  witnessV: VoxelGrid | undefined,
  expectedFront: ViewEdgeMatrix,
  expectedTop: ViewEdgeMatrix,
  sideAxis: SideAxisMode
): boolean {
  if (!witnessV) return false;
  if (!isSingleConnectedComponent(witnessV)) return false;
  const reFront = projectSingleView(witnessV, 'FRONT', sideAxis);
  const reTop = projectSingleView(witnessV, 'TOP', sideAxis);
  return viewMatricesEqual(reFront, expectedFront) && viewMatricesEqual(reTop, expectedTop);
}

/**
 * Enumerate all single-edge surgical mutation candidates across active views.
 * Balances ADD / DELETE / SWAP deterministically for ink neutrality.
 */
function generateSingleEdgeMutations(
  proj: OrthographicProjection,
  prng: SeededPrng,
  preferredKind: MutationKind,
  allowedViews: readonly ViewKey[] = ['FRONT', 'TOP', 'SIDE'],
  allowDashed: boolean = true
): EdgeMutation[] {
  const N = proj.gridN;
  const all: EdgeMutation[] = [];

  const statesPool: readonly EdgeState[] = allowDashed ? ALL_STATES : ['SOLID', 'BLANK'];

  for (const view of allowedViews) {
    const mat = getViewMatrix(proj, view);

    for (let r = 0; r <= N; r++) {
      for (let c = 0; c < N; c++) {
        const isBorder = r === 0 || r === N;
        const fromState = mat.hEdges[r][c];
        for (const toState of statesPool) {
          if (toState === fromState) continue;
          // Border edges can never be DASHED (always Local-UNSAT)
          if (isBorder && toState === 'DASHED') continue;
          all.push({
            view,
            orientation: 'H',
            r,
            c,
            fromState,
            toState,
            kind: classifyMutation(fromState, toState),
          });
        }
      }
    }

    for (let r = 0; r < N; r++) {
      for (let c = 0; c <= N; c++) {
        const isBorder = c === 0 || c === N;
        const fromState = mat.vEdges[r][c];
        for (const toState of statesPool) {
          if (toState === fromState) continue;
          if (isBorder && toState === 'DASHED') continue;
          all.push({
            view,
            orientation: 'V',
            r,
            c,
            fromState,
            toState,
            kind: classifyMutation(fromState, toState),
          });
        }
      }
    }
  }

  // Group by mutation kind, shuffle within each group, put preferredKind first for ink balance
  const preferred = prng.shuffle(all.filter((m) => m.kind === preferredKind));
  const others = prng.shuffle(all.filter((m) => m.kind !== preferredKind));
  return [...preferred, ...others];
}

function findSurgicalUnsatMutation(
  validProj: OrthographicProjection,
  prng: SeededPrng,
  preferredKind: MutationKind,
  allowDashed: boolean = true
): {
  mutatedProj: OrthographicProjection;
  mutation: EdgeMutation;
  globalSat: ReturnType<typeof checkGlobalSat>;
  localSat: Record<ViewKey, LocalSatResult>;
} | null {
  const candidates = generateSingleEdgeMutations(
    validProj,
    prng,
    preferredKind,
    ['FRONT', 'TOP', 'SIDE'],
    allowDashed
  );

  // Pre-verify untouched views' Local-SAT once (validProj guarantees they are SAT)
  const baseLocal: Record<ViewKey, LocalSatResult> = {
    FRONT: checkLocalSat(validProj.front, 'FRONT', validProj.sideAxis),
    TOP: checkLocalSat(validProj.top, 'TOP', validProj.sideAxis),
    SIDE: checkLocalSat(validProj.side, 'SIDE', validProj.sideAxis),
  };
  if (
    baseLocal.FRONT.status !== 'SAT' ||
    baseLocal.TOP.status !== 'SAT' ||
    baseLocal.SIDE.status !== 'SAT'
  ) {
    return null;
  }

  for (const mut of candidates) {
    const mutatedProj = applyEdgeMutation(validProj, mut);

    // Must be Local-SAT on the mutated view
    const mutatedViewMat = getViewMatrix(mutatedProj, mut.view);
    const localCheck = checkLocalSat(mutatedViewMat, mut.view, validProj.sideAxis, 200);
    if (localCheck.status !== 'SAT') continue;

    // Must be strictly Global-UNSAT across all 3 views
    const globalCheck = checkGlobalSat(
      mutatedProj.front,
      mutatedProj.top,
      mutatedProj.side,
      validProj.sideAxis,
      350
    );
    if (globalCheck.status !== 'UNSAT') continue;

    const localSat: Record<ViewKey, LocalSatResult> = {
      ...baseLocal,
      [mut.view]: localCheck,
    };

    return {
      mutatedProj,
      mutation: mut,
      globalSat: globalCheck,
      localSat,
    };
  }

  return null;
}

/**
 * RUNG 3 — FAMILY A: Counterfactual Twin Realizability (POSSIBLE vs IMPOSSIBLE).
 */
export async function compileFamilyA(config: FactoryConfig): Promise<FamilyATask> {
  const sideAxis = projectionSideAxis(config.projectionStandard);
  const gridN = config.gridN ?? defaultGridForTier(config.tier);
  const startNonce = config.subNonce ?? 0;
  const droppedAttempts: Array<{ subNonce: number; reason: string }> = [];
  const kinds: MutationKind[] = ['ADD', 'DELETE', 'SWAP'];

  for (let offset = 0; offset < MAX_SUB_NONCE_RETRIES; offset++) {
    const subNonce = startNonce + offset;
    const prng = new SeededPrng(config.seed, subNonce * 7919 + config.tier * 131 + 11);

    const solid = generateMachinableSolid({
      seed: config.seed,
      subNonce,
      tier: config.tier,
      gridN,
      sideAxis,
    });

    const projA = projectSolid(solid.voxels, sideAxis);

    // Certify Twin A: Global-SAT + independent forwardProjector cross-check + all-3 Local-SAT
    const globalSatA = checkGlobalSat(projA.front, projA.top, projA.side, sideAxis);
    if (globalSatA.status !== 'SAT') {
      droppedAttempts.push({ subNonce, reason: `TWIN_A_SOLVER_${globalSatA.status}` });
      continue;
    }
    const crossA = crossCheckWitness3View(globalSatA.witnessV, projA);
    if (!crossA) {
      throw new Error(`CRITICAL INVARIANT VIOLATION: Forward projector mismatch on Twin A witness (seed=${config.seed}, subNonce=${subNonce})`);
    }

    const localSatA: Record<ViewKey, LocalSatResult> = {
      FRONT: checkLocalSat(projA.front, 'FRONT', sideAxis),
      TOP: checkLocalSat(projA.top, 'TOP', sideAxis),
      SIDE: checkLocalSat(projA.side, 'SIDE', sideAxis),
    };
    if (
      localSatA.FRONT.status !== 'SAT' ||
      localSatA.TOP.status !== 'SAT' ||
      localSatA.SIDE.status !== 'SAT'
    ) {
      droppedAttempts.push({ subNonce, reason: 'TWIN_A_LOCAL_SAT_FAILED' });
      continue;
    }

    // Find balanced surgical single-edge mutation for Twin B, preferring a compact 2-5 edge MUS core
    const preferredKind = kinds[(config.seed + subNonce + config.tier) % 3];
    const allMuts = generateSingleEdgeMutations(projA, prng, preferredKind, ['FRONT', 'TOP', 'SIDE'], true);

    let bestChoice: {
      mutatedProj: OrthographicProjection;
      mutation: EdgeMutation;
      globalSat: ReturnType<typeof checkGlobalSat>;
      localSat: Record<ViewKey, LocalSatResult>;
      mus: ReturnType<typeof extractMUS>;
    } | null = null;

    let checkedUnsat = 0;
    for (const mut of allMuts) {
      const mutatedProj = applyEdgeMutation(projA, mut);
      const mutatedViewMat = getViewMatrix(mutatedProj, mut.view);
      const localCheck = checkLocalSat(mutatedViewMat, mut.view, sideAxis, 150);
      if (localCheck.status !== 'SAT') continue;

      const globalCheck = checkGlobalSat(
        mutatedProj.front,
        mutatedProj.top,
        mutatedProj.side,
        sideAxis,
        250
      );
      if (globalCheck.status !== 'UNSAT') continue;

      const musCand = extractMUS(
        mutatedProj.front,
        mutatedProj.top,
        mutatedProj.side,
        sideAxis,
        250,
        mut
      );
      if (musCand.musEdges.length === 0) continue;

      const choice = {
        mutatedProj,
        mutation: mut,
        globalSat: globalCheck,
        localSat: {
          ...localSatA,
          [mut.view]: localCheck,
        },
        mus: musCand,
      };

      if (!bestChoice || musCand.musEdges.length < bestChoice.mus.musEdges.length) {
        bestChoice = choice;
      }
      checkedUnsat++;
      if (musCand.musEdges.length >= 2 && musCand.musEdges.length <= 5 && musCand.isMinimalVerified) {
        break;
      }
      if (checkedUnsat >= 6) break;
    }

    if (!bestChoice) {
      droppedAttempts.push({ subNonce, reason: 'NO_SURGICAL_UNSAT_MUTATION' });
      continue;
    }

    const foundB = bestChoice;
    const mus = bestChoice.mus;

    const surgicalEdgeRef: EdgeRef = {
      view: foundB.mutation.view,
      orientation: foundB.mutation.orientation,
      r: foundB.mutation.r,
      c: foundB.mutation.c,
      state: foundB.mutation.toState,
    };

    const scanNoiseSeed = config.seed * 1000 + subNonce * 17 + config.tier;

    const renderedA = await renderOrthographicSheet({
      front: projA.front,
      top: projA.top,
      side: projA.side,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 313 + 101,
      scanNoiseSeed,
      surgicalEdge: surgicalEdgeRef,
      sheetSubtitle: '3-VIEW REALIZABILITY',
    });

    const renderedB = await renderOrthographicSheet({
      front: foundB.mutatedProj.front,
      top: foundB.mutatedProj.top,
      side: foundB.mutatedProj.side,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 313 + 202,
      scanNoiseSeed,
      surgicalEdge: surgicalEdgeRef,
      sheetSubtitle: '3-VIEW REALIZABILITY',
    });

    if (!renderedA.surgicalRoi) {
      droppedAttempts.push({ subNonce, reason: 'MISSING_SURGICAL_ROI' });
      continue;
    }

    // Module 6 strict DROP-NEVER-EDIT audit
    const { auditA, auditB, pairAudit } = auditCounterfactualTwinPair(
      renderedA,
      renderedB,
      renderedA.surgicalRoi,
      config.renderTier
    );

    if (pairAudit.status === 'DROP') {
      droppedAttempts.push({
        subNonce,
        reason: `PIXEL_AUDIT_DROP: ${pairAudit.reasonCodes.join(', ')}`,
      });
      continue;
    }

    return {
      taskFamily: 'FAMILY_A',
      rung: 3,
      seed: config.seed,
      subNonce,
      solid,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      twinA: {
        label: 'POSSIBLE',
        projection: projA,
        globalSat: globalSatA,
        localSat: localSatA,
        forwardCrossCheckPassed: crossA,
        rendered: renderedA,
        audit: auditA,
      },
      twinB: {
        label: 'IMPOSSIBLE',
        projection: foundB.mutatedProj,
        mutation: foundB.mutation,
        globalSat: foundB.globalSat,
        localSat: foundB.localSat,
        mus,
        rendered: renderedB,
        audit: auditB,
      },
      pairAudit,
      droppedAttempts,
    };
  }

  throw new Error(
    `Family A dropped after ${MAX_SUB_NONCE_RETRIES} sub-nonces: ${droppedAttempts
      .map((d) => `#${d.subNonce}:${d.reason}`)
      .join(' | ')}`
  );
}

/**
 * RUNG 3 — FAMILY B: 4-Way Missing-View Synthesis (1 Global-SAT + 3 Local-SAT/Global-UNSAT).
 */
export async function compileFamilyB(config: FactoryConfig): Promise<FamilyBTask> {
  const sideAxis = projectionSideAxis(config.projectionStandard);
  const gridN = config.gridN ?? defaultGridForTier(config.tier);
  const startNonce = config.subNonce ?? 0;

  for (let offset = 0; offset < MAX_SUB_NONCE_RETRIES; offset++) {
    const subNonce = startNonce + offset;
    const prng = new SeededPrng(config.seed, subNonce * 7919 + config.tier * 173 + 22);

    const solid = generateMachinableSolid({
      seed: config.seed,
      subNonce,
      tier: config.tier,
      gridN,
      sideAxis,
    });
    const proj = projectSolid(solid.voxels, sideAxis);

    const validGlobalSat = checkGlobalSat(proj.front, proj.top, proj.side, sideAxis);
    if (validGlobalSat.status !== 'SAT') continue;
    const validCross = crossCheckWitness3View(validGlobalSat.witnessV, proj);
    if (!validCross) {
      throw new Error(`CRITICAL INVARIANT VIOLATION: Forward projector mismatch on Family B valid option`);
    }
    const frontLocalSat = checkLocalSat(proj.front, 'FRONT', sideAxis);
    if (frontLocalSat.status !== 'SAT') continue;
    const topLocalSat = checkLocalSat(proj.top, 'TOP', sideAxis);
    if (topLocalSat.status !== 'SAT') continue;
    const validLocalSat = checkLocalSat(proj.side, 'SIDE', sideAxis);
    if (validLocalSat.status !== 'SAT') continue;

    // Collect 3 distinct Side-View distractors: each MUST be Local-SAT AND Global-UNSAT.
    // Generate plausible candidates from:
    //  (a) 2D reflections/rotations of the true Side View (structurally realistic CAD distractors)
    //  (b) Single-voxel / small-block 3D perturbations projected onto SIDE (guaranteed valid CAD views)
    //  (c) Single-edge mutations on SIDE
    const candidateSideViews: ViewEdgeMatrix[] = [];

    // (a) Horizontal flip, vertical flip, 180-deg rotation of true Side View
    const N = gridN;
    const flipH = (): ViewEdgeMatrix => ({
      gridN: N,
      hEdges: Array.from({ length: N + 1 }, (_, r) =>
        Array.from({ length: N }, (_, c) => proj.side.hEdges[r][N - 1 - c])
      ),
      vEdges: Array.from({ length: N }, (_, r) =>
        Array.from({ length: N + 1 }, (_, c) => proj.side.vEdges[r][N - c])
      ),
    });
    const flipV = (): ViewEdgeMatrix => ({
      gridN: N,
      hEdges: Array.from({ length: N + 1 }, (_, r) =>
        Array.from({ length: N }, (_, c) => proj.side.hEdges[N - r][c])
      ),
      vEdges: Array.from({ length: N }, (_, r) =>
        Array.from({ length: N + 1 }, (_, c) => proj.side.vEdges[N - 1 - r][c])
      ),
    });
    const rot180 = (): ViewEdgeMatrix => ({
      gridN: N,
      hEdges: Array.from({ length: N + 1 }, (_, r) =>
        Array.from({ length: N }, (_, c) => proj.side.hEdges[N - r][N - 1 - c])
      ),
      vEdges: Array.from({ length: N }, (_, r) =>
        Array.from({ length: N + 1 }, (_, c) => proj.side.vEdges[N - 1 - r][N - c])
      ),
    });
    candidateSideViews.push(flipH(), flipV(), rot180());

    // (b) 3D solid voxel-slice & single-voxel perturbations projected onto SIDE
    const coords: Array<[number, number, number]> = [];
    for (let x = 0; x < N; x++) {
      for (let y = 0; y < N; y++) {
        for (let z = 0; z < N; z++) {
          coords.push([x, y, z]);
        }
      }
    }
    for (const [x, y, z] of prng.shuffle(coords).slice(0, 28)) {
      const perturbed = cloneVoxels(solid.voxels);
      perturbed[x][y][z] = perturbed[x][y][z] ? 0 : 1;
      if (!isSingleConnectedComponent(perturbed)) continue;
      candidateSideViews.push(projectSingleView(perturbed, 'SIDE', sideAxis));
    }

    // (c) Single-edge mutations on SIDE
    const sideMutations = generateSingleEdgeMutations(proj, prng, 'SWAP', ['SIDE'], true);
    for (const mut of sideMutations.slice(0, 24)) {
      const candSide = cloneViewEdgeMatrix(proj.side);
      setEdgeState(candSide, mut.orientation, mut.r, mut.c, mut.toState);
      candidateSideViews.push(candSide);
    }

    const distractors: Array<{
      sideView: ViewEdgeMatrix;
      globalSat: ReturnType<typeof checkGlobalSat>;
      localSat: LocalSatResult;
    }> = [];

    for (const candSide of candidateSideViews) {
      if (distractors.length >= 3) break;
      if (viewMatricesEqual(proj.side, candSide)) continue;
      if (distractors.some((d) => viewMatricesEqual(d.sideView, candSide))) continue;

      const loc = checkLocalSat(candSide, 'SIDE', sideAxis, 180);
      if (loc.status !== 'SAT') continue;

      const glob = checkGlobalSat(proj.front, proj.top, candSide, sideAxis, 300);
      if (glob.status !== 'UNSAT') continue;

      distractors.push({ sideView: candSide, globalSat: glob, localSat: loc });
    }

    if (distractors.length < 3) continue;

    const rawEntries = [
      {
        sideView: proj.side,
        isCorrect: true,
        globalSat: validGlobalSat,
        localSat: validLocalSat,
        forwardCrossCheckPassed: validCross,
      },
      ...distractors.map((d) => ({
        sideView: d.sideView,
        isCorrect: false,
        globalSat: d.globalSat,
        localSat: d.localSat,
        forwardCrossCheckPassed: false,
      })),
    ];

    const shuffled = prng.shuffle(rawEntries);
    const labels: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
    const options: FamilyBOption[] = shuffled.map((entry, idx) => ({
      optionLabel: labels[idx],
      ...entry,
    }));
    const correctOption = options.find((o) => o.isCorrect)!.optionLabel;

    const rendered = await renderFamilyBSheet({
      front: proj.front,
      top: proj.top,
      options: options.map((o) => ({ optionLabel: o.optionLabel, sideView: o.sideView })),
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 409 + 303,
      scanNoiseSeed: config.seed * 1000 + subNonce * 29 + config.tier,
    });

    const audit = auditSingleSheet(rendered, config.renderTier);
    if (audit.status === 'DROP') continue;

    return {
      taskFamily: 'FAMILY_B',
      rung: 3,
      seed: config.seed,
      subNonce,
      solid,
      front: proj.front,
      top: proj.top,
      frontLocalSat,
      topLocalSat,
      options,
      correctOption,
      rendered,
      audit,
    };
  }

  throw new Error(`Family B failed after ${MAX_SUB_NONCE_RETRIES} sub-nonces for seed=${config.seed}`);
}

/**
 * RUNG 3 — FAMILY C (4-Edge Contradiction Localization) + RUNG 0 / CONTROL D (Single-View Perception).
 * CP-SAT proves repairing STRICTLY ONE of E1..E4 restores Global-SAT while repairing ANY of the
 * other 3 (to either alternative edge state) remains Global-UNSAT.
 * Control D reuses the EXACT SAME PNG & SHA-256 asking the exact state of E2.
 */
export async function compileFamilyCAndControlD(
  config: FactoryConfig
): Promise<{ familyC: FamilyCTask; controlD: ControlDTask }> {
  const sideAxis = projectionSideAxis(config.projectionStandard);
  const gridN = config.gridN ?? defaultGridForTier(config.tier);
  const startNonce = config.subNonce ?? 0;
  const kinds: MutationKind[] = ['SWAP', 'ADD', 'DELETE'];

  for (let offset = 0; offset < MAX_SUB_NONCE_RETRIES; offset++) {
    const subNonce = startNonce + offset;
    const prng = new SeededPrng(config.seed, subNonce * 7919 + config.tier * 211 + 33);

    const solid = generateMachinableSolid({
      seed: config.seed,
      subNonce,
      tier: config.tier,
      gridN,
      sideAxis,
    });
    const validProj = projectSolid(solid.voxels, sideAxis);

    const preferredKind = kinds[(config.seed + subNonce) % 3];
    const broken = findSurgicalUnsatMutation(validProj, prng, preferredKind, true);
    if (!broken) continue;

    const brokenEdge: EdgeRef = {
      view: broken.mutation.view,
      orientation: broken.mutation.orientation,
      r: broken.mutation.r,
      c: broken.mutation.c,
      state: broken.mutation.toState,
    };

    // Prove repairing brokenEdge restores Global-SAT (and cross-check witness!)
    const brokenRepairProofs: FamilyCCandidateProof['repairProofs'] = [];
    let brokenRepairedTo: EdgeState | undefined;
    for (const altState of ALL_STATES) {
      if (altState === brokenEdge.state) continue;
      const repairedProj = applyEdgeMutation(broken.mutatedProj, {
        ...brokenEdge,
        toState: altState,
      });
      const satRes = checkGlobalSat(
        repairedProj.front,
        repairedProj.top,
        repairedProj.side,
        sideAxis,
        300
      );
      let crossOk: boolean | undefined;
      if (satRes.status === 'SAT') {
        crossOk = crossCheckWitness3View(satRes.witnessV, repairedProj);
        if (!crossOk) {
          throw new Error('CRITICAL INVARIANT VIOLATION: Forward projector mismatch on Family C repair witness');
        }
        if (!brokenRepairedTo) brokenRepairedTo = altState;
      }
      brokenRepairProofs.push({
        candidateState: altState,
        status: satRes.status,
        solveMs: satRes.solveMs,
        forwardCrossCheckPassed: crossOk,
      });
    }
    if (!brokenRepairedTo) continue;

    // Collect candidate distractor edges across all 3 views
    const N = gridN;
    const pool: EdgeRef[] = [];
    for (const view of ['FRONT', 'TOP', 'SIDE'] as const) {
      const mat = getViewMatrix(broken.mutatedProj, view);
      for (let r = 0; r <= N; r++) {
        for (let c = 0; c < N; c++) {
          if (
            view === brokenEdge.view &&
            brokenEdge.orientation === 'H' &&
            r === brokenEdge.r &&
            c === brokenEdge.c
          ) {
            continue;
          }
          pool.push({ view, orientation: 'H', r, c, state: mat.hEdges[r][c] });
        }
      }
      for (let r = 0; r < N; r++) {
        for (let c = 0; c <= N; c++) {
          if (
            view === brokenEdge.view &&
            brokenEdge.orientation === 'V' &&
            r === brokenEdge.r &&
            c === brokenEdge.c
          ) {
            continue;
          }
          pool.push({ view, orientation: 'V', r, c, state: mat.vEdges[r][c] });
        }
      }
    }

    // Prioritize non-blank edges first (more realistic visual distractors, mixing SOLID/DASHED/BLANK)
    const nonBlankPool = prng.shuffle(pool.filter((e) => e.state !== 'BLANK'));
    const blankPool = prng.shuffle(pool.filter((e) => e.state === 'BLANK'));
    const orderedDistractorPool = [...nonBlankPool.slice(0, 28), ...blankPool.slice(0, 12)];

    const unrepairableDistractors: Array<{
      edge: EdgeRef;
      repairProofs: FamilyCCandidateProof['repairProofs'];
    }> = [];

    for (const cand of orderedDistractorPool) {
      if (unrepairableDistractors.length >= 3) break;

      // Avoid picking two adjacent edges in the exact same spot so callouts stay super legible
      const tooClose = [brokenEdge, ...unrepairableDistractors.map((d) => d.edge)].some(
        (existing) =>
          existing.view === cand.view &&
          Math.abs(existing.r - cand.r) + Math.abs(existing.c - cand.c) <= 1
      );
      if (tooClose) continue;

      // Prove BOTH alternative states remain strictly Global-UNSAT!
      const proofs: FamilyCCandidateProof['repairProofs'] = [];
      let strictlyUnrepairable = true;

      for (const altState of ALL_STATES) {
        if (altState === cand.state) continue;
        const testProj = applyEdgeMutation(broken.mutatedProj, {
          ...cand,
          toState: altState,
        });
        const satRes = checkGlobalSat(
          testProj.front,
          testProj.top,
          testProj.side,
          sideAxis,
          220
        );
        proofs.push({
          candidateState: altState,
          status: satRes.status,
          solveMs: satRes.solveMs,
        });
        if (satRes.status !== 'UNSAT') {
          strictlyUnrepairable = false;
          break;
        }
      }

      if (strictlyUnrepairable) {
        unrepairableDistractors.push({ edge: cand, repairProofs: proofs });
      }
    }

    if (unrepairableDistractors.length < 3) continue;

    const mus = extractMUS(
      broken.mutatedProj.front,
      broken.mutatedProj.top,
      broken.mutatedProj.side,
      sideAxis
    );
    if (mus.musEdges.length === 0) continue;

    const rawCandidates = prng.shuffle([
      {
        edge: brokenEdge,
        isRepairable: true,
        repairedToState: brokenRepairedTo,
        repairProofs: brokenRepairProofs,
      },
      ...unrepairableDistractors.map((d) => ({
        edge: d.edge,
        isRepairable: false,
        repairProofs: d.repairProofs,
      })),
    ]);

    const labels: Array<'E1' | 'E2' | 'E3' | 'E4'> = ['E1', 'E2', 'E3', 'E4'];
    const candidates: FamilyCCandidateProof[] = rawCandidates.map((c, idx) => ({
      label: labels[idx],
      ...c,
    }));
    const correctLabel = candidates.find((c) => c.isRepairable)!.label;

    const calloutSpecs: CalloutSpec[] = candidates.map((c) => ({
      label: c.label,
      edge: c.edge,
    }));

    const rendered = await renderOrthographicSheet({
      front: broken.mutatedProj.front,
      top: broken.mutatedProj.top,
      side: broken.mutatedProj.side,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 521 + 404,
      scanNoiseSeed: config.seed * 1000 + subNonce * 41 + config.tier,
      callouts: calloutSpecs,
      surgicalEdge: brokenEdge,
      sheetSubtitle: '4-EDGE LOCALIZATION',
    });

    const audit = auditSingleSheet(rendered, config.renderTier);
    if (audit.status === 'DROP') continue;

    const familyC: FamilyCTask = {
      taskFamily: 'FAMILY_C',
      rung: 3,
      seed: config.seed,
      subNonce,
      solid,
      brokenProjection: broken.mutatedProj,
      mutation: broken.mutation,
      globalSat: broken.globalSat,
      localSat: broken.localSat,
      mus,
      candidates,
      correctLabel,
      rendered,
      audit,
    };

    // RUNG 0 / CONTROL D: Exact same PNG & SHA-256 as Family C, verifying edge E2
    const e2Candidate = candidates.find((c) => c.label === 'E2')!;
    const controlD: ControlDTask = {
      taskFamily: 'CONTROL_D',
      rung: 0,
      seed: config.seed,
      subNonce,
      targetLabel: 'E2',
      targetEdge: e2Candidate.edge,
      groundTruthState: e2Candidate.edge.state,
      promptQuestion:
        'In this orthographic drawing, what line style is rendered at labeled edge E2: SOLID, DASHED, or BLANK?',
      sharedFamilyCSha256: rendered.sha256,
      rendered,
      audit,
    };

    return { familyC, controlD };
  }

  throw new Error(`Family C / Control D failed after ${MAX_SUB_NONCE_RETRIES} sub-nonces for seed=${config.seed}`);
}

/**
 * RUNG 1: 2-View Projective Alignment (Front + Top only, width/depth alignment, zero hidden lines).
 */
export async function compileRung1(config: FactoryConfig): Promise<Rung1Task> {
  const sideAxis = projectionSideAxis(config.projectionStandard);
  const startNonce = config.subNonce ?? 0;

  for (let offset = 0; offset < MAX_SUB_NONCE_RETRIES; offset++) {
    const subNonce = startNonce + offset;
    const prng = new SeededPrng(config.seed, subNonce * 7919 + 505);

    const solid = generateMachinableSolid({
      seed: config.seed,
      subNonce,
      tier: 1,
      gridN: 3,
      sideAxis,
      requireZeroHiddenLines: true,
    });
    const proj = projectSolid(solid.voxels, sideAxis);

    const validSat = checkGlobalSat(proj.front, proj.top, null, sideAxis);
    if (validSat.status !== 'SAT') continue;
    const crossOk = crossCheckWitness2View(validSat.witnessV, proj.front, proj.top, sideAxis);
    if (!crossOk) {
      throw new Error('CRITICAL INVARIANT VIOLATION: Forward projector mismatch on Rung 1 witness');
    }

    // Mutate 1 visible edge (SOLID <-> BLANK) on Front or Top to break 2-view width alignment while keeping Local-SAT
    const candidates = generateSingleEdgeMutations(
      proj,
      prng,
      'DELETE',
      ['FRONT', 'TOP'],
      false
    );

    let found: {
      mut: EdgeMutation;
      front: ViewEdgeMatrix;
      top: ViewEdgeMatrix;
      invalidSat: ReturnType<typeof checkGlobalSat>;
      localF: LocalSatResult;
      localT: LocalSatResult;
    } | null = null;

    for (const mut of candidates) {
      const nextFront = cloneViewEdgeMatrix(proj.front);
      const nextTop = cloneViewEdgeMatrix(proj.top);
      setEdgeState(
        mut.view === 'FRONT' ? nextFront : nextTop,
        mut.orientation,
        mut.r,
        mut.c,
        mut.toState
      );

      const localF = checkLocalSat(nextFront, 'FRONT', sideAxis, 150);
      if (localF.status !== 'SAT') continue;
      const localT = checkLocalSat(nextTop, 'TOP', sideAxis, 150);
      if (localT.status !== 'SAT') continue;

      const invSat = checkGlobalSat(nextFront, nextTop, null, sideAxis, 250);
      if (invSat.status !== 'UNSAT') continue;

      found = { mut, front: nextFront, top: nextTop, invalidSat: invSat, localF, localT };
      break;
    }

    if (!found) continue;

    const surgicalRef: EdgeRef = {
      view: found.mut.view,
      orientation: found.mut.orientation,
      r: found.mut.r,
      c: found.mut.c,
      state: found.mut.toState,
    };
    const scanSeed = config.seed * 1000 + subNonce * 53 + 1;

    const renderedValid = await renderOrthographicSheet({
      front: proj.front,
      top: proj.top,
      side: null,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 601 + 501,
      scanNoiseSeed: scanSeed,
      surgicalEdge: surgicalRef,
      sheetSubtitle: 'RUNG 1 · 2-VIEW ALIGNMENT',
    });

    const renderedInvalid = await renderOrthographicSheet({
      front: found.front,
      top: found.top,
      side: null,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 601 + 502,
      scanNoiseSeed: scanSeed,
      surgicalEdge: surgicalRef,
      sheetSubtitle: 'RUNG 1 · 2-VIEW ALIGNMENT',
    });

    if (!renderedValid.surgicalRoi) continue;
    const { pairAudit } = auditCounterfactualTwinPair(
      renderedValid,
      renderedInvalid,
      renderedValid.surgicalRoi,
      config.renderTier
    );
    if (pairAudit.status === 'DROP') continue;

    return {
      taskFamily: 'RUNG_1',
      rung: 1,
      seed: config.seed,
      subNonce,
      solid,
      validProjection: { front: proj.front, top: proj.top },
      invalidProjection: { front: found.front, top: found.top },
      mutation: found.mut,
      validSat,
      invalidSat: found.invalidSat,
      localSatInvalid: { FRONT: found.localF, TOP: found.localT },
      forwardCrossCheckPassed: crossOk,
      renderedValid,
      renderedInvalid,
      audit: pairAudit,
    };
  }

  throw new Error(`Rung 1 failed after ${MAX_SUB_NONCE_RETRIES} sub-nonces for seed=${config.seed}`);
}

/**
 * RUNG 2: Visible-Only 3-View Synthesis (Tier-1 block with strictly zero hidden lines).
 */
export async function compileRung2(config: FactoryConfig): Promise<Rung2Task> {
  const sideAxis = projectionSideAxis(config.projectionStandard);
  const startNonce = config.subNonce ?? 0;

  for (let offset = 0; offset < MAX_SUB_NONCE_RETRIES; offset++) {
    const subNonce = startNonce + offset;
    const prng = new SeededPrng(config.seed, subNonce * 7919 + 606);

    const solid = generateMachinableSolid({
      seed: config.seed,
      subNonce,
      tier: 1,
      gridN: 3,
      sideAxis,
      requireZeroHiddenLines: true,
    });
    const validProj = projectSolid(solid.voxels, sideAxis);

    const validSat = checkGlobalSat(validProj.front, validProj.top, validProj.side, sideAxis);
    if (validSat.status !== 'SAT') continue;
    const crossOk = crossCheckWitness3View(validSat.witnessV, validProj);
    if (!crossOk) {
      throw new Error('CRITICAL INVARIANT VIOLATION: Forward projector mismatch on Rung 2 witness');
    }

    // Mutate only SOLID <-> BLANK (strictly zero hidden lines in both twins)
    const found = findSurgicalUnsatMutation(validProj, prng, 'ADD', false);
    if (!found) continue;

    const surgicalRef: EdgeRef = {
      view: found.mutation.view,
      orientation: found.mutation.orientation,
      r: found.mutation.r,
      c: found.mutation.c,
      state: found.mutation.toState,
    };
    const scanSeed = config.seed * 1000 + subNonce * 67 + 2;

    const renderedValid = await renderOrthographicSheet({
      front: validProj.front,
      top: validProj.top,
      side: validProj.side,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 701 + 601,
      scanNoiseSeed: scanSeed,
      surgicalEdge: surgicalRef,
      sheetSubtitle: 'RUNG 2 · VISIBLE-ONLY 3-VIEW',
    });

    const renderedInvalid = await renderOrthographicSheet({
      front: found.mutatedProj.front,
      top: found.mutatedProj.top,
      side: found.mutatedProj.side,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 701 + 602,
      scanNoiseSeed: scanSeed,
      surgicalEdge: surgicalRef,
      sheetSubtitle: 'RUNG 2 · VISIBLE-ONLY 3-VIEW',
    });

    if (!renderedValid.surgicalRoi) continue;
    const { pairAudit } = auditCounterfactualTwinPair(
      renderedValid,
      renderedInvalid,
      renderedValid.surgicalRoi,
      config.renderTier
    );
    if (pairAudit.status === 'DROP') continue;

    return {
      taskFamily: 'RUNG_2',
      rung: 2,
      seed: config.seed,
      subNonce,
      solid,
      validProjection: validProj,
      invalidProjection: found.mutatedProj,
      mutation: found.mutation,
      validSat,
      invalidSat: found.globalSat,
      localSatInvalid: found.localSat,
      forwardCrossCheckPassed: crossOk,
      renderedValid,
      renderedInvalid,
      audit: pairAudit,
    };
  }

  throw new Error(`Rung 2 failed after ${MAX_SUB_NONCE_RETRIES} sub-nonces for seed=${config.seed}`);
}

/**
 * Compile the complete diagnostic bundle (all 4 Rungs / 6 Task Families) for a given seed & tier.
 */
export async function compileTierDiagnosticBundle(
  config: FactoryConfig
): Promise<TierDiagnosticBundle> {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const gridN = config.gridN ?? defaultGridForTier(config.tier);
  const effectiveConfig: FactoryConfig = { ...config, gridN };

  const familyA = await compileFamilyA(effectiveConfig);
  const familyB = await compileFamilyB(effectiveConfig);
  const { familyC, controlD } = await compileFamilyCAndControlD(effectiveConfig);
  const rung1 = await compileRung1(effectiveConfig);
  const rung2 = await compileRung2(effectiveConfig);

  const compileMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start;

  return {
    tier: config.tier,
    gridN,
    seed: config.seed,
    compileMs,
    familyA,
    familyB,
    familyC,
    controlD,
    rung1,
    rung2,
  };
}

/**
 * Helper: Build a deterministic CNC stepped housing candidate with occluded rear/internal relief
 * where ASME Y14.3 SOLID > DASHED precedence naturally admits >= 2 distinct 6-connected solids.
 */
function buildOccludedStepCandidate(
  N: number,
  sideAxis: SideAxisMode,
  prng: SeededPrng
): VoxelGrid {
  const V: VoxelGrid = Array.from({ length: N }, () =>
    Array.from({ length: N }, () => Array.from({ length: N }, () => 1))
  );

  // Carve deterministic front-top-side exterior reliefs so visible SOLID lines frame an interior zone
  const sideFarX = sideAxis === 'RIGHT' ? 0 : N - 1;
  const sideNearX = sideAxis === 'RIGHT' ? N - 1 : 0;
  const midX = Math.floor(N / 2);
  const midY = Math.floor(N / 2);
  const midZ = Math.floor(N / 2);

  // Corner step on front-top-side exterior (creates crisp SOLID depth steps along all 3 views)
  V[sideNearX][0][N - 1] = 0;
  if (N >= 4) {
    V[sideNearX][0][N - 2] = 0;
    V[sideNearX][1][N - 1] = 0;
  }

  // Carve an asymmetric rear-side relief + optional occluded interior pocket
  V[sideFarX][N - 1][0] = 0;
  if (prng.next() > 0.35) {
    V[midX][N - 1][0] = 0;
  }
  if (N >= 4 && prng.next() > 0.4) {
    V[sideFarX][midY][N - 1] = 0;
  }

  // Create stepped L-channels along 3 orthogonal ribs to produce rich SOLID + DASHED CAD lines
  // while leaving an occluded back-interior cell behind SOLID boundaries
  const rx = sideAxis === 'RIGHT' ? 0 : N - 1;
  const ry = N - 1;
  const rz = 0;
  if (N >= 3) {
    // Carve an outer-face step that creates a SOLID boundary masking an interior voxel
    V[midX][0][N - 1] = 0;
    V[sideNearX][midY][midZ] = 0;
    V[rx][ry][midZ] = 0;
    V[midX][ry][rz] = 0;
  }

  return V;
}

/**
 * REGIME 2 — PROVABLY AMBIGUOUS (SAT >= 2):
 * Deliberately synthesizes and formally certifies a 3-view CAD drawing that admits
 * AT LEAST TWO distinct 6-connected 3D solids (witness1 and witness2), BOTH verified
 * independently via forwardProjector.ts to cast the 100% identical 3 orthographic views.
 */
export async function compileAmbiguousTask(config: FactoryConfig): Promise<AmbiguousTask> {
  const sideAxis = projectionSideAxis(config.projectionStandard);
  const gridN = config.gridN ?? defaultGridForTier(config.tier);
  const startNonce = config.subNonce ?? 0;

  for (let offset = 0; offset < MAX_SUB_NONCE_RETRIES * 2; offset++) {
    const subNonce = startNonce + offset;
    const prng = new SeededPrng(config.seed, subNonce * 7919 + config.tier * 313 + 77);

    const solid = generateMachinableSolid({
      seed: config.seed,
      subNonce,
      tier: config.tier,
      gridN,
      sideAxis,
    });

    // Candidate voxel grids to test for genuine SAT >= 2 ambiguity:
    // 1) Base machinable CNC solid (often naturally ambiguous on 4^3 / 5^3 with hidden pockets)
    // 2) Deterministic single-voxel interior carves on base solid
    // 3) Occluded stepped CNC housing template
    const candidateGrids: VoxelGrid[] = [solid.voxels];

    // Add up to 12 interior/occluded carve mutations of solid.voxels
    const interiorCoords: Array<[number, number, number]> = [];
    for (let x = 0; x < gridN; x++) {
      for (let y = 1; y < gridN; y++) {
        for (let z = 0; z < gridN - 1; z++) {
          if (sideAxis === 'RIGHT' && x === gridN - 1) continue;
          if (sideAxis === 'LEFT' && x === 0) continue;
          interiorCoords.push([x, y, z]);
        }
      }
    }
    for (const [ix, iy, iz] of prng.shuffle(interiorCoords).slice(0, 12)) {
      const next = cloneVoxels(solid.voxels);
      next[ix][iy][iz] = next[ix][iy][iz] ? 0 : 1;
      if (isSingleConnectedComponent(next)) {
        candidateGrids.push(next);
      }
    }

    // Add deterministic occluded-step template + single-cell variants
    const templateGrid = buildOccludedStepCandidate(gridN, sideAxis, prng);
    if (isSingleConnectedComponent(templateGrid)) {
      candidateGrids.push(templateGrid);
      for (const [ix, iy, iz] of prng.shuffle(interiorCoords).slice(0, 8)) {
        const next = cloneVoxels(templateGrid);
        next[ix][iy][iz] = next[ix][iy][iz] ? 0 : 1;
        if (isSingleConnectedComponent(next)) {
          candidateGrids.push(next);
        }
      }
    }

    for (const candV of candidateGrids) {
      const proj = projectSolid(candV, sideAxis);
      const regimeProof = classifySolutionRegime(proj.front, proj.top, proj.side, sideAxis, 350);
      if (
        regimeProof.regime !== 'AMBIGUOUS' ||
        !regimeProof.witness1 ||
        !regimeProof.witness2 ||
        regimeProof.diffVoxels.length === 0
      ) {
        continue;
      }

      // Independent oracle cross-check on BOTH distinct 3D witness solids!
      const cross1 = crossCheckWitness3View(regimeProof.witness1, proj);
      const cross2 = crossCheckWitness3View(regimeProof.witness2, proj);
      if (!cross1 || !cross2) {
        throw new Error(
          `CRITICAL INVARIANT VIOLATION: Forward projector mismatch on Ambiguous witnesses (seed=${config.seed}, subNonce=${subNonce})`
        );
      }

      const localSat: Record<ViewKey, LocalSatResult> = {
        FRONT: checkLocalSat(proj.front, 'FRONT', sideAxis, 200),
        TOP: checkLocalSat(proj.top, 'TOP', sideAxis, 200),
        SIDE: checkLocalSat(proj.side, 'SIDE', sideAxis, 200),
      };
      if (
        localSat.FRONT.status !== 'SAT' ||
        localSat.TOP.status !== 'SAT' ||
        localSat.SIDE.status !== 'SAT'
      ) {
        continue;
      }

      const rendered = await renderOrthographicSheet({
        front: proj.front,
        top: proj.top,
        side: proj.side,
        projectionStandard: config.projectionStandard,
        domainSkin: config.domainSkin,
        renderTier: config.renderTier,
        uuidSeed: config.seed,
        uuidSalt: subNonce * 811 + 707,
        scanNoiseSeed: config.seed * 1000 + subNonce * 71 + config.tier,
        sheetSubtitle: '3-VIEW REGIME ANALYSIS',
      });

      const audit = auditSingleSheet(rendered, config.renderTier);
      if (audit.status === 'DROP') continue;

      return {
        taskFamily: 'FAMILY_AMBIGUOUS',
        regime: 'AMBIGUOUS',
        rung: 3,
        seed: config.seed,
        subNonce,
        solid: {
          ...solid,
          voxels: regimeProof.witness1,
        },
        projectionStandard: config.projectionStandard,
        domainSkin: config.domainSkin,
        renderTier: config.renderTier,
        projection: proj,
        regimeProof,
        witness1: regimeProof.witness1,
        witness2: regimeProof.witness2,
        diffVoxels: regimeProof.diffVoxels,
        witness1OnlyVoxels: regimeProof.witness1OnlyVoxels,
        witness2OnlyVoxels: regimeProof.witness2OnlyVoxels,
        localSat,
        bothWitnessesCrossChecked: true,
        rendered,
        audit,
      };
    }
  }

  throw new Error(
    `Ambiguous (SAT >= 2) compiler failed after ${MAX_SUB_NONCE_RETRIES * 2} sub-nonces for seed=${config.seed}`
  );
}

/**
 * REGIME 1 — UNIQUELY DETERMINABLE (SAT = 1):
 * Formally certifies via Dual-SAT blocking clause that STRICTLY ONE 6-connected
 * 3D solid satisfies all three orthographic views (zero second valid solid exists).
 */
export async function compileUniqueTask(config: FactoryConfig): Promise<UniqueTask> {
  const sideAxis = projectionSideAxis(config.projectionStandard);
  const gridN = config.gridN ?? defaultGridForTier(config.tier);
  const startNonce = config.subNonce ?? 0;

  for (let offset = 0; offset < MAX_SUB_NONCE_RETRIES * 2; offset++) {
    const subNonce = startNonce + offset;

    const solid = generateMachinableSolid({
      seed: config.seed,
      subNonce,
      tier: config.tier,
      gridN,
      sideAxis,
    });
    const proj = projectSolid(solid.voxels, sideAxis);

    const regimeProof = classifySolutionRegime(proj.front, proj.top, proj.side, sideAxis, 350);
    if (regimeProof.regime !== 'UNIQUE' || !regimeProof.witness1) {
      continue;
    }

    const cross1 = crossCheckWitness3View(regimeProof.witness1, proj);
    if (!cross1) {
      throw new Error(
        `CRITICAL INVARIANT VIOLATION: Forward projector mismatch on Unique witness (seed=${config.seed}, subNonce=${subNonce})`
      );
    }

    const localSat: Record<ViewKey, LocalSatResult> = {
      FRONT: checkLocalSat(proj.front, 'FRONT', sideAxis, 200),
      TOP: checkLocalSat(proj.top, 'TOP', sideAxis, 200),
      SIDE: checkLocalSat(proj.side, 'SIDE', sideAxis, 200),
    };
    if (
      localSat.FRONT.status !== 'SAT' ||
      localSat.TOP.status !== 'SAT' ||
      localSat.SIDE.status !== 'SAT'
    ) {
      continue;
    }

    const rendered = await renderOrthographicSheet({
      front: proj.front,
      top: proj.top,
      side: proj.side,
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      uuidSeed: config.seed,
      uuidSalt: subNonce * 823 + 808,
      scanNoiseSeed: config.seed * 1000 + subNonce * 83 + config.tier,
      sheetSubtitle: '3-VIEW REGIME ANALYSIS',
    });

    const audit = auditSingleSheet(rendered, config.renderTier);
    if (audit.status === 'DROP') continue;

    return {
      taskFamily: 'FAMILY_UNIQUE',
      regime: 'UNIQUE',
      rung: 3,
      seed: config.seed,
      subNonce,
      solid: {
        ...solid,
        voxels: regimeProof.witness1,
      },
      projectionStandard: config.projectionStandard,
      domainSkin: config.domainSkin,
      renderTier: config.renderTier,
      projection: proj,
      regimeProof,
      witness1: regimeProof.witness1,
      localSat,
      forwardCrossCheckPassed: true,
      rendered,
      audit,
    };
  }

  throw new Error(
    `Unique (SAT = 1) compiler failed after ${MAX_SUB_NONCE_RETRIES * 2} sub-nonces for seed=${config.seed}`
  );
}
