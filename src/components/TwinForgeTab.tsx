import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Dices,
  Eye,
  EyeOff,
  FlaskConical,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  AmbiguousTask,
  ControlDTask,
  DifficultyTier,
  DomainSkin,
  EdgeRef,
  FamilyATask,
  FamilyBTask,
  FamilyCTask,
  LocalSatResult,
  MusExtractionResult,
  OrthographicProjection,
  ProjectionStandard,
  RenderTier,
  Rung1Task,
  Rung2Task,
  UniqueTask,
  ViewKey,
  VoxelGrid,
} from '../engine/types';
import {
  compileAmbiguousTask,
  compileFamilyA,
  compileFamilyB,
  compileFamilyCAndControlD,
  compileRung1,
  compileRung2,
  compileUniqueTask,
} from '../engine/taskFactory';
import {
  THREE_REGIME_PROMPT_ARCH,
  THREE_REGIME_PROMPT_MECH,
} from '../engine/evalBatchCompiler';
import {
  isInfrastructureErrorRecord,
  loadStoredEvalRecords,
  parseEvalRecordsFromJsonl,
  saveStoredEvalRecords,
} from '../engine/evalMetrics';
import { EvalRecord, EvalTaskPayload, ProviderConfigStatus } from '../types/eval';
import { projectionSideAxis } from '../engine/renderer';
import { ForgeConfigState, TaskFamilySelection } from '../types/studio';
import {
  BlueprintCalloutItem,
  BlueprintRepairVisual,
  SingleBlueprintViewer,
  TwinBlueprintComparator,
} from './BlueprintComparator';
import { Proof3DMode, ProofScene3D } from './ProofScene3D';
import { RlvrPayloadData, RlvrPayloadModal } from './RlvrPayloadModal';

type CompiledForgePayload =
  | { kind: 'RUNG_0'; task: ControlDTask; companionFamilyC: FamilyCTask }
  | { kind: 'RUNG_1'; task: Rung1Task }
  | { kind: 'RUNG_2'; task: Rung2Task }
  | { kind: 'FAMILY_A'; task: FamilyATask }
  | { kind: 'FAMILY_AMBIGUOUS'; task: AmbiguousTask }
  | { kind: 'FAMILY_UNIQUE'; task: UniqueTask }
  | { kind: 'FAMILY_B'; task: FamilyBTask }
  | { kind: 'FAMILY_C'; task: FamilyCTask };

interface TwinForgeTabProps {
  config: ForgeConfigState;
  onConfigChange: (next: ForgeConfigState) => void;
  compileTriggerNonce: number;
  openAuditNonce?: number;
  onAuditStatusChange?: (status: 'PASS' | 'DROP' | null) => void;
  onBusyChange?: (busy: boolean) => void;
  onStartHumanTest?: () => void;
  onOpenModelLab?: () => void;
}

interface DemoPreset {
  id: string;
  label: string;
  accent: 'red' | 'amber' | 'emerald' | 'cyan';
  config: ForgeConfigState;
}

const DEMO_PRESETS: DemoPreset[] = [
  {
    id: 'unsat',
    label: '1. Impossible (UNSAT)',
    accent: 'red',
    config: {
      seed: 42,
      tier: 2,
      taskFamily: 'FAMILY_A',
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    },
  },
  {
    id: 'ambiguous',
    label: '2. Ambiguous (SAT ≥ 2)',
    accent: 'amber',
    config: {
      seed: 42,
      tier: 2,
      taskFamily: 'FAMILY_AMBIGUOUS',
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    },
  },
  {
    id: 'unique',
    label: '3. Unique (SAT = 1)',
    accent: 'emerald',
    config: {
      seed: 42,
      tier: 2,
      taskFamily: 'FAMILY_UNIQUE',
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    },
  },
  {
    id: 'repair',
    label: '4. 1-Edge Repair',
    accent: 'cyan',
    config: {
      seed: 108,
      tier: 2,
      taskFamily: 'FAMILY_C',
      projectionStandard: 'ASME_THIRD_ANGLE',
      domainSkin: 'MECHANICAL_CAD',
      renderTier: 'CLEAN_CAD_LIGHT',
    },
  },
];

const INLINE_GEMINI_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
const EXTERNAL_REPLAY_MODELS: Array<{
  id: string;
  label: string;
  provider: 'openai' | 'anthropic';
  envVar: string;
}> = [
  { id: 'gpt-4o', label: 'GPT-4o', provider: 'openai', envVar: 'OPENAI_API_KEY' },
  {
    id: 'claude-sonnet-4-5',
    label: 'Claude Sonnet 4.5',
    provider: 'anthropic',
    envVar: 'ANTHROPIC_API_KEY',
  },
];

function formatEdgeLabel(edge: EdgeRef, standard: ProjectionStandard): string {
  const vName =
    edge.view === 'FRONT'
      ? 'Front'
      : edge.view === 'TOP'
        ? 'Top'
        : standard === 'ASME_THIRD_ANGLE'
          ? 'Right-Side'
          : 'Left-Side';
  return `${vName} ${edge.orientation}(${edge.r},${edge.c})`;
}

function formatSolveMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0.1) return '< 0.1 ms';
  if (ms < 10) return `${ms.toFixed(2)} ms`;
  return `${ms.toFixed(1)} ms`;
}

function sameEdgeRef(a: EdgeRef, b: EdgeRef): boolean {
  return (
    a.view === b.view &&
    a.orientation === b.orientation &&
    a.r === b.r &&
    a.c === b.c
  );
}

