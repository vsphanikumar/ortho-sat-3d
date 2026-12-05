import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Box,
  CheckCircle2,
  Clock,
  Download,
  FlaskConical,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  DifficultyTier,
  DomainSkin,
  GridSize,
  MusExtractionResult,
  OrthographicProjection,
  ProjectionStandard,
  RenderedSheetArtifact,
  VoxelGrid,
} from '../engine/types';
import {
  compileFamilyA,
  compileFamilyB,
  compileFamilyCAndControlD,
} from '../engine/taskFactory';
import { projectionSideAxis } from '../engine/renderer';
import {
  HumanCalibrationSession,
  HumanQuestionRecord,
  buildHumanCalibrationFromRecords,
  mergeHumanCalibrationSessions,
  parseHumanCalibrationJson,
  saveHumanCalibrationSession,
  serializeHumanCalibrationJson,
} from '../types/studio';
import { ContractBadgeBar } from './ContractBadgeBar';
import { Proof3DMode, ProofScene3D } from './ProofScene3D';

interface HumanTestTabProps {
  existingSession: HumanCalibrationSession | null;
  onSessionComplete: (session: HumanCalibrationSession) => void;
  onOpenModelLab: () => void;
  resetTriggerNonce: number;
  onBusyChange?: (busy: boolean) => void;
}

interface CompiledHumanQuestion {
  index: number;
  title: string;
  subtitle: string;
  rung: 0 | 1 | 2 | 3;
  taskFamily: 'CONTROL_D' | 'FAMILY_A' | 'FAMILY_B' | 'FAMILY_C';
  tier: DifficultyTier;
  domainSkin: DomainSkin;
  projectionStandard: ProjectionStandard;
  seed: number;
  syntheticId: string;
  promptQuestion: string;
  options: Array<{ value: string; label: string; detail?: string }>;
  referenceAnswer: string;
  artifact: RenderedSheetArtifact;
  explanationSummary: string;
  proof3D: {
    gridN: GridSize;
    witnessV?: VoxelGrid;
    projection: OrthographicProjection;
    mus?: MusExtractionResult;
    defaultMode: Proof3DMode;
  };
}

