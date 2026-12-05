import type {
  DifficultyTier,
  DomainSkin,
  ProjectionStandard,
  RenderTier,
} from '../engine/types.ts';

export type EvalProvider = 'gemini' | 'openai' | 'anthropic';

export type EvalTaskFamily =
  | 'CONTROL_D'
  | 'RUNG_1'
  | 'RUNG_2'
  | 'FAMILY_A'
  | 'FAMILY_AMBIGUOUS'
  | 'FAMILY_UNIQUE'
  | 'FAMILY_B'
  | 'FAMILY_C';

export type EvalSchemaKey = 'verdict' | 'regime' | 'choice' | 'edge' | 'style';

export type EvalSuiteSize = 'SINGLE_PROBE' | 'PROBE_SINGLE' | 'PILOT_16' | 'BENCHMARK_48';

export type EvalSolutionRegime = 'UNIQUE' | 'AMBIGUOUS' | 'UNSAT';

export type FailureOrigin =
  | 'NONE'
  | 'Perception Error (Failed Rung 0)'
  | '2-View Alignment Error (Failed Rung 1)'
  | 'Visible 3D Composition Error (Failed Rung 2)'
  | 'Hidden-Line 3D Synthesis Collapse (Failed Rung 3)'
  | 'Impossible Solid Hallucination (Missed UNSAT)'
  | 'Epistemic Overconfidence (Missed Ambiguity)'
  | 'Mirage Bias (Identical Twin Verdict)'
  | 'Parse/Format Error';

export interface EvalModelSpec {
  id: string;
  label: string;
  provider: EvalProvider;
  tierTag: string;
  defaultSelected?: boolean;
  isGemini4?: boolean;
}

export const EVAL_MODEL_CATALOG: EvalModelSpec[] = [
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    provider: 'gemini',
    tierTag: 'Free-Tier Fast',
    defaultSelected: true,
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    provider: 'gemini',
    tierTag: 'High-Throughput',
    defaultSelected: true,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    provider: 'gemini',
    tierTag: 'Gen-4 Fast',
    isGemini4: true,
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    provider: 'gemini',
    tierTag: 'Balanced Vision',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    provider: 'gemini',
    tierTag: 'Flagship Gen-4',
    isGemini4: true,
  },
  {
    id: 'gemini-3.1-pro-preview',
    label: 'Gemini 3.1 Pro Preview',
    provider: 'gemini',
    tierTag: 'Pro Reasoning',
  },
  {
    id: 'gpt-4o',
    label: 'GPT-4o',
    provider: 'openai',
    tierTag: 'OpenAI Vision',
  },
  {
    id: 'o3',
    label: 'OpenAI o3',
    provider: 'openai',
    tierTag: 'OpenAI Reasoning',
  },
  {
    id: 'claude-sonnet-4-5',
    label: 'Claude Sonnet 4.5',
    provider: 'anthropic',
    tierTag: 'Anthropic Vision',
  },
];

export interface ProviderConfigStatus {
  gemini: boolean;
  openai: boolean;
  anthropic: boolean;
  geminiBillingDepleted?: boolean;
  geminiStatusMessage?: string | null;
}

export interface EvalQuotaStatus {
  singleProbeLimitPerHour: number;
  remainingProbesThisHour: number;
  resetAtIso: string | null;
  adminPasscodeConfigured: boolean;
  batchSuitesRequireAuthOrByok: boolean;
}

export interface EvalSessionKeys {
  gemini?: string;
  openai?: string;
  anthropic?: string;
}

export interface EvalTaskPayload {
  taskId: string;
  seed: number;
  tier: DifficultyTier;
  rung: 0 | 1 | 2 | 3;
  taskFamily: EvalTaskFamily;
  solutionRegime?: EvalSolutionRegime;
  domainSkin: DomainSkin;
  projectionStandard: ProjectionStandard;
  renderTier: RenderTier;
  promptQuestion: string;
  schemaKey: EvalSchemaKey;
  allowedValues: string[];
  /** Primary image PNG data URL (or Twin A for Family A / Rung 1 / Rung 2) */
  primaryImageDataUrl: string;
  primaryImageSha256: string;
  primaryGroundTruth: string;
  /** Counterfactual Twin B (for Family A, Rung 1, Rung 2 pairs) */
  twinBImageDataUrl?: string;
  twinBImageSha256?: string;
  twinBGroundTruth?: string;
  /** Optional paired Rung 0 Control D check on the exact same drawing */
  controlDPrompt?: string;
  controlDGroundTruth?: string;
  controlDImageDataUrl?: string;
  controlDImageSha256?: string;
  /** Metadata for one-click 3D MUS Proof jump */
  musEdgeCount?: number;
  musExplanation?: string;
}

export interface ModelCallOutcome {
  variant: 'PRIMARY' | 'TWIN_A' | 'TWIN_B' | 'CONTROL_D' | 'BLIND';
  rawOutput: string;
  parsedAnswer: string | null;
  parseError: boolean;
  groundTruth: string;
  isCorrect: boolean;
  latencyMs: number;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  errorMessage?: string;
  timestampIso: string;
}

export interface EvalRecord {
  recordId: string;
  runId: string;
  taskId: string;
  modelId: string;
  provider: EvalProvider;
  seed: number;
  tier: DifficultyTier;
  rung: 0 | 1 | 2 | 3;
  taskFamily: EvalTaskFamily;
  solutionRegime?: EvalSolutionRegime;
  domainSkin: DomainSkin;
  projectionStandard: ProjectionStandard;
  renderTier: RenderTier;
  promptQuestion: string;
  primaryImageSha256: string;
  twinBImageSha256?: string;
  musEdgeCount?: number;
  musExplanation?: string;
  /** Primary outcome (for single-sheet tasks) OR Twin A outcome (for paired tasks) */
  primaryOutcome: ModelCallOutcome;
  /** Twin B outcome when paired counterfactual task (Family A / Rung 1 / Rung 2) */
  twinBOutcome?: ModelCallOutcome;
  /** Optional Control D outcome evaluated on the same drawing */
  controlDOutcome?: ModelCallOutcome;
  /** Optional Blind-Image Control (exact prompt with NO image attached) */
  blindOutcome?: ModelCallOutcome;
  /** Strict task-level pass: single pass, or BOTH Twin A and Twin B pass for paired tasks */
  strictPass: boolean;
  /** True when a paired opposite-truth task received the exact same non-null verdict on both twins */
  isMirage: boolean;
  failureOrigin: FailureOrigin;
  evaluatedAtIso: string;
}

export interface EvalRunTaskRequest {
  runId: string;
  task: EvalTaskPayload;
  modelIds: string[];
  includeBlindControl: boolean;
  sessionKeys?: EvalSessionKeys;
  adminPasscode?: string;
}

export interface EvalRunSuiteRequest {
  runId: string;
  tasks: EvalTaskPayload[];
  modelIds: string[];
  includeBlindControl: boolean;
  sessionKeys?: EvalSessionKeys;
  adminPasscode?: string;
}

export const EVAL_RECORDS_STORAGE_KEY = 'ortho_sat_v2_eval_records';
