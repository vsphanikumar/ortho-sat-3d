export type GridSize = 3 | 4 | 5;
export type DifficultyTier = 1 | 2 | 3;
export type EdgeState = 'SOLID' | 'DASHED' | 'BLANK';
export type ViewKey = 'FRONT' | 'TOP' | 'SIDE';
export type SideAxisMode = 'RIGHT' | 'LEFT';
export type EdgeOrientation = 'H' | 'V';

export type ProjectionStandard = 'ASME_THIRD_ANGLE' | 'ISO_FIRST_ANGLE';
export type DomainSkin = 'MECHANICAL_CAD' | 'ARCHITECTURAL_PLAN_ELEVATION';
export type RenderTier = 'CLEAN_CAD_LIGHT' | 'CLEAN_CAD_DARK' | 'FIELD_SCAN';

export type CncFeatureType =
  | 'CORNER_STEP'
  | 'L_NOTCH'
  | 'THROUGH_SLOT'
  | 'REAR_STEP'
  | 'ASYMMETRIC_CUTOUT'
  | 'BLIND_INTERNAL_POCKET'
  | 'OVERHANG_CUT'
  | 'THROUGH_BORE'
  | 'T_BRIDGE';

export interface CncFeatureRecord {
  type: CncFeatureType;
  bounds: {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    z0: number;
    z1: number;
  };
  voxelsRemoved: number;
  description: string;
}

/**
 * Voxel grid V[x][y][z] in {0, 1}
 * x in [0..N-1] (Left -> Right)
 * y in [0..N-1] (Front -> Back)
 * z in [0..N-1] (Bottom -> Top)
 */
export type VoxelGrid = number[][][];

export interface GeneratedSolid {
  gridN: GridSize;
  tier: DifficultyTier;
  seed: number;
  subNonce: number;
  voxels: VoxelGrid;
  solidVoxelCount: number;
  features: CncFeatureRecord[];
  sha256: string;
  hiddenLineSegments: number;
  dashedUnitEdges: number;
  invariants: {
    singleConnectedComponent: boolean;
    touchesAllSixFaces: boolean;
  };
}

/**
 * 2D orthographic view edge matrices.
 * Screen coordinate orientation:
 *   col in [0..N-1] Left -> Right
 *   row in [0..N-1] Top -> Bottom
 * hEdges: (N+1) x N — horizontal edge between row (r-1) and row r at column c.
 * vEdges: N x (N+1) — vertical edge between col (c-1) and col c at row r.
 */
export interface ViewEdgeMatrix {
  gridN: GridSize;
  hEdges: EdgeState[][];
  vEdges: EdgeState[][];
}

export interface OrthographicProjection {
  gridN: GridSize;
  sideAxis: SideAxisMode;
  front: ViewEdgeMatrix;
  top: ViewEdgeMatrix;
  side: ViewEdgeMatrix;
}

export interface EdgeRef {
  view: ViewKey;
  orientation: EdgeOrientation;
  r: number;
  c: number;
  state: EdgeState;
}

export type SatStatus = 'SAT' | 'UNSAT' | 'TIMEOUT';

export interface GlobalSatResult {
  status: SatStatus;
  witnessV?: VoxelGrid;
  solveMs: number;
  lazyCutIterations: number;
  propagatedFixedVoxels: number;
  equivalenceClasses: number;
}

export interface LocalSatResult {
  axis: ViewKey;
  sideAxis: SideAxisMode;
  status: SatStatus;
  witnessV?: VoxelGrid;
  solveMs: number;
}

/**
 * Three-Regime Dual-SAT Solution Classification:
 * - UNIQUE (SAT = 1): Exactly one 6-connected 3D solid produces the 3 orthographic views.
 * - AMBIGUOUS (SAT >= 2): At least two distinct 6-connected 3D solids produce the exact same 3 views.
 * - UNSAT (SAT = 0): Zero 6-connected 3D solids satisfy all 3 views simultaneously.
 */
export type SolutionRegime = 'UNIQUE' | 'AMBIGUOUS' | 'UNSAT' | 'TIMEOUT';

export interface RegimeClassificationResult {
  regime: SolutionRegime;
  /** 0 for UNSAT, 1 for UNIQUE, >=2 for AMBIGUOUS */
  solutionCountLowerBound: 0 | 1 | 2;
  witness1?: VoxelGrid;
  witness2?: VoxelGrid;
  /** Exact 3D voxel coordinates where witness1 and witness2 differ (non-empty iff AMBIGUOUS) */
  diffVoxels: Array<[number, number, number]>;
  /** Voxels present in witness1 only (1 in W1, 0 in W2) */
  witness1OnlyVoxels: Array<[number, number, number]>;
  /** Voxels present in witness2 only (0 in W1, 1 in W2) */
  witness2OnlyVoxels: Array<[number, number, number]>;
  firstSat: GlobalSatResult;
  secondSat?: GlobalSatResult;
  solveMs: number;
}

