import type {
  EvalRecord,
  EvalSolutionRegime,
  EvalTaskFamily,
  FailureOrigin,
  ModelCallOutcome,
} from '../types/eval.ts';

export interface RungStat {
  rung: 0 | 1 | 2 | 3;
  correct: number;
  total: number;
  accuracyPct: number | null;
}

export interface ModelAggregateMetrics {
  modelId: string;
  provider: string;
  totalTasks: number;
  totalCalls: number;
  /** Strict Counterfactual Twin Accuracy (Acc_Δ): % of Family A pairs where BOTH Twin A and Twin B pass */
  familyAPairCount: number;
  familyAStrictCorrect: number;
  strictTwinAccuracyPct: number | null;
  /** Mirage Consistency Rate (MCR): % of Family A pairs with identical verdict on opposite twins */
  mirageCount: number;
  mirageConsistencyRatePct: number | null;
  /** Three-Regime Certified Metrics (Unique SAT=1, Ambiguous SAT>=2, Impossible UNSAT) */
  uniqueCorrect: number;
  uniqueTotal: number;
  uniquePassPct: number | null;
  ambiguousCorrect: number;
  ambiguousTotal: number;
  ambiguousPassPct: number | null;
  ambiguousHallucinationPct: number | null;
  unsatCorrect: number;
  unsatTotal: number;
  unsatDetectionPct: number | null;
  unsatHallucinationPct: number | null;
  /** Single-image visual accuracy across all non-blind visual calls */
  singleImageCorrect: number;
  singleImageTotal: number;
  singleImageAccuracyPct: number | null;
  /** Rung 0 -> Rung 3 breakdown */
  rungStats: Record<0 | 1 | 2 | 3, RungStat>;
  /** Component Pass (Rung 0) vs. Case Pass (Rung 3) Gap */
  componentPassPct: number | null;
  casePassPct: number | null;
  componentCaseGapPct: number | null;
  /** Blind-image control accuracy (image omitted) */
  blindCorrect: number;
  blindTotal: number;
  blindAccuracyPct: number | null;
  /** Failure-origin categorization counts */
  failureOriginCounts: Record<Exclude<FailureOrigin, 'NONE'>, number>;
  /** Thinking / reasoning token spend split by correct vs incorrect */
  avgThinkingTokensCorrect: number | null;
  avgThinkingTokensIncorrect: number | null;
  avgOutputTokensCorrect: number | null;
  avgOutputTokensIncorrect: number | null;
  avgLatencyMs: number;
  errorCallCount: number;
}

export const FAILURE_ORIGIN_LABELS: Array<Exclude<FailureOrigin, 'NONE'>> = [
  'Perception Error (Failed Rung 0)',
  '2-View Alignment Error (Failed Rung 1)',
  'Visible 3D Composition Error (Failed Rung 2)',
  'Hidden-Line 3D Synthesis Collapse (Failed Rung 3)',
  'Impossible Solid Hallucination (Missed UNSAT)',
  'Epistemic Overconfidence (Missed Ambiguity)',
  'Mirage Bias (Identical Twin Verdict)',
  'Parse/Format Error',
];

