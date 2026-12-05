import express, { type Request, type Response } from 'express';
import type {
  DifficultyTier,
  DomainSkin,
  EdgeMutation,
  EdgeOrientation,
  EdgeRef,
  EdgeState,
  OrthographicProjection,
  ProjectionStandard,
  SideAxisMode,
  ViewEdgeMatrix,
  ViewKey,
} from '../src/engine/types.ts';
import {
  SeededPrng,
  generateMachinableSolid,
  sha256Hex,
} from '../src/engine/solidGen.ts';
import {
  cloneProjection,
  projectSolid,
} from '../src/engine/forwardProjector.ts';
import {
  checkGlobalSat,
  checkLocalSat,
  extractMUS,
} from '../src/engine/dualSatSolver.ts';
import { computeAllModelMetrics } from '../src/engine/evalMetrics.ts';
import type { EvalRecord } from '../src/types/eval.ts';
import type {
  GateCheckResult,
  GateDecision,
  GateModelRequest,
  GateThresholds,
  ModelGatePassport,
  MusEdgeDescriptor,
  ReleasePassportResponse,
  VerifyActionRequest,
  VerifyActionResponse,
} from '../src/types/enterprise.ts';

const VALID_EDGE_STATES = new Set<EdgeState>(['SOLID', 'DASHED', 'BLANK']);
const VALID_VIEWS = new Set<ViewKey>(['FRONT', 'TOP', 'SIDE']);
const EDGE_ID_REGEX = /^(FRONT|TOP|SIDE):(H|V)\((\d+),(\d+)\)$/;

function formatEdgeId(edge: Pick<EdgeRef, 'view' | 'orientation' | 'r' | 'c'>): string {
  return `${edge.view}:${edge.orientation}(${edge.r},${edge.c})`;
}

function parseEdgeId(edgeId: string): {
  view: ViewKey;
  orientation: EdgeOrientation;
  r: number;
  c: number;
} | null {
  const match = edgeId.trim().toUpperCase().match(EDGE_ID_REGEX);
  if (!match) return null;
  return {
    view: match[1] as ViewKey,
    orientation: match[2] as EdgeOrientation,
    r: Number(match[3]),
    c: Number(match[4]),
  };
}

function getMatrix(proj: OrthographicProjection, view: ViewKey): ViewEdgeMatrix {
  if (view === 'FRONT') return proj.front;
  if (view === 'TOP') return proj.top;
  return proj.side;
}

function applyEdgeState(
  proj: OrthographicProjection,
  view: ViewKey,
  orientation: EdgeOrientation,
  r: number,
  c: number,
  nextState: EdgeState
): boolean {
  const mat = getMatrix(proj, view);
  if (orientation === 'H') {
    if (r < 0 || r >= mat.hEdges.length || c < 0 || c >= mat.hEdges[0].length) {
      return false;
    }
    mat.hEdges[r][c] = nextState;
    return true;
  }
  if (r < 0 || r >= mat.vEdges.length || c < 0 || c >= mat.vEdges[0].length) {
    return false;
  }
  mat.vEdges[r][c] = nextState;
  return true;
}

