import type {
  DifficultyTier,
  DomainSkin,
  EdgeOrientation,
  EdgeState,
  ProjectionStandard,
  ViewKey,
} from '../engine/types.ts';
import type { EvalRecord } from './eval.ts';

export interface VerifyActionProposed {
  perceivedEdgeStyle?: EdgeState;
  suspectedView?: ViewKey;
  proposedEdgeId?: string;
  proposedRepairStyle?: EdgeState;
}

export interface VerifyActionRequest {
  seed: number;
  config: {
    tier: DifficultyTier;
    projectionStandard: ProjectionStandard;
    domainSkin: DomainSkin;
  };
  proposedAction?: VerifyActionProposed;
}

export interface MusEdgeDescriptor {
  edgeId: string;
  view: ViewKey;
  orientation: EdgeOrientation;
  r: number;
  c: number;
  state: EdgeState;
}

export interface VerifyActionResponse {
  seed: number;
  tier: DifficultyTier;
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
  task_context: {
    corrupted_edge_id: string;
    corrupted_view: ViewKey;
    rendered_edge_style: EdgeState;
    repaired_edge_style: EdgeState;
    candidate_edge_ids: string[];
    global_sat_before: 'UNSAT';
    repair_restored_global_sat: boolean;
    proposed_edge_in_mus: boolean;
  };
  rewards: {
    perception_reward: number;
    view_localization_reward: number;
    causal_proof_reward: number;
    total_reward: number;
  };
  solver_latency_ms: number;
  mus_edges: MusEdgeDescriptor[];
  mus_explanation: string;
  verified_at_iso: string;
}

export interface GateThresholds {
  minRung0ComponentPass: number;
  minRung3StrictTwinAcc: number;
  maxMirageRate: number;
}

export interface GateModelRequest {
  modelId?: string;
  thresholds: GateThresholds;
  records: EvalRecord[];
}

export type GateDecision = 'PASS' | 'CONDITIONAL' | 'BLOCK';

export interface GateCheckResult {
  id: 'RUNG0_COMPONENT' | 'RUNG3_STRICT_TWIN' | 'MIRAGE_RATE';
  label: string;
  actual: number | null;
  threshold: number;
  comparator: '>=' | '<=';
  passed: boolean;
  status: 'PASS' | 'FAIL' | 'INSUFFICIENT_DATA';
}

export interface ModelGatePassport {
  modelId: string;
  provider: string;
  decision: GateDecision;
  evaluatedTasks: number;
  metrics: {
    rung0ComponentPass: number | null;
    rung3StrictTwinAcc: number | null;
    mirageRate: number | null;
    blindControlAcc: number | null;
    singleImageAcc: number | null;
  };
  checks: GateCheckResult[];
  summary: string;
}

export interface ReleasePassportResponse {
  passportId: string;
  schemaVersion: 'ortho-sat-gate-v1';
  generatedAtIso: string;
  zeroPiiVerified: true;
  overallDecision: GateDecision;
  thresholds: GateThresholds;
  models: ModelGatePassport[];
  junitXml: string;
  passportSha256: string;
}

export interface BatchAuditReport {
  schemaVersion: 'ortho-sat-batch-v2';
  baseSeed: number;
  requestedTaskCount: number;
  acceptedCount: number;
  droppedCount: number;
  dropReasons: Array<{ seed: number; family: string; reason: string }>;
  compileMs: number;
  manifestSha256: string;
  classBalance: {
    possibleCount: number;
    impossibleCount: number;
    possiblePct: number;
    impossiblePct: number;
    balancedPass: boolean;
  };
  familyBDistribution: Record<'A' | 'B' | 'C' | 'D', number>;
  familyCDistribution: Record<'E1' | 'E2' | 'E3' | 'E4', number>;
  inkDensityCorrelation: {
    pearsonR: number;
    sampleSize: number;
    passed: boolean;
  };
  edgeCountCorrelation: {
    pearsonR: number;
    sampleSize: number;
    passed: boolean;
  };
  metadataLeakCount: number;
  imageChecksums: Array<{
    uuidFilename: string;
    taskId: string;
    sha256: string;
  }>;
}