export const TwinForgeTab: React.FC<TwinForgeTabProps> = ({
  config,
  onConfigChange,
  compileTriggerNonce,
  openAuditNonce = 0,
  onAuditStatusChange,
  onBusyChange,
  onStartHumanTest,
  onOpenModelLab,
}) => {
  const [seedDraft, setSeedDraft] = useState<string>(String(config.seed));
  const [payload, setPayload] = useState<CompiledForgePayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [totalCompileMs, setTotalCompileMs] = useState<number>(0);

  // Interactive workspace state
  const [repairApplied, setRepairApplied] = useState<boolean>(false);
  const [revealTruthOther, setRevealTruthOther] = useState<boolean>(true);
  const [proof3DMode, setProof3DMode] = useState<Proof3DMode>('MUS_CLASH');
  const [activeTwin, setActiveTwin] = useState<'A' | 'B'>('B');
  const [selectedMusIdx, setSelectedMusIdx] = useState<number | null>(null);
  const [hoveredMusIdx, setHoveredMusIdx] = useState<number | null>(null);
  const [selectedCalloutLabel, setSelectedCalloutLabel] = useState<string | null>(null);
  const [hoveredCalloutLabel, setHoveredCalloutLabel] = useState<string | null>(null);

  // Progressive disclosure modals & accordions
  const [traceOpen, setTraceOpen] = useState<boolean>(false);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);
  const [rlvrModalOpen, setRlvrModalOpen] = useState<boolean>(false);
  const [paramsOpen, setParamsOpen] = useState<boolean>(false);

  // Live Frontier-Model Reality Check + Cached Replay state (strictly real records, zero mocks)
  const [providerStatus, setProviderStatus] = useState<ProviderConfigStatus>({
    gemini: true,
    openai: false,
    anthropic: false,
  });
  const [cachedRecords, setCachedRecords] = useState<EvalRecord[]>(() =>
    loadStoredEvalRecords()
  );
  const [probingLive, setProbingLive] = useState<boolean>(false);
  const [liveProbeRecords, setLiveProbeRecords] = useState<EvalRecord[] | null>(null);
  const [liveProbeError, setLiveProbeError] = useState<string | null>(null);

  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSeedDraft(String(config.seed));
  }, [config.seed]);

  // Open Formal Proof & Pixel Audit slide-over when triggered from top navigation bar
  useEffect(() => {
    if (openAuditNonce > 0) {
      setInspectorOpen(true);
    }
  }, [openAuditNonce]);

  // Fetch provider configuration + optional committed JSONL replay records on mount
  useEffect(() => {
    let active = true;
    fetch('/api/eval/config', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.providers) {
          setProviderStatus(data.providers as ProviderConfigStatus);
        }
      })
      .catch(() => {
        // Retain safe default (Gemini built-in, external providers cached replay)
      });

    // Optional real empirical JSONL replay if committed in public/data
    fetch('/data/verified_eval_run.jsonl', { cache: 'no-store' })
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        if (!active || !text || !text.trim()) return;
        const { records: parsed } = parseEvalRecordsFromJsonl(text);
        if (parsed.length > 0) {
          setCachedRecords((prev) => {
            const seen = new Set(prev.map((r) => `${r.taskId}:${r.modelId}`));
            const merged = [...prev];
            for (const rec of parsed) {
              const key = `${rec.taskId}:${rec.modelId}`;
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(rec);
              }
            }
            return merged;
          });
        }
      })
      .catch(() => {
        // Optional file absent
      });

    return () => {
      active = false;
    };
  }, []);

  // Close CAD Parameters popover on outside click or Escape
  useEffect(() => {
    if (!paramsOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setParamsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setParamsOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      window.removeEventListener('keydown', handleKey);
    };
  }, [paramsOpen]);

  const compileCurrent = useCallback(
    async (cfg: ForgeConfigState) => {
      setLoading(true);
      onBusyChange?.(true);
      setError(null);
      setSelectedMusIdx(null);
      setHoveredMusIdx(null);
      setSelectedCalloutLabel(null);
      setHoveredCalloutLabel(null);
      setRepairApplied(false);
      setTraceOpen(false);
      setLiveProbeRecords(null);
      setLiveProbeError(null);
      const t0 = performance.now();

      try {
        const baseFactoryConfig = {
          seed: cfg.seed,
          tier: cfg.tier,
          projectionStandard: cfg.projectionStandard,
          domainSkin: cfg.domainSkin,
          renderTier: cfg.renderTier,
        };

        let result: CompiledForgePayload;
        if (cfg.taskFamily === 'FAMILY_A') {
          const task = await compileFamilyA(baseFactoryConfig);
          result = { kind: 'FAMILY_A', task };
          setProof3DMode('MUS_CLASH');
          setActiveTwin('B');
        } else if (cfg.taskFamily === 'FAMILY_AMBIGUOUS') {
          const task = await compileAmbiguousTask(baseFactoryConfig);
          result = { kind: 'FAMILY_AMBIGUOUS', task };
          setProof3DMode('AMBIGUOUS_DIFF');
        } else if (cfg.taskFamily === 'FAMILY_UNIQUE') {
          const task = await compileUniqueTask(baseFactoryConfig);
          result = { kind: 'FAMILY_UNIQUE', task };
          setProof3DMode('WITNESS');
        } else if (cfg.taskFamily === 'FAMILY_B') {
          const task = await compileFamilyB(baseFactoryConfig);
          result = { kind: 'FAMILY_B', task };
          setProof3DMode('WITNESS');
        } else if (cfg.taskFamily === 'FAMILY_C') {
          const { familyC } = await compileFamilyCAndControlD(baseFactoryConfig);
          result = { kind: 'FAMILY_C', task: familyC };
          setProof3DMode('MUS_CLASH');
        } else if (cfg.taskFamily === 'RUNG_0') {
          const { familyC, controlD } = await compileFamilyCAndControlD(baseFactoryConfig);
          result = { kind: 'RUNG_0', task: controlD, companionFamilyC: familyC };
          setProof3DMode('WITNESS');
        } else if (cfg.taskFamily === 'RUNG_1') {
          const task = await compileRung1(baseFactoryConfig);
          result = { kind: 'RUNG_1', task };
          setProof3DMode('WITNESS');
        } else {
          const task = await compileRung2(baseFactoryConfig);
          result = { kind: 'RUNG_2', task };
          setProof3DMode('WITNESS');
        }

        setPayload(result);
        setTotalCompileMs(performance.now() - t0);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Deterministic task compilation failed');
      } finally {
        setLoading(false);
        onBusyChange?.(false);
      }
    },
    [onBusyChange]
  );

  useEffect(() => {
    void compileCurrent(config);
  }, [config, compileTriggerNonce, compileCurrent]);

  const handleSeedCommit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const parsed = Number.parseInt(seedDraft, 10);
    const clean = Number.isFinite(parsed) && parsed >= 0 ? parsed : 42;
    setSeedDraft(String(clean));
    if (clean === config.seed) {
      void compileCurrent(config);
    } else {
      onConfigChange({ ...config, seed: clean });
    }
  };

  const handleRandomizeSeed = () => {
    const next = Math.floor(Math.random() * 99998) + 1;
    setSeedDraft(String(next));
    onConfigChange({ ...config, seed: next });
  };

  const sideAxis = projectionSideAxis(config.projectionStandard);

  const inspection = useMemo(() => {
    if (!payload) return null;

    if (payload.kind === 'FAMILY_A') {
      const t = payload.task;
      const mutEdge: EdgeRef = {
        view: t.twinB.mutation.view,
        orientation: t.twinB.mutation.orientation,
        r: t.twinB.mutation.r,
        c: t.twinB.mutation.c,
        state: t.twinB.mutation.toState,
      };
      const mutLabel = formatEdgeLabel(mutEdge, config.projectionStandard);
      return {
        syntheticId: `UNSAT-T${t.solid.tier}-S${t.seed}`,
        regimeCode: 'UNSAT',
        regimeLabel: 'Provably Impossible (UNSAT)',
        gridN: t.solid.gridN,
        referenceAnswer: `${mutLabel}: ${t.twinB.mutation.toState} → ${t.twinB.mutation.fromState} (Restores Twin A · Global-SAT)`,
        expectedVerdict: 'IMPOSSIBLE',
        globalStatus:
          repairApplied || activeTwin === 'A'
            ? t.twinA.globalSat.status
            : t.twinB.globalSat.status,
        globalSolveMs:
          repairApplied || activeTwin === 'A'
            ? t.twinA.globalSat.solveMs
            : t.twinB.globalSat.solveMs + t.twinB.mus.solveMs,
        localSat: activeTwin === 'A' ? t.twinA.localSat : t.twinB.localSat,
        witnessV: t.twinA.globalSat.witnessV ?? t.solid.voxels,
        witnessV2: undefined as VoxelGrid | undefined,
        diffVoxels: [] as Array<[number, number, number]>,
        witness1OnlyVoxels: [] as Array<[number, number, number]>,
        witness2OnlyVoxels: [] as Array<[number, number, number]>,
        projection3D:
          repairApplied || activeTwin === 'A' ? t.twinA.projection : t.twinB.projection,
        mus: t.twinB.mus,
        audit: t.pairAudit,
        artifactForHash:
          repairApplied || activeTwin === 'A' ? t.twinA.rendered : t.twinB.rendered,
        features: t.solid.features.map((f) => f.type),
        hiddenLines: t.solid.hiddenLineSegments,
        subNonce: t.subNonce,
        supportsInteractiveRepair: true,
        minimalRepairLabel: repairApplied ? 'Repaired · SAT' : '1 Edge',
        conflictingRaysLabel: repairApplied
          ? '0 Rays (Repaired)'
          : `${t.twinB.mus.musEdges.length} Rays`,
        repairEdgeMeta: {
          edge: mutEdge,
          fromState: t.twinB.mutation.toState,
          toState: t.twinB.mutation.fromState,
          roi: t.twinB.rendered.surgicalRoi,
        },
      };
    }

    if (payload.kind === 'FAMILY_AMBIGUOUS') {
      const t = payload.task;
      const diffSample = t.diffVoxels
        .slice(0, 3)
        .map(([x, y, z]) => `(${x},${y},${z})`)
        .join(', ');
      return {
        syntheticId: `AMBG-T${t.solid.tier}-S${t.seed}`,
        regimeCode: 'AMBIGUOUS',
        regimeLabel: 'Provably Ambiguous (SAT ≥ 2)',
        gridN: t.solid.gridN,
        referenceAnswer: `AMBIGUOUS (SAT ≥ 2 · ${t.diffVoxels.length} differing voxel${
          t.diffVoxels.length === 1 ? '' : 's'
        }: ${diffSample})`,
        expectedVerdict: 'AMBIGUOUS',
        globalStatus: t.regimeProof.firstSat.status,
        globalSolveMs: t.regimeProof.solveMs,
        localSat: t.localSat,
        witnessV: t.witness1,
        witnessV2: t.witness2,
        diffVoxels: t.diffVoxels,
        witness1OnlyVoxels: t.witness1OnlyVoxels,
        witness2OnlyVoxels: t.witness2OnlyVoxels,
        projection3D: t.projection,
        mus: undefined as MusExtractionResult | undefined,
        audit: t.audit,
        artifactForHash: t.rendered,
        features: t.solid.features.map((f) => f.type),
        hiddenLines: t.solid.hiddenLineSegments,
        subNonce: t.subNonce,
        supportsInteractiveRepair: false,
        minimalRepairLabel: 'N/A',
        conflictingRaysLabel: `2 Solids · ${t.diffVoxels.length} Diff Voxel${
          t.diffVoxels.length === 1 ? '' : 's'
        }`,
        repairEdgeMeta: null,
      };
    }

    if (payload.kind === 'FAMILY_UNIQUE') {
      const t = payload.task;
      return {
        syntheticId: `UNIQ-T${t.solid.tier}-S${t.seed}`,
        regimeCode: 'UNIQUE',
        regimeLabel: 'Uniquely Determinable (SAT = 1)',
        gridN: t.solid.gridN,
        referenceAnswer: `UNIQUE (SAT = 1 · Blocking-clause exclusion verified in ${formatSolveMs(
          t.regimeProof.solveMs
        )})`,
        expectedVerdict: 'UNIQUE',
        globalStatus: t.regimeProof.firstSat.status,
        globalSolveMs: t.regimeProof.solveMs,
        localSat: t.localSat,
        witnessV: t.witness1,
        witnessV2: undefined as VoxelGrid | undefined,
        diffVoxels: [] as Array<[number, number, number]>,
        witness1OnlyVoxels: [] as Array<[number, number, number]>,
        witness2OnlyVoxels: [] as Array<[number, number, number]>,
        projection3D: t.projection,
        mus: undefined as MusExtractionResult | undefined,
        audit: t.audit,
        artifactForHash: t.rendered,
        features: t.solid.features.map((f) => f.type),
        hiddenLines: t.solid.hiddenLineSegments,
        subNonce: t.subNonce,
        supportsInteractiveRepair: false,
        minimalRepairLabel: 'N/A',
        conflictingRaysLabel: '0 Conflicts',
        repairEdgeMeta: null,
      };
    }

    if (payload.kind === 'FAMILY_C') {
      const t = payload.task;
      const keyCand = t.candidates.find((c) => c.label === t.correctLabel)!;
      const edgeName = formatEdgeLabel(keyCand.edge, config.projectionStandard);
      const targetState = keyCand.repairedToState ?? 'SOLID';
      const keyBox = t.rendered.edgeBoxes.find((b) =>
        sameEdgeRef(
          {
            view: b.view,
            orientation: b.orientation,
            r: b.r,
            c: b.c,
            state: keyCand.edge.state,
          },
          keyCand.edge
        )
      );
      return {
        syntheticId: `FC-T${t.solid.tier}-S${t.seed}`,
        regimeCode: 'UNSAT_REPAIR',
        regimeLabel: '1-Edge Repair (E1–E4)',
        gridN: t.solid.gridN,
        referenceAnswer: `${t.correctLabel} (${edgeName}: ${keyCand.edge.state} → ${targetState} · Restores Global-SAT)`,
        expectedVerdict: t.correctLabel,
        globalStatus: repairApplied ? 'SAT' : t.globalSat.status,
        globalSolveMs: repairApplied
          ? t.globalSat.solveMs
          : t.globalSat.solveMs + t.mus.solveMs,
        localSat: t.localSat,
        witnessV: t.solid.voxels,
        witnessV2: undefined as VoxelGrid | undefined,
        diffVoxels: [] as Array<[number, number, number]>,
        witness1OnlyVoxels: [] as Array<[number, number, number]>,
        witness2OnlyVoxels: [] as Array<[number, number, number]>,
        projection3D: t.brokenProjection,
        mus: t.mus,
        audit: t.audit,
        artifactForHash: t.rendered,
        features: t.solid.features.map((f) => f.type),
        hiddenLines: t.solid.hiddenLineSegments,
        subNonce: t.subNonce,
        supportsInteractiveRepair: true,
        minimalRepairLabel: repairApplied ? `${t.correctLabel} · SAT` : '1 Edge',
        conflictingRaysLabel: repairApplied
          ? '0 Rays (Repaired)'
          : `${t.mus.musEdges.length} Rays`,
        repairEdgeMeta: {
          callout: t.correctLabel,
          edge: keyCand.edge,
          fromState: keyCand.edge.state,
          toState: targetState,
          roi: keyBox?.roi ?? t.rendered.surgicalRoi,
        },
      };
    }

    if (payload.kind === 'FAMILY_B') {
      const t = payload.task;
      const validOpt = t.options.find((o) => o.isCorrect)!;
      return {
        syntheticId: `FB-T${t.solid.tier}-S${t.seed}`,
        regimeCode: 'MISSING_SIDE',
        regimeLabel: 'Missing Side View (4-Way)',
        gridN: t.solid.gridN,
        referenceAnswer: `Option ${t.correctOption} (Unique Global-SAT witness solid)`,
        expectedVerdict: t.correctOption,
        globalStatus: validOpt.globalSat.status,
        globalSolveMs: validOpt.globalSat.solveMs,
        localSat: {
          FRONT: t.frontLocalSat,
          TOP: t.topLocalSat,
          SIDE: validOpt.localSat,
        } as Record<ViewKey, LocalSatResult>,
        witnessV: validOpt.globalSat.witnessV ?? t.solid.voxels,
        witnessV2: undefined as VoxelGrid | undefined,
        diffVoxels: [] as Array<[number, number, number]>,
        witness1OnlyVoxels: [] as Array<[number, number, number]>,
        witness2OnlyVoxels: [] as Array<[number, number, number]>,
        projection3D: {
          gridN: t.solid.gridN,
          sideAxis,
          front: t.front,
          top: t.top,
          side: validOpt.sideView,
        } as OrthographicProjection,
        mus: undefined as MusExtractionResult | undefined,
        audit: t.audit,
        artifactForHash: t.rendered,
        features: t.solid.features.map((f) => f.type),
        hiddenLines: t.solid.hiddenLineSegments,
        subNonce: t.subNonce,
        supportsInteractiveRepair: false,
        minimalRepairLabel: 'N/A',
        conflictingRaysLabel: '3 UNSAT Distractors',
        repairEdgeMeta: null,
      };
    }

    if (payload.kind === 'RUNG_0') {
      const t = payload.task;
      const fc = payload.companionFamilyC;
      return {
        syntheticId: `R0-T${fc.solid.tier}-S${t.seed}`,
        regimeCode: 'RUNG_0_PERCEPTION',
        regimeLabel: 'Rung 0 · Perception Control',
        gridN: fc.solid.gridN,
        referenceAnswer: `${t.groundTruthState} at ${t.targetLabel}`,
        expectedVerdict: t.groundTruthState,
        globalStatus: fc.globalSat.status,
        globalSolveMs: fc.globalSat.solveMs,
        localSat: fc.localSat,
        witnessV: fc.solid.voxels,
        witnessV2: undefined as VoxelGrid | undefined,
        diffVoxels: [] as Array<[number, number, number]>,
        witness1OnlyVoxels: [] as Array<[number, number, number]>,
        witness2OnlyVoxels: [] as Array<[number, number, number]>,
        projection3D: fc.brokenProjection,
        mus: fc.mus,
        audit: t.audit,
        artifactForHash: t.rendered,
        features: fc.solid.features.map((f) => f.type),
        hiddenLines: fc.solid.hiddenLineSegments,
        subNonce: t.subNonce,
        supportsInteractiveRepair: false,
        minimalRepairLabel: 'N/A',
        conflictingRaysLabel: `${fc.mus.musEdges.length} Rays`,
        repairEdgeMeta: null,
      };
    }

    if (payload.kind === 'RUNG_1') {
      const t = payload.task;
      return {
        syntheticId: `R1-N3-S${t.seed}`,
        regimeCode: 'RUNG_1_ALIGNMENT',
        regimeLabel: 'Rung 1 · 2-View Alignment',
        gridN: t.solid.gridN,
        referenceAnswer: `Twin A: POSSIBLE · Twin B: IMPOSSIBLE (${t.mutation.kind})`,
        expectedVerdict: 'IMPOSSIBLE',
        globalStatus: activeTwin === 'A' ? t.validSat.status : t.invalidSat.status,
        globalSolveMs: activeTwin === 'A' ? t.validSat.solveMs : t.invalidSat.solveMs,
        localSat: {
          FRONT: t.localSatInvalid.FRONT,
          TOP: t.localSatInvalid.TOP,
        } as Partial<Record<ViewKey, LocalSatResult>>,
        witnessV: t.validSat.witnessV ?? t.solid.voxels,
        witnessV2: undefined as VoxelGrid | undefined,
        diffVoxels: [] as Array<[number, number, number]>,
        witness1OnlyVoxels: [] as Array<[number, number, number]>,
        witness2OnlyVoxels: [] as Array<[number, number, number]>,
        projection3D: undefined,
        mus: undefined,
        audit: t.audit,
        artifactForHash: activeTwin === 'A' ? t.renderedValid : t.renderedInvalid,
        features: t.solid.features.map((f) => f.type),
        hiddenLines: 0,
        subNonce: t.subNonce,
        supportsInteractiveRepair: false,
        minimalRepairLabel: '1 Edge',
        conflictingRaysLabel: '2-View Fault',
        repairEdgeMeta: null,
      };
    }

    const t = payload.task;
    return {
      syntheticId: `R2-N3-S${t.seed}`,
      regimeCode: 'RUNG_2_VISIBLE',
      regimeLabel: 'Rung 2 · Visible-Only 3D',
      gridN: t.solid.gridN,
      referenceAnswer: `Twin A: POSSIBLE · Twin B: IMPOSSIBLE (${t.mutation.kind})`,
      expectedVerdict: 'IMPOSSIBLE',
      globalStatus: activeTwin === 'A' ? t.validSat.status : t.invalidSat.status,
      globalSolveMs: activeTwin === 'A' ? t.validSat.solveMs : t.invalidSat.solveMs,
      localSat: t.localSatInvalid,
      witnessV: t.validSat.witnessV ?? t.solid.voxels,
      witnessV2: undefined as VoxelGrid | undefined,
      diffVoxels: [] as Array<[number, number, number]>,
      witness1OnlyVoxels: [] as Array<[number, number, number]>,
      witness2OnlyVoxels: [] as Array<[number, number, number]>,
      projection3D: activeTwin === 'A' ? t.validProjection : t.invalidProjection,
      mus: undefined,
      audit: t.audit,
      artifactForHash: activeTwin === 'A' ? t.renderedValid : t.renderedInvalid,
      features: t.solid.features.map((f) => f.type),
      hiddenLines: 0,
      subNonce: t.subNonce,
      supportsInteractiveRepair: false,
      minimalRepairLabel: '1 Edge',
      conflictingRaysLabel: 'Visible 3D Fault',
      repairEdgeMeta: null,
    };
  }, [payload, config.projectionStandard, activeTwin, repairApplied, sideAxis]);

  // Sync top-bar Proof & Audit status pill whenever inspection updates
  useEffect(() => {
    if (inspection?.audit.status) {
      onAuditStatusChange?.(inspection.audit.status);
    }
  }, [inspection?.audit.status, onAuditStatusChange]);

  // Map Family C callouts (E1-E4) to MUS indices for instant synchronized 2D <-> 3D highlighting
  const familyCCallouts = useMemo<BlueprintCalloutItem[]>(() => {
    if (payload?.kind !== 'FAMILY_C') return [];
    const musEdges = payload.task.mus.musEdges;
    return payload.task.candidates.map((cand) => {
      const idx = musEdges.findIndex((m) => sameEdgeRef(m, cand.edge));
      return {
        label: cand.label,
        edge: cand.edge,
        musIndex: idx >= 0 ? idx : null,
      };
    });
  }, [payload]);

  // Effective synced highlight indices (hover takes immediate priority over click selection)
  const effectiveMusIdx = hoveredMusIdx ?? selectedMusIdx;
  const effectiveCalloutLabel = hoveredCalloutLabel ?? selectedCalloutLabel;

  // Build animated 2D repair overlay config when repair is applied
  const repairVisual = useMemo<BlueprintRepairVisual | undefined>(() => {
    if (!inspection?.repairEdgeMeta?.roi) return undefined;
    return {
      roi: inspection.repairEdgeMeta.roi,
      orientation: inspection.repairEdgeMeta.edge.orientation,
      fromState: inspection.repairEdgeMeta.fromState,
      toState: inspection.repairEdgeMeta.toState,
      applied: repairApplied,
    };
  }, [inspection, repairApplied]);

  // Toggle interactive 1-Edge Repair & Verify SAT
  const handleApplyRepair = () => {
    setRepairApplied(true);
    setSelectedMusIdx(null);
    setHoveredMusIdx(null);
    setSelectedCalloutLabel(null);
    setHoveredCalloutLabel(null);
    setProof3DMode('WITNESS');
    if (payload?.kind === 'FAMILY_A') {
      setActiveTwin('A');
    }
  };

  const handleRevertRepair = () => {
    setRepairApplied(false);
    setProof3DMode('MUS_CLASH');
    if (payload?.kind === 'FAMILY_A') {
      setActiveTwin('B');
    }
  };

  // Synchronized hover/click handlers for MUS rays & E1-E4 callouts
  const handleHoverCallout = (item: BlueprintCalloutItem | null) => {
    setHoveredCalloutLabel(item ? item.label : null);
    setHoveredMusIdx(item ? item.musIndex : null);
    if (item && item.musIndex !== null && !repairApplied) {
      setProof3DMode('MUS_CLASH');
    }
  };

  const handleClickCallout = (item: BlueprintCalloutItem) => {
    const isSame = selectedCalloutLabel === item.label;
    setSelectedCalloutLabel(isSame ? null : item.label);
    setSelectedMusIdx(isSame ? null : item.musIndex);
    if (!isSame && !repairApplied) {
      setProof3DMode('MUS_CLASH');
    }
  };

  const handleHoverMus = (idx: number | null) => {
    setHoveredMusIdx(idx);
    if (idx !== null && payload?.kind === 'FAMILY_C') {
      const match = familyCCallouts.find((c) => c.musIndex === idx);
      setHoveredCalloutLabel(match ? match.label : null);
    } else if (idx === null) {
      setHoveredCalloutLabel(null);
    }
  };

  const handleClickMus = (idx: number) => {
    const isSame = selectedMusIdx === idx;
    setSelectedMusIdx(isSame ? null : idx);
    if (!isSame) {
      if (repairApplied) setRepairApplied(false);
      setProof3DMode('MUS_CLASH');
      if (payload?.kind === 'FAMILY_A') setActiveTwin('B');
    }
    if (payload?.kind === 'FAMILY_C') {
      const match = familyCCallouts.find((c) => c.musIndex === idx);
      setSelectedCalloutLabel(isSame ? null : match ? match.label : null);
    }
  };

  // Build deterministic RLVR JSON payload for Inspect RLVR JSON modal
  const rlvrPayload = useMemo<RlvrPayloadData | null>(() => {
    if (!inspection) return null;
    const schemaKey =
      payload?.kind === 'FAMILY_C'
        ? 'edge'
        : payload?.kind === 'FAMILY_B'
          ? 'choice'
          : payload?.kind === 'RUNG_0'
            ? 'style'
            : 'regime';
    return {
      task_id: inspection.syntheticId,
      regime: inspection.regimeCode,
      sat_status: inspection.globalStatus === 'SAT' ? 'GLOBAL_SAT' : 'GLOBAL_UNSAT',
      projection_standard: config.projectionStandard,
      grid_dimensions: `${inspection.gridN}x${inspection.gridN}x${inspection.gridN}`,
      solver_latency_ms: Number(Math.max(0.01, inspection.globalSolveMs).toFixed(2)),
      png_sha256: inspection.artifactForHash.sha256,
      minimal_unsat_core: (inspection.mus?.musEdges ?? []).map((e) => ({
        view: e.view,
        orientation: e.orientation,
        row: e.r,
        col: e.c,
        line_state: e.state,
      })),
      repair_edge: inspection.repairEdgeMeta
        ? {
            ...(inspection.repairEdgeMeta.callout
              ? { callout: inspection.repairEdgeMeta.callout }
              : {}),
            view: inspection.repairEdgeMeta.edge.view,
            orientation: inspection.repairEdgeMeta.edge.orientation,
            row: inspection.repairEdgeMeta.edge.r,
            col: inspection.repairEdgeMeta.edge.c,
            from_state: inspection.repairEdgeMeta.fromState,
            to_state: inspection.repairEdgeMeta.toState,
            restored_status: 'GLOBAL_SAT',
          }
        : null,
      verifiable_reward_fn: {
        oracle: 'dualSatSolver.ts + forwardProjector.ts',
        schema_key: schemaKey,
        expected_answer: inspection.expectedVerdict,
        scoring_stages: {
          perception_rung0: 0.2,
          regime_or_edge_exact_match: 0.3,
          solver_verified_witness_or_repair: 0.5,
        },
        hallucination_penalty: -0.5,
        deterministic: true,
      },
    };
  }, [inspection, payload?.kind, config.projectionStandard]);

  const buildLiveProbeTask = (): EvalTaskPayload | null => {
    if (!payload) return null;
    const threeRegimePrompt =
      config.domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION'
        ? THREE_REGIME_PROMPT_ARCH
        : THREE_REGIME_PROMPT_MECH;

    if (payload.kind === 'FAMILY_A') {
      const t = payload.task;
      return {
        taskId: `LIVE-UNSAT-T${t.solid.tier}-S${t.seed}`,
        seed: t.seed,
        tier: t.solid.tier,
        rung: 3,
        taskFamily: 'FAMILY_A',
        solutionRegime: 'UNSAT',
        domainSkin: t.domainSkin,
        projectionStandard: t.projectionStandard,
        renderTier: t.renderTier,
        promptQuestion: threeRegimePrompt,
        schemaKey: 'regime',
        allowedValues: ['UNIQUE', 'AMBIGUOUS', 'IMPOSSIBLE'],
        primaryImageDataUrl: t.twinB.rendered.pngDataUrl,
        primaryImageSha256: t.twinB.rendered.sha256,
        primaryGroundTruth: 'IMPOSSIBLE',
        musEdgeCount: t.twinB.mus.musEdges.length,
        musExplanation: t.twinB.mus.explanation,
      };
    }

    if (payload.kind === 'FAMILY_AMBIGUOUS') {
      const t = payload.task;
      return {
        taskId: `LIVE-AMBG-T${t.solid.tier}-S${t.seed}`,
        seed: t.seed,
        tier: t.solid.tier,
        rung: 3,
        taskFamily: 'FAMILY_AMBIGUOUS',
        solutionRegime: 'AMBIGUOUS',
        domainSkin: t.domainSkin,
        projectionStandard: t.projectionStandard,
        renderTier: t.renderTier,
        promptQuestion: threeRegimePrompt,
        schemaKey: 'regime',
        allowedValues: ['UNIQUE', 'AMBIGUOUS', 'IMPOSSIBLE'],
        primaryImageDataUrl: t.rendered.pngDataUrl,
        primaryImageSha256: t.rendered.sha256,
        primaryGroundTruth: 'AMBIGUOUS',
        musExplanation: `Certified SAT >= 2: two distinct 6-connected solids differ at ${t.diffVoxels.length} voxel(s).`,
      };
    }

    if (payload.kind === 'FAMILY_UNIQUE') {
      const t = payload.task;
      return {
        taskId: `LIVE-UNIQ-T${t.solid.tier}-S${t.seed}`,
        seed: t.seed,
        tier: t.solid.tier,
        rung: 3,
        taskFamily: 'FAMILY_UNIQUE',
        solutionRegime: 'UNIQUE',
        domainSkin: t.domainSkin,
        projectionStandard: t.projectionStandard,
        renderTier: t.renderTier,
        promptQuestion: threeRegimePrompt,
        schemaKey: 'regime',
        allowedValues: ['UNIQUE', 'AMBIGUOUS', 'IMPOSSIBLE'],
        primaryImageDataUrl: t.rendered.pngDataUrl,
        primaryImageSha256: t.rendered.sha256,
        primaryGroundTruth: 'UNIQUE',
      };
    }

    if (payload.kind === 'FAMILY_C') {
      const t = payload.task;
      return {
        taskId: `LIVE-FAMC-T${t.solid.tier}-S${t.seed}`,
        seed: t.seed,
        tier: t.solid.tier,
        rung: 3,
        taskFamily: 'FAMILY_C',
        solutionRegime: 'UNSAT',
        domainSkin: config.domainSkin,
        projectionStandard: config.projectionStandard,
        renderTier: config.renderTier,
        promptQuestion:
          'This three-view CAD blueprint is mathematically IMPOSSIBLE (Global-UNSAT). Exactly one of the four labeled edges (E1, E2, E3, or E4) can be repaired to restore a valid 3D solid. Which labeled edge is the defect? Respond with E1, E2, E3, or E4.',
        schemaKey: 'edge',
        allowedValues: ['E1', 'E2', 'E3', 'E4'],
        primaryImageDataUrl: t.rendered.pngDataUrl,
        primaryImageSha256: t.rendered.sha256,
        primaryGroundTruth: t.correctLabel,
        musEdgeCount: t.mus.musEdges.length,
        musExplanation: t.mus.explanation,
      };
    }

    if (payload.kind === 'FAMILY_B') {
      const t = payload.task;
      return {
        taskId: `LIVE-FAMB-T${t.solid.tier}-S${t.seed}`,
        seed: t.seed,
        tier: t.solid.tier,
        rung: 3,
        taskFamily: 'FAMILY_B',
        domainSkin: config.domainSkin,
        projectionStandard: config.projectionStandard,
        renderTier: config.renderTier,
        promptQuestion:
          'Given the Front and Top orthographic views, exactly one of the four candidate Side views (A, B, C, or D) forms a geometrically valid 3D solid. Which option is correct? Respond with A, B, C, or D.',
        schemaKey: 'choice',
        allowedValues: ['A', 'B', 'C', 'D'],
        primaryImageDataUrl: t.rendered.pngDataUrl,
        primaryImageSha256: t.rendered.sha256,
        primaryGroundTruth: t.correctOption,
      };
    }

    return null;
  };

  const canInlineProbe =
    payload !== null &&
    (payload.kind === 'FAMILY_A' ||
      payload.kind === 'FAMILY_AMBIGUOUS' ||
      payload.kind === 'FAMILY_UNIQUE' ||
      payload.kind === 'FAMILY_C' ||
      payload.kind === 'FAMILY_B');

  // Determine which models to probe live (always built-in Gemini + any configured external provider)
  const activeLiveModels = useMemo(() => {
    const list = [...INLINE_GEMINI_MODELS];
    if (providerStatus.openai) list.push('gpt-4o');
    if (providerStatus.anthropic) list.push('claude-sonnet-4-5');
    return list;
  }, [providerStatus]);

  // Look up real cached records for unconfigured external providers (zero fabricated numbers)
  const externalReplayCards = useMemo(() => {
    const targetRegime =
      payload?.kind === 'FAMILY_A' || payload?.kind === 'FAMILY_C'
        ? 'UNSAT'
        : payload?.kind === 'FAMILY_AMBIGUOUS'
          ? 'AMBIGUOUS'
          : payload?.kind === 'FAMILY_UNIQUE'
            ? 'UNIQUE'
            : undefined;

    return EXTERNAL_REPLAY_MODELS.filter((m) => !providerStatus[m.provider]).map((spec) => {
      const matching = cachedRecords.filter((r) => r.modelId === spec.id);
      const bestMatch =
        matching.find((r) => r.taskFamily === config.taskFamily && r.seed === config.seed) ??
        matching.find((r) => targetRegime && r.solutionRegime === targetRegime) ??
        matching[matching.length - 1] ??
        null;
      return {
        spec,
        cachedRecord: bestMatch,
      };
    });
  }, [providerStatus, cachedRecords, payload?.kind, config.taskFamily, config.seed]);

  const handleRunInlineProbe = async () => {
    const task = buildLiveProbeTask();
    if (!task) return;
    setProbingLive(true);
    setLiveProbeError(null);

    try {
      const res = await fetch('/api/eval/run-task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runId: `studio-probe-${Date.now()}`,
          task,
          modelIds: activeLiveModels,
          includeBlindControl: false,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.providers) {
        setProviderStatus(data.providers as ProviderConfigStatus);
      }
      if (data.quotaExhausted || data.skipped) {
        setLiveProbeError(
          data.message ||
            'Live server probe quota paused — showing cached results. Open Model Lab to supply a BYOK key.'
        );
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Evaluation server returned HTTP ${res.status}`);
      }
      const incoming = ((data.records ?? []) as EvalRecord[]).filter(
        (r) => !isInfrastructureErrorRecord(r)
      );
      setLiveProbeRecords(incoming);

      if (incoming.length > 0) {
        const existing = loadStoredEvalRecords();
        let merged = [...existing];
        for (const rec of incoming) {
          merged = merged.filter(
            (r) => !(r.taskId === rec.taskId && r.modelId === rec.modelId)
          );
          merged.push(rec);
        }
        saveStoredEvalRecords(merged);
        setCachedRecords(merged);
      }
    } catch (err) {
      setLiveProbeError(err instanceof Error ? err.message : 'Live model probe failed.');
    } finally {
      setProbingLive(false);
    }
  };

  const localSatEntries = inspection
    ? (Object.values(inspection.localSat).filter(Boolean) as LocalSatResult[])
    : [];
  const localSatPassedCount = localSatEntries.filter((x) => x.status === 'SAT').length;

  const activePresetId = DEMO_PRESETS.find(
    (p) => p.config.taskFamily === config.taskFamily
  )?.id;

  const gridLabel = config.tier === 1 ? '3³' : config.tier === 2 ? '4³' : '5³';
  const domainShort =
    config.domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION' ? 'Arch' : 'Mech';
  const stdShort = config.projectionStandard === 'ISO_FIRST_ANGLE' ? 'ISO 1st' : 'ASME 3rd';

  const presetActiveStyle = (accent: DemoPreset['accent']) => {
    if (accent === 'red') return 'bg-[#EF4444]/18 text-[#FCA5A5] border-[#EF4444]/50';
    if (accent === 'amber') return 'bg-[#F59E0B]/18 text-[#FDE68A] border-[#F59E0B]/50';
    if (accent === 'emerald') return 'bg-[#10B981]/18 text-[#6EE7B7] border-[#10B981]/50';
    return 'bg-[#06B6D4]/18 text-[#22D3EE] border-[#06B6D4]/50';
  };

  // Determine whether we have any model verdicts (live or cached replay) to render in the Diff card
  const hasAnyReplayRecords = externalReplayCards.some((c) => c.cachedRecord !== null);
  const showDiffPanel =
    Boolean(liveProbeRecords && liveProbeRecords.length > 0) || hasAnyReplayRecords;

  return (
    <div className="max-w-[1480px] mx-auto px-3 md:px-5 lg:px-8 py-3 space-y-3.5">
      {error && (
        <div className="bg-[#1A1014] border border-[#EF4444]/50 rounded-lg p-3.5 flex items-start gap-3 text-sm text-red-100">
          <AlertCircle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-xs">Certification Halted</p>
            <p className="font-mono text-xs mt-0.5 text-red-200">{error}</p>
          </div>
        </div>
      )}

      {/* 1. UNIFIED HERO WORKSPACE CARD: Segmented Controls + 50/50 Split 2D/3D + Compressed Telemetry */}
      <section className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
        {/* Attached Segmented Regime Bar + Seed & CAD Parameters */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 border-b border-[#1E293B] bg-[#0B1017]">
          {/* Segmented 4-Regime Control */}
          <div
            role="group"
            aria-label="Certified Solution Regimes"
            className="inline-flex flex-wrap items-center p-0.5 bg-[#090D12] border border-[#1E293B] rounded-md gap-0.5"
          >
            {DEMO_PRESETS.map((preset) => {
              const isSelected = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onConfigChange(preset.config)}
                  className={`px-3 py-1.5 rounded text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                    isSelected
                      ? presetActiveStyle(preset.accent)
                      : 'border-transparent text-slate-300 hover:text-white hover:bg-[#141D2A]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {/* Right: New Seed + Collapsible CAD Parameters Popover */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRandomizeSeed}
              disabled={loading}
              title="Compile a fresh random certified seed"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-xs font-medium text-slate-200 hover:text-[#22D3EE] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {loading ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#06B6D4]" />
              ) : (
                <Dices className="w-3.5 h-3.5 text-[#06B6D4]" />
              )}
              <span>New Seed</span>
            </button>

            <div ref={popoverRef} className="relative">
              <button
                type="button"
                onClick={() => setParamsOpen((v) => !v)}
                aria-expanded={paramsOpen}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  paramsOpen
                    ? 'bg-[#192436] border-[#06B6D4]/70 text-white'
                    : 'bg-[#090D12] border-[#1E293B] text-slate-200 hover:border-slate-500 hover:text-white'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#06B6D4]" />
                <span>CAD Parameters</span>
                <span className="hidden xl:inline text-slate-400 font-normal">
                  · {domainShort} · {stdShort} ·{' '}
                  <span className="font-mono">{gridLabel}</span> ·{' '}
                  <span className="font-mono">#{config.seed}</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    paramsOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {paramsOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 z-40 bg-[#0F1620] border border-[#2A3950] rounded-lg shadow-2xl p-4 space-y-4">
                  <div className="flex items-center justify-between pb-2 border-b border-[#1E293B]">
                    <span className="text-xs font-semibold text-slate-100">
                      Three-Regime CAD Synthesis Controls
                    </span>
                    <button
                      type="button"
                      onClick={() => setParamsOpen(false)}
                      className="p-1 text-slate-400 hover:text-white cursor-pointer"
                      aria-label="Close parameters"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Certified Regime / Task Mode
                      </label>
                      <select
                        aria-label="Task Mode"
                        value={config.taskFamily}
                        onChange={(e) =>
                          onConfigChange({
                            ...config,
                            taskFamily: e.target.value as TaskFamilySelection,
                          })
                        }
                        className="w-full bg-[#090D12] border border-[#1E293B] rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:outline-none focus:border-[#06B6D4] cursor-pointer"
                      >
                        <option value="FAMILY_A">Regime 3: Provably Impossible (UNSAT Twins)</option>
                        <option value="FAMILY_AMBIGUOUS">Regime 2: Provably Ambiguous (SAT ≥ 2)</option>
                        <option value="FAMILY_UNIQUE">Regime 1: Uniquely Determinable (SAT = 1)</option>
                        <option value="FAMILY_C">UNSAT 1-Edge Surgical Repair (E1–E4)</option>
                        <option value="FAMILY_B">Missing Side View (4-Way)</option>
                        <option value="RUNG_0">Line Legibility Control (Rung 0)</option>
                        <option value="RUNG_1">2-View Alignment (Rung 1)</option>
                        <option value="RUNG_2">Visible-Only 3D (Rung 2)</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="text-xs font-medium text-slate-300 mb-1">Domain</div>
                        <div className="grid grid-cols-2 p-0.5 bg-[#090D12] border border-[#1E293B] rounded-md">
                          {(
                            [
                              ['MECHANICAL_CAD', 'Mech'],
                              ['ARCHITECTURAL_PLAN_ELEVATION', 'Arch'],
                            ] as Array<[DomainSkin, string]>
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => onConfigChange({ ...config, domainSkin: val })}
                              className={`py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                                config.domainSkin === val
                                  ? 'bg-[#1E293B] text-white'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="text-xs font-medium text-slate-300 mb-1">Standard</div>
                        <div className="grid grid-cols-2 p-0.5 bg-[#090D12] border border-[#1E293B] rounded-md">
                          {(
                            [
                              ['ASME_THIRD_ANGLE', 'ASME'],
                              ['ISO_FIRST_ANGLE', 'ISO'],
                            ] as Array<[ProjectionStandard, string]>
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => onConfigChange({ ...config, projectionStandard: val })}
                              className={`py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                                config.projectionStandard === val
                                  ? 'bg-[#1E293B] text-white'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="text-xs font-medium text-slate-300 mb-1">Grid Size</div>
                        <div className="grid grid-cols-3 p-0.5 bg-[#090D12] border border-[#1E293B] rounded-md">
                          {(
                            [
                              [1, '3³'],
                              [2, '4³'],
                              [3, '5³'],
                            ] as Array<[DifficultyTier, string]>
                          ).map(([tVal, label]) => (
                            <button
                              key={tVal}
                              type="button"
                              onClick={() => onConfigChange({ ...config, tier: tVal })}
                              className={`py-1 text-xs font-mono rounded transition-colors cursor-pointer ${
                                config.tier === tVal
                                  ? 'bg-[#1E293B] text-[#22D3EE] font-semibold'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Sheet Style
                        </label>
                        <select
                          aria-label="Blueprint Render Style"
                          value={config.renderTier}
                          onChange={(e) =>
                            onConfigChange({ ...config, renderTier: e.target.value as RenderTier })
                          }
                          className="w-full bg-[#090D12] border border-[#1E293B] rounded-md px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-[#06B6D4] cursor-pointer"
                        >
                          <option value="CLEAN_CAD_LIGHT">Light CAD</option>
                          <option value="CLEAN_CAD_DARK">Dark CAD</option>
                          <option value="FIELD_SCAN">Field Scan</option>
                        </select>
                      </div>
                    </div>

                    <form onSubmit={handleSeedCommit} className="pt-2 border-t border-[#1E293B]">
                      <label
                        htmlFor="forge-seed"
                        className="block text-xs font-medium text-slate-300 mb-1"
                      >
                        Deterministic Seed
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          id="forge-seed"
                          type="number"
                          min={0}
                          max={9999999}
                          value={seedDraft}
                          onChange={(e) => setSeedDraft(e.target.value)}
                          onBlur={() => handleSeedCommit()}
                          className="flex-1 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-[#090D12] border border-[#1E293B] rounded-md text-slate-100 focus:outline-none focus:border-[#06B6D4]"
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 font-semibold text-xs cursor-pointer"
                        >
                          Apply
                        </button>
                      </div>
                    </form>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 50/50 SPLIT-PANE HERO CANVAS (2D Blueprint + Live 3D Proof Side-by-Side) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#1E293B] items-stretch">
          {/* LEFT PANE: 2D Orthographic Blueprint */}
          <div className="flex flex-col min-w-0">
            {loading || !payload || !inspection ? (
              <div className="flex-1 min-h-[420px] flex flex-col items-center justify-center gap-3 bg-[#F8FAFC] text-slate-700 text-xs font-medium">
                <RefreshCw className="w-5 h-5 animate-spin text-[#0891B2]" />
                <span>Compiling CAD blueprint and certifying Dual-SAT regime…</span>
              </div>
            ) : (
              <div className="flex-1 flex flex-col">
                {payload.kind === 'FAMILY_A' && (
                  <TwinBlueprintComparator
                    twinA={payload.task.twinA.rendered}
                    twinB={payload.task.twinB.rendered}
                    labelA="Twin A · Valid 3D Solid"
                    labelB="Twin B · Impossible (UNSAT)"
                    surgicalRoi={payload.task.twinB.rendered.surgicalRoi}
                    musEdges={payload.task.twinB.mus.musEdges}
                    highlightedMusIndex={effectiveMusIdx}
                    outsideRoiMaxDiff={payload.task.pairAudit.outsideRoiMaxPixelDiff}
                    insideRoiChangedPixels={payload.task.pairAudit.insideRoiChangedPixels}
                    activeTwin={repairApplied ? 'A' : activeTwin}
                    repairVisual={repairVisual}
                    onSelectTwin={(which) => {
                      setActiveTwin(which);
                      setRepairApplied(which === 'A');
                      setProof3DMode(which === 'A' ? 'WITNESS' : 'MUS_CLASH');
                    }}
                    onHoverMusIndex={handleHoverMus}
                    onClickMusIndex={handleClickMus}
                    onInspectRlvr={() => setRlvrModalOpen(true)}
                    hideProofFooter={true}
                  />
                )}

                {payload.kind === 'FAMILY_AMBIGUOUS' && (
                  <SingleBlueprintViewer
                    artifact={payload.task.rendered}
                    title={`2D Orthographic Blueprint · SAT ≥ 2 (${payload.task.diffVoxels.length} Hidden Voxel${
                      payload.task.diffVoxels.length === 1 ? '' : 's'
                    })`}
                    allowOverlay={false}
                    onInspectRlvr={() => setRlvrModalOpen(true)}
                  />
                )}

                {payload.kind === 'FAMILY_UNIQUE' && (
                  <SingleBlueprintViewer
                    artifact={payload.task.rendered}
                    title="2D Orthographic Blueprint · Unique (SAT = 1)"
                    allowOverlay={false}
                    onInspectRlvr={() => setRlvrModalOpen(true)}
                  />
                )}

                {payload.kind === 'FAMILY_C' && (
                  <SingleBlueprintViewer
                    artifact={payload.task.rendered}
                    title="2D Orthographic Blueprint · Repair"
                    surgicalRoi={payload.task.rendered.surgicalRoi}
                    musEdges={payload.task.mus.musEdges}
                    highlightedMusIndex={effectiveMusIdx}
                    allowOverlay={true}
                    calloutCandidates={familyCCallouts}
                    activeCalloutLabel={effectiveCalloutLabel}
                    onHoverCallout={handleHoverCallout}
                    onClickCallout={handleClickCallout}
                    onHoverMusIndex={handleHoverMus}
                    onClickMusIndex={handleClickMus}
                    repairVisual={repairVisual}
                    onInspectRlvr={() => setRlvrModalOpen(true)}
                  />
                )}

                {payload.kind === 'FAMILY_B' && (
                  <SingleBlueprintViewer
                    artifact={payload.task.rendered}
                    title="2D Orthographic Blueprint · Missing Side View"
                    allowOverlay={false}
                    onInspectRlvr={() => setRlvrModalOpen(true)}
                  />
                )}

                {payload.kind === 'RUNG_0' && (
                  <SingleBlueprintViewer
                    artifact={payload.task.rendered}
                    title="2D Orthographic Blueprint · Rung 0 Control"
                    allowOverlay={false}
                    onInspectRlvr={() => setRlvrModalOpen(true)}
                  />
                )}

                {payload.kind === 'RUNG_1' && (
                  <TwinBlueprintComparator
                    twinA={payload.task.renderedValid}
                    twinB={payload.task.renderedInvalid}
                    labelA="Valid 2-View"
                    labelB="Alignment Fault"
                    surgicalRoi={payload.task.renderedInvalid.surgicalRoi}
                    outsideRoiMaxDiff={payload.task.audit.outsideRoiMaxPixelDiff}
                    insideRoiChangedPixels={payload.task.audit.insideRoiChangedPixels}
                    activeTwin={activeTwin}
                    onSelectTwin={(which) => setActiveTwin(which)}
                    onInspectRlvr={() => setRlvrModalOpen(true)}
                    hideProofFooter={true}
                  />
                )}

                {payload.kind === 'RUNG_2' && (
                  <TwinBlueprintComparator
                    twinA={payload.task.renderedValid}
                    twinB={payload.task.renderedInvalid}
                    labelA="Visible-Only Valid"
                    labelB="Visible-Only Fault"
                    surgicalRoi={payload.task.renderedInvalid.surgicalRoi}
                    outsideRoiMaxDiff={payload.task.audit.outsideRoiMaxPixelDiff}
                    insideRoiChangedPixels={payload.task.audit.insideRoiChangedPixels}
                    activeTwin={activeTwin}
                    onSelectTwin={(which) => setActiveTwin(which)}
                    onInspectRlvr={() => setRlvrModalOpen(true)}
                    hideProofFooter={true}
                  />
                )}
              </div>
            )}
          </div>

          {/* RIGHT PANE: Live 3D Voxel & Ray Conflict Proof */}
          <div className="flex flex-col min-h-[340px] lg:min-h-[380px] min-w-0">
            {inspection ? (
              <ProofScene3D
                gridN={inspection.gridN}
                sideAxis={sideAxis}
                witnessV={inspection.witnessV as VoxelGrid}
                witnessV2={inspection.witnessV2}
                diffVoxels={inspection.diffVoxels}
                witness1OnlyVoxels={inspection.witness1OnlyVoxels}
                witness2OnlyVoxels={inspection.witness2OnlyVoxels}
                projection={inspection.projection3D}
                mus={inspection.mus}
                mode={proof3DMode}
                onModeChange={(m) => {
                  setProof3DMode(m);
                  if (payload?.kind === 'FAMILY_A') {
                    setActiveTwin(m === 'WITNESS' ? 'A' : 'B');
                    setRepairApplied(m === 'WITNESS');
                  } else if (payload?.kind === 'FAMILY_C') {
                    setRepairApplied(m === 'WITNESS');
                  }
                }}
                highlightedMusIndex={effectiveMusIdx}
                frameless={true}
                hideFooter={true}
              />
            ) : (
              <div className="flex-1 bg-[#06090D] flex items-center justify-center text-xs text-slate-300">
                Preparing 3D Visual-Hull canvas…
              </div>
            )}
          </div>
        </div>

        {/* 2. SLEEK 3-METRIC SUMMARY BAR (Compressed Telemetry) */}
        {inspection && (
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#1E293B] border-t border-[#1E293B] bg-[#0B1017]">
            <div className="px-4 py-2.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-medium text-slate-400">Solver Latency</div>
                <div className="font-mono text-sm font-semibold text-white tabular-nums mt-0.5">
                  {formatSolveMs(inspection.globalSolveMs)}
                </div>
              </div>
              <span className="font-mono text-[11px] text-[#34D399] tabular-nums">
                Local-SAT {localSatPassedCount}/{localSatEntries.length}
              </span>
            </div>

            <div className="px-4 py-2.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-medium text-slate-400">Conflicting Rays</div>
                <div
                  className={`font-mono text-sm font-semibold tabular-nums mt-0.5 ${
                    inspection.globalStatus === 'UNSAT'
                      ? 'text-[#FCA5A5]'
                      : payload?.kind === 'FAMILY_AMBIGUOUS'
                        ? 'text-[#FDE68A]'
                        : 'text-[#34D399]'
                  }`}
                >
                  {inspection.conflictingRaysLabel}
                </div>
              </div>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {inspection.syntheticId} · {totalCompileMs.toFixed(0)} ms
              </span>
            </div>

            <div className="px-4 py-2.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-medium text-slate-400">Minimal Repair</div>
                <div
                  className={`font-mono text-sm font-semibold tabular-nums mt-0.5 ${
                    repairApplied
                      ? 'text-[#34D399]'
                      : inspection.minimalRepairLabel === '1 Edge'
                        ? 'text-[#22D3EE]'
                        : 'text-slate-300'
                  }`}
                >
                  {inspection.minimalRepairLabel}
                </div>
              </div>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {inspection.audit.outsideRoiMaxPixelDiff !== null
                  ? `${inspection.audit.outsideRoiMaxPixelDiff} px leak`
                  : `${stdShort} · ${gridLabel}`}
              </span>
            </div>
          </div>
        )}

        {/* 3. INTERACTIVE GROUND-TRUTH GATE ("Apply 1-Edge Repair & Verify SAT" — Hidden by Default) */}
        {inspection && (
          <div className="px-4 py-3 border-t border-[#1E293B] bg-[#0C121A] flex flex-wrap items-center justify-between gap-3">
            {inspection.supportsInteractiveRepair ? (
              repairApplied ? (
                <>
                  <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0 mt-0.5 sm:mt-0" />
                    <div className="text-xs min-w-0">
                      <span className="font-semibold text-[#34D399] mr-2">
                        Verified Ground Truth (SAT = 1):
                      </span>
                      <span className="font-mono text-slate-100">
                        {inspection.referenceAnswer}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleRevertRepair}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#090D12] hover:bg-[#192436] border border-[#263348] text-xs font-medium text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-[#FCA5A5]" />
                    Revert to UNSAT
                  </button>
                </>
              ) : (
                <>
                  <div className="text-xs text-slate-300">
                    <span className="font-semibold text-white mr-1.5">
                      Verified Ground Truth sealed:
                    </span>
                    Inspect the 2D blueprint &amp; 3D conflict hull, then verify the single-edge repair.
                  </div>
                  <button
                    type="button"
                    onClick={handleApplyRepair}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#10B981] hover:bg-[#059669] text-slate-950 font-semibold text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    Apply 1-Edge Repair &amp; Verify SAT
                  </button>
                </>
              )
            ) : (
              <>
                <div className="text-xs min-w-0">
                  <span className="text-slate-400 mr-2">Verified Ground Truth:</span>
                  {revealTruthOther ? (
                    <span className="font-mono text-[#34D399]">{inspection.referenceAnswer}</span>
                  ) : (
                    <span className="text-slate-400">Hidden — click Reveal Truth to inspect.</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setRevealTruthOther((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#090D12] hover:bg-[#192436] border border-[#1E293B] text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {revealTruthOther ? (
                    <>
                      <EyeOff className="w-3.5 h-3.5 text-slate-400" />
                      Hide Truth
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5 text-[#06B6D4]" />
                      Reveal Truth
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        )}

        {/* 4. COLLAPSIBLE FORMAL UNSAT TRACE ACCORDION (Collapsed by Default) */}
        {inspection?.mus && inspection.mus.musEdges.length > 0 && (
          <div className="border-t border-[#1E293B] bg-[#090D12]">
            <button
              type="button"
              onClick={() => setTraceOpen((v) => !v)}
              aria-expanded={traceOpen}
              className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#0E1520] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 text-xs">
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${
                    traceOpen ? 'rotate-180' : ''
                  }`}
                />
                <span className="font-medium text-slate-100">
                  View Formal UNSAT Trace ({inspection.mus.musEdges.length} constraints)
                </span>
              </div>
              <span className="text-[11px] text-slate-400 hidden sm:inline">
                Hover or click any ray to spotlight in 2D &amp; 3D
              </span>
            </button>

            {traceOpen && (
              <div className="px-4 pb-4 pt-2 border-t border-[#1E293B]/80 space-y-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {inspection.mus.musEdges.map((edge, idx) => {
                    const isActive = effectiveMusIdx === idx;
                    return (
                      <button
                        key={`${edge.view}-${edge.orientation}-${edge.r}-${edge.c}-${idx}`}
                        type="button"
                        onMouseEnter={() => handleHoverMus(idx)}
                        onMouseLeave={() => handleHoverMus(null)}
                        onClick={() => handleClickMus(idx)}
                        className={`px-2 py-1 rounded text-[11px] font-mono border transition-colors cursor-pointer whitespace-nowrap ${
                          isActive
                            ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#FDE68A] font-semibold'
                            : 'bg-[#0F1620] border-[#1E293B] text-slate-200 hover:border-[#EF4444]/70'
                        }`}
                      >
                        {formatEdgeLabel(edge, config.projectionStandard)} ·{' '}
                        <span className={isActive ? 'text-[#FDE68A]' : 'text-[#FCA5A5]'}>
                          {edge.state}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-slate-300 leading-relaxed font-mono bg-[#0C121A] border border-[#1E293B] rounded px-3 py-2">
                  {inspection.mus.explanation}
                </p>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 5. GRACEFUL LIVE FRONTIER-MODEL REALITY CHECK + VLM VS DUAL-SAT DIFF */}
      {canInlineProbe && inspection && (
        <section className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
          <div className="px-4 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <FlaskConical className="w-4 h-4 text-[#FBBF24] shrink-0" />
                <h2 className="text-sm font-display font-semibold text-white">
                  Live Frontier-Model Reality Check
                </h2>
              </div>
              <p className="text-xs text-slate-300">
                Probe built-in Gemini vision models live on this exact CAD sheet and diff their verdict against Dual-SAT ground truth.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {providerStatus.geminiBillingDepleted ? (
                <button
                  type="button"
                  onClick={onOpenModelLab}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#F59E0B]/15 hover:bg-[#F59E0B]/25 border border-[#F59E0B]/60 text-[#FDE68A] font-semibold text-xs transition-colors cursor-pointer whitespace-nowrap"
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-[#FBBF24]" />
                  Server Credits Depleted · Use BYOK
                </button>
              ) : (
                <button
                  type="button"
                  disabled={probingLive || loading}
                  onClick={handleRunInlineProbe}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {probingLive ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      Probing Gemini Live…
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current" />
                      Probe Frontier Models Live
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={onStartHumanTest}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                60s Human Test
              </button>
              <button
                type="button"
                onClick={onOpenModelLab}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                Full Benchmark Table
                <ArrowRight className="w-3.5 h-3.5 text-[#06B6D4]" />
              </button>
            </div>
          </div>

          {providerStatus.geminiBillingDepleted && !liveProbeError && (
            <div className="mx-4 mt-3 bg-[#171209] border border-[#F59E0B]/40 rounded-md px-3.5 py-2 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
              <span>
                {providerStatus.geminiStatusMessage ??
                  'Server GEMINI_API_KEY prepayment credits are depleted (HTTP 402). Top up AI Studio billing or attach a session BYOK key in Model Lab.'}
              </span>
              <button
                type="button"
                onClick={onOpenModelLab}
                className="font-semibold text-[#FDE68A] hover:underline cursor-pointer whitespace-nowrap"
              >
                Open Model Lab BYOK →
              </button>
            </div>
          )}

          {liveProbeError && (
            <div className="mx-4 mt-3 bg-[#1A1014] border border-[#EF4444]/40 rounded-md px-3.5 py-2 text-xs font-mono text-[#FCA5A5]">
              {liveProbeError}
            </div>
          )}

          {/* Side-by-Side VLM Prediction vs. Dual-SAT Ground Truth Diff Card */}
          <div className="p-4 space-y-3">
            {showDiffPanel ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
                {/* Left Column: Formal Dual-SAT Ground Truth */}
                <div className="lg:col-span-4 bg-[#090D12] border border-[#10B981]/45 rounded-md p-3.5 flex flex-col justify-between gap-2">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono font-semibold text-[#34D399]">
                        DUAL-SAT GROUND TRUTH
                      </span>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {formatSolveMs(inspection.globalSolveMs)}
                      </span>
                    </div>
                    <div className="text-base font-mono font-bold text-white">
                      {inspection.expectedVerdict}
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed">
                      {inspection.regimeLabel} · Verified deterministically via{' '}
                      <span className="font-mono text-slate-100">dualSatSolver.ts</span>
                    </p>
                  </div>
                  <div className="pt-2 border-t border-[#1E293B] text-[11px] font-mono text-slate-400">
                    Task {inspection.syntheticId} · 0% guesswork
                  </div>
                </div>

                {/* Right Column: Frontier VLM Predictions Diff Grid */}
                <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Live Probe Results (Gemini + any configured external keys) */}
                  {(liveProbeRecords ?? []).map((rec) => {
                    const outcome = rec.primaryOutcome;
                    const isHallucination = !outcome.isCorrect && !outcome.errorMessage;
                    return (
                      <div
                        key={rec.recordId}
                        className={`rounded-md p-3.5 border flex flex-col justify-between gap-2 ${
                          outcome.errorMessage
                            ? 'bg-[#171209] border-[#F59E0B]/40'
                            : outcome.isCorrect
                              ? 'bg-[#091813] border-[#10B981]/45'
                              : 'bg-[#1A0D10] border-[#EF4444]/50'
                        }`}
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-mono font-semibold text-white truncate">
                              {rec.modelId}
                            </span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#090D12] border border-[#1E293B] text-[#22D3EE]">
                              LIVE API
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            {outcome.isCorrect ? (
                              <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
                            ) : isHallucination ? (
                              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
                            ) : (
                              <XCircle className="w-4 h-4 text-[#F59E0B] shrink-0" />
                            )}
                            <span
                              className={`text-sm font-mono font-bold ${
                                outcome.isCorrect
                                  ? 'text-[#34D399]'
                                  : isHallucination
                                    ? 'text-[#FCA5A5]'
                                    : 'text-[#FBBF24]'
                              }`}
                            >
                              {outcome.errorMessage
                                ? 'UNAVAILABLE'
                                : outcome.parsedAnswer ?? 'PARSE ERROR'}
                            </span>
                            {isHallucination && (
                              <span className="font-mono text-[11px] text-[#FCA5A5]">
                                ≠ {outcome.groundTruth}
                              </span>
                            )}
                          </div>

                          <p className="text-xs text-slate-300 leading-relaxed">
                            {outcome.isCorrect
                              ? `Matched Dual-SAT ground truth (${outcome.groundTruth}).`
                              : isHallucination
                                ? `Geometric hallucination: predicted "${outcome.parsedAnswer}" on certified ${outcome.groundTruth} blueprint.`
                                : outcome.errorMessage?.slice(0, 96)}
                          </p>
                        </div>

                        <div className="pt-2 border-t border-white/10 flex items-center justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                          <span>{outcome.latencyMs} ms</span>
                          <span>{outcome.totalTokens} tok</span>
                        </div>
                      </div>
                    );
                  })}

                  {/* Graceful External Provider Cards (Cached Benchmark Replay when keys absent) */}
                  {externalReplayCards.map(({ spec, cachedRecord }) => {
                    if (cachedRecord) {
                      const outcome = cachedRecord.primaryOutcome;
                      const isHallucination = !outcome.isCorrect && !outcome.errorMessage;
                      return (
                        <div
                          key={spec.id}
                          className={`rounded-md p-3.5 border flex flex-col justify-between gap-2 ${
                            outcome.isCorrect
                              ? 'bg-[#091813]/70 border-[#10B981]/35'
                              : 'bg-[#1A0D10]/70 border-[#EF4444]/40'
                          }`}
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-mono font-semibold text-white truncate">
                                {spec.label}
                              </span>
                              <span className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#090D12] border border-[#263348] text-slate-300 whitespace-nowrap">
                                <History className="w-2.5 h-2.5 text-[#FBBF24]" />
                                Cached Benchmark Replay
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              {outcome.isCorrect ? (
                                <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
                              ) : (
                                <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
                              )}
                              <span
                                className={`text-sm font-mono font-bold ${
                                  outcome.isCorrect ? 'text-[#34D399]' : 'text-[#FCA5A5]'
                                }`}
                              >
                                {outcome.parsedAnswer ?? 'PARSE ERROR'}
                              </span>
                              {isHallucination && (
                                <span className="font-mono text-[11px] text-[#FCA5A5]">
                                  ≠ {outcome.groundTruth}
                                </span>
                              )}
                            </div>

                            <p className="text-xs text-slate-300 leading-relaxed">
                              {outcome.isCorrect
                                ? `Recorded replay matched ${outcome.groundTruth} on ${cachedRecord.taskId}.`
                                : `Recorded hallucination: predicted "${outcome.parsedAnswer}" vs. ${outcome.groundTruth} (${cachedRecord.taskId}).`}
                            </p>
                          </div>

                          <div className="pt-2 border-t border-white/10 flex items-center justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                            <span>{outcome.latencyMs} ms</span>
                            <span>Replay · {spec.envVar} optional</span>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={spec.id}
                        className="rounded-md p-3.5 border border-[#1E293B] bg-[#0B1017] flex flex-col justify-between gap-2"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-mono font-semibold text-slate-200">
                              {spec.label}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#090D12] border border-[#263348] text-slate-300 whitespace-nowrap">
                              <History className="w-2.5 h-2.5 text-[#06B6D4]" />
                              Cached Benchmark Replay
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 leading-relaxed">
                            <span className="font-mono text-slate-300">{spec.envVar}</span> is not configured on this server. Import a saved JSONL replay or attach a session key in Model Lab to compare {spec.label}.
                          </p>
                        </div>
                        <div className="pt-2 border-t border-[#1E293B] flex items-center justify-between text-[11px]">
                          <span className="text-slate-400">Zero API errors · Optional BYOK</span>
                          <button
                            type="button"
                            onClick={onOpenModelLab}
                            className="text-[#22D3EE] hover:underline font-medium cursor-pointer"
                          >
                            Configure in Model Lab →
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 bg-[#090D12] border border-[#1E293B] rounded-md px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-300">
                  <span>
                    Built-in live probes:{' '}
                    <span className="font-mono text-slate-100">
                      {INLINE_GEMINI_MODELS.join(', ')}
                    </span>
                  </span>
                  {externalReplayCards.length > 0 && (
                    <span className="inline-flex items-center gap-1.5 text-slate-400">
                      <History className="w-3.5 h-3.5 text-[#06B6D4]" />
                      <span>
                        {externalReplayCards.map((c) => c.spec.label).join(' & ')}: Cached Benchmark Replay ready
                      </span>
                    </span>
                  )}
                </div>
                <span className="font-mono text-[11px] text-slate-400">
                  Click &ldquo;Probe Frontier Models Live&rdquo; to compare VLM vs. Dual-SAT
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      {/* RLVR JSON INSPECTION MODAL */}
      <RlvrPayloadModal
        open={rlvrModalOpen}
        onClose={() => setRlvrModalOpen(false)}
        payload={rlvrPayload}
      />

      {/* SLIDE-OVER FORMAL PROOF & PIXEL AUDIT DRAWER (Opened from Top Bar) */}
      {inspectorOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/70"
          onClick={() => setInspectorOpen(false)}
        >
          <aside
            role="dialog"
            aria-label="Formal Proof and Pixel Audit Inspector"
            className="w-full max-w-md bg-[#0C121A] border-l border-[#1E293B] h-full overflow-y-auto p-6 space-y-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div>
                <h2 className="text-base font-display font-semibold text-white">
                  Formal Proof &amp; Pixel Audit
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Deterministic Dual-SAT certificate and pixel-integrity verification
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close inspector"
                className="p-1.5 rounded-md hover:bg-[#141D2A] text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {inspection ? (
              <>
                {/* 2-Column Key-Value Summary Card: Dual-SAT Certificate */}
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-100">
                      Dual-SAT Proof Certificate
                    </h3>
                    <span
                      className={`font-mono text-xs font-bold ${
                        inspection.globalStatus === 'SAT' ? 'text-[#34D399]' : 'text-[#FCA5A5]'
                      }`}
                    >
                      Global-{inspection.globalStatus}
                    </span>
                  </div>

                  <dl className="grid grid-cols-2 gap-3.5 text-xs bg-[#090D12] border border-[#1E293B] rounded-lg p-4">
                    <div>
                      <dt className="text-slate-400">Local-SAT Gate</dt>
                      <dd className="font-mono text-[#34D399] font-semibold mt-1 tabular-nums">
                        {localSatPassedCount}/{localSatEntries.length} Views SAT
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Solver Latency</dt>
                      <dd className="font-mono text-white font-semibold mt-1 tabular-nums">
                        {formatSolveMs(inspection.globalSolveMs)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">CNC Features</dt>
                      <dd
                        className="text-slate-200 font-medium mt-1 truncate"
                        title={inspection.features.join(', ')}
                      >
                        {inspection.features.length} carved
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Hidden Lines</dt>
                      <dd className="font-mono text-slate-200 mt-1 tabular-nums">
                        {inspection.hiddenLines} seg · #{inspection.subNonce}
                      </dd>
                    </div>
                  </dl>

                  {/* Per-View Local-SAT */}
                  <div className="space-y-1.5 text-xs">
                    {localSatEntries.map((loc) => (
                      <div
                        key={loc.axis}
                        className="flex items-center justify-between py-1.5 border-b border-[#1E293B]/70 last:border-0"
                      >
                        <span className="text-slate-300">
                          {loc.axis === 'SIDE'
                            ? sideAxis === 'RIGHT'
                              ? 'Right-Side View'
                              : 'Left-Side View'
                            : loc.axis === 'FRONT'
                              ? 'Front View'
                              : 'Top View'}
                        </span>
                        <span className="font-mono text-[#34D399] tabular-nums">
                          {loc.status} · {formatSolveMs(loc.solveMs)}
                        </span>
                      </div>
                    ))}
                  </div>

                  {payload?.kind === 'FAMILY_C' && (
                    <div className="space-y-1.5 pt-2 border-t border-[#1E293B]">
                      <div className="text-xs font-semibold text-[#22D3EE]">
                        4-Edge Repairability Proof
                      </div>
                      {payload.task.candidates.map((cand) => (
                        <div
                          key={cand.label}
                          className="flex items-center justify-between text-xs font-mono py-1.5 border-b border-[#1E293B]/60 last:border-0"
                        >
                          <span className="text-slate-100 font-semibold">
                            {cand.label} ({cand.edge.state})
                          </span>
                          <span
                            className={
                              cand.isRepairable ? 'text-[#34D399] font-bold' : 'text-slate-400'
                            }
                          >
                            {cand.isRepairable
                              ? `→ ${cand.repairedToState}: SAT`
                              : 'All repairs: UNSAT'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {payload?.kind === 'FAMILY_B' && (
                    <div className="space-y-1.5 pt-2 border-t border-[#1E293B]">
                      <div className="text-xs font-semibold text-[#22D3EE]">
                        4-Way Candidate Proofs
                      </div>
                      {payload.task.options.map((opt) => (
                        <div
                          key={opt.optionLabel}
                          className="flex items-center justify-between text-xs font-mono py-1.5 border-b border-[#1E293B]/60 last:border-0"
                        >
                          <span className="text-slate-100 font-semibold">
                            Option {opt.optionLabel}
                          </span>
                          <span
                            className={
                              opt.isCorrect ? 'text-[#34D399] font-bold' : 'text-[#FCA5A5]'
                            }
                          >
                            Local:{opt.localSat.status} · Global:{opt.globalSat.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 2-Column Key-Value Summary Card: Post-Render Pixel Audit */}
                <section className="space-y-3 pt-4 border-t border-[#1E293B]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-100">
                      Post-Render Pixel Audit
                    </h3>
                    <span
                      className={`inline-flex items-center gap-1 font-mono text-xs font-bold ${
                        inspection.audit.status === 'PASS' ? 'text-[#34D399]' : 'text-[#FCA5A5]'
                      }`}
                    >
                      {inspection.audit.status === 'PASS' ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5" />
                      )}
                      {inspection.audit.status}
                    </span>
                  </div>

                  <dl className="grid grid-cols-2 gap-3.5 text-xs bg-[#090D12] border border-[#1E293B] rounded-lg p-4">
                    <div>
                      <dt className="text-slate-400">Min Stroke</dt>
                      <dd className="font-mono text-white mt-1 tabular-nums">
                        {inspection.audit.minStrokeWidthPx} px{' '}
                        <span className="text-slate-400">(≥2)</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Dash Gap</dt>
                      <dd className="font-mono text-white mt-1 tabular-nums">
                        {inspection.audit.minDashGapPx !== null
                          ? `${inspection.audit.minDashGapPx} px`
                          : 'N/A'}{' '}
                        <span className="text-slate-400">(≥5)</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">ROI Contrast</dt>
                      <dd className="font-mono text-white mt-1 tabular-nums">
                        {inspection.audit.minMichelsonContrast.toFixed(3)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Outside-ROI Diff</dt>
                      <dd className="font-mono text-[#34D399] font-semibold mt-1 tabular-nums">
                        {inspection.audit.outsideRoiMaxPixelDiff !== null
                          ? `${inspection.audit.outsideRoiMaxPixelDiff} px`
                          : 'Single-Sheet'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Callout Collisions</dt>
                      <dd className="font-mono text-[#34D399] mt-1 tabular-nums">
                        {inspection.audit.calloutCollisionPixels} px
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Metadata Chunks</dt>
                      <dd className="font-mono text-[#34D399] mt-1 tabular-nums">
                        {inspection.audit.metadataChunksStripped} stripped
                      </dd>
                    </div>
                    <div className="col-span-2 pt-2 border-t border-[#1E293B] space-y-1">
                      <div className="text-slate-400">PNG SHA-256 Digest</div>
                      <div className="font-mono text-[11px] text-[#22D3EE] break-all leading-snug select-all">
                        {inspection.artifactForHash.sha256}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 truncate pt-0.5">
                        UUID: {inspection.artifactForHash.uuidFilename}
                      </div>
                    </div>
                  </dl>
                </section>

                {/* Independent Mathematical Oracle Notice */}
                <section className="pt-4 border-t border-[#1E293B] space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                    <ShieldCheck className="w-4 h-4 text-[#34D399] shrink-0" />
                    Independent Mathematical Oracle
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Every answer is independently cross-verified by{' '}
                    <code className="font-mono text-[11px] text-white">forwardProjector.ts</code>{' '}
                    and <code className="font-mono text-[11px] text-white">dualSatSolver.ts</code>{' '}
                    with zero LLM judging and zero generative image synthesis.
                  </p>
                  <div className="flex items-center gap-1.5 text-xs text-slate-300">
                    <Cpu className="w-3.5 h-3.5 text-[#06B6D4]" />
                    <span>DROP-NEVER-EDIT Gate Active</span>
                  </div>
                </section>
              </>
            ) : (
              <div className="text-xs text-slate-300">Awaiting compilation…</div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
};