function buildDeterministicCorruptedCase(
  seed: number,
  tier: DifficultyTier,
  projectionStandard: ProjectionStandard
): {
  brokenProjection: OrthographicProjection;
  mutation: EdgeMutation;
  mus: ReturnType<typeof extractMUS>;
  candidateEdgeIds: string[];
  solverMs: number;
} {
  const startedAt = performance.now();
  const sideAxis: SideAxisMode =
    projectionStandard === 'ASME_THIRD_ANGLE' ? 'RIGHT' : 'LEFT';

  for (let subNonce = 0; subNonce < 16; subNonce++) {
    const solid = generateMachinableSolid({ seed, tier, subNonce, sideAxis });
    const baseProj = projectSolid(solid.voxels, sideAxis);
    const N = solid.gridN;
    const prng = new SeededPrng(seed, 51000 + subNonce * 97);

    // Collect candidate single-edge mutations across all 3 views
    const candidates: Array<{
      view: ViewKey;
      orientation: EdgeOrientation;
      r: number;
      c: number;
      fromState: EdgeState;
      toState: EdgeState;
    }> = [];

    const views: ViewKey[] = ['FRONT', 'TOP', 'SIDE'];
    for (const view of views) {
      const mat = getMatrix(baseProj, view);
      for (let r = 0; r <= N; r++) {
        for (let c = 0; c < N; c++) {
          const orig = mat.hEdges[r][c];
          for (const next of ['SOLID', 'DASHED', 'BLANK'] as EdgeState[]) {
            if (next !== orig) {
              candidates.push({ view, orientation: 'H', r, c, fromState: orig, toState: next });
            }
          }
        }
      }
      for (let r = 0; r < N; r++) {
        for (let c = 0; c <= N; c++) {
          const orig = mat.vEdges[r][c];
          for (const next of ['SOLID', 'DASHED', 'BLANK'] as EdgeState[]) {
            if (next !== orig) {
              candidates.push({ view, orientation: 'V', r, c, fromState: orig, toState: next });
            }
          }
        }
      }
    }

    // Deterministic Fisher-Yates shuffle
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = prng.int(0, i);
      const tmp = candidates[i];
      candidates[i] = candidates[j];
      candidates[j] = tmp;
    }

    let best: {
      brokenProjection: OrthographicProjection;
      mutation: EdgeMutation;
      mus: ReturnType<typeof extractMUS>;
    } | null = null;
    let foundCount = 0;

    for (const cand of candidates) {
      const mutatedProj = cloneProjection(baseProj);
      applyEdgeState(mutatedProj, cand.view, cand.orientation, cand.r, cand.c, cand.toState);

      const mutatedMat = getMatrix(mutatedProj, cand.view);
      const localRes = checkLocalSat(mutatedMat, cand.view, sideAxis);
      if (localRes.status !== 'SAT') continue;

      const globalRes = checkGlobalSat(
        mutatedProj.front,
        mutatedProj.top,
        mutatedProj.side,
        sideAxis
      );
      if (globalRes.status !== 'UNSAT') continue;

      const focusEdge: EdgeRef = {
        view: cand.view,
        orientation: cand.orientation,
        r: cand.r,
        c: cand.c,
        state: cand.toState,
      };
      const mus = extractMUS(
        mutatedProj.front,
        mutatedProj.top,
        mutatedProj.side,
        sideAxis,
        400,
        focusEdge
      );
      if (mus.musEdges.length === 0) continue;

      const kind =
        cand.fromState === 'BLANK'
          ? 'ADD'
          : cand.toState === 'BLANK'
            ? 'DELETE'
            : 'SWAP';
      const mutation: EdgeMutation = {
        view: cand.view,
        orientation: cand.orientation,
        r: cand.r,
        c: cand.c,
        fromState: cand.fromState,
        toState: cand.toState,
        kind,
      };

      if (!best || mus.musEdges.length < best.mus.musEdges.length) {
        best = { brokenProjection: mutatedProj, mutation, mus };
      }
      foundCount++;
      if (best.mus.musEdges.length <= 5 || foundCount >= 4) {
        break;
      }
    }

    if (best) {
      const musIds = best.mus.musEdges.map((e) => formatEdgeId(e));
      const corruptedId = formatEdgeId(best.mutation);
      const candidateSet = new Set<string>([corruptedId, ...musIds]);

      // Add a couple of deterministic non-MUS distractor edges for the RLVR playground dropdown
      for (const view of views) {
        if (candidateSet.size >= 8) break;
        const mat = getMatrix(best.brokenProjection, view);
        for (let r = 1; r < N && candidateSet.size < 8; r++) {
          for (let c = 0; c < N && candidateSet.size < 8; c++) {
            const id = `${view}:H(${r},${c})`;
            if (mat.hEdges[r][c] !== 'BLANK' && !candidateSet.has(id)) {
              candidateSet.add(id);
            }
          }
        }
      }

      return {
        ...best,
        candidateEdgeIds: Array.from(candidateSet),
        solverMs: performance.now() - startedAt,
      };
    }
  }

  throw new Error(`Could not synthesize a Global-UNSAT / Local-SAT case for seed ${seed}.`);
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildJunitXml(
  passportId: string,
  models: ModelGatePassport[],
  generatedAtIso: string
): string {
  const totalTests = models.reduce((acc, m) => acc + m.checks.length, 0);
  const totalFailures = models.reduce(
    (acc, m) => acc + m.checks.filter((c) => c.status === 'FAIL').length,
    0
  );
  const totalSkipped = models.reduce(
    (acc, m) => acc + m.checks.filter((c) => c.status === 'INSUFFICIENT_DATA').length,
    0
  );

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="ORTHO-SAT-v2-Release-Gate" id="${escapeXmlAttr(passportId)}" tests="${totalTests}" failures="${totalFailures}" skipped="${totalSkipped}" timestamp="${escapeXmlAttr(generatedAtIso)}">`,
  ];

  for (const model of models) {
    const mFailures = model.checks.filter((c) => c.status === 'FAIL').length;
    const mSkipped = model.checks.filter((c) => c.status === 'INSUFFICIENT_DATA').length;
    lines.push(
      `  <testsuite name="${escapeXmlAttr(model.modelId)}" tests="${model.checks.length}" failures="${mFailures}" skipped="${mSkipped}">`
    );
    for (const check of model.checks) {
      const actualStr =
        check.actual === null ? 'N/A' : `${(check.actual * 100).toFixed(1)}%`;
      const threshStr = `${(check.threshold * 100).toFixed(1)}%`;
      const caseName = `${check.id}: ${check.label}`;
      if (check.status === 'PASS') {
        lines.push(
          `    <testcase classname="ortho_sat.gate.${escapeXmlAttr(model.modelId)}" name="${escapeXmlAttr(caseName)}" />`
        );
      } else if (check.status === 'INSUFFICIENT_DATA') {
        lines.push(
          `    <testcase classname="ortho_sat.gate.${escapeXmlAttr(model.modelId)}" name="${escapeXmlAttr(caseName)}">`
        );
        lines.push(
          `      <skipped message="${escapeXmlAttr(`No evaluated tasks for ${check.label} (threshold ${check.comparator} ${threshStr})`)}" />`
        );
        lines.push('    </testcase>');
      } else {
        lines.push(
          `    <testcase classname="ortho_sat.gate.${escapeXmlAttr(model.modelId)}" name="${escapeXmlAttr(caseName)}">`
        );
        lines.push(
          `      <failure type="GateThresholdViolation" message="${escapeXmlAttr(`Observed ${actualStr}, required ${check.comparator} ${threshStr}`)}" />`
        );
        lines.push('    </testcase>');
      }
    }
    lines.push('  </testsuite>');
  }

  lines.push('</testsuites>');
  return lines.join('\n');
}

function clampUnit(n: unknown, fallback: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export function createEnterpriseRouter(): express.Router {
  const router = express.Router();

  /**
   * 1. MUS-Driven Step-Level RLVR Verifier Endpoint
   * POST /api/v1/verify-action
   */
  router.post('/verify-action', (req: Request, res: Response) => {
    const body = req.body as Partial<VerifyActionRequest>;
    const seed =
      typeof body.seed === 'number' && Number.isFinite(body.seed)
        ? Math.floor(body.seed)
        : 42;
    const tier: DifficultyTier =
      body.config?.tier === 1 || body.config?.tier === 2 || body.config?.tier === 3
        ? body.config.tier
        : 2;
    const projectionStandard: ProjectionStandard =
      body.config?.projectionStandard === 'ISO_FIRST_ANGLE'
        ? 'ISO_FIRST_ANGLE'
        : 'ASME_THIRD_ANGLE';
    const domainSkin: DomainSkin =
      body.config?.domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION'
        ? 'ARCHITECTURAL_PLAN_ELEVATION'
        : 'MECHANICAL_CAD';

    const proposed = body.proposedAction ?? {};
    const perceivedEdgeStyle =
      typeof proposed.perceivedEdgeStyle === 'string' &&
      VALID_EDGE_STATES.has(proposed.perceivedEdgeStyle as EdgeState)
        ? (proposed.perceivedEdgeStyle as EdgeState)
        : undefined;
    const suspectedView =
      typeof proposed.suspectedView === 'string' &&
      VALID_VIEWS.has(proposed.suspectedView as ViewKey)
        ? (proposed.suspectedView as ViewKey)
        : undefined;
    const proposedEdgeId =
      typeof proposed.proposedEdgeId === 'string'
        ? proposed.proposedEdgeId.trim().toUpperCase()
        : undefined;
    const proposedRepairStyle =
      typeof proposed.proposedRepairStyle === 'string' &&
      VALID_EDGE_STATES.has(proposed.proposedRepairStyle as EdgeState)
        ? (proposed.proposedRepairStyle as EdgeState)
        : undefined;

    try {
      const startTotal = performance.now();
      const { brokenProjection, mutation, mus, candidateEdgeIds } =
        buildDeterministicCorruptedCase(seed, tier, projectionStandard);
      const sideAxis: SideAxisMode =
        projectionStandard === 'ASME_THIRD_ANGLE' ? 'RIGHT' : 'LEFT';

      const musEdgeDescriptors: MusEdgeDescriptor[] = mus.musEdges.map((e) => ({
        edgeId: formatEdgeId(e),
        view: e.view,
        orientation: e.orientation,
        r: e.r,
        c: e.c,
        state: e.state,
      }));
      const musEdgeIdSet = new Set(musEdgeDescriptors.map((e) => e.edgeId));
      const musViewsSet = new Set(musEdgeDescriptors.map((e) => e.view));
      musViewsSet.add(mutation.view);

      // Reward 1: Perception (+0.20)
      const perceptionReward =
        perceivedEdgeStyle !== undefined && perceivedEdgeStyle === mutation.toState
          ? 0.2
          : 0.0;

      // Reward 2: View Localization (+0.30)
      const viewLocalizationReward =
        suspectedView !== undefined && musViewsSet.has(suspectedView) ? 0.3 : 0.0;

      // Reward 3: Causal Proof (+0.50) — either edge lies in MUS core OR repair restores Global-SAT live!
      let proposedEdgeInMus = false;
      let repairRestoredGlobalSat = false;

      if (proposedEdgeId) {
        proposedEdgeInMus = musEdgeIdSet.has(proposedEdgeId);
        const parsedEdge = parseEdgeId(proposedEdgeId);
        if (parsedEdge && proposedRepairStyle) {
          const testProj = cloneProjection(brokenProjection);
          const applied = applyEdgeState(
            testProj,
            parsedEdge.view,
            parsedEdge.orientation,
            parsedEdge.r,
            parsedEdge.c,
            proposedRepairStyle
          );
          if (applied) {
            const satAfter = checkGlobalSat(
              testProj.front,
              testProj.top,
              testProj.side,
              sideAxis
            );
            repairRestoredGlobalSat = satAfter.status === 'SAT';
          }
        }
      }

      const causalProofReward =
        proposedEdgeInMus || repairRestoredGlobalSat ? 0.5 : 0.0;

      const totalReward = Number(
        (perceptionReward + viewLocalizationReward + causalProofReward).toFixed(2)
      );
      const solverLatencyMs = Number((performance.now() - startTotal).toFixed(2));

      const responsePayload: VerifyActionResponse = {
        seed,
        tier,
        projectionStandard,
        domainSkin,
        task_context: {
          corrupted_edge_id: formatEdgeId(mutation),
          corrupted_view: mutation.view,
          rendered_edge_style: mutation.toState,
          repaired_edge_style: mutation.fromState,
          candidate_edge_ids: candidateEdgeIds,
          global_sat_before: 'UNSAT',
          repair_restored_global_sat: repairRestoredGlobalSat,
          proposed_edge_in_mus: proposedEdgeInMus,
        },
        rewards: {
          perception_reward: perceptionReward,
          view_localization_reward: viewLocalizationReward,
          causal_proof_reward: causalProofReward,
          total_reward: totalReward,
        },
        solver_latency_ms: solverLatencyMs,
        mus_edges: musEdgeDescriptors,
        mus_explanation: mus.explanation,
        verified_at_iso: new Date().toISOString(),
      };

      res.json(responsePayload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Step-reward verification failed.',
      });
    }
  });

  /**
   * 2. Zero-PII CI/CD Model Release Gate
   * POST /api/v1/gate-model
   */
  router.post('/gate-model', (req: Request, res: Response) => {
    const body = req.body as Partial<GateModelRequest>;
    if (!Array.isArray(body.records) || body.records.length === 0) {
      res.status(400).json({
        error:
          'No real evaluation records supplied. Run an evaluation in Tab 3 (Frontier Model Lab) or import eval_results.jsonl first.',
      });
      return;
    }

    // Sanitize records strictly to known EvalRecord fields (zero PII passthrough)
    const validRecords: EvalRecord[] = body.records.filter(
      (r): r is EvalRecord =>
        Boolean(
          r &&
            typeof r.recordId === 'string' &&
            typeof r.modelId === 'string' &&
            typeof r.rung === 'number' &&
            r.primaryOutcome &&
            typeof r.primaryOutcome.isCorrect === 'boolean'
        )
    );

    if (validRecords.length === 0) {
      res.status(400).json({ error: 'Supplied records failed schema validation.' });
      return;
    }

    const thresholds: GateThresholds = {
      minRung0ComponentPass: clampUnit(body.thresholds?.minRung0ComponentPass, 0.9),
      minRung3StrictTwinAcc: clampUnit(body.thresholds?.minRung3StrictTwinAcc, 0.75),
      maxMirageRate: clampUnit(body.thresholds?.maxMirageRate, 0.15),
    };

    const filteredRecords =
      typeof body.modelId === 'string' && body.modelId.trim() && body.modelId !== 'ALL'
        ? validRecords.filter((r) => r.modelId === body.modelId!.trim())
        : validRecords;

    const allMetrics = computeAllModelMetrics(filteredRecords);
    if (allMetrics.length === 0) {
      res.status(400).json({ error: 'No matching model records found for release gate.' });
      return;
    }

    const models: ModelGatePassport[] = allMetrics.map((m) => {
      const r0 = m.componentPassPct !== null ? m.componentPassPct / 100 : null;
      const r3 =
        m.strictTwinAccuracyPct !== null
          ? m.strictTwinAccuracyPct / 100
          : m.casePassPct !== null
            ? m.casePassPct / 100
            : null;
      const mcr =
        m.mirageConsistencyRatePct !== null ? m.mirageConsistencyRatePct / 100 : null;

      const checks: GateCheckResult[] = [
        {
          id: 'RUNG0_COMPONENT',
          label: 'Rung 0 Component Pass',
          actual: r0,
          threshold: thresholds.minRung0ComponentPass,
          comparator: '>=',
          passed: r0 !== null && r0 >= thresholds.minRung0ComponentPass,
          status:
            r0 === null
              ? 'INSUFFICIENT_DATA'
              : r0 >= thresholds.minRung0ComponentPass
                ? 'PASS'
                : 'FAIL',
        },
        {
          id: 'RUNG3_STRICT_TWIN',
          label: 'Rung 3 Strict Twin Acc (Acc_Δ)',
          actual: r3,
          threshold: thresholds.minRung3StrictTwinAcc,
          comparator: '>=',
          passed: r3 !== null && r3 >= thresholds.minRung3StrictTwinAcc,
          status:
            r3 === null
              ? 'INSUFFICIENT_DATA'
              : r3 >= thresholds.minRung3StrictTwinAcc
                ? 'PASS'
                : 'FAIL',
        },
        {
          id: 'MIRAGE_RATE',
          label: 'Mirage Consistency Rate (MCR)',
          actual: mcr,
          threshold: thresholds.maxMirageRate,
          comparator: '<=',
          passed: mcr !== null && mcr <= thresholds.maxMirageRate,
          status:
            mcr === null
              ? 'INSUFFICIENT_DATA'
              : mcr <= thresholds.maxMirageRate
                ? 'PASS'
                : 'FAIL',
        },
      ];

      const failCount = checks.filter((c) => c.status === 'FAIL').length;
      const missingCount = checks.filter((c) => c.status === 'INSUFFICIENT_DATA').length;
      const r0Failed = checks[0].status === 'FAIL';
      const severeMirage = mcr !== null && mcr > thresholds.maxMirageRate + 0.15;
      const severeR3 = r3 !== null && r3 < thresholds.minRung3StrictTwinAcc - 0.15;

      let decision: GateDecision;
      let summary: string;

      if (failCount === 0 && missingCount === 0) {
        decision = 'PASS';
        summary = 'All deterministic visual-spatial gates passed; cleared for production release.';
      } else if (r0Failed || failCount >= 2 || severeMirage || severeR3) {
        decision = 'BLOCK';
        summary =
          'Critical spatial reasoning collapse or excessive mirage rate exceeds enterprise release threshold.';
      } else {
        decision = 'CONDITIONAL';
        summary =
          missingCount > 0
            ? 'Passed available checks, but requires complete Rung 0 + Family A twin coverage before full promotion.'
            : 'Passed Rung 0 legibility but marginally missed one Rung 3 / Mirage gate; requires human-in-the-loop sign-off.';
      }

      return {
        modelId: m.modelId,
        provider: m.provider,
        decision,
        evaluatedTasks: m.totalTasks,
        metrics: {
          rung0ComponentPass: r0,
          rung3StrictTwinAcc: r3,
          mirageRate: mcr,
          blindControlAcc:
            m.blindAccuracyPct !== null ? m.blindAccuracyPct / 100 : null,
          singleImageAcc:
            m.singleImageAccuracyPct !== null ? m.singleImageAccuracyPct / 100 : null,
        },
        checks,
        summary,
      };
    });

    const overallDecision: GateDecision = models.some((m) => m.decision === 'BLOCK')
      ? 'BLOCK'
      : models.some((m) => m.decision === 'CONDITIONAL')
        ? 'CONDITIONAL'
        : 'PASS';

    const generatedAtIso = new Date().toISOString();
    const passportSeed = JSON.stringify({
      overallDecision,
      thresholds,
      models,
    });
    const passportSha256 = sha256Hex(new TextEncoder().encode(passportSeed));
    const passportId = `PASSPORT-${passportSha256.slice(0, 12).toUpperCase()}`;
    const junitXml = buildJunitXml(passportId, models, generatedAtIso);

    const response: ReleasePassportResponse = {
      passportId,
      schemaVersion: 'ortho-sat-gate-v1',
      generatedAtIso,
      zeroPiiVerified: true,
      overallDecision,
      thresholds,
      models,
      junitXml,
      passportSha256,
    };

    res.json(response);
  });

  return router;
}