export function classifyFailureOrigin(
  rung: 0 | 1 | 2 | 3,
  primary: ModelCallOutcome,
  twinB?: ModelCallOutcome,
  taskFamily?: EvalTaskFamily,
  solutionRegime?: EvalSolutionRegime
): { strictPass: boolean; isMirage: boolean; failureOrigin: FailureOrigin } {
  const hasPair = Boolean(twinB);
  const strictPass = hasPair
    ? primary.isCorrect && Boolean(twinB?.isCorrect)
    : primary.isCorrect;

  const isMirage =
    hasPair &&
    primary.parsedAnswer !== null &&
    twinB?.parsedAnswer !== null &&
    primary.groundTruth !== twinB?.groundTruth &&
    primary.parsedAnswer === twinB?.parsedAnswer;

  if (strictPass) {
    return { strictPass: true, isMirage: false, failureOrigin: 'NONE' };
  }

  if (primary.parseError || twinB?.parseError) {
    return {
      strictPass: false,
      isMirage,
      failureOrigin: 'Parse/Format Error',
    };
  }

  if (taskFamily === 'FAMILY_AMBIGUOUS' || solutionRegime === 'AMBIGUOUS') {
    return {
      strictPass: false,
      isMirage: false,
      failureOrigin: 'Epistemic Overconfidence (Missed Ambiguity)',
    };
  }

  if (
    solutionRegime === 'UNSAT' ||
    (!hasPair && primary.groundTruth.toUpperCase() === 'IMPOSSIBLE')
  ) {
    return {
      strictPass: false,
      isMirage: false,
      failureOrigin: 'Impossible Solid Hallucination (Missed UNSAT)',
    };
  }

  if (isMirage) {
    return {
      strictPass: false,
      isMirage: true,
      failureOrigin: 'Mirage Bias (Identical Twin Verdict)',
    };
  }

  if (hasPair && twinB && !twinB.isCorrect && twinB.groundTruth.toUpperCase() === 'IMPOSSIBLE') {
    return {
      strictPass: false,
      isMirage: false,
      failureOrigin: 'Impossible Solid Hallucination (Missed UNSAT)',
    };
  }

  if (rung === 0) {
    return {
      strictPass: false,
      isMirage: false,
      failureOrigin: 'Perception Error (Failed Rung 0)',
    };
  }
  if (rung === 1) {
    return {
      strictPass: false,
      isMirage: false,
      failureOrigin: '2-View Alignment Error (Failed Rung 1)',
    };
  }
  if (rung === 2) {
    return {
      strictPass: false,
      isMirage: false,
      failureOrigin: 'Visible 3D Composition Error (Failed Rung 2)',
    };
  }
  return {
    strictPass: false,
    isMirage: false,
    failureOrigin: 'Hidden-Line 3D Synthesis Collapse (Failed Rung 3)',
  };
}

function pct(correct: number, total: number): number | null {
  if (total === 0) return null;
  return Number(((correct / total) * 100).toFixed(1));
}

function avg(values: number[]): number | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return null;
  const sum = finite.reduce((a, b) => a + b, 0);
  return Number((sum / finite.length).toFixed(1));
}