async function buildCuratedFiveQuestions(
  sessionOffset: number
): Promise<CompiledHumanQuestion[]> {
  const base = 1040 + sessionOffset * 37;
  const standard: ProjectionStandard = 'ASME_THIRD_ANGLE';
  const sideAxis = projectionSideAxis(standard);
  const questions: CompiledHumanQuestion[] = [];

  // Q1: Rung 0 / Control D
  const q1Seed = base + 1;
  const q1Pack = await compileFamilyCAndControlD({
    seed: q1Seed,
    tier: 1,
    projectionStandard: standard,
    domainSkin: 'MECHANICAL_CAD',
    renderTier: 'CLEAN_CAD_LIGHT',
  });
  questions.push({
    index: 0,
    title: 'Line Reading Check',
    subtitle: 'Rung 0 Perception Control · 3³ Mechanical CAD',
    rung: 0,
    taskFamily: 'CONTROL_D',
    tier: 1,
    domainSkin: 'MECHANICAL_CAD',
    projectionStandard: standard,
    seed: q1Pack.controlD.seed,
    syntheticId: q1Pack.controlD.rendered.sha256.slice(0, 8).toUpperCase(),
    promptQuestion: q1Pack.controlD.promptQuestion,
    options: [
      { value: 'SOLID', label: 'SOLID', detail: 'Visible continuous edge' },
      { value: 'DASHED', label: 'DASHED', detail: 'Hidden occluded edge' },
      { value: 'BLANK', label: 'BLANK', detail: 'No edge drawn' },
    ],
    referenceAnswer: q1Pack.controlD.groundTruthState,
    artifact: q1Pack.controlD.rendered,
    explanationSummary: `Baseline perception check (Rung 0): callout ${q1Pack.controlD.targetLabel} is drawn as ${q1Pack.controlD.groundTruthState} on the exact same PNG used in 3D localization.`,
    proof3D: {
      gridN: q1Pack.familyC.solid.gridN,
      witnessV: q1Pack.familyC.solid.voxels,
      projection: q1Pack.familyC.brokenProjection,
      mus: q1Pack.familyC.mus,
      defaultMode: 'WITNESS',
    },
  });

  // Q2: Tier 1 Family A
  const q2Seed = base + 7;
  const q2Task = await compileFamilyA({
    seed: q2Seed,
    tier: 1,
    projectionStandard: standard,
    domainSkin: 'MECHANICAL_CAD',
    renderTier: 'CLEAN_CAD_LIGHT',
  });
  const q2ShowImpossible = sessionOffset % 2 === 0;
  const q2Artifact = q2ShowImpossible ? q2Task.twinB.rendered : q2Task.twinA.rendered;
  questions.push({
    index: 1,
    title: 'Real Part or Impossible Illusion?',
    subtitle: 'Rung 3 Realizability · 3³ Mechanical CAD',
    rung: 3,
    taskFamily: 'FAMILY_A',
    tier: 1,
    domainSkin: 'MECHANICAL_CAD',
    projectionStandard: standard,
    seed: q2Task.seed,
    syntheticId: q2Artifact.sha256.slice(0, 8).toUpperCase(),
    promptQuestion:
      'These three orthographic views (Front, Top, Right-Side) follow ASME Third-Angle projection. Can a single connected 3D solid produce this exact drawing?',
    options: [
      { value: 'POSSIBLE', label: 'POSSIBLE', detail: 'A valid 3D solid exists' },
      {
        value: 'IMPOSSIBLE',
        label: 'IMPOSSIBLE',
        detail: 'Hidden 3D geometric contradiction',
      },
    ],
    referenceAnswer: q2ShowImpossible ? 'IMPOSSIBLE' : 'POSSIBLE',
    artifact: q2Artifact,
    explanationSummary: q2ShowImpossible
      ? `IMPOSSIBLE: Dual-SAT proved zero connected 3D solids satisfy all three views (${q2Task.twinB.mus.musEdges.length}-edge conflict): ${q2Task.twinB.mus.explanation}`
      : `POSSIBLE: Dual-SAT reconstructed a valid ${q2Task.solid.solidVoxelCount}-voxel 3D solid whose projections match every single edge.`,
    proof3D: {
      gridN: q2Task.solid.gridN,
      witnessV: q2Task.twinA.globalSat.witnessV ?? q2Task.solid.voxels,
      projection: q2ShowImpossible ? q2Task.twinB.projection : q2Task.twinA.projection,
      mus: q2ShowImpossible ? q2Task.twinB.mus : undefined,
      defaultMode: q2ShowImpossible ? 'MUS_CLASH' : 'WITNESS',
    },
  });

  // Q3: Tier 2 Family B
  const q3Seed = base + 13;
  const q3Task = await compileFamilyB({
    seed: q3Seed,
    tier: 2,
    projectionStandard: standard,
    domainSkin: 'MECHANICAL_CAD',
    renderTier: 'CLEAN_CAD_LIGHT',
  });
  const q3CorrectSide =
    q3Task.options.find((opt) => opt.isCorrect)?.sideView ?? q3Task.options[0].sideView;
  questions.push({
    index: 2,
    title: 'Pick the Matching Side View',
    subtitle: 'Rung 3 Missing-View Synthesis · 4³ Mechanical CAD',
    rung: 3,
    taskFamily: 'FAMILY_B',
    tier: 2,
    domainSkin: 'MECHANICAL_CAD',
    projectionStandard: standard,
    seed: q3Task.seed,
    syntheticId: q3Task.rendered.sha256.slice(0, 8).toUpperCase(),
    promptQuestion:
      'Given the Front and Top orthographic views, which candidate Right-Side view (A, B, C, or D) forms a physically valid 3D solid?',
    options: (['A', 'B', 'C', 'D'] as const).map((opt) => ({
      value: opt,
      label: `Option ${opt}`,
      detail: 'Candidate Right-Side View',
    })),
    referenceAnswer: q3Task.correctOption,
    artifact: q3Task.rendered,
    explanationSummary: `Option ${q3Task.correctOption} is the unique valid Side View matching the ${q3Task.solid.solidVoxelCount}-voxel 3D solid. All 3 distractors look locally valid yet fail in 3D.`,
    proof3D: {
      gridN: q3Task.solid.gridN,
      witnessV: q3Task.solid.voxels,
      projection: {
        gridN: q3Task.solid.gridN,
        sideAxis,
        front: q3Task.front,
        top: q3Task.top,
        side: q3CorrectSide,
      },
      defaultMode: 'WITNESS',
    },
  });

  // Q4: Tier 2 Family C
  const q4Seed = base + 19;
  const q4Pack = await compileFamilyCAndControlD({
    seed: q4Seed,
    tier: 2,
    projectionStandard: standard,
    domainSkin: 'MECHANICAL_CAD',
    renderTier: 'CLEAN_CAD_LIGHT',
  });
  questions.push({
    index: 3,
    title: 'Find the 1 Broken Line',
    subtitle: 'Rung 3 Contradiction Localization · 4³ Mechanical CAD',
    rung: 3,
    taskFamily: 'FAMILY_C',
    tier: 2,
    domainSkin: 'MECHANICAL_CAD',
    projectionStandard: standard,
    seed: q4Pack.familyC.seed,
    syntheticId: q4Pack.familyC.rendered.sha256.slice(0, 8).toUpperCase(),
    promptQuestion:
      'This drawing is impossible in 3D. Exactly one of the four labeled lines (E1, E2, E3, or E4) can be repaired to restore a valid 3D solid. Which line is the defect?',
    options: (['E1', 'E2', 'E3', 'E4'] as const).map((lbl) => ({
      value: lbl,
      label: lbl,
      detail: `Labeled callout ${lbl}`,
    })),
    referenceAnswer: q4Pack.familyC.correctLabel,
    artifact: q4Pack.familyC.rendered,
    explanationSummary: `Callout ${q4Pack.familyC.correctLabel} is the unique broken line (${q4Pack.familyC.mutation.toState} instead of ${q4Pack.familyC.mutation.fromState}) whose repair restores a valid 3D solid.`,
    proof3D: {
      gridN: q4Pack.familyC.solid.gridN,
      witnessV: q4Pack.familyC.solid.voxels,
      projection: q4Pack.familyC.brokenProjection,
      mus: q4Pack.familyC.mus,
      defaultMode: 'MUS_CLASH',
    },
  });

  // Q5: Architectural Plan-Elevation
  const q5Seed = base + 29;
  const q5Task = await compileFamilyA({
    seed: q5Seed,
    tier: 2,
    projectionStandard: standard,
    domainSkin: 'ARCHITECTURAL_PLAN_ELEVATION',
    renderTier: 'CLEAN_CAD_LIGHT',
  });
  const q5ShowImpossible = !q2ShowImpossible;
  const q5Artifact = q5ShowImpossible ? q5Task.twinB.rendered : q5Task.twinA.rendered;
  questions.push({
    index: 4,
    title: 'Architectural Floor Plan & Elevation Test',
    subtitle: 'Rung 3 Architectural Massing · 4³ Plan-Elevation',
    rung: 3,
    taskFamily: 'FAMILY_A',
    tier: 2,
    domainSkin: 'ARCHITECTURAL_PLAN_ELEVATION',
    projectionStandard: standard,
    seed: q5Task.seed,
    syntheticId: q5Artifact.sha256.slice(0, 8).toUpperCase(),
    promptQuestion:
      'These architectural drawings show the Floor Plan, Front Elevation, and Side Elevation of a building volume. Is this 3D massing POSSIBLE or IMPOSSIBLE?',
    options: [
      { value: 'POSSIBLE', label: 'POSSIBLE', detail: 'Consistent 3D building massing' },
      {
        value: 'IMPOSSIBLE',
        label: 'IMPOSSIBLE',
        detail: 'Plan-elevation 3D clash',
      },
    ],
    referenceAnswer: q5ShowImpossible ? 'IMPOSSIBLE' : 'POSSIBLE',
    artifact: q5Artifact,
    explanationSummary: q5ShowImpossible
      ? `IMPOSSIBLE: Under an architectural plan-elevation skin, the exact same Dual-SAT solver proves a ${q5Task.twinB.mus.musEdges.length}-edge geometric clash: ${q5Task.twinB.mus.explanation}`
      : `POSSIBLE: A valid 3D architectural volume (${q5Task.solid.solidVoxelCount} unit blocks) matches the Floor Plan and both Elevations.`,
    proof3D: {
      gridN: q5Task.solid.gridN,
      witnessV: q5Task.twinA.globalSat.witnessV ?? q5Task.solid.voxels,
      projection: q5ShowImpossible ? q5Task.twinB.projection : q5Task.twinA.projection,
      mus: q5ShowImpossible ? q5Task.twinB.mus : undefined,
      defaultMode: q5ShowImpossible ? 'MUS_CLASH' : 'WITNESS',
    },
  });

  return questions;
}

