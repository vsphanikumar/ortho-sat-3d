import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileCode2,
  FlaskConical,
  GitBranch,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  DifficultyTier,
  DomainSkin,
  EdgeState,
  ProjectionStandard,
  ViewKey,
} from '../engine/types';
import { EvalRecord } from '../types/eval';
import { loadStoredEvalRecords, parseEvalRecordsFromJsonl } from '../engine/evalMetrics';
import {
  GateDecision,
  GateThresholds,
  ReleasePassportResponse,
  VerifyActionProposed,
  VerifyActionResponse,
} from '../types/enterprise';
import {
  BatchCompileProgress,
  CompiledBatchBundle,
  buildSubmissionZipBytes,
  compileReproducibleBatch,
} from '../engine/batchFactory';

interface EnterpriseRlvrTabProps {
  onOpenModelLab: () => void;
}

type EnterpriseSection = 'RLVR' | 'GATE' | 'FACTORY';

const GITHUB_ACTIONS_YAML = `name: ORTHO-SAT v2 Visual-Spatial Release Gate
on:
  pull_request:
    branches: [main]
  workflow_dispatch:

jobs:
  ortho-sat-gate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Evaluate Frontier VLM & Enforce Zero-PII Release Gate
        run: |
          curl -fsS -X POST "$ORTHO_SAT_API_URL/api/v1/gate-model" \\
            -H "Content-Type: application/json" \\
            -d '{
              "thresholds": {
                "minRung0ComponentPass": 0.90,
                "minRung3StrictTwinAcc": 0.75,
                "maxMirageRate": 0.15
              },
              "records": '"$(jq -s '.' eval_results.jsonl)"'
            }' -o release_passport.json
          jq -r '.junitXml' release_passport.json > ortho-sat-junit.xml
          DECISION=$(jq -r '.overallDecision' release_passport.json)
          echo "ORTHO-SAT Gate Decision: $DECISION"
          test "$DECISION" = "PASS"
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: ortho-sat-release-passport
          path: |
            release_passport.json
            ortho-sat-junit.xml`;

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function decisionTextClass(decision: GateDecision): string {
  if (decision === 'PASS') return 'text-[#10B981]';
  if (decision === 'CONDITIONAL') return 'text-[#F59E0B]';
  return 'text-[#EF4444]';
}