export function computeAllModelMetrics(records: EvalRecord[]): ModelAggregateMetrics[] {
  const byModel = new Map<string, EvalRecord[]>();
  for (const rec of records) {
    const arr = byModel.get(rec.modelId) ?? [];
    arr.push(rec);
    byModel.set(rec.modelId, arr);
  }

  const results: ModelAggregateMetrics[] = [];

  for (const [modelId, list] of byModel.entries()) {
    const provider = list[0]?.provider ?? 'gemini';
    const rungCorrect: Record<0 | 1 | 2 | 3, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    const rungTotal: Record<0 | 1 | 2 | 3, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };

    let familyAPairCount = 0;
    let familyAStrictCorrect = 0;
    let mirageCount = 0;

    let uniqueCorrect = 0;
    let uniqueTotal = 0;
    let ambiguousCorrect = 0;
    let ambiguousTotal = 0;
    let ambiguousHallucinations = 0;
    let unsatCorrect = 0;
    let unsatTotal = 0;
    let unsatHallucinations = 0;

    let singleImageCorrect = 0;
    let singleImageTotal = 0;
    let blindCorrect = 0;
    let blindTotal = 0;
    let totalCalls = 0;
    let errorCallCount = 0;

    const latencies: number[] = [];
    const thinkCorrect: number[] = [];
    const thinkIncorrect: number[] = [];
    const outCorrect: number[] = [];
    const outIncorrect: number[] = [];

    const failureOriginCounts: Record<Exclude<FailureOrigin, 'NONE'>, number> = {
      'Perception Error (Failed Rung 0)': 0,
      '2-View Alignment Error (Failed Rung 1)': 0,
      'Visible 3D Composition Error (Failed Rung 2)': 0,
      'Hidden-Line 3D Synthesis Collapse (Failed Rung 3)': 0,
      'Impossible Solid Hallucination (Missed UNSAT)': 0,
      'Epistemic Overconfidence (Missed Ambiguity)': 0,
      'Mirage Bias (Identical Twin Verdict)': 0,
      'Parse/Format Error': 0,
    };

    const recordCallTokens = (call: ModelCallOutcome, includeInSingleImage: boolean) => {
      totalCalls++;
      if (call.errorMessage) errorCallCount++;
      const latency = Number.isFinite(call.latencyMs) ? call.latencyMs : 0;
      const thinkTok = Number.isFinite(call.thinkingTokens) ? call.thinkingTokens : 0;
      const outTok = Number.isFinite(call.outputTokens) ? call.outputTokens : 0;
      if (latency > 0) latencies.push(latency);

      if (includeInSingleImage) {
        singleImageTotal++;
        if (call.isCorrect) singleImageCorrect++;
        const reasoningSpend = thinkTok > 0 ? thinkTok : outTok;
        if (call.isCorrect) {
          thinkCorrect.push(reasoningSpend);
          outCorrect.push(outTok);
        } else {
          thinkIncorrect.push(reasoningSpend);
          outIncorrect.push(outTok);
        }
      }
    };

    for (const rec of list) {
      rungTotal[rec.rung]++;
      if (rec.strictPass) rungCorrect[rec.rung]++;

      if (rec.failureOrigin !== 'NONE' && rec.failureOrigin in failureOriginCounts) {
        failureOriginCounts[rec.failureOrigin]++;
      }

      // Three-Regime accounting
      if (rec.taskFamily === 'FAMILY_UNIQUE' || rec.solutionRegime === 'UNIQUE') {
        uniqueTotal++;
        if (rec.primaryOutcome.isCorrect) uniqueCorrect++;
      } else if (rec.taskFamily === 'FAMILY_AMBIGUOUS' || rec.solutionRegime === 'AMBIGUOUS') {
        ambiguousTotal++;
        if (rec.primaryOutcome.isCorrect) {
          ambiguousCorrect++;
        } else if (!rec.primaryOutcome.errorMessage && !rec.primaryOutcome.parseError) {
          ambiguousHallucinations++;
        }
      } else if (
        rec.solutionRegime === 'UNSAT' ||
        (!rec.twinBOutcome &&
          rec.rung === 3 &&
          rec.primaryOutcome.groundTruth.toUpperCase() === 'IMPOSSIBLE')
      ) {
        unsatTotal++;
        if (rec.primaryOutcome.isCorrect) {
          unsatCorrect++;
        } else if (!rec.primaryOutcome.errorMessage && !rec.primaryOutcome.parseError) {
          unsatHallucinations++;
        }
      }

      if (rec.taskFamily === 'FAMILY_A' && rec.twinBOutcome) {
        familyAPairCount++;
        if (rec.strictPass) familyAStrictCorrect++;
        if (rec.isMirage) mirageCount++;
        // Twin B in Family A is also a formally certified Global-UNSAT CAD drawing
        unsatTotal++;
        if (rec.twinBOutcome.isCorrect) {
          unsatCorrect++;
        } else if (!rec.twinBOutcome.errorMessage && !rec.twinBOutcome.parseError) {
          unsatHallucinations++;
        }
      }

      recordCallTokens(rec.primaryOutcome, true);
      if (rec.twinBOutcome) {
        recordCallTokens(rec.twinBOutcome, true);
      }
      if (rec.controlDOutcome) {
        rungTotal[0]++;
        if (rec.controlDOutcome.isCorrect) rungCorrect[0]++;
        recordCallTokens(rec.controlDOutcome, true);
      }
      if (rec.blindOutcome) {
        blindTotal++;
        if (rec.blindOutcome.isCorrect) blindCorrect++;
        recordCallTokens(rec.blindOutcome, false);
      }
    }

    const rungStats: Record<0 | 1 | 2 | 3, RungStat> = {
      0: { rung: 0, correct: rungCorrect[0], total: rungTotal[0], accuracyPct: pct(rungCorrect[0], rungTotal[0]) },
      1: { rung: 1, correct: rungCorrect[1], total: rungTotal[1], accuracyPct: pct(rungCorrect[1], rungTotal[1]) },
      2: { rung: 2, correct: rungCorrect[2], total: rungTotal[2], accuracyPct: pct(rungCorrect[2], rungTotal[2]) },
      3: { rung: 3, correct: rungCorrect[3], total: rungTotal[3], accuracyPct: pct(rungCorrect[3], rungTotal[3]) },
    };

    const componentPassPct = rungStats[0].accuracyPct;
    const casePassPct = rungStats[3].accuracyPct;
    const componentCaseGapPct =
      componentPassPct !== null && casePassPct !== null
        ? Number((componentPassPct - casePassPct).toFixed(1))
        : null;

    results.push({
      modelId,
      provider,
      totalTasks: list.length,
      totalCalls,
      familyAPairCount,
      familyAStrictCorrect,
      strictTwinAccuracyPct: pct(familyAStrictCorrect, familyAPairCount),
      mirageCount,
      mirageConsistencyRatePct: pct(mirageCount, familyAPairCount),
      uniqueCorrect,
      uniqueTotal,
      uniquePassPct: pct(uniqueCorrect, uniqueTotal),
      ambiguousCorrect,
      ambiguousTotal,
      ambiguousPassPct: pct(ambiguousCorrect, ambiguousTotal),
      ambiguousHallucinationPct: pct(ambiguousHallucinations, ambiguousTotal),
      unsatCorrect,
      unsatTotal,
      unsatDetectionPct: pct(unsatCorrect, unsatTotal),
      unsatHallucinationPct: pct(unsatHallucinations, unsatTotal),
      singleImageCorrect,
      singleImageTotal,
      singleImageAccuracyPct: pct(singleImageCorrect, singleImageTotal),
      rungStats,
      componentPassPct,
      casePassPct,
      componentCaseGapPct,
      blindCorrect,
      blindTotal,
      blindAccuracyPct: pct(blindCorrect, blindTotal),
      failureOriginCounts,
      avgThinkingTokensCorrect: avg(thinkCorrect),
      avgThinkingTokensIncorrect: avg(thinkIncorrect),
      avgOutputTokensCorrect: avg(outCorrect),
      avgOutputTokensIncorrect: avg(outIncorrect),
      avgLatencyMs: avg(latencies) ?? 0,
      errorCallCount,
    });
  }

  return results;
}