export const HumanTestTab: React.FC<HumanTestTabProps> = ({
  existingSession,
  onSessionComplete,
  onOpenModelLab,
  resetTriggerNonce,
  onBusyChange,
}) => {
  const [sessionOffset, setSessionOffset] = useState(0);
  const [questions, setQuestions] = useState<CompiledHumanQuestion[]>([]);
  const [isCompiling, setIsCompiling] = useState(true);
  const [compileError, setCompileError] = useState<string | null>(null);

  const [currentIdx, setCurrentIdx] = useState(0);
  const [records, setRecords] = useState<HumanQuestionRecord[]>([]);
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [questionElapsedSec, setQuestionElapsedSec] = useState(0);
  const [show3DProof, setShow3DProof] = useState(false);
  const [proof3DMode, setProof3DMode] = useState<Proof3DMode>('WITNESS');
  const [completedSession, setCompletedSession] = useState<HumanCalibrationSession | null>(null);
  const [calibrationNotice, setCalibrationNotice] = useState<string | null>(null);

  const questionStartMsRef = useRef<number>(Date.now());
  const firstResetRef = useRef(true);
  const requestIdRef = useRef(0);
  const calibrationFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportHumanCalibration = (session: HumanCalibrationSession | null) => {
    if (!session) return;
    const content = serializeHumanCalibrationJson(session);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `human_calibration_${session.totalQuestions}q.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setCalibrationNotice(
      `Exported human_calibration_${session.totalQuestions}q.json (${session.accuracyPct}% across ${session.totalQuestions} responses).`
    );
  };

  const handleImportHumanCalibration = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const incoming = parseHumanCalibrationJson(text);
      if (!incoming) {
        setCalibrationNotice(
          'Invalid human_calibration.json file — no valid calibration records found.'
        );
        return;
      }
      const base = completedSession ?? existingSession;
      const merged = mergeHumanCalibrationSessions(base, incoming);
      saveHumanCalibrationSession(merged);
      if (completedSession) {
        setCompletedSession(merged);
      }
      onSessionComplete(merged);
      setCalibrationNotice(
        `Merged ${incoming.totalQuestions} responses from ${file.name} · Combined human baseline: ${merged.accuracyPct}% (${merged.correctCount}/${merged.totalQuestions}).`
      );
    } catch {
      setCalibrationNotice('Failed to read human_calibration.json file.');
    }
  };

  const startFreshSuite = useCallback(
    (nextOffset: number) => {
      const reqId = ++requestIdRef.current;
      setIsCompiling(true);
      setCompileError(null);
      setCompletedSession(null);
      setRecords([]);
      setCurrentIdx(0);
      setSelectedAnswer(null);
      setShow3DProof(false);
      setQuestionElapsedSec(0);
      onBusyChange?.(true);

      void (async () => {
        try {
          const compiled = await buildCuratedFiveQuestions(nextOffset);
          if (reqId !== requestIdRef.current) return;
          setQuestions(compiled);
          setProof3DMode(compiled[0]?.proof3D.defaultMode ?? 'WITNESS');
          questionStartMsRef.current = Date.now();
        } catch (err) {
          if (reqId !== requestIdRef.current) return;
          setCompileError(err instanceof Error ? err.message : String(err));
        } finally {
          if (reqId === requestIdRef.current) {
            setIsCompiling(false);
            onBusyChange?.(false);
          }
        }
      })();
    },
    [onBusyChange]
  );

  useEffect(() => {
    startFreshSuite(0);
  }, [startFreshSuite]);

  useEffect(() => {
    if (firstResetRef.current) {
      firstResetRef.current = false;
      return;
    }
    setSessionOffset((prev) => {
      const next = prev + 1;
      startFreshSuite(next);
      return next;
    });
  }, [resetTriggerNonce, startFreshSuite]);

  useEffect(() => {
    if (isCompiling || completedSession || selectedAnswer !== null || questions.length === 0) {
      return;
    }
    const timer = window.setInterval(() => {
      const elapsed = (Date.now() - questionStartMsRef.current) / 1000;
      setQuestionElapsedSec(elapsed);
    }, 100);
    return () => window.clearInterval(timer);
  }, [isCompiling, completedSession, selectedAnswer, questions.length, currentIdx]);

  const currentQuestion = questions[currentIdx] ?? null;

  const handleSelectOption = (optionValue: string) => {
    if (!currentQuestion || selectedAnswer !== null) return;
    const elapsedSec = Math.max(0.1, (Date.now() - questionStartMsRef.current) / 1000);
    setQuestionElapsedSec(elapsedSec);
    setSelectedAnswer(optionValue);
    setProof3DMode(currentQuestion.proof3D.defaultMode);

    const record: HumanQuestionRecord = {
      questionIndex: currentQuestion.index,
      label: currentQuestion.title,
      rung: currentQuestion.rung,
      taskFamily: currentQuestion.taskFamily,
      tier: currentQuestion.tier,
      domainSkin: currentQuestion.domainSkin,
      seed: currentQuestion.seed,
      promptQuestion: currentQuestion.promptQuestion,
      referenceAnswer: currentQuestion.referenceAnswer,
      userAnswer: optionValue,
      isCorrect: optionValue === currentQuestion.referenceAnswer,
      solveSeconds: Number(elapsedSec.toFixed(1)),
      imageSha256: currentQuestion.artifact.sha256,
    };

    setRecords((prev) => {
      const next = prev.filter((r) => r.questionIndex !== currentQuestion.index);
      return [...next, record].sort((a, b) => a.questionIndex - b.questionIndex);
    });
  };

  const handleNextOrFinish = () => {
    if (!currentQuestion || selectedAnswer === null) return;

    if (currentIdx < questions.length - 1) {
      const nextIdx = currentIdx + 1;
      setCurrentIdx(nextIdx);
      setSelectedAnswer(null);
      setShow3DProof(false);
      setQuestionElapsedSec(0);
      setProof3DMode(questions[nextIdx]?.proof3D.defaultMode ?? 'WITNESS');
      questionStartMsRef.current = Date.now();
      return;
    }

    const session = buildHumanCalibrationFromRecords(records, 1);
    saveHumanCalibrationSession(session);
    setCompletedSession(session);
    onSessionComplete(session);
  };

  const handleRetake = () => {
    const next = sessionOffset + 1;
    setSessionOffset(next);
    startFreshSuite(next);
  };

  if (isCompiling) {
    return (
      <div className="max-w-4xl mx-auto px-6 py-16">
        <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg p-10 text-center space-y-3">
          <RefreshCw className="w-6 h-6 text-[#06B6D4] animate-spin mx-auto" />
          <h2 className="text-base font-display font-semibold text-slate-100">
            Generating 5 Fresh Certified Blueprints…
          </h2>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            Running exact Dual-SAT proofs and pixel audits across line reading, 3D realizability,
            missing-view selection, 1-edge repair, and architectural plans.
          </p>
        </div>
      </div>
    );
  }

  if (compileError) {
    return (
      <div className="max-w-4xl mx-auto px-6 py-12">
        <div className="bg-[#0F1620] border border-[#EF4444]/40 rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2 text-[#EF4444] font-semibold">
            <ShieldAlert className="w-5 h-5" />
            Deterministic Suite Compilation Error
          </div>
          <p className="text-sm font-mono text-slate-300">{compileError}</p>
          <button
            type="button"
            onClick={handleRetake}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Retry With Fresh Seeds
          </button>
        </div>
      </div>
    );
  }

  // COMPLETION SUMMARY VIEW
  if (completedSession) {
    return (
      <div className="max-w-5xl mx-auto px-4 lg:px-8 py-6 space-y-6">
        <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
          <div className="px-6 py-5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-mono text-[#10B981]">
                Human Calibration Baseline Saved
              </div>
              <h1 className="text-xl font-display font-semibold text-slate-100">
                60-Second Spatial Intuition Test Complete
              </h1>
              <p className="text-sm text-slate-400">
                Your real human score is now synced with the Model Lab so judges can compare human
                3D reasoning against frontier vision models.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={calibrationFileInputRef}
                type="file"
                accept=".json"
                onChange={handleImportHumanCalibration}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => handleExportHumanCalibration(completedSession)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#10B981]" />
                Export JSON
              </button>
              <button
                type="button"
                onClick={() => calibrationFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[#06B6D4]" />
                Merge Teammate
              </button>
              <button
                type="button"
                onClick={handleRetake}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Retake
              </button>
              <button
                type="button"
                onClick={onOpenModelLab}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                Compare Against Frontier AI
              </button>
            </div>
          </div>

          {calibrationNotice && (
            <div className="px-6 py-2.5 bg-[#090D12] border-b border-[#1E293B] text-xs font-mono text-[#10B981]">
              {calibrationNotice}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#1E293B] bg-[#0B1017]">
            <div className="p-5">
              <div className="text-xs text-slate-400">Overall Human Accuracy</div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="text-3xl font-mono font-semibold tabular-nums text-[#10B981]">
                  {completedSession.accuracyPct}%
                </span>
                <span className="text-xs font-mono text-slate-400">
                  ({completedSession.correctCount}/{completedSession.totalQuestions} correct)
                </span>
              </div>
            </div>
            <div className="p-5">
              <div className="text-xs text-slate-400">Total Challenge Time</div>
              <div className="mt-1.5 text-3xl font-mono font-semibold tabular-nums text-slate-100">
                {completedSession.totalSeconds.toFixed(1)}s
              </div>
            </div>
            <div className="p-5">
              <div className="text-xs text-slate-400">Average Solve Time</div>
              <div className="mt-1.5 text-3xl font-mono font-semibold tabular-nums text-[#06B6D4]">
                {completedSession.avgSeconds.toFixed(1)}s
              </div>
            </div>
          </div>

          <div className="p-5">
            <div className="overflow-x-auto border border-[#1E293B] rounded-md">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B1017] text-slate-400 border-b border-[#1E293B]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">#</th>
                    <th className="px-4 py-2.5 font-medium">Challenge Task</th>
                    <th className="px-4 py-2.5 font-medium">Seed / SHA</th>
                    <th className="px-4 py-2.5 font-medium">Your Answer</th>
                    <th className="px-4 py-2.5 font-medium">Verified Truth</th>
                    <th className="px-4 py-2.5 font-medium text-right">Time</th>
                    <th className="px-4 py-2.5 font-medium text-right">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B]">
                  {completedSession.records.map((rec, idx) => (
                    <tr
                      key={`${rec.questionIndex}-${rec.seed}-${idx}`}
                      className="hover:bg-[#0B1017]/50"
                    >
                      <td className="px-4 py-3 font-mono text-slate-400">
                        Q{rec.questionIndex + 1}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-200">{rec.label}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          Rung {rec.rung} · Tier {rec.tier} ·{' '}
                          {rec.domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION'
                            ? 'Architectural'
                            : 'Mechanical'}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-400">
                        #{rec.seed} · {rec.imageSha256.slice(0, 8)}
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-slate-200">
                        {rec.userAnswer}
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-[#06B6D4]">
                        {rec.referenceAnswer}
                      </td>
                      <td className="px-4 py-3 font-mono text-right tabular-nums text-slate-300">
                        {rec.solveSeconds.toFixed(1)}s
                      </td>
                      <td className="px-4 py-3 text-right">
                        {rec.isCorrect ? (
                          <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#10B981]">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            PASS
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#EF4444]">
                            <XCircle className="w-3.5 h-3.5" />
                            MISS
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!currentQuestion) return null;

  const isAnswered = selectedAnswer !== null;
  const isCorrect = isAnswered && selectedAnswer === currentQuestion.referenceAnswer;
  const completedCountSoFar = records.length;
  const correctSoFar = records.filter((r) => r.isCorrect).length;

  return (
    <div className="max-w-6xl mx-auto px-4 lg:px-8 py-5 space-y-4">
      {/* Executive Story Header + Compact Progress */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-3 border-b border-[#1E293B]">
        <div className="space-y-1">
          <h1 className="text-lg sm:text-xl font-display font-semibold tracking-tight text-white">
            Can you spot the impossible blueprint?
          </h1>
          <p className="text-xs sm:text-sm text-slate-300">
            Question {currentIdx + 1} of {questions.length} · {currentQuestion.title}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
          {/* Clean Step Progress */}
          <div className="flex items-center gap-1.5">
            {questions.map((q, idx) => {
              const rec = records.find((r) => r.questionIndex === idx);
              let tone = 'bg-[#0F1620] border-[#1E293B] text-slate-500';
              if (rec) {
                tone = rec.isCorrect
                  ? 'bg-[#10B981]/15 border-[#10B981]/50 text-[#10B981]'
                  : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#EF4444]';
              } else if (idx === currentIdx) {
                tone = 'bg-[#06B6D4]/15 border-[#06B6D4] text-[#06B6D4]';
              }
              return (
                <div
                  key={q.index}
                  className={`w-7 h-7 rounded-md border text-xs font-semibold flex items-center justify-center ${tone}`}
                >
                  {idx + 1}
                </div>
              );
            })}
          </div>

          <span className="text-slate-600 hidden sm:inline">·</span>

          <div className="flex items-center gap-1.5 text-slate-300 tabular-nums">
            <Clock className="w-3.5 h-3.5 text-[#F59E0B]" />
            {questionElapsedSec.toFixed(1)}s
          </div>

          {completedCountSoFar > 0 && (
            <span className="text-slate-400 tabular-nums">
              Score <strong className="text-slate-100">{correctSoFar}/{completedCountSoFar}</strong>
            </span>
          )}

          <input
            ref={calibrationFileInputRef}
            type="file"
            accept=".json"
            onChange={handleImportHumanCalibration}
            className="hidden"
          />

          <div className="flex items-center gap-1.5">
            {existingSession && (
              <button
                type="button"
                onClick={() => handleExportHumanCalibration(existingSession)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-[11px] text-slate-300 cursor-pointer"
                title="Export saved human_calibration.json"
              >
                <Download className="w-3 h-3 text-[#10B981]" />
                {existingSession.accuracyPct}%
              </button>
            )}
            <button
              type="button"
              onClick={() => calibrationFileInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-[11px] text-slate-300 cursor-pointer"
              title="Merge teammate human_calibration.json"
            >
              <Upload className="w-3 h-3 text-[#06B6D4]" />
              Merge
            </button>
          </div>
        </div>
      </div>

      {calibrationNotice && (
        <div className="bg-[#10B981]/10 border border-[#10B981]/35 rounded-md px-4 py-2 text-xs font-mono text-[#10B981]">
          {calibrationNotice}
        </div>
      )}

      {/* Main Focused Question Stage */}
      <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
        <ContractBadgeBar
          syntheticId={currentQuestion.syntheticId}
          answerHidden={!isAnswered}
          extraMeta={`Seed ${currentQuestion.seed} · Rung ${currentQuestion.rung} · Tier ${currentQuestion.tier}`}
        />

        <div className="grid grid-cols-1 lg:grid-cols-12">
          {/* Crisp Architectural Drafting Sheet */}
          <div className="lg:col-span-8 bg-[#F1F5F9] p-4 border-b lg:border-b-0 lg:border-r border-[#1E293B] flex flex-col items-center justify-center">
            <img
              src={currentQuestion.artifact.pngDataUrl}
              alt={currentQuestion.title}
              referrerPolicy="no-referrer"
              className="w-full max-w-[740px] h-auto rounded-md border border-slate-300 bg-[#F8FAFC] select-none shadow-xs"
            />
            <div className="w-full max-w-[740px] mt-2 flex items-center justify-between text-xs text-slate-700">
              <span className="font-medium">{currentQuestion.subtitle}</span>
              <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                {currentQuestion.artifact.width}×{currentQuestion.artifact.height}px · SHA{' '}
                {currentQuestion.artifact.sha256.slice(0, 10)}
              </span>
            </div>
          </div>

          {/* Decision Panel */}
          <div className="lg:col-span-4 p-5 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div>
                <div className="text-xs font-medium text-[#06B6D4]">Your Assessment</div>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-100">
                  {currentQuestion.promptQuestion}
                </p>
              </div>

              <div className="space-y-2">
                {currentQuestion.options.map((opt) => {
                  const isUserPick = selectedAnswer === opt.value;
                  const isTruth = opt.value === currentQuestion.referenceAnswer;
                  let buttonStyle =
                    'bg-[#090D12] border-[#1E293B] hover:border-[#06B6D4] hover:bg-[#141D2A] text-slate-200';

                  if (isAnswered) {
                    if (isTruth) {
                      buttonStyle = 'bg-[#10B981]/12 border-[#10B981] text-[#10B981]';
                    } else if (isUserPick && !isTruth) {
                      buttonStyle = 'bg-[#EF4444]/12 border-[#EF4444] text-[#EF4444]';
                    } else {
                      buttonStyle = 'bg-[#090D12]/50 border-[#1E293B] text-slate-500 opacity-65';
                    }
                  }

                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={isAnswered}
                      onClick={() => handleSelectOption(opt.value)}
                      className={`w-full text-left px-4 py-3 rounded-md border transition-colors flex items-center justify-between gap-3 ${buttonStyle} ${
                        isAnswered ? 'cursor-default' : 'cursor-pointer'
                      }`}
                    >
                      <div>
                        <div className="font-mono font-semibold text-sm">{opt.label}</div>
                        {opt.detail && (
                          <div className="text-xs opacity-75 mt-0.5">{opt.detail}</div>
                        )}
                      </div>
                      {isAnswered && isTruth && (
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-[#10B981]" />
                      )}
                      {isAnswered && isUserPick && !isTruth && (
                        <XCircle className="w-4 h-4 shrink-0 text-[#EF4444]" />
                      )}
                    </button>
                  );
                })}
              </div>

              {isAnswered && (
                <div
                  className={`rounded-md border p-3.5 space-y-2 ${
                    isCorrect
                      ? 'bg-[#10B981]/10 border-[#10B981]/35'
                      : 'bg-[#EF4444]/10 border-[#EF4444]/35'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`inline-flex items-center gap-1.5 font-mono text-xs font-semibold ${
                        isCorrect ? 'text-[#10B981]' : 'text-[#EF4444]'
                      }`}
                    >
                      {isCorrect ? (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          Correct
                        </>
                      ) : (
                        <>
                          <XCircle className="w-4 h-4" />
                          Truth: {currentQuestion.referenceAnswer}
                        </>
                      )}
                    </span>
                    <span className="font-mono text-xs text-slate-300 tabular-nums">
                      {questionElapsedSec.toFixed(1)}s
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-300">
                    {currentQuestion.explanationSummary}
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-2 pt-3 border-t border-[#1E293B]">
              {isAnswered ? (
                <>
                  <button
                    type="button"
                    onClick={() => setShow3DProof((v) => !v)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md border border-[#1E293B] bg-[#141D2A] hover:bg-slate-800 text-slate-100 text-xs font-medium transition-colors cursor-pointer"
                  >
                    <Box className="w-3.5 h-3.5 text-[#06B6D4]" />
                    {show3DProof ? 'Hide 3D Proof' : 'Inspect 3D Proof'}
                  </button>
                  <button
                    type="button"
                    onClick={handleNextOrFinish}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    {currentIdx < questions.length - 1 ? (
                      <>
                        Next Question ({currentIdx + 2}/{questions.length})
                        <ArrowRight className="w-3.5 h-3.5" />
                      </>
                    ) : (
                      <>
                        Finish &amp; Save Human Baseline
                        <ShieldCheck className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>
                </>
              ) : (
                <div className="text-xs text-slate-500 text-center py-1">
                  Pick an answer above to reveal the live 3D proof.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Expandable 3D Visual-Hull Proof */}
      {isAnswered && show3DProof && (
        <ProofScene3D
          gridN={currentQuestion.proof3D.gridN}
          sideAxis={projectionSideAxis(currentQuestion.projectionStandard)}
          witnessV={currentQuestion.proof3D.witnessV}
          projection={currentQuestion.proof3D.projection}
          mus={currentQuestion.proof3D.mus}
          mode={proof3DMode}
          onModeChange={setProof3DMode}
          compact
        />
      )}
    </div>
  );
};