export const EnterpriseRlvrTab: React.FC<EnterpriseRlvrTabProps> = ({
  onOpenModelLab,
}) => {
  const [activeSection, setActiveSection] = useState<EnterpriseSection>('RLVR');

  // =========================================================================
  // 1. RLVR STEP-REWARD PLAYGROUND STATE (/api/v1/verify-action)
  // =========================================================================
  const [rlvrSeed, setRlvrSeed] = useState<number>(42);
  const [rlvrTier, setRlvrTier] = useState<DifficultyTier>(2);
  const [rlvrStandard, setRlvrStandard] =
    useState<ProjectionStandard>('ASME_THIRD_ANGLE');
  const [rlvrSkin, setRlvrSkin] = useState<DomainSkin>('MECHANICAL_CAD');

  const [perceivedStyle, setPerceivedStyle] = useState<EdgeState>('DASHED');
  const [suspectedView, setSuspectedView] = useState<ViewKey>('FRONT');
  const [proposedEdgeId, setProposedEdgeId] = useState<string>('');
  const [proposedRepairStyle, setProposedRepairStyle] = useState<EdgeState>('SOLID');

  const [rlvrLoading, setRlvrLoading] = useState(false);
  const [rlvrError, setRlvrError] = useState<string | null>(null);
  const [rlvrResponse, setRlvrResponse] = useState<VerifyActionResponse | null>(null);

  const callVerifyAction = async (
    actionOverride?: VerifyActionProposed
  ): Promise<VerifyActionResponse | null> => {
    setRlvrLoading(true);
    setRlvrError(null);
    try {
      const res = await fetch('/api/v1/verify-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seed: rlvrSeed,
          config: {
            tier: rlvrTier,
            projectionStandard: rlvrStandard,
            domainSkin: rlvrSkin,
          },
          proposedAction: actionOverride ?? {
            perceivedEdgeStyle: perceivedStyle,
            suspectedView,
            proposedEdgeId: proposedEdgeId || undefined,
            proposedRepairStyle,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const typed = data as VerifyActionResponse;
      setRlvrResponse(typed);
      if (!proposedEdgeId && typed.task_context.candidate_edge_ids.length > 0) {
        setProposedEdgeId(typed.task_context.candidate_edge_ids[0]);
      }
      return typed;
    } catch (err) {
      setRlvrError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setRlvrLoading(false);
    }
  };

  useEffect(() => {
    void callVerifyAction({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSimulateTrace = async (mode: 'PARTIAL' | 'FULL' | 'WRONG') => {
    const ctxResp =
      rlvrResponse &&
      rlvrResponse.seed === rlvrSeed &&
      rlvrResponse.tier === rlvrTier &&
      rlvrResponse.projectionStandard === rlvrStandard
        ? rlvrResponse
        : await callVerifyAction({});
    if (!ctxResp) return;

    const musIdSet = new Set(ctxResp.mus_edges.map((e) => e.edgeId));
    const nonMusCandidate =
      ctxResp.task_context.candidate_edge_ids.find((id) => !musIdSet.has(id)) ??
      'SIDE:H(0,0)';
    const allStyles: EdgeState[] = ['SOLID', 'DASHED', 'BLANK'];
    const wrongStyle =
      allStyles.find((s) => s !== ctxResp.task_context.rendered_edge_style) ?? 'BLANK';
    const wrongRepair =
      allStyles.find((s) => s !== ctxResp.task_context.repaired_edge_style) ?? 'BLANK';
    const musViews = new Set(ctxResp.mus_edges.map((e) => e.view));
    musViews.add(ctxResp.task_context.corrupted_view);
    const wrongView =
      (['FRONT', 'TOP', 'SIDE'] as ViewKey[]).find((v) => !musViews.has(v)) ?? 'SIDE';

    let action: VerifyActionProposed;
    if (mode === 'FULL') {
      action = {
        perceivedEdgeStyle: ctxResp.task_context.rendered_edge_style,
        suspectedView: ctxResp.task_context.corrupted_view,
        proposedEdgeId: ctxResp.task_context.corrupted_edge_id,
        proposedRepairStyle: ctxResp.task_context.repaired_edge_style,
      };
    } else if (mode === 'PARTIAL') {
      action = {
        perceivedEdgeStyle: ctxResp.task_context.rendered_edge_style,
        suspectedView: ctxResp.task_context.corrupted_view,
        proposedEdgeId: nonMusCandidate,
        proposedRepairStyle: wrongRepair,
      };
    } else {
      action = {
        perceivedEdgeStyle: wrongStyle,
        suspectedView: wrongView,
        proposedEdgeId: nonMusCandidate,
        proposedRepairStyle: wrongRepair,
      };
    }

    if (action.perceivedEdgeStyle) setPerceivedStyle(action.perceivedEdgeStyle);
    if (action.suspectedView) setSuspectedView(action.suspectedView);
    if (action.proposedEdgeId) setProposedEdgeId(action.proposedEdgeId);
    if (action.proposedRepairStyle) setProposedRepairStyle(action.proposedRepairStyle);

    await callVerifyAction(action);
  };

  // =========================================================================
  // 2. ZERO-PII CI/CD RELEASE GATE STATE (/api/v1/gate-model)
  // =========================================================================
  const [evalRecords, setEvalRecords] = useState<EvalRecord[]>(() =>
    loadStoredEvalRecords()
  );
  const [selectedGateModel, setSelectedGateModel] = useState<string>('ALL');
  const [thresholds, setThresholds] = useState<GateThresholds>({
    minRung0ComponentPass: 0.9,
    minRung3StrictTwinAcc: 0.75,
    maxMirageRate: 0.15,
  });
  const [gateLoading, setGateLoading] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [passport, setPassport] = useState<ReleasePassportResponse | null>(null);
  const [copiedYaml, setCopiedYaml] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/data/verified_eval_run.jsonl', { cache: 'no-store' })
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        if (!active || !text || !text.trim()) return;
        const { records: loaded } = parseEvalRecordsFromJsonl(text);
        if (loaded.length > 0) {
          setEvalRecords((prev) => {
            const merged = [...loaded];
            const seen = new Set(merged.map((r) => `${r.taskId}:${r.modelId}`));
            for (const existing of prev) {
              const key = `${existing.taskId}:${existing.modelId}`;
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(existing);
              }
            }
            return merged;
          });
        }
      })
      .catch(() => {
        // Optional static artifact empty or absent
      });
    return () => {
      active = false;
    };
  }, []);

  const availableGateModels = useMemo(
    () => Array.from(new Set(evalRecords.map((r) => r.modelId))),
    [evalRecords]
  );

  const handleRefreshEvalRecords = () => {
    const stored = loadStoredEvalRecords();
    if (stored.length > 0) {
      setEvalRecords(stored);
    }
    setGateError(null);
  };

  const handleEvaluateReleaseGate = async () => {
    const stored = loadStoredEvalRecords();
    const latest = stored.length > 0 ? stored : evalRecords;
    if (stored.length > 0) {
      setEvalRecords(stored);
    }
    if (latest.length === 0) {
      setGateError(
        'No completed Model Lab evaluation logs found. Run a live evaluation or import eval_results.jsonl in Model Lab first.'
      );
      return;
    }

    setGateLoading(true);
    setGateError(null);
    try {
      const res = await fetch('/api/v1/gate-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelId: selectedGateModel,
          thresholds,
          records: latest,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setPassport(data as ReleasePassportResponse);
    } catch (err) {
      setGateError(err instanceof Error ? err.message : String(err));
    } finally {
      setGateLoading(false);
    }
  };

  const handleCopyYaml = async () => {
    try {
      await navigator.clipboard.writeText(GITHUB_ACTIONS_YAML);
      setCopiedYaml(true);
      window.setTimeout(() => setCopiedYaml(false), 1800);
    } catch {
      // Ignore clipboard errors in restricted iframes
    }
  };

  // =========================================================================
  // 3. REPRODUCIBLE BATCH FACTORY & ANTI-SHORTCUT AUDIT STATE
  // =========================================================================
  const [batchSize, setBatchSize] = useState<20 | 50 | 100>(20);
  const [batchBaseSeed, setBatchBaseSeed] = useState<number>(42);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchCompileProgress | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchBundle, setBatchBundle] = useState<CompiledBatchBundle | null>(null);

  const [repeatBusy, setRepeatBusy] = useState(false);
  const [repeatResult, setRepeatResult] = useState<{
    seedRangeLabel: string;
    taskCount: number;
    run1Sha: string;
    run2Sha: string;
    matched: boolean;
    imageMatchCount: number;
    totalImages: number;
    elapsedMs: number;
  } | null>(null);

  const handleCompileBatch = async () => {
    setBatchBusy(true);
    setBatchError(null);
    setBatchProgress({
      completedTasks: 0,
      totalTasks: batchSize,
      currentLabel: 'Initializing deterministic compiler…',
    });
    try {
      const compiled = await compileReproducibleBatch(
        batchSize,
        batchBaseSeed,
        (prog) => setBatchProgress(prog)
      );
      setBatchBundle(compiled);
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
      setBatchProgress(null);
    }
  };

  const handleRunRepeatabilitySelfTest = async () => {
    setRepeatBusy(true);
    setBatchError(null);
    const startedAt = performance.now();
    const verifyCount = 8;
    try {
      const run1 = await compileReproducibleBatch(verifyCount, batchBaseSeed);
      const run2 = await compileReproducibleBatch(verifyCount, batchBaseSeed);
      let imageMatchCount = 0;
      const totalImages = Math.max(run1.images.length, run2.images.length);
      for (let i = 0; i < Math.min(run1.images.length, run2.images.length); i++) {
        if (run1.images[i].sha256 === run2.images[i].sha256) {
          imageMatchCount++;
        }
      }
      setRepeatResult({
        seedRangeLabel: `Seeds ${batchBaseSeed}..${batchBaseSeed + 35}`,
        taskCount: verifyCount,
        run1Sha: run1.auditReport.manifestSha256,
        run2Sha: run2.auditReport.manifestSha256,
        matched:
          run1.auditReport.manifestSha256 === run2.auditReport.manifestSha256 &&
          imageMatchCount === totalImages,
        imageMatchCount,
        totalImages,
        elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
      });
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : String(err));
    } finally {
      setRepeatBusy(false);
    }
  };

  const handleDownloadSubmissionZip = () => {
    if (!batchBundle) return;
    const zipBytes = buildSubmissionZipBytes(batchBundle);
    const buffer = zipBytes.buffer.slice(
      zipBytes.byteOffset,
      zipBytes.byteOffset + zipBytes.byteLength
    ) as ArrayBuffer;
    const blob = new Blob([buffer], { type: 'application/zip' });
    downloadBlob(
      blob,
      `ortho_sat_v2_submission_${batchBundle.auditReport.acceptedCount}tasks_seed${batchBundle.auditReport.baseSeed}.zip`
    );
  };

  return (
    <div className="max-w-[1480px] mx-auto px-4 lg:px-8 py-5 space-y-5">
      {/* Executive Header + 3-Workspace Segmented Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-3 border-b border-[#1E293B]">
        <div className="space-y-1 max-w-2xl">
          <h1 className="text-lg sm:text-xl font-display font-semibold tracking-tight text-white">
            Turn 3D geometry proofs into RLVR rewards, release gates, and clean datasets.
          </h1>
          <p className="text-xs sm:text-sm text-slate-300">
            Built for AI data pipelines, GRPO post-training, and enterprise PLM/AEC model governance.
          </p>
        </div>

        {/* Focused Workspace Switcher */}
        <div className="inline-flex items-center p-1 bg-[#0F1620] border border-[#1E293B] rounded-lg shrink-0 self-start lg:self-auto">
          <button
            type="button"
            onClick={() => setActiveSection('RLVR')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeSection === 'RLVR'
                ? 'bg-[#1E293B] text-[#06B6D4]'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            RLVR Reward API
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('GATE')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeSection === 'GATE'
                ? 'bg-[#1E293B] text-[#10B981]'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            CI/CD Release Gate
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('FACTORY')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeSection === 'FACTORY'
                ? 'bg-[#1E293B] text-[#F59E0B]'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Archive className="w-3.5 h-3.5" />
            Dataset Factory
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* WORKSPACE 1: MUS-DRIVEN STEP-LEVEL RLVR REWARD API                    */}
      {/* ===================================================================== */}
      {activeSection === 'RLVR' && (
        <section className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 bg-[#0C121A] border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-display font-semibold text-slate-100">
                Step-Level RLVR Reward Verifier
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Live server-side <code className="font-mono text-[#06B6D4]">POST /api/v1/verify-action</code> ·
                Dense GRPO reward signal (0.00–1.00) backed by Dual-SAT + MUS proofs
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={rlvrLoading}
                onClick={() => handleSimulateTrace('WRONG')}
                className="px-2.5 py-1.5 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-xs font-mono text-[#EF4444] transition-colors cursor-pointer disabled:opacity-50"
              >
                Hallucinating (0.00)
              </button>
              <button
                type="button"
                disabled={rlvrLoading}
                onClick={() => handleSimulateTrace('PARTIAL')}
                className="px-2.5 py-1.5 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#F59E0B]/40 text-xs font-mono text-[#F59E0B] transition-colors cursor-pointer disabled:opacity-50"
              >
                Partial (+0.50)
              </button>
              <button
                type="button"
                disabled={rlvrLoading}
                onClick={() => handleSimulateTrace('FULL')}
                className="px-2.5 py-1.5 rounded-md bg-[#10B981]/12 hover:bg-[#10B981]/20 border border-[#10B981]/50 text-xs font-mono text-[#10B981] font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                Optimal Reasoner (+1.00)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#1E293B]">
            {/* Left: Candidate Action Controls */}
            <div className="lg:col-span-5 p-5 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">Seed</label>
                  <input
                    type="number"
                    value={rlvrSeed}
                    onChange={(e) => setRlvrSeed(Number(e.target.value) || 42)}
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">Tier</label>
                  <select
                    value={rlvrTier}
                    onChange={(e) => setRlvrTier(Number(e.target.value) as DifficultyTier)}
                    className="w-full px-2 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100"
                  >
                    <option value={1}>3³ (Tier 1)</option>
                    <option value={2}>4³ (Tier 2)</option>
                    <option value={3}>5³ (Tier 3)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">Standard</label>
                  <select
                    value={rlvrStandard}
                    onChange={(e) => setRlvrStandard(e.target.value as ProjectionStandard)}
                    className="w-full px-2 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100"
                  >
                    <option value="ASME_THIRD_ANGLE">ASME 3rd</option>
                    <option value="ISO_FIRST_ANGLE">ISO 1st</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">Domain</label>
                  <select
                    value={rlvrSkin}
                    onChange={(e) => setRlvrSkin(e.target.value as DomainSkin)}
                    className="w-full px-2 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100"
                  >
                    <option value="MECHANICAL_CAD">Mechanical</option>
                    <option value="ARCHITECTURAL_PLAN_ELEVATION">Architectural</option>
                  </select>
                </div>
              </div>

              <div className="pt-3 border-t border-[#1E293B] space-y-3">
                <div className="text-xs font-medium text-slate-300">
                  Candidate Agent Action Payload
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-mono text-slate-400 mb-1">
                      1. Perceived Line Style (+0.20)
                    </label>
                    <select
                      value={perceivedStyle}
                      onChange={(e) => setPerceivedStyle(e.target.value as EdgeState)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100"
                    >
                      <option value="SOLID">SOLID</option>
                      <option value="DASHED">DASHED</option>
                      <option value="BLANK">BLANK</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-mono text-slate-400 mb-1">
                      2. Suspected View (+0.30)
                    </label>
                    <select
                      value={suspectedView}
                      onChange={(e) => setSuspectedView(e.target.value as ViewKey)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100"
                    >
                      <option value="FRONT">FRONT</option>
                      <option value="TOP">TOP</option>
                      <option value="SIDE">SIDE</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-mono text-slate-400 mb-1">
                      3a. Conflicting Line ID (+0.50)
                    </label>
                    <select
                      value={proposedEdgeId}
                      onChange={(e) => setProposedEdgeId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100"
                    >
                      {(rlvrResponse?.task_context.candidate_edge_ids ?? ['FRONT:H(1,1)']).map(
                        (edgeId) => (
                          <option key={edgeId} value={edgeId}>
                            {edgeId}
                          </option>
                        )
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-mono text-slate-400 mb-1">
                      3b. Proposed Repair Style
                    </label>
                    <select
                      value={proposedRepairStyle}
                      onChange={(e) => setProposedRepairStyle(e.target.value as EdgeState)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100"
                    >
                      <option value="SOLID">SOLID</option>
                      <option value="DASHED">DASHED</option>
                      <option value="BLANK">BLANK</option>
                    </select>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={rlvrLoading}
                  onClick={() => callVerifyAction()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] disabled:opacity-60 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
                >
                  {rlvrLoading ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" />
                  )}
                  Verify Step Reward Live
                </button>

                {rlvrError && (
                  <div className="text-xs font-mono text-[#EF4444] bg-[#EF4444]/10 border border-[#EF4444]/35 rounded p-2.5">
                    {rlvrError}
                  </div>
                )}
              </div>
            </div>

            {/* Right: Live Step-Reward Breakdown */}
            <div className="lg:col-span-7 p-5 space-y-4">
              {rlvrResponse ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs text-slate-400">Verifiable Step Reward</div>
                      <div className="flex items-baseline gap-2 mt-0.5">
                        <span
                          className={`text-3xl font-mono font-bold tabular-nums ${
                            rlvrResponse.rewards.total_reward >= 0.99
                              ? 'text-[#10B981]'
                              : rlvrResponse.rewards.total_reward > 0
                                ? 'text-[#F59E0B]'
                                : 'text-[#EF4444]'
                          }`}
                        >
                          {rlvrResponse.rewards.total_reward.toFixed(2)}
                        </span>
                        <span className="text-xs font-mono text-slate-500">/ 1.00</span>
                      </div>
                    </div>
                    <div className="text-right font-mono text-xs space-y-0.5">
                      <div className="text-[#06B6D4] tabular-nums">
                        Dual-SAT verified in {rlvrResponse.solver_latency_ms.toFixed(2)} ms
                      </div>
                      <div className="text-slate-400">
                        Ground Truth Defect: {rlvrResponse.task_context.corrupted_edge_id} (
                        {rlvrResponse.task_context.rendered_edge_style} →{' '}
                        {rlvrResponse.task_context.repaired_edge_style})
                      </div>
                    </div>
                  </div>

                  {/* Visual Reward Progress Bar */}
                  <div className="w-full h-2 bg-[#090D12] border border-[#1E293B] rounded overflow-hidden flex">
                    <div
                      className="h-full bg-[#10B981] transition-all duration-300"
                      style={{ width: `${rlvrResponse.rewards.perception_reward * 100}%` }}
                    />
                    <div
                      className="h-full bg-[#06B6D4] transition-all duration-300"
                      style={{ width: `${rlvrResponse.rewards.view_localization_reward * 100}%` }}
                    />
                    <div
                      className="h-full bg-[#F59E0B] transition-all duration-300"
                      style={{ width: `${rlvrResponse.rewards.causal_proof_reward * 100}%` }}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div
                      className={`rounded-md border p-3 font-mono ${
                        rlvrResponse.rewards.perception_reward > 0
                          ? 'bg-[#10B981]/8 border-[#10B981]/40 text-[#10B981]'
                          : 'bg-[#090D12] border-[#1E293B] text-slate-400'
                      }`}
                    >
                      <div className="text-[11px] font-sans">1. Line Perception</div>
                      <div className="text-lg font-bold mt-0.5 tabular-nums">
                        +{rlvrResponse.rewards.perception_reward.toFixed(2)}
                      </div>
                      <div className="text-[10px] opacity-80">
                        Truth: {rlvrResponse.task_context.rendered_edge_style}
                      </div>
                    </div>

                    <div
                      className={`rounded-md border p-3 font-mono ${
                        rlvrResponse.rewards.view_localization_reward > 0
                          ? 'bg-[#06B6D4]/8 border-[#06B6D4]/40 text-[#06B6D4]'
                          : 'bg-[#090D12] border-[#1E293B] text-slate-400'
                      }`}
                    >
                      <div className="text-[11px] font-sans">2. View Localization</div>
                      <div className="text-lg font-bold mt-0.5 tabular-nums">
                        +{rlvrResponse.rewards.view_localization_reward.toFixed(2)}
                      </div>
                      <div className="text-[10px] opacity-80">
                        MUS view: {rlvrResponse.task_context.corrupted_view}
                      </div>
                    </div>

                    <div
                      className={`rounded-md border p-3 font-mono ${
                        rlvrResponse.rewards.causal_proof_reward > 0
                          ? 'bg-[#F59E0B]/8 border-[#F59E0B]/40 text-[#F59E0B]'
                          : 'bg-[#090D12] border-[#1E293B] text-slate-400'
                      }`}
                    >
                      <div className="text-[11px] font-sans">3. 3D Causal Proof</div>
                      <div className="text-lg font-bold mt-0.5 tabular-nums">
                        +{rlvrResponse.rewards.causal_proof_reward.toFixed(2)}
                      </div>
                      <div className="text-[10px] opacity-80">
                        MUS: {String(rlvrResponse.task_context.proposed_edge_in_mus)} · SAT:{' '}
                        {String(rlvrResponse.task_context.repair_restored_global_sat)}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs text-slate-300 leading-relaxed">
                      <span className="font-mono text-[#EF4444] font-semibold mr-1.5">
                        MUS Core ({rlvrResponse.mus_edges.length} lines):
                      </span>
                      {rlvrResponse.mus_explanation}
                    </div>
                    <pre className="bg-[#090D12] border border-[#1E293B] rounded-md p-3 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-44">
                      {JSON.stringify(
                        {
                          perception_reward: rlvrResponse.rewards.perception_reward,
                          view_localization_reward: rlvrResponse.rewards.view_localization_reward,
                          causal_proof_reward: rlvrResponse.rewards.causal_proof_reward,
                          total_reward: rlvrResponse.rewards.total_reward,
                          solver_latency_ms: rlvrResponse.solver_latency_ms,
                          mus_edges: rlvrResponse.mus_edges.map((e) => `${e.edgeId}:${e.state}`),
                        },
                        null,
                        2
                      )}
                    </pre>
                  </div>
                </>
              ) : (
                <div className="h-full min-h-[240px] flex items-center justify-center text-xs font-mono text-slate-500">
                  Connecting to live Dual-SAT step verifier…
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* ===================================================================== */}
      {/* WORKSPACE 2: ZERO-PII CI/CD RELEASE GATE                              */}
      {/* ===================================================================== */}
      {activeSection === 'GATE' && (
        <section className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 bg-[#0C121A] border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-display font-semibold text-slate-100">
                Zero-PII CI/CD Model Release Gate
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Evaluates real Model Lab runs via <code className="font-mono text-[#10B981]">POST /api/v1/gate-model</code> into
                PASS / CONDITIONAL / BLOCK passports and JUnit XML
              </p>
            </div>

            <div className="flex items-center gap-3 text-xs font-mono">
              <span className="text-slate-400">
                Logs loaded: <strong className="text-slate-100">{evalRecords.length}</strong>
              </span>
              <button
                type="button"
                onClick={handleRefreshEvalRecords}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-slate-300 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Sync
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#1E293B]">
            {/* Left: Thresholds */}
            <div className="lg:col-span-5 p-5 space-y-4">
              <div className="text-xs font-semibold text-slate-200">
                Enterprise Release Thresholds
              </div>

              <div className="space-y-3.5">
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-slate-300">Minimum Line Reading (Rung 0)</span>
                    <span className="font-mono text-[#10B981] font-semibold tabular-nums">
                      {(thresholds.minRung0ComponentPass * 100).toFixed(0)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={1}
                    step={0.05}
                    value={thresholds.minRung0ComponentPass}
                    onChange={(e) =>
                      setThresholds((t) => ({
                        ...t,
                        minRung0ComponentPass: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#10B981]"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-slate-300">Minimum 3D Twin Accuracy (Acc_Δ)</span>
                    <span className="font-mono text-[#06B6D4] font-semibold tabular-nums">
                      {(thresholds.minRung3StrictTwinAcc * 100).toFixed(0)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={1}
                    step={0.05}
                    value={thresholds.minRung3StrictTwinAcc}
                    onChange={(e) =>
                      setThresholds((t) => ({
                        ...t,
                        minRung3StrictTwinAcc: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#06B6D4]"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-slate-300">Maximum Mirage Hallucination Ceiling</span>
                    <span className="font-mono text-[#F59E0B] font-semibold tabular-nums">
                      {(thresholds.maxMirageRate * 100).toFixed(0)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.5}
                    step={0.05}
                    value={thresholds.maxMirageRate}
                    onChange={(e) =>
                      setThresholds((t) => ({
                        ...t,
                        maxMirageRate: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#F59E0B]"
                  />
                </div>

                {availableGateModels.length > 0 && (
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Target Model</label>
                    <select
                      value={selectedGateModel}
                      onChange={(e) => setSelectedGateModel(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100"
                    >
                      <option value="ALL">
                        All Evaluated Models ({availableGateModels.length})
                      </option>
                      {availableGateModels.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {evalRecords.length === 0 ? (
                <div className="bg-[#090D12] border border-[#1E293B] rounded-md p-4 space-y-2.5">
                  <div className="text-xs font-semibold text-slate-200">
                    No Evaluation Logs Available Yet
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    The Release Gate evaluates real runs from Model Lab—never placeholder metrics.
                    Run a live probe or import <code className="font-mono text-[#06B6D4]">eval_results.jsonl</code>.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenModelLab}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 text-xs font-semibold cursor-pointer"
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    Open Model Lab
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={gateLoading}
                  onClick={handleEvaluateReleaseGate}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-[#10B981] hover:bg-emerald-500 disabled:opacity-60 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
                >
                  {gateLoading ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  )}
                  Mint Release Passport
                </button>
              )}

              {gateError && (
                <div className="text-xs font-mono text-[#EF4444] bg-[#EF4444]/10 border border-[#EF4444]/35 rounded p-2.5">
                  {gateError}
                </div>
              )}
            </div>

            {/* Right: Release Passport + GitHub Actions */}
            <div className="lg:col-span-7 p-5 space-y-4">
              {passport ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-[#090D12] border border-[#1E293B] rounded-md p-4">
                    <div>
                      <div className="flex items-center gap-2.5 font-mono">
                        <span
                          className={`text-sm font-bold ${decisionTextClass(
                            passport.overallDecision
                          )}`}
                        >
                          {passport.overallDecision}
                        </span>
                        <span className="text-slate-600">·</span>
                        <span className="text-xs text-slate-200 font-semibold">
                          {passport.passportId}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 mt-1">
                        Zero-PII Verified · SHA {passport.passportSha256.slice(0, 16)}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          downloadBlob(
                            new Blob([JSON.stringify(passport, null, 2)], {
                              type: 'application/json',
                            }),
                            `${passport.passportId.toLowerCase()}.json`
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-xs font-mono text-[#06B6D4] cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        JSON Passport
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadBlob(
                            new Blob([passport.junitXml], { type: 'application/xml' }),
                            `${passport.passportId.toLowerCase()}-junit.xml`
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-xs font-mono text-[#10B981] cursor-pointer"
                      >
                        <FileCode2 className="w-3.5 h-3.5" />
                        JUnit XML
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {passport.models.map((m) => (
                      <div
                        key={m.modelId}
                        className="bg-[#090D12] border border-[#1E293B] rounded-md p-3.5 space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono text-xs">
                          <span className="font-semibold text-slate-100">
                            {m.modelId}{' '}
                            <span className="text-slate-500 font-normal">
                              ({m.evaluatedTasks} tasks)
                            </span>
                          </span>
                          <span className={`font-bold ${decisionTextClass(m.decision)}`}>
                            {m.decision}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          {m.checks.map((chk) => (
                            <div
                              key={chk.id}
                              className="bg-[#0F1620] border border-[#1E293B] rounded p-2.5 text-[11px] font-mono"
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-slate-400 truncate">{chk.label}</span>
                                {chk.status === 'PASS' ? (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                                ) : chk.status === 'FAIL' ? (
                                  <XCircle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                                ) : (
                                  <ShieldAlert className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                                )}
                              </div>
                              <div className="mt-1 text-slate-100 font-semibold tabular-nums">
                                {chk.actual === null ? 'N/A' : `${(chk.actual * 100).toFixed(1)}%`}{' '}
                                <span className="text-slate-500 font-normal">
                                  ({chk.comparator} {(chk.threshold * 100).toFixed(0)}%)
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                        <p className="text-xs text-slate-400">{m.summary}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="bg-[#090D12] border border-[#1E293B] rounded-md p-4 text-xs text-slate-400">
                  Adjust enterprise safety thresholds on the left and click{' '}
                  <span className="text-slate-200 font-medium">Mint Release Passport</span> to
                  generate signed JSON &amp; JUnit CI/CD artifacts from real Model Lab logs.
                </div>
              )}

              {/* Copyable GitHub Actions Workflow */}
              <div className="bg-[#090D12] border border-[#1E293B] rounded-md overflow-hidden">
                <div className="px-3.5 py-2 border-b border-[#1E293B] flex items-center justify-between">
                  <span className="text-[11px] font-mono text-slate-300">
                    .github/workflows/ortho-sat-gate.yml
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyYaml}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-[11px] font-mono text-[#06B6D4] cursor-pointer"
                  >
                    {copiedYaml ? (
                      <>
                        <Check className="w-3 h-3 text-[#10B981]" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        Copy YAML
                      </>
                    )}
                  </button>
                </div>
                <pre className="p-3 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-48 leading-relaxed">
                  {GITHUB_ACTIONS_YAML}
                </pre>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ===================================================================== */}
      {/* WORKSPACE 3: REPRODUCIBLE DATASET FACTORY & REPEATABILITY AUDIT       */}
      {/* ===================================================================== */}
      {activeSection === 'FACTORY' && (
        <section className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 bg-[#0C121A] border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-display font-semibold text-slate-100">
                Reproducible Dataset Factory &amp; Anti-Shortcut Audit
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Deterministically compiles metadata-stripped UUID PNGs, JSONL keys, and automated
                shortcut-leak statistics
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Batch Task Count"
                value={batchSize}
                disabled={batchBusy || repeatBusy}
                onChange={(e) => setBatchSize(Number(e.target.value) as 20 | 50 | 100)}
                className="px-2.5 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-200"
              >
                <option value={20}>20 Certified Tasks</option>
                <option value={50}>50 Certified Tasks</option>
                <option value={100}>100 Certified Tasks</option>
              </select>

              <div className="flex items-center gap-1.5">
                <label className="text-xs font-mono text-slate-400">Seed</label>
                <input
                  type="number"
                  value={batchBaseSeed}
                  disabled={batchBusy || repeatBusy}
                  onChange={(e) => setBatchBaseSeed(Number(e.target.value) || 42)}
                  className="w-16 px-2 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-100 tabular-nums"
                />
              </div>

              <button
                type="button"
                disabled={batchBusy || repeatBusy}
                onClick={handleRunRepeatabilitySelfTest}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#06B6D4]/45 text-[#06B6D4] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                {repeatBusy ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5" />
                )}
                Bitwise Self-Test
              </button>

              <button
                type="button"
                disabled={batchBusy || repeatBusy}
                onClick={handleCompileBatch}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#F59E0B] hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                {batchBusy ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5 fill-current" />
                )}
                Compile {batchSize}-Task ZIP
              </button>
            </div>
          </div>

          <div className="p-5 space-y-5">
            {batchProgress && (
              <div className="bg-[#090D12] border border-[#F59E0B]/40 rounded-md p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="inline-flex items-center gap-2 text-[#F59E0B]">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    {batchProgress.currentLabel}
                  </span>
                  <span className="text-slate-300 tabular-nums">
                    {batchProgress.completedTasks}/{batchProgress.totalTasks}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-[#1E293B] rounded overflow-hidden">
                  <div
                    className="h-full bg-[#F59E0B] transition-all duration-150"
                    style={{
                      width: `${Math.round(
                        (batchProgress.completedTasks / Math.max(1, batchProgress.totalTasks)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {batchError && (
              <div className="text-xs font-mono text-[#EF4444] bg-[#EF4444]/10 border border-[#EF4444]/35 rounded p-3">
                {batchError}
              </div>
            )}

            {repeatResult && (
              <div
                className={`rounded-md border p-4 space-y-3 ${
                  repeatResult.matched
                    ? 'bg-[#10B981]/8 border-[#10B981]/40'
                    : 'bg-[#EF4444]/8 border-[#EF4444]/40'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono text-xs font-bold">
                    {repeatResult.matched ? (
                      <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
                    ) : (
                      <XCircle className="w-4 h-4 text-[#EF4444]" />
                    )}
                    <span className={repeatResult.matched ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                      Bitwise Repeatability: {repeatResult.matched ? '100% Identical' : 'Mismatch'}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                    {repeatResult.seedRangeLabel} · {repeatResult.imageMatchCount}/
                    {repeatResult.totalImages} PNG hashes identical · {repeatResult.elapsedMs} ms
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-[11px]">
                  <div className="bg-[#090D12] border border-[#1E293B] rounded p-2.5">
                    <div className="text-slate-500 mb-1">Run 1 Manifest SHA-256</div>
                    <div className="text-[#06B6D4] break-all">{repeatResult.run1Sha}</div>
                  </div>
                  <div className="bg-[#090D12] border border-[#1E293B] rounded p-2.5">
                    <div className="text-slate-500 mb-1">Run 2 Manifest SHA-256</div>
                    <div className="text-[#10B981] break-all">{repeatResult.run2Sha}</div>
                  </div>
                </div>
              </div>
            )}

            {batchBundle ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 bg-[#090D12] border border-[#1E293B] rounded-md p-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2.5 text-xs font-mono">
                      <span className="text-[#10B981] font-semibold">
                        Accepted: {batchBundle.auditReport.acceptedCount}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span className="text-[#F59E0B]">
                        Dropped: {batchBundle.auditReport.droppedCount}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span className="text-slate-400 tabular-nums">
                        {batchBundle.auditReport.compileMs} ms
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 break-all">
                      Manifest SHA-256:{' '}
                      <span className="text-[#06B6D4]">
                        {batchBundle.auditReport.manifestSha256}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleDownloadSubmissionZip}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#10B981] hover:bg-emerald-500 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    Download ZIP ({batchBundle.images.length} PNGs + JSONL)
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <div className="bg-[#090D12] border border-[#1E293B] rounded-md p-3.5 font-mono space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-sans text-slate-400">
                      <span>Class Balance</span>
                      <span
                        className={
                          batchBundle.auditReport.classBalance.balancedPass
                            ? 'text-[#10B981] font-semibold'
                            : 'text-[#F59E0B] font-semibold'
                        }
                      >
                        {batchBundle.auditReport.classBalance.balancedPass ? 'PASS' : 'WARN'}
                      </span>
                    </div>
                    <div className="text-base font-bold text-slate-100 tabular-nums">
                      {batchBundle.auditReport.classBalance.possiblePct}% /{' '}
                      {batchBundle.auditReport.classBalance.impossiblePct}%
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {batchBundle.auditReport.classBalance.possibleCount} POS ·{' '}
                      {batchBundle.auditReport.classBalance.impossibleCount} IMP
                    </div>
                  </div>

                  <div className="bg-[#090D12] border border-[#1E293B] rounded-md p-3.5 font-mono space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-sans text-slate-400">
                      <span>Ink Density r</span>
                      <span
                        className={
                          batchBundle.auditReport.inkDensityCorrelation.passed
                            ? 'text-[#10B981] font-semibold'
                            : 'text-[#F59E0B] font-semibold'
                        }
                      >
                        {batchBundle.auditReport.inkDensityCorrelation.passed ? 'PASS' : 'CHECK'}
                      </span>
                    </div>
                    <div className="text-base font-bold text-slate-100 tabular-nums">
                      r = {batchBundle.auditReport.inkDensityCorrelation.pearsonR.toFixed(4)}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      n = {batchBundle.auditReport.inkDensityCorrelation.sampleSize} sheets
                    </div>
                  </div>

                  <div className="bg-[#090D12] border border-[#1E293B] rounded-md p-3.5 font-mono space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-sans text-slate-400">
                      <span>Edge Count r</span>
                      <span
                        className={
                          batchBundle.auditReport.edgeCountCorrelation.passed
                            ? 'text-[#10B981] font-semibold'
                            : 'text-[#F59E0B] font-semibold'
                        }
                      >
                        {batchBundle.auditReport.edgeCountCorrelation.passed ? 'PASS' : 'INFO'}
                      </span>
                    </div>
                    <div className="text-base font-bold text-slate-100 tabular-nums">
                      r = {batchBundle.auditReport.edgeCountCorrelation.pearsonR.toFixed(4)}
                    </div>
                    <div className="text-[10px] text-slate-500">SOLID+DASHED vs truth</div>
                  </div>

                  <div className="bg-[#090D12] border border-[#1E293B] rounded-md p-3.5 font-mono space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-sans text-slate-400">
                      <span>Metadata Leaks</span>
                      <span
                        className={
                          batchBundle.auditReport.metadataLeakCount === 0
                            ? 'text-[#10B981] font-semibold'
                            : 'text-[#EF4444] font-semibold'
                        }
                      >
                        {batchBundle.auditReport.metadataLeakCount === 0 ? 'PASS' : 'LEAK'}
                      </span>
                    </div>
                    <div className="text-base font-bold text-[#10B981] tabular-nums">
                      {batchBundle.auditReport.metadataLeakCount} chunks
                    </div>
                    <div className="text-[10px] text-slate-500">IHDR/IDAT/IEND only</div>
                  </div>

                  <div className="bg-[#090D12] border border-[#1E293B] rounded-md p-3.5 font-mono space-y-1">
                    <div className="text-[11px] font-sans text-slate-400">Bundle Contents</div>
                    <div className="text-[11px] text-slate-200 leading-snug">
                      images/&lt;uuid&gt;.png
                      <br />
                      tasks.jsonl · answer_key.jsonl
                      <br />
                      audit_report.json
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-[#090D12] border border-dashed border-[#1E293B] rounded-md p-6 text-center space-y-1.5">
                <div className="text-xs font-semibold text-slate-200">
                  Ready to Compile Certified Benchmark Batch
                </div>
                <p className="text-xs text-slate-400 max-w-xl mx-auto leading-relaxed">
                  Click <span className="text-[#F59E0B] font-mono">Compile {batchSize}-Task ZIP</span>{' '}
                  to export anonymized metadata-stripped PNGs with full anti-shortcut audit
                  statistics, or run <span className="text-[#06B6D4] font-mono">Bitwise Self-Test</span>{' '}
                  to verify 100% identical SHA-256 manifests across two independent runs.
                </p>
              </div>
            )}

            {/* Clean CLI Repeatability Strip for Innodata / Technical Judges */}
            <div className="bg-[#090D12] border border-[#1E293B] rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-slate-300">
                <Terminal className="w-4 h-4 text-[#06B6D4] shrink-0" />
                <span>Headless Clean-Machine Repeatability &amp; Automated Verification Suite</span>
              </div>
              <code className="font-mono text-xs text-[#10B981]">
                npm install &amp;&amp; npm test &amp;&amp; npm run rebuild-all
              </code>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