export function serializeEvalRecordsToJsonl(records: EvalRecord[]): string {
  return records.map((rec) => JSON.stringify(rec)).join('\n');
}

export function parseEvalRecordsFromJsonl(jsonlText: string): {
  records: EvalRecord[];
  skippedLines: number;
} {
  const lines = jsonlText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const records: EvalRecord[] = [];
  let skippedLines = 0;

  const sanitizeOutcome = (raw: Partial<ModelCallOutcome> | undefined): ModelCallOutcome | undefined => {
    if (!raw || typeof raw.isCorrect !== 'boolean') return undefined;
    const toNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    return {
      variant: raw.variant ?? 'PRIMARY',
      rawOutput: typeof raw.rawOutput === 'string' ? raw.rawOutput : '',
      parsedAnswer: typeof raw.parsedAnswer === 'string' ? raw.parsedAnswer : null,
      parseError: Boolean(raw.parseError),
      groundTruth: typeof raw.groundTruth === 'string' ? raw.groundTruth : '',
      isCorrect: raw.isCorrect,
      latencyMs: toNum(raw.latencyMs),
      promptTokens: toNum(raw.promptTokens),
      outputTokens: toNum(raw.outputTokens),
      thinkingTokens: toNum(raw.thinkingTokens),
      totalTokens: toNum(raw.totalTokens),
      errorMessage: typeof raw.errorMessage === 'string' ? raw.errorMessage : undefined,
      timestampIso: typeof raw.timestampIso === 'string' ? raw.timestampIso : new Date().toISOString(),
    };
  };

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as Partial<EvalRecord>;
      const primaryOutcome = sanitizeOutcome(parsed.primaryOutcome);
      if (
        typeof parsed.recordId === 'string' &&
        typeof parsed.taskId === 'string' &&
        typeof parsed.modelId === 'string' &&
        (parsed.rung === 0 || parsed.rung === 1 || parsed.rung === 2 || parsed.rung === 3) &&
        primaryOutcome
      ) {
        const twinBOutcome = sanitizeOutcome(parsed.twinBOutcome);
        const derived = classifyFailureOrigin(
          parsed.rung,
          primaryOutcome,
          twinBOutcome,
          parsed.taskFamily,
          parsed.solutionRegime
        );
        const assembled: EvalRecord = {
          ...(parsed as EvalRecord),
          primaryOutcome,
          twinBOutcome,
          controlDOutcome: sanitizeOutcome(parsed.controlDOutcome),
          blindOutcome: sanitizeOutcome(parsed.blindOutcome),
          strictPass:
            typeof parsed.strictPass === 'boolean' ? parsed.strictPass : derived.strictPass,
          isMirage:
            typeof parsed.isMirage === 'boolean' ? parsed.isMirage : derived.isMirage,
          failureOrigin:
            parsed.failureOrigin &&
            (parsed.failureOrigin === 'NONE' ||
              FAILURE_ORIGIN_LABELS.includes(parsed.failureOrigin))
              ? parsed.failureOrigin
              : derived.failureOrigin,
        };
        if (isInfrastructureErrorRecord(assembled)) {
          skippedLines++;
        } else {
          records.push(assembled);
        }
      } else {
        skippedLines++;
      }
    } catch {
      skippedLines++;
    }
  }

  return { records, skippedLines };
}

