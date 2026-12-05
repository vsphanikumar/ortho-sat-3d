import {
  DifficultyTier,
  DomainSkin,
  ProjectionStandard,
  RenderTier,
} from '../engine/types';

export type StudioTab = 'FORGE' | 'HUMAN_TEST' | 'MODEL_LAB' | 'ENTERPRISE';

export type TaskFamilySelection =
  | 'RUNG_0'
  | 'RUNG_1'
  | 'RUNG_2'
  | 'FAMILY_A'
  | 'FAMILY_AMBIGUOUS'
  | 'FAMILY_UNIQUE'
  | 'FAMILY_B'
  | 'FAMILY_C';

export interface HumanQuestionRecord {
  questionIndex: number;
  label: string;
  rung: 0 | 1 | 2 | 3;
  taskFamily: 'CONTROL_D' | 'FAMILY_A' | 'FAMILY_B' | 'FAMILY_C';
  tier: DifficultyTier;
  domainSkin: DomainSkin;
  seed: number;
  promptQuestion: string;
  referenceAnswer: string;
  userAnswer: string;
  isCorrect: boolean;
  solveSeconds: number;
  imageSha256: string;
}

export interface HumanCalibrationSession {
  completedAtIso: string;
  contributorCount?: number;
  totalQuestions: number;
  correctCount: number;
  accuracyPct: number;
  totalSeconds: number;
  avgSeconds: number;
  records: HumanQuestionRecord[];
}

export interface ForgeConfigState {
  seed: number;
  tier: DifficultyTier;
  taskFamily: TaskFamilySelection;
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
  renderTier: RenderTier;
}

export const HUMAN_CALIBRATION_STORAGE_KEY = 'ortho_sat_v2_human_calibration';

export function loadHumanCalibrationSession(): HumanCalibrationSession | null {
  try {
    const raw = window.localStorage.getItem(HUMAN_CALIBRATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HumanCalibrationSession;
    if (!parsed || !Array.isArray(parsed.records) || parsed.totalQuestions <= 0) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveHumanCalibrationSession(session: HumanCalibrationSession): void {
  try {
    window.localStorage.setItem(HUMAN_CALIBRATION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota errors in sandboxed iframes
  }
}

function isValidHumanQuestionRecord(raw: unknown): raw is HumanQuestionRecord {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<HumanQuestionRecord>;
  return (
    typeof r.questionIndex === 'number' &&
    typeof r.label === 'string' &&
    (r.rung === 0 || r.rung === 1 || r.rung === 2 || r.rung === 3) &&
    typeof r.taskFamily === 'string' &&
    (r.tier === 1 || r.tier === 2 || r.tier === 3) &&
    typeof r.seed === 'number' &&
    typeof r.referenceAnswer === 'string' &&
    typeof r.userAnswer === 'string' &&
    typeof r.isCorrect === 'boolean' &&
    typeof r.solveSeconds === 'number' &&
    Number.isFinite(r.solveSeconds) &&
    typeof r.imageSha256 === 'string'
  );
}

export function buildHumanCalibrationFromRecords(
  records: HumanQuestionRecord[],
  contributorCount = 1
): HumanCalibrationSession {
  const totalQuestions = records.length;
  const correctCount = records.filter((r) => r.isCorrect).length;
  const totalSeconds = Number(
    records.reduce((acc, r) => acc + (Number.isFinite(r.solveSeconds) ? r.solveSeconds : 0), 0).toFixed(1)
  );
  const avgSeconds =
    totalQuestions > 0 ? Number((totalSeconds / totalQuestions).toFixed(1)) : 0;
  const accuracyPct =
    totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;

  return {
    completedAtIso: new Date().toISOString(),
    contributorCount: Math.max(1, contributorCount),
    totalQuestions,
    correctCount,
    accuracyPct,
    totalSeconds,
    avgSeconds,
    records,
  };
}

export function serializeHumanCalibrationJson(session: HumanCalibrationSession): string {
  return JSON.stringify(
    {
      schemaVersion: 'ortho-sat-human-calibration-v2',
      ...session,
    },
    null,
    2
  );
}

export function parseHumanCalibrationJson(jsonText: string): HumanCalibrationSession | null {
  try {
    const parsed = JSON.parse(jsonText) as Partial<HumanCalibrationSession>;
    if (!parsed || !Array.isArray(parsed.records)) return null;
    const validRecords = parsed.records.filter(isValidHumanQuestionRecord);
    if (validRecords.length === 0) return null;
    const contributors =
      typeof parsed.contributorCount === 'number' && parsed.contributorCount >= 1
        ? Math.floor(parsed.contributorCount)
        : 1;
    return buildHumanCalibrationFromRecords(validRecords, contributors);
  } catch {
    return null;
  }
}

export function mergeHumanCalibrationSessions(
  existing: HumanCalibrationSession | null,
  incoming: HumanCalibrationSession
): HumanCalibrationSession {
  if (!existing) return incoming;
  const mergedRecords: HumanQuestionRecord[] = [
    ...existing.records,
    ...incoming.records.map((rec, idx) => ({
      ...rec,
      questionIndex: existing.records.length + idx,
    })),
  ];
  const contributors = (existing.contributorCount ?? 1) + (incoming.contributorCount ?? 1);
  return buildHumanCalibrationFromRecords(mergedRecords, contributors);
}