export interface ConflictingRay {
  view: ViewKey;
  col: number;
  row: number;
  voxels: Array<[number, number, number]>;
}

export interface MusExtractionResult {
  musEdges: EdgeRef[];
  visualHullVoxels: Array<[number, number, number]>;
  visualHullCount: number;
  conflictingRays: ConflictingRay[];
  conflictingIntersectionVoxels: Array<[number, number, number]>;
  explanation: string;
  solveMs: number;
  satCalls: number;
  isMinimalVerified: boolean;
}

export type MutationKind = 'ADD' | 'DELETE' | 'SWAP';

export interface EdgeMutation {
  view: ViewKey;
  orientation: EdgeOrientation;
  r: number;
  c: number;
  fromState: EdgeState;
  toState: EdgeState;
  kind: MutationKind;
}

export interface FactoryConfig {
  seed: number;
  subNonce?: number;
  tier: DifficultyTier;
  gridN?: GridSize;
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
  renderTier: RenderTier;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EdgeGeometryBox {
  view: ViewKey;
  orientation: EdgeOrientation;
  r: number;
  c: number;
  state: EdgeState;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  roi: PixelRect;
}

export interface CalloutSpec {
  label: 'E1' | 'E2' | 'E3' | 'E4';
  edge: EdgeRef;
}

export interface CalloutGeometryBox {
  label: 'E1' | 'E2' | 'E3' | 'E4';
  edge: EdgeRef;
  tagBox: PixelRect;
  anchorX: number;
  anchorY: number;
  targetX: number;
  targetY: number;
}

export interface RenderedSheetArtifact {
  width: number;
  height: number;
  svgString: string;
  pngDataUrl: string;
  cleanPngBytes: Uint8Array;
  imageData: ImageData;
  baseDrawingImageData?: ImageData;
  edgeBoxes: EdgeGeometryBox[];
  calloutBoxes: CalloutGeometryBox[];
  surgicalRoi?: PixelRect;
  uuidFilename: string;
  sha256: string;
}

export type AuditStatus = 'PASS' | 'DROP';

export interface PixelAuditReport {
  status: AuditStatus;
  reasonCodes: string[];
  minStrokeWidthPx: number;
  minDashGapPx: number | null;
  minMichelsonContrast: number;
  contrastThreshold: number;
  calloutCollisionPixels: number;
  outsideRoiMaxPixelDiff: number | null;
  insideRoiChangedPixels: number | null;
  metadataChunksStripped: number;
  remainingPngChunks: string[];
  sha256: string;
  uuidFilename: string;
}

export interface FamilyATask {
  taskFamily: 'FAMILY_A';
  rung: 3;
  seed: number;
  subNonce: number;
  solid: GeneratedSolid;
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
  renderTier: RenderTier;
  twinA: {
    label: 'POSSIBLE';
    projection: OrthographicProjection;
    globalSat: GlobalSatResult;
    localSat: Record<ViewKey, LocalSatResult>;
    forwardCrossCheckPassed: boolean;
    rendered: RenderedSheetArtifact;
    audit: PixelAuditReport;
  };
  twinB: {
    label: 'IMPOSSIBLE';
    projection: OrthographicProjection;
    mutation: EdgeMutation;
    globalSat: GlobalSatResult;
    localSat: Record<ViewKey, LocalSatResult>;
    mus: MusExtractionResult;
    rendered: RenderedSheetArtifact;
    audit: PixelAuditReport;
  };
  pairAudit: PixelAuditReport;
  droppedAttempts: Array<{ subNonce: number; reason: string }>;
}

export interface FamilyBOption {
  optionLabel: 'A' | 'B' | 'C' | 'D';
  sideView: ViewEdgeMatrix;
  isCorrect: boolean;
  globalSat: GlobalSatResult;
  localSat: LocalSatResult;
  forwardCrossCheckPassed: boolean;
}

export interface FamilyBTask {
  taskFamily: 'FAMILY_B';
  rung: 3;
  seed: number;
  subNonce: number;
  solid: GeneratedSolid;
  front: ViewEdgeMatrix;
  top: ViewEdgeMatrix;
  frontLocalSat: LocalSatResult;
  topLocalSat: LocalSatResult;
  options: FamilyBOption[];
  correctOption: 'A' | 'B' | 'C' | 'D';
  rendered: RenderedSheetArtifact;
  audit: PixelAuditReport;
}

export interface FamilyCCandidateProof {
  label: 'E1' | 'E2' | 'E3' | 'E4';
  edge: EdgeRef;
  isRepairable: boolean;
  repairedToState?: EdgeState;
  repairProofs: Array<{
    candidateState: EdgeState;
    status: SatStatus;
    solveMs: number;
    forwardCrossCheckPassed?: boolean;
  }>;
}

export interface FamilyCTask {
  taskFamily: 'FAMILY_C';
  rung: 3;
  seed: number;
  subNonce: number;
  solid: GeneratedSolid;
  brokenProjection: OrthographicProjection;
  mutation: EdgeMutation;
  globalSat: GlobalSatResult;
  localSat: Record<ViewKey, LocalSatResult>;
  mus: MusExtractionResult;
  candidates: FamilyCCandidateProof[];
  correctLabel: 'E1' | 'E2' | 'E3' | 'E4';
  rendered: RenderedSheetArtifact;
  audit: PixelAuditReport;
}

export interface ControlDTask {
  taskFamily: 'CONTROL_D';
  rung: 0;
  seed: number;
  subNonce: number;
  targetLabel: 'E2';
  targetEdge: EdgeRef;
  groundTruthState: EdgeState;
  promptQuestion: string;
  /** Exact same PNG & SHA-256 as Family C */
  sharedFamilyCSha256: string;
  rendered: RenderedSheetArtifact;
  audit: PixelAuditReport;
}

export interface Rung1Task {
  taskFamily: 'RUNG_1';
  rung: 1;
  seed: number;
  subNonce: number;
  solid: GeneratedSolid;
  validProjection: { front: ViewEdgeMatrix; top: ViewEdgeMatrix };
  invalidProjection: { front: ViewEdgeMatrix; top: ViewEdgeMatrix };
  mutation: EdgeMutation;
  validSat: GlobalSatResult;
  invalidSat: GlobalSatResult;
  localSatInvalid: { FRONT: LocalSatResult; TOP: LocalSatResult };
  forwardCrossCheckPassed: boolean;
  renderedValid: RenderedSheetArtifact;
  renderedInvalid: RenderedSheetArtifact;
  audit: PixelAuditReport;
}

export interface Rung2Task {
  taskFamily: 'RUNG_2';
  rung: 2;
  seed: number;
  subNonce: number;
  solid: GeneratedSolid;
  validProjection: OrthographicProjection;
  invalidProjection: OrthographicProjection;
  mutation: EdgeMutation;
  validSat: GlobalSatResult;
  invalidSat: GlobalSatResult;
  localSatInvalid: Record<ViewKey, LocalSatResult>;
  forwardCrossCheckPassed: boolean;
  renderedValid: RenderedSheetArtifact;
  renderedInvalid: RenderedSheetArtifact;
  audit: PixelAuditReport;
}

export interface TierDiagnosticBundle {
  tier: DifficultyTier;
  gridN: GridSize;
  seed: number;
  compileMs: number;
  familyA: FamilyATask;
  familyB: FamilyBTask;
  familyC: FamilyCTask;
  controlD: ControlDTask;
  rung1: Rung1Task;
  rung2: Rung2Task;
}

/**
 * REGIME 2 — PROVABLY AMBIGUOUS (SAT >= 2):
 * A single 3-view CAD drawing that admits at least TWO mathematically distinct
 * 6-connected 3D solids (witness1 & witness2) with identical projections.
 */
export interface AmbiguousTask {
  taskFamily: 'FAMILY_AMBIGUOUS';
  regime: 'AMBIGUOUS';
  rung: 3;
  seed: number;
  subNonce: number;
  solid: GeneratedSolid;
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
  renderTier: RenderTier;
  projection: OrthographicProjection;
  regimeProof: RegimeClassificationResult;
  witness1: VoxelGrid;
  witness2: VoxelGrid;
  diffVoxels: Array<[number, number, number]>;
  witness1OnlyVoxels: Array<[number, number, number]>;
  witness2OnlyVoxels: Array<[number, number, number]>;
  localSat: Record<ViewKey, LocalSatResult>;
  bothWitnessesCrossChecked: boolean;
  rendered: RenderedSheetArtifact;
  audit: PixelAuditReport;
}

/**
 * REGIME 1 — UNIQUELY DETERMINABLE (SAT = 1):
 * A 3-view CAD drawing proven via Dual-SAT blocking clause to admit
 * STRICTLY ONE 6-connected 3D solid (zero alternative solutions exist).
 */
export interface UniqueTask {
  taskFamily: 'FAMILY_UNIQUE';
  regime: 'UNIQUE';
  rung: 3;
  seed: number;
  subNonce: number;
  solid: GeneratedSolid;
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
  renderTier: RenderTier;
  projection: OrthographicProjection;
  regimeProof: RegimeClassificationResult;
  witness1: VoxelGrid;
  localSat: Record<ViewKey, LocalSatResult>;
  forwardCrossCheckPassed: boolean;
  rendered: RenderedSheetArtifact;
  audit: PixelAuditReport;
}