const INFRASTRUCTURE_ERROR_REGEX =
  /("code"\s*:\s*(?:402|404|429)|HTTP\s*(?:402|404|429)|\b402\b|prepayment credits are depleted|credit balance|insufficient_quota|RESOURCE_EXHAUSTED|NOT_FOUND|no longer available to new users|API_KEY is not configured|SERVER_CREDITS_DEPLETED|billing#prepay)/i;

export function isInfrastructureErrorRecord(rec: EvalRecord): boolean {
  const outcomes = [
    rec.primaryOutcome,
    rec.twinBOutcome,
    rec.controlDOutcome,
    rec.blindOutcome,
  ];
  return outcomes.some((o) => {
    if (!o) return false;
    const err = o.errorMessage || '';
    const raw = o.rawOutput || '';
    return (
      (err.length > 0 && INFRASTRUCTURE_ERROR_REGEX.test(err)) ||
      (raw.length > 0 && /"code"\s*:\s*402|prepayment credits are depleted/i.test(raw))
    );
  });
}

export function loadStoredEvalRecords(): EvalRecord[] {
  try {
    const raw = window.localStorage.getItem('ortho_sat_v2_eval_records');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cleaned = (parsed as EvalRecord[]).filter((r) => !isInfrastructureErrorRecord(r));
    if (cleaned.length !== parsed.length) {
      window.localStorage.setItem('ortho_sat_v2_eval_records', JSON.stringify(cleaned));
    }
    return cleaned;
  } catch {
    return [];
  }
}

export function saveStoredEvalRecords(records: EvalRecord[]): void {
  try {
    const cleaned = records.filter((r) => !isInfrastructureErrorRecord(r));
    window.localStorage.setItem('ortho_sat_v2_eval_records', JSON.stringify(cleaned));
  } catch {
    // Ignore storage quota issues
  }
}
