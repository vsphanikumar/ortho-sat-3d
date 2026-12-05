import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  EyeOff,
  FlaskConical,
  KeyRound,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Trash2,
  Unlock,
  Upload,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  EVAL_MODEL_CATALOG,
  EvalQuotaStatus,
  EvalRecord,
  EvalSessionKeys,
  EvalSuiteSize,
  ModelCallOutcome,
  ProviderConfigStatus,
} from '../types/eval';
import {
  FAILURE_ORIGIN_LABELS,
  computeAllModelMetrics,
  isInfrastructureErrorRecord,
  loadStoredEvalRecords,
  parseEvalRecordsFromJsonl,
  saveStoredEvalRecords,
  serializeEvalRecordsToJsonl,
} from '../engine/evalMetrics';
import {
  BatchCompileProgress,
  compileEvalBatch,
  getSuiteTaskCount,
} from '../engine/evalBatchCompiler';
import {
  ForgeConfigState,
  HumanCalibrationSession,
  TaskFamilySelection,
} from '../types/studio';
import { EvalChartsGrid } from './EvalChartsGrid';

interface FrontierModelLabTabProps {
  humanSession: HumanCalibrationSession | null;
  onLaunchHumanTest: () => void;
  onInspect3DProof: (config: ForgeConfigState) => void;
}

function mapEvalFamilyToForgeSelection(
  family: EvalRecord['taskFamily']
): TaskFamilySelection {
  if (family === 'CONTROL_D') return 'RUNG_0';
  return family;
}

function formatPct(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(1)}%`;
}

const OutcomeCard: React.FC<{
  label: string;
  outcome?: ModelCallOutcome;
}> = ({ label, outcome }) => {
  if (!outcome) {
    return (
      <div className="bg-[#090D12] border border-[#1E293B] rounded p-2.5 text-xs font-mono text-slate-500">
        <div className="text-[10px] text-slate-500 mb-1">{label}</div>
        <span>N/A</span>
      </div>
    );
  }

  const tone = outcome.errorMessage
    ? 'border-[#F59E0B]/40 bg-[#F59E0B]/8 text-[#F59E0B]'
    : outcome.isCorrect
      ? 'border-[#10B981]/40 bg-[#10B981]/8 text-[#10B981]'
      : 'border-[#EF4444]/40 bg-[#EF4444]/8 text-[#EF4444]';

  return (
    <div className={`border rounded p-2.5 text-xs font-mono space-y-1 ${tone}`}>
      <div className="flex items-center justify-between gap-2 text-[10px] opacity-85">
        <span>{label}</span>
        <span>Truth: {outcome.groundTruth}</span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-sm">
          {outcome.errorMessage
            ? 'API ERROR'
            : outcome.parseError
              ? 'PARSE ERR'
              : outcome.parsedAnswer ?? 'NULL'}
        </span>
        <span className="text-[11px] opacity-80 tabular-nums">{outcome.latencyMs}ms</span>
      </div>
      <div className="text-[10px] text-slate-300/80 tabular-nums">
        Think: {outcome.thinkingTokens} · Out: {outcome.outputTokens}
      </div>
      {outcome.errorMessage && (
        <div className="text-[10px] text-[#F59E0B] break-words pt-0.5">
          {outcome.errorMessage.slice(0, 140)}
        </div>
      )}
    </div>
  );
};

export const FrontierModelLabTab: React.FC<FrontierModelLabTabProps> = ({
  humanSession,
  onLaunchHumanTest,
  onInspect3DProof,
}) => {
  const [providers, setProviders] = useState<ProviderConfigStatus>({
    gemini: true,
    openai: false,
    anthropic: false,
  });
  const [quota, setQuota] = useState<EvalQuotaStatus | null>(null);
  const [configLoaded, setConfigLoaded] = useState(false);

  // Strictly in-memory session credentials (NEVER saved to localStorage or disk)
  const [showAccessDrawer, setShowAccessDrawer] = useState(false);
  const [sessionKeys, setSessionKeys] = useState<EvalSessionKeys>({});
  const [adminPasscode, setAdminPasscode] = useState('');

  const [selectedModels, setSelectedModels] = useState<string[]>([
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash-lite',
  ]);
  const [customAnthropicModel, setCustomAnthropicModel] = useState('');
  const [suiteSize, setSuiteSize] = useState<EvalSuiteSize>('SINGLE_PROBE');
  const [baseSeed, setBaseSeed] = useState<number>(42);
  const [includeBlindControl, setIncludeBlindControl] = useState<boolean>(true);

  const [records, setRecords] = useState<EvalRecord[]>(() => loadStoredEvalRecords());
  const [showConfigPanel, setShowConfigPanel] = useState<boolean>(
    () => loadStoredEvalRecords().length === 0
  );
  const [bundledRunMeta, setBundledRunMeta] = useState<{
    timestampLabel: string;
    checkpoints: string[];
    recordCount: number;
  } | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [compileProgress, setCompileProgress] = useState<BatchCompileProgress | null>(null);
  const [streamProgress, setStreamProgress] = useState<{
    completedSteps: number;
    totalSteps: number;
    activeModelId: string;
    activeTaskId: string;
  } | null>(null);
  const [probeBanner, setProbeBanner] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/eval/config')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: { providers: ProviderConfigStatus; quota?: EvalQuotaStatus }) => {
        if (!active) return;
        setProviders(data.providers);
        if (data.quota) setQuota(data.quota);
        setConfigLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setConfigLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // Startup hydration: always fetch public/data/verified_eval_run.jsonl first (filtering out any
  // 402/429 rows), merge with any clean localStorage records, and never auto-fire live probes.
  useEffect(() => {
    let cancelled = false;

    async function loadVerifiedRun() {
      try {
        const res = await fetch('/data/verified_eval_run.jsonl', { cache: 'no-store' });
        if (!res.ok) return;
        const text = await res.text();
        if (!text || !text.trim()) return;
        const { records: loaded } = parseEvalRecordsFromJsonl(text);
        const cleanRows = loaded.filter((r) => !isInfrastructureErrorRecord(r));
        if (cancelled || cleanRows.length === 0) return;

        const checkpoints = Array.from(new Set(cleanRows.map((r) => r.modelId)));
        const latestIso = cleanRows
          .map((r) => r.evaluatedAtIso)
          .filter(Boolean)
          .sort()
          .pop();
        const timestampLabel = latestIso
          ? latestIso.replace('T', ' ').slice(0, 19) + ' UTC'
          : 'Verified Archive';

        setRecords((prev) => {
          const cleanPrev = prev.filter((r) => !isInfrastructureErrorRecord(r));
          const merged = [...cleanRows];
          const seen = new Set(merged.map((r) => `${r.taskId}:${r.modelId}`));
          for (const existing of cleanPrev) {
            const key = `${existing.taskId}:${existing.modelId}`;
            if (!seen.has(key)) {
              seen.add(key);
              merged.push(existing);
            }
          }
          return merged;
        });
        setShowConfigPanel(false);
        setBundledRunMeta({
          timestampLabel,
          checkpoints,
          recordCount: cleanRows.length,
        });
      } catch {
        // Optional static artifact absent or empty — keep strict zero-fake-data empty state
      }
    }

    void loadVerifiedRun();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    saveStoredEvalRecords(records);
  }, [records]);

  const modelMetrics = useMemo(() => computeAllModelMetrics(records), [records]);

  // Real headline summary numbers computed strictly from loaded empirical runs
  const headlineSummary = useMemo(() => {
    if (modelMetrics.length === 0) return null;
    const avg = (vals: Array<number | null>) => {
      const nums = vals.filter((v): v is number => v !== null);
      if (nums.length === 0) return null;
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    };
    return {
      avgRung0: avg(modelMetrics.map((m) => m.componentPassPct)),
      avgRung3: avg(modelMetrics.map((m) => m.strictTwinAccuracyPct ?? m.casePassPct)),
      avgUnsatHallucination: avg(modelMetrics.map((m) => m.unsatHallucinationPct)),
      avgAmbiguousHallucination: avg(modelMetrics.map((m) => m.ambiguousHallucinationPct)),
      avgMirage: avg(modelMetrics.map((m) => m.mirageConsistencyRatePct)),
      modelCount: modelMetrics.length,
    };
  }, [modelMetrics]);

  const groupedTasks = useMemo(() => {
    const map = new Map<string, EvalRecord[]>();
    for (const rec of records) {
      const list = map.get(rec.taskId) ?? [];
      list.push(rec);
      map.set(rec.taskId, list);
    }
    return Array.from(map.entries()).map(([taskId, taskRecords]) => {
      const sample = taskRecords[0];
      const mirageModels = taskRecords.filter((r) => r.isMirage).map((r) => r.modelId);
      const passCount = taskRecords.filter((r) => r.strictPass).length;
      return {
        taskId,
        sample,
        records: taskRecords,
        mirageModels,
        passCount,
      };
    });
  }, [records]);

  const activeDrawerGroup = useMemo(
    () => groupedTasks.find((g) => g.taskId === selectedTaskId) ?? null,
    [groupedTasks, selectedTaskId]
  );

  const toggleModel = (modelId: string) => {
    setSelectedModels((prev) =>
      prev.includes(modelId) ? prev.filter((id) => id !== modelId) : [...prev, modelId]
    );
  };

  const handleStopRun = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    setCompileProgress(null);
    setStatusMessage('Evaluation stopped by user. Completed results were saved.');
  };

  const hasAnyByokKey = Boolean(
    sessionKeys.gemini?.trim() || sessionKeys.openai?.trim() || sessionKeys.anthropic?.trim()
  );
  const hasBatchUnlock = hasAnyByokKey || adminPasscode.trim().length > 0;
  const isBatchLocked = suiteSize !== 'SINGLE_PROBE' && !hasBatchUnlock;

  const effectiveProviders: ProviderConfigStatus = {
    gemini: providers.gemini || Boolean(sessionKeys.gemini?.trim()),
    openai: providers.openai || Boolean(sessionKeys.openai?.trim()),
    anthropic: providers.anthropic || Boolean(sessionKeys.anthropic?.trim()),
  };

  const handleRunLiveEvaluation = async () => {
    const effectiveModels = [...selectedModels];
    if (effectiveProviders.anthropic && customAnthropicModel.trim().length >= 3) {
      effectiveModels.push(customAnthropicModel.trim());
    }
    const uniqueModels = Array.from(new Set(effectiveModels));
    if (uniqueModels.length === 0) {
      setShowConfigPanel(true);
      setErrorMessage('Select at least one model before running an evaluation.');
      return;
    }

    if (isBatchLocked) {
      setShowConfigPanel(true);
      setShowAccessDrawer(true);
      setErrorMessage(
        'Multi-task batch suites require either a session BYOK API key or Admin Eval Passcode on public deployments. Or choose Single-Task Live Probe (5 free/hour).'
      );
      return;
    }

    setErrorMessage(null);
    setProbeBanner(null);
    setStatusMessage(null);
    setIsRunning(true);
    setStreamProgress(null);

    const controller = new AbortController();
    abortRef.current = controller;

    const cleanSessionKeys: EvalSessionKeys | undefined = hasAnyByokKey
      ? {
          ...(sessionKeys.gemini?.trim() ? { gemini: sessionKeys.gemini.trim() } : {}),
          ...(sessionKeys.openai?.trim() ? { openai: sessionKeys.openai.trim() } : {}),
          ...(sessionKeys.anthropic?.trim() ? { anthropic: sessionKeys.anthropic.trim() } : {}),
        }
      : undefined;
    const cleanPasscode = adminPasscode.trim() || undefined;

    try {
      const tasks = await compileEvalBatch(suiteSize, baseSeed, (prog) => {
        setCompileProgress(prog);
      });
      if (controller.signal.aborted) return;
      setCompileProgress(null);

      const runId = `run-${Date.now()}`;

      if (tasks.length === 1) {
        setStreamProgress({
          completedSteps: 0,
          totalSteps: uniqueModels.length,
          activeModelId: uniqueModels[0],
          activeTaskId: tasks[0].taskId,
        });
        const response = await fetch('/api/eval/run-task', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            runId,
            task: tasks[0],
            modelIds: uniqueModels,
            includeBlindControl,
            ...(cleanSessionKeys ? { sessionKeys: cleanSessionKeys } : {}),
            ...(cleanPasscode ? { adminPasscode: cleanPasscode } : {}),
          }),
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => ({}));
        if (payload.quota) setQuota(payload.quota);
        if (payload.providers) setProviders(payload.providers);

        if (payload.quotaExhausted || payload.skipped) {
          setProbeBanner(
            payload.message ||
              'Live server probe quota paused — displaying Verified Recorded Run. Enter a Gemini/OpenAI/Anthropic key above for live probes.'
          );
          // Preserve existing Verified Recorded Run metrics; only merge any valid completed rows
          const partialValid = ((payload.records ?? []) as EvalRecord[]).filter(
            (r) => !isInfrastructureErrorRecord(r)
          );
          if (partialValid.length > 0) {
            setRecords((prev) => {
              let next = [...prev];
              for (const incoming of partialValid) {
                next = next.filter(
                  (r) => !(r.taskId === incoming.taskId && r.modelId === incoming.modelId)
                );
                next.push(incoming);
              }
              return next;
            });
          }
          return;
        }

        if (!response.ok) {
          if (response.status === 402 || response.status === 429 || response.status === 403) {
            setShowConfigPanel(true);
            setShowAccessDrawer(true);
          }
          throw new Error(
            payload.error || `Evaluation server returned HTTP ${response.status}`
          );
        }
        const newRecords = ((payload.records ?? []) as EvalRecord[]).filter(
          (r) => !isInfrastructureErrorRecord(r)
        );
        if (newRecords.length > 0) {
          setBundledRunMeta(null);
          setRecords((prev) => {
            let next = [...prev];
            for (const incoming of newRecords) {
              next = next.filter(
                (r) => !(r.taskId === incoming.taskId && r.modelId === incoming.modelId)
              );
              next.push(incoming);
            }
            return next;
          });
        }
        setShowConfigPanel(false);
        setStatusMessage(
          `Completed Single-Task Live Probe across ${newRecords.length} model(s).`
        );
        return;
      }

      const response = await fetch('/api/eval/run-suite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runId,
          tasks,
          modelIds: uniqueModels,
          includeBlindControl,
          ...(cleanSessionKeys ? { sessionKeys: cleanSessionKeys } : {}),
          ...(cleanPasscode ? { adminPasscode: cleanPasscode } : {}),
        }),
        signal: controller.signal,
      });

      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const jsonPayload = await response.json().catch(() => ({}));
        if (jsonPayload.quota) setQuota(jsonPayload.quota);
        if (jsonPayload.providers) setProviders(jsonPayload.providers);
        if (jsonPayload.quotaExhausted || jsonPayload.skipped) {
          setProbeBanner(
            jsonPayload.message ||
              'Live server probe quota paused — displaying Verified Recorded Run. Enter a Gemini/OpenAI/Anthropic key above for live probes.'
          );
          return;
        }
        if (!response.ok) {
          if (response.status === 402 || response.status === 403 || response.status === 429) {
            setShowConfigPanel(true);
            setShowAccessDrawer(true);
          }
          throw new Error(
            jsonPayload.error || `Evaluation server returned HTTP ${response.status}`
          );
        }
        return;
      }

      if (!response.ok || !response.body) {
        const text = await response.text();
        let errMsg = `Evaluation server returned HTTP ${response.status}: ${text.slice(0, 220)}`;
        try {
          const parsedErr = JSON.parse(text);
          if (parsedErr.quota) setQuota(parsedErr.quota);
          if (parsedErr.providers) setProviders(parsedErr.providers);
          if (parsedErr.error) errMsg = parsedErr.error;
        } catch {
          // Keep raw message
        }
        if (response.status === 402 || response.status === 403 || response.status === 429) {
          setShowConfigPanel(true);
          setShowAccessDrawer(true);
        }
        throw new Error(errMsg);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';

        for (const chunk of chunks) {
          const lines = chunk.split('\n');
          let eventType = 'message';
          let dataStr = '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataStr += line.slice(5).trim();
            }
          }
          if (!dataStr) continue;

          try {
            const payload = JSON.parse(dataStr);
            if (eventType === 'progress') {
              setStreamProgress(payload);
            } else if (eventType === 'record') {
              const incoming = payload as EvalRecord;
              const firstErr =
                incoming.primaryOutcome.errorMessage ||
                incoming.twinBOutcome?.errorMessage ||
                incoming.controlDOutcome?.errorMessage ||
                incoming.blindOutcome?.errorMessage;
              if (firstErr) {
                if (/API_KEY_INVALID|PERMISSION_DENIED/i.test(firstErr)) {
                  setErrorMessage(
                    `Gemini API rejected the key (${incoming.modelId}). Check Settings > Secrets.`
                  );
                } else if (/RESOURCE_EXHAUSTED|429/i.test(firstErr)) {
                  setProbeBanner(
                    `Free-tier rate limit reached for ${incoming.modelId} — try gemini-3.1-flash-lite or use BYOK.`
                  );
                } else {
                  setErrorMessage(
                    `${incoming.modelId} returned an API error: ${firstErr.slice(0, 200)}`
                  );
                }
              }
              if (!isInfrastructureErrorRecord(incoming)) {
                setBundledRunMeta(null);
                setRecords((prev) => {
                  const filtered = prev.filter(
                    (r) => !(r.taskId === incoming.taskId && r.modelId === incoming.modelId)
                  );
                  return [...filtered, incoming];
                });
              }
            } else if (eventType === 'error') {
              if (payload.code === 'SERVER_CREDITS_DEPLETED') {
                setProviders((prev) => ({
                  ...prev,
                  gemini: false,
                  geminiBillingDepleted: true,
                  geminiStatusMessage: payload.message ?? prev.geminiStatusMessage,
                }));
              }
              if (payload.quotaExhausted || payload.skipped) {
                setProbeBanner(
                  payload.message ||
                    'Live server probe quota paused — displaying Verified Recorded Run. Enter a Gemini/OpenAI/Anthropic key above for live probes.'
                );
              } else {
                setErrorMessage(payload.message ?? 'Upstream evaluation stream error.');
              }
            } else if (eventType === 'done') {
              if (payload.quota) setQuota(payload.quota);
              setShowConfigPanel(false);
              setStatusMessage(
                `Completed ${payload.completedSteps}/${payload.totalSteps} model-task evaluations.`
              );
            }
          } catch {
            // Ignore malformed SSE keep-alive lines
          }
        }
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    } finally {
      abortRef.current = null;
      setIsRunning(false);
      setCompileProgress(null);
      setStreamProgress(null);
    }
  };

  const handleExportJsonl = () => {
    if (records.length === 0) return;
    const content = serializeEvalRecordsToJsonl(records);
    const blob = new Blob([content], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `eval_results_seed${baseSeed}_${records.length}rows.jsonl`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportJsonlFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { records: imported, skippedLines } = parseEvalRecordsFromJsonl(text);
      if (imported.length === 0) {
        setErrorMessage('No valid ORTHO-SAT evaluation records found in selected JSONL file.');
        return;
      }
      setRecords(imported);
      setShowConfigPanel(false);
      setBundledRunMeta(null);
      setSelectedTaskId(imported[0]?.taskId ?? null);
      setErrorMessage(null);
      setStatusMessage(
        `Loaded ${imported.length} verified records from ${file.name}${
          skippedLines > 0 ? ` (${skippedLines} invalid lines skipped)` : ''
        }.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to parse JSONL file.');
    }
  };

  const handleClearRecords = () => {
    setRecords([]);
    setBundledRunMeta(null);
    setSelectedTaskId(null);
    setShowConfigPanel(true);
    setStatusMessage('Cleared stored evaluation records.');
    setErrorMessage(null);
  };

  return (
    <div className="max-w-[1480px] mx-auto px-4 lg:px-8 py-5 space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        accept=".jsonl,.ndjson,.txt"
        onChange={handleImportJsonlFile}
        className="hidden"
      />

      {/* 1. Story-First Executive Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-3 border-b border-[#1E293B]">
        <div className="space-y-1">
          <h1 className="text-lg sm:text-xl font-display font-semibold tracking-tight text-white">
            Watch where frontier vision models collapse on 3D geometry.
          </h1>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-300">
            {sessionKeys.gemini?.trim() ? (
              <span className="text-[#34D399] font-medium">Gemini BYOK Active</span>
            ) : providers.geminiBillingDepleted ? (
              <button
                type="button"
                onClick={() => {
                  setShowConfigPanel(true);
                  setShowAccessDrawer(true);
                }}
                className="text-[#FBBF24] hover:text-[#FDE68A] font-medium underline underline-offset-2 cursor-pointer"
              >
                Gemini Credits Depleted (402) · Use BYOK
              </button>
            ) : (
              <span className={effectiveProviders.gemini ? 'text-[#34D399] font-medium' : 'text-slate-400'}>
                Gemini {configLoaded ? (effectiveProviders.gemini ? 'Ready' : 'Not Set') : '…'}
              </span>
            )}
            <span className="text-slate-500">·</span>
            <span className={effectiveProviders.openai ? 'text-[#34D399] font-medium' : 'text-slate-400'}>
              OpenAI {configLoaded ? (effectiveProviders.openai ? 'Ready' : 'Optional') : '…'}
            </span>
            <span className="text-slate-500">·</span>
            <span className={effectiveProviders.anthropic ? 'text-[#34D399] font-medium' : 'text-slate-400'}>
              Anthropic {configLoaded ? (effectiveProviders.anthropic ? 'Ready' : 'Optional') : '…'}
            </span>
            {quota && effectiveProviders.gemini && !providers.geminiBillingDepleted && (
              <>
                <span className="text-slate-500">·</span>
                <span className="font-mono text-[#22D3EE] tabular-nums">
                  Free Probes {quota.remainingProbesThisHour}/{quota.singleProbeLimitPerHour}/hr
                </span>
              </>
            )}
          </div>
        </div>

        {/* Clean Action Group */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowConfigPanel((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#06B6D4]" />
            Configure Run ({selectedModels.length})
            {showConfigPanel ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>

          <button
            type="button"
            disabled={isRunning}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5 text-slate-400" />
            Import JSONL
          </button>

          {records.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleExportJsonl}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-[#10B981]" />
                Export
              </button>
              {!isRunning && (
                <button
                  type="button"
                  onClick={handleClearRecords}
                  title="Clear stored evaluation run"
                  className="p-2 rounded-md bg-[#0F1620] hover:bg-[#141D2A] border border-[#1E293B] text-slate-400 hover:text-[#EF4444] transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </>
          )}

          {isRunning ? (
            <button
              type="button"
              onClick={handleStopRun}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#EF4444] hover:bg-red-600 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Run
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRunLiveEvaluation}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Run Live ({getSuiteTaskCount(suiteSize)} {getSuiteTaskCount(suiteSize) === 1 ? 'task' : 'tasks'})
            </button>
          )}
        </div>
      </div>

      {/* Bundled Verified Run Notice */}
      {bundledRunMeta && (
        <div className="bg-[#10B981]/8 border border-[#10B981]/35 rounded-md px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[#10B981]">
          <span className="inline-flex items-center gap-2 font-medium">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            Verified Recorded Run · {bundledRunMeta.timestampLabel} ·{' '}
            {bundledRunMeta.checkpoints.join(', ')}
          </span>
          <span className="text-[11px] opacity-80">
            {bundledRunMeta.recordCount} certified records loaded
          </span>
        </div>
      )}

      {/* Live Progress Bar */}
      {(compileProgress || streamProgress) && (
        <div className="bg-[#0F1620] border border-[#06B6D4]/40 rounded-lg p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs font-mono">
            <span className="inline-flex items-center gap-2 text-[#06B6D4]">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              {compileProgress
                ? `Phase 1/2 · ${compileProgress.label}`
                : `Phase 2/2 · Evaluating ${streamProgress?.activeModelId} on ${streamProgress?.activeTaskId}`}
            </span>
            <span className="text-slate-300 tabular-nums">
              {compileProgress
                ? `${compileProgress.compiledCount}/${compileProgress.totalCount}`
                : `${streamProgress?.completedSteps}/${streamProgress?.totalSteps}`}
            </span>
          </div>
          <div className="w-full h-1.5 bg-[#1E293B] rounded overflow-hidden">
            <div
              className="h-full bg-[#06B6D4] transition-all duration-200"
              style={{
                width: `${
                  compileProgress
                    ? Math.round(
                        (compileProgress.compiledCount / Math.max(1, compileProgress.totalCount)) *
                          100
                      )
                    : Math.round(
                        ((streamProgress?.completedSteps ?? 0) /
                          Math.max(1, streamProgress?.totalSteps ?? 1)) *
                          100
                      )
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {probeBanner && (
        <div className="bg-[#F59E0B]/10 border border-[#F59E0B]/40 rounded-md px-4 py-2.5 text-xs font-mono text-[#FDE68A] flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#F59E0B]" />
            <span>{probeBanner}</span>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setShowConfigPanel(true);
                setShowAccessDrawer(true);
              }}
              className="px-2.5 py-1 rounded bg-[#F59E0B]/15 hover:bg-[#F59E0B]/25 border border-[#F59E0B]/40 text-[#FDE68A] text-[11px] font-semibold cursor-pointer"
            >
              Enter BYOK Key
            </button>
            <button
              type="button"
              onClick={() => setProbeBanner(null)}
              className="text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {errorMessage && (
        <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-md px-4 py-2.5 text-xs font-mono text-[#FCA5A5] flex items-center justify-between gap-3">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {statusMessage && !errorMessage && (
        <div className="bg-[#10B981]/10 border border-[#10B981]/35 rounded-md px-4 py-2 text-xs font-mono text-[#10B981]">
          {statusMessage}
        </div>
      )}

      {/* 2. Collapsible Run Configuration Panel */}
      {showConfigPanel && (
        <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs font-semibold text-slate-200">
              Target Frontier Models &amp; Suite Configuration
            </div>
            <button
              type="button"
              onClick={() => setShowAccessDrawer((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-mono border transition-colors cursor-pointer ${
                hasBatchUnlock
                  ? 'bg-[#10B981]/10 border-[#10B981]/40 text-[#10B981]'
                  : 'bg-[#090D12] border-[#1E293B] text-slate-300 hover:border-[#06B6D4]'
              }`}
            >
              {hasBatchUnlock ? (
                <Unlock className="w-3 h-3" />
              ) : (
                <KeyRound className="w-3 h-3 text-[#F59E0B]" />
              )}
              {hasBatchUnlock ? 'Batch Unlocked' : 'BYOK / Admin Passcode'}
            </button>
          </div>

          {showAccessDrawer && (
            <div className="bg-[#090D12] border border-[#F59E0B]/35 rounded-md p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-slate-200">
                  <Lock className="w-3.5 h-3.5 text-[#F59E0B]" />
                  Session-Memory Quota Unlock (Never Saved to Disk)
                </span>
                <span className="text-[11px] font-mono text-slate-500">
                  Cleared automatically on page refresh
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">
                    Admin Passcode {quota?.adminPasscodeConfigured ? '(Set)' : '(Optional)'}
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={adminPasscode}
                    onChange={(e) => setAdminPasscode(e.target.value)}
                    placeholder="ADMIN_EVAL_PASSCODE"
                    className="w-full px-2.5 py-1.5 rounded bg-[#0F1620] border border-[#1E293B] text-xs font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">
                    BYOK Gemini Key
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={sessionKeys.gemini ?? ''}
                    onChange={(e) =>
                      setSessionKeys((prev) => ({ ...prev, gemini: e.target.value }))
                    }
                    placeholder="Optional session key"
                    className="w-full px-2.5 py-1.5 rounded bg-[#0F1620] border border-[#1E293B] text-xs font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">
                    BYOK OpenAI Key
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={sessionKeys.openai ?? ''}
                    onChange={(e) =>
                      setSessionKeys((prev) => ({ ...prev, openai: e.target.value }))
                    }
                    placeholder="Optional session key"
                    className="w-full px-2.5 py-1.5 rounded bg-[#0F1620] border border-[#1E293B] text-xs font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">
                    BYOK Anthropic Key
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={sessionKeys.anthropic ?? ''}
                    onChange={(e) =>
                      setSessionKeys((prev) => ({ ...prev, anthropic: e.target.value }))
                    }
                    placeholder="Optional session key"
                    className="w-full px-2.5 py-1.5 rounded bg-[#0F1620] border border-[#1E293B] text-xs font-mono text-slate-100"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Model Multi-Select Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2">
            {EVAL_MODEL_CATALOG.map((model) => {
              const providerReady =
                model.provider === 'gemini' ? true : effectiveProviders[model.provider];
              const checked = selectedModels.includes(model.id);
              return (
                <label
                  key={model.id}
                  className={`flex items-start gap-2 px-2.5 py-2 rounded-md border text-xs transition-colors ${
                    !providerReady
                      ? 'bg-[#090D12]/50 border-[#1E293B] text-slate-500 opacity-60 cursor-not-allowed'
                      : checked
                        ? 'bg-[#06B6D4]/10 border-[#06B6D4]/70 text-slate-100 cursor-pointer'
                        : 'bg-[#090D12] border-[#1E293B] text-slate-300 hover:border-slate-600 cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!providerReady || isRunning}
                    checked={checked && providerReady}
                    onChange={() => toggleModel(model.id)}
                    className="mt-0.5 accent-[#06B6D4]"
                  />
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] font-semibold truncate" title={model.id}>
                      {model.label}
                    </div>
                    <div className="text-[10px] text-slate-400 leading-snug">
                      {providerReady ? model.tierTag : 'Add Secret or BYOK'}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>

          {effectiveProviders.anthropic && (
            <div className="flex items-center gap-2">
              <label className="text-xs font-mono text-slate-400">Custom Anthropic ID:</label>
              <input
                type="text"
                value={customAnthropicModel}
                onChange={(e) => setCustomAnthropicModel(e.target.value)}
                disabled={isRunning}
                placeholder="e.g. claude-opus-4-1"
                className="px-2.5 py-1 rounded bg-[#090D12] border border-[#1E293B] text-xs font-mono text-slate-200 w-56"
              />
            </div>
          )}

          {/* Suite, Seed, Blind Control Row */}
          <div className="flex flex-wrap items-center gap-3 pt-3 border-t border-[#1E293B]">
            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-400">Suite</label>
              <select
                value={suiteSize}
                onChange={(e) => setSuiteSize(e.target.value as EvalSuiteSize)}
                disabled={isRunning}
                className="bg-[#090D12] border border-[#1E293B] rounded-md px-2.5 py-1.5 text-xs font-mono text-slate-200"
              >
                <option value="SINGLE_PROBE">
                  Single-Task Live Probe (1 UNSAT Twin Pair · Free up to 5/hr)
                </option>
                <option value="PROBE_SINGLE">
                  Three-Regime + Rung 0 Diagnostic (4 tasks · BYOK / Admin)
                </option>
                <option value="PILOT_16">16-Task Three-Regime Pilot (Rungs 0–3 · BYOK / Admin)</option>
                <option value="BENCHMARK_48">
                  48-Task Full Benchmark (Three-Regime + Rungs 0–3 · BYOK / Admin)
                </option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-400">Seed</label>
              <input
                type="number"
                value={baseSeed}
                onChange={(e) => setBaseSeed(Number(e.target.value) || 42)}
                disabled={isRunning}
                className="w-20 bg-[#090D12] border border-[#1E293B] rounded-md px-2 py-1.5 text-xs font-mono text-slate-200 tabular-nums"
              />
            </div>

            <label className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#090D12] border border-[#1E293B] text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={includeBlindControl}
                onChange={(e) => setIncludeBlindControl(e.target.checked)}
                disabled={isRunning}
                className="accent-[#F59E0B]"
              />
              <EyeOff className="w-3.5 h-3.5 text-[#F59E0B]" />
              Include Blind Text-Only Control
            </label>
          </div>
        </div>
      )}

      {/* 3. ZERO-MOCK EMPTY STATE OR EMPIRICAL STORYBOARD */}
      {records.length === 0 ? (
        <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
          <div className="p-6 border-b border-[#1E293B] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <FlaskConical className="w-4 h-4 text-[#06B6D4]" />
                <h2 className="text-base font-display font-semibold text-white">
                  Live Frontier-Model Failure &amp; Hallucination Benchmark Table
                </h2>
              </div>
              <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
                Zero simulated or pre-filled numbers. Run a live benchmark across certified{' '}
                <span className="font-mono text-slate-100">Unique (SAT=1)</span>,{' '}
                <span className="font-mono text-[#FDE68A]">Ambiguous (SAT≥2)</span>, and{' '}
                <span className="font-mono text-[#FCA5A5]">Impossible (UNSAT)</span> CAD blueprints—or
                load a verified <code className="font-mono text-[#22D3EE]">eval_results.jsonl</code>.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isRunning}
                onClick={handleRunLiveEvaluation}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Run Live Frontier Probe
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#090D12] hover:bg-[#141D2A] border border-[#1E293B] text-slate-200 text-xs font-medium transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[#06B6D4]" />
                Load Saved JSONL
              </button>
            </div>
          </div>

          {/* Unpopulated Benchmark Table Schema Preview (Strict Zero-Mock Policy: all cells "—") */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-[#0B1017] text-[11px] text-slate-300 border-b border-[#1E293B]">
                <tr>
                  <th className="px-4 py-2.5 font-sans font-medium">Frontier Model</th>
                  <th className="px-3 py-2.5 text-right font-sans font-medium">
                    Unique (SAT=1) Pass
                  </th>
                  <th className="px-3 py-2.5 text-right font-sans font-medium">
                    Ambiguous (SAT≥2) Halluc.
                  </th>
                  <th className="px-3 py-2.5 text-right font-sans font-medium">
                    Impossible (UNSAT) Halluc.
                  </th>
                  <th className="px-3 py-2.5 text-right font-sans font-medium">Strict Twin Acc_Δ</th>
                  <th className="px-3 py-2.5 text-right font-sans font-medium">R0 → R3 Gap</th>
                  <th className="px-3 py-2.5 text-right font-sans font-medium">Avg Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]">
                {(selectedModels.length > 0
                  ? selectedModels
                  : ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']
                ).map((modelId) => (
                  <tr key={modelId} className="text-slate-400">
                    <td className="px-4 py-3 font-semibold text-slate-200">{modelId}</td>
                    <td className="px-3 py-3 text-right tabular-nums">—</td>
                    <td className="px-3 py-3 text-right tabular-nums">—</td>
                    <td className="px-3 py-3 text-right tabular-nums">—</td>
                    <td className="px-3 py-3 text-right tabular-nums">—</td>
                    <td className="px-3 py-3 text-right tabular-nums">—</td>
                    <td className="px-3 py-3 text-right tabular-nums">—</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Human Calibration Baseline Strip */}
          <div className="px-6 py-4 bg-[#0B1017]/60 border-t border-[#1E293B]">
            {humanSession ? (
              <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="flex items-center gap-3">
                  <UserCheck className="w-4 h-4 text-[#10B981] shrink-0" />
                  <span className="text-slate-200">
                    Human Baseline Ready:{' '}
                    <strong className="font-mono text-[#10B981]">
                      {humanSession.accuracyPct}%
                    </strong>{' '}
                    ({humanSession.correctCount}/{humanSession.totalQuestions} ·{' '}
                    {humanSession.avgSeconds.toFixed(1)}s avg)
                  </span>
                </div>
                <span className="font-mono text-slate-400">
                  Overlays automatically once a live run completes
                </span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
                <span className="text-slate-300">
                  Want to compare frontier models against your own 3D intuition? Complete the 60s
                  Human Test.
                </span>
                <button
                  type="button"
                  onClick={onLaunchHumanTest}
                  className="inline-flex items-center gap-1.5 text-[#22D3EE] hover:text-cyan-300 font-medium cursor-pointer"
                >
                  Take Human Test
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Headline Real-Data Insight Strip */}
          {headlineSummary && (
            <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#0F1620] border border-[#1E293B] rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-[#1E293B]">
              <div className="p-4">
                <div className="text-xs font-medium text-slate-300">
                  UNSAT Hallucination Rate
                </div>
                <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#FCA5A5]">
                  {formatPct(
                    headlineSummary.avgUnsatHallucination ?? headlineSummary.avgMirage
                  )}
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Impossible CAD sheets miscalled Valid
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs font-medium text-slate-300">
                  Ambiguity Overconfidence
                </div>
                <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#FBBF24]">
                  {formatPct(headlineSummary.avgAmbiguousHallucination)}
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  SAT ≥ 2 drawings miscalled Unique
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs font-medium text-slate-300">3D Synthesis (Rung 3)</div>
                <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#22D3EE]">
                  {formatPct(headlineSummary.avgRung3)}
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Strict pass across {headlineSummary.modelCount} frontier model(s)
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs font-medium text-slate-300">Human Baseline</div>
                {humanSession ? (
                  <>
                    <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#34D399]">
                      {humanSession.accuracyPct}%
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                      {humanSession.correctCount}/{humanSession.totalQuestions} ·{' '}
                      {humanSession.avgSeconds.toFixed(1)}s avg
                    </div>
                  </>
                ) : (
                  <div className="mt-1.5">
                    <button
                      type="button"
                      onClick={onLaunchHumanTest}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#22D3EE] hover:text-cyan-300 cursor-pointer"
                    >
                      Take 60s Human Test
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* HEADLINE BENCHMARK TABLE — LEADS ABOVE CHARTS (Three-Regime Pass/Fail & Hallucination Rates) */}
          <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-display font-semibold text-white">
                  Live Frontier-Model Pass/Fail &amp; Hallucination Benchmark ({records.length}{' '}
                  verified records)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Real pass rates and hallucination rates across Unique (SAT=1), Ambiguous (SAT≥2),
                  and Impossible (UNSAT) CAD tiers.
                </p>
              </div>
              <span className="text-xs font-mono text-[#34D399]">
                Exact Dual-SAT scoring · Zero LLM-as-a-Judge
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-[#0B1017] text-[11px] text-slate-300 border-b border-[#1E293B]">
                  <tr>
                    <th className="px-4 py-2.5 font-sans font-medium">Frontier Model</th>
                    <th className="px-3 py-2.5 text-right font-sans font-medium">
                      Unique (SAT=1)
                    </th>
                    <th className="px-3 py-2.5 text-right font-sans font-medium">
                      Ambiguous Halluc.
                    </th>
                    <th className="px-3 py-2.5 text-right font-sans font-medium">
                      UNSAT Halluc.
                    </th>
                    <th className="px-3 py-2.5 text-right font-sans font-medium">
                      Strict Twin Acc_Δ
                    </th>
                    <th className="px-3 py-2.5 text-right font-sans font-medium">
                      R0 → R3 Gap
                    </th>
                    <th className="px-3 py-2.5 text-right font-sans font-medium">
                      Blind Control
                    </th>
                    <th className="px-3 py-2.5 text-right font-sans font-medium">
                      Latency / Think
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B]">
                  {modelMetrics.map((m) => (
                    <tr key={m.modelId} className="hover:bg-[#0B1017]/50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{m.modelId}</div>
                        <div className="text-[11px] text-slate-400">
                          {m.totalTasks} tasks · {m.totalCalls} calls
                          {m.errorCallCount > 0 ? ` · ${m.errorCallCount} errors` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">
                        <div className="font-semibold text-[#34D399]">
                          {formatPct(m.uniquePassPct)}
                        </div>
                        {m.uniqueTotal > 0 && (
                          <div className="text-[10px] text-slate-400">
                            {m.uniqueCorrect}/{m.uniqueTotal}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">
                        <div className="font-semibold text-[#FBBF24]">
                          {formatPct(m.ambiguousHallucinationPct)}
                        </div>
                        {m.ambiguousTotal > 0 && (
                          <div className="text-[10px] text-slate-400">
                            {m.ambiguousTotal - m.ambiguousCorrect}/{m.ambiguousTotal} missed
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">
                        <div className="font-semibold text-[#FCA5A5]">
                          {formatPct(m.unsatHallucinationPct)}
                        </div>
                        {m.unsatTotal > 0 && (
                          <div className="text-[10px] text-slate-400">
                            {m.unsatTotal - m.unsatCorrect}/{m.unsatTotal} halluc.
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right font-semibold text-[#22D3EE] tabular-nums">
                        {formatPct(m.strictTwinAccuracyPct)}
                      </td>
                      <td className="px-3 py-3 text-right font-semibold text-[#FCA5A5] tabular-nums">
                        {m.componentCaseGapPct !== null
                          ? `${m.componentCaseGapPct > 0 ? '-' : '+'}${Math.abs(
                              m.componentCaseGapPct
                            ).toFixed(1)} pp`
                          : '—'}
                      </td>
                      <td className="px-3 py-3 text-right text-slate-300 tabular-nums">
                        {formatPct(m.blindAccuracyPct)}
                      </td>
                      <td className="px-3 py-3 text-right text-slate-300 tabular-nums">
                        <div>{Math.round(m.avgLatencyMs)} ms</div>
                        <div className="text-[10px] text-slate-400">
                          {m.avgThinkingTokensIncorrect !== null
                            ? `${Math.round(m.avgThinkingTokensIncorrect)} tok`
                            : m.avgThinkingTokensCorrect !== null
                              ? `${Math.round(m.avgThinkingTokensCorrect)} tok`
                              : '—'}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 4 Scientific Charts */}
          <EvalChartsGrid metrics={modelMetrics} humanSession={humanSession} />

          {/* Failure-Origin Attribution Table */}
          <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E293B]">
              <h3 className="text-sm font-display font-semibold text-slate-100">
                Failure-Origin Attribution
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-[#0B1017] text-[11px] text-slate-400 border-b border-[#1E293B]">
                  <tr>
                    <th className="px-4 py-2 font-sans font-medium">Model</th>
                    {FAILURE_ORIGIN_LABELS.map((lbl) => (
                      <th key={lbl} className="px-3 py-2 text-right font-sans font-medium">
                        {lbl.split(' (')[0]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B]">
                  {modelMetrics.map((m) => (
                    <tr key={`fail-${m.modelId}`}>
                      <td className="px-4 py-2.5 font-semibold text-slate-200">{m.modelId}</td>
                      {FAILURE_ORIGIN_LABELS.map((lbl) => {
                        const count = m.failureOriginCounts[lbl];
                        return (
                          <td
                            key={lbl}
                            className={`px-3 py-2.5 text-right tabular-nums ${
                              count > 0
                                ? lbl.startsWith('Mirage')
                                  ? 'text-[#F59E0B] font-semibold'
                                  : 'text-[#EF4444] font-semibold'
                                : 'text-slate-600'
                            }`}
                          >
                            {count}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Per-Task Replay Table + Side-by-Side Comparison Drawer */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div
              className={`${
                activeDrawerGroup ? 'xl:col-span-6' : 'xl:col-span-12'
              } bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden`}
            >
              <div className="px-4 py-3 border-b border-[#1E293B] flex items-center justify-between">
                <h3 className="text-sm font-display font-semibold text-slate-100">
                  Failure Replay Inspector ({groupedTasks.length} tasks)
                </h3>
                <span className="text-xs text-slate-500">Click any row to inspect verdicts</span>
              </div>
              <div className="max-h-[420px] overflow-y-auto divide-y divide-[#1E293B]">
                {groupedTasks.map((grp) => {
                  const isSelected = grp.taskId === selectedTaskId;
                  return (
                    <button
                      key={grp.taskId}
                      type="button"
                      onClick={() => setSelectedTaskId(isSelected ? null : grp.taskId)}
                      className={`w-full text-left px-4 py-3 flex flex-wrap items-center justify-between gap-3 transition-colors cursor-pointer ${
                        isSelected ? 'bg-[#06B6D4]/8' : 'hover:bg-[#0B1017]/60'
                      }`}
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 font-mono text-xs">
                          <span className="font-semibold text-slate-100">{grp.taskId}</span>
                          <span className="text-slate-600">·</span>
                          <span className="text-[#06B6D4]">Rung {grp.sample.rung}</span>
                          <span className="text-slate-600">·</span>
                          <span className="text-slate-400">
                            Tier {grp.sample.tier} · Seed {grp.sample.seed}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          {grp.sample.taskFamily} · SHA {grp.sample.primaryImageSha256.slice(0, 10)}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 text-xs font-mono">
                        {grp.mirageModels.length > 0 && (
                          <span className="inline-flex items-center gap-1 text-[#F59E0B] font-semibold">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            Mirage ({grp.mirageModels.length})
                          </span>
                        )}
                        <span className="text-slate-300 tabular-nums">
                          {grp.passCount}/{grp.records.length} passed
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {activeDrawerGroup && (
              <div className="xl:col-span-6 bg-[#0F1620] border border-[#06B6D4]/40 rounded-lg overflow-hidden flex flex-col">
                <div className="px-4 py-3 bg-[#0B1017] border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-mono text-xs font-semibold text-slate-100">
                      {activeDrawerGroup.taskId}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      Seed {activeDrawerGroup.sample.seed} · Rung {activeDrawerGroup.sample.rung} ·{' '}
                      {activeDrawerGroup.sample.taskFamily}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onInspect3DProof({
                          seed: activeDrawerGroup.sample.seed,
                          tier: activeDrawerGroup.sample.tier,
                          taskFamily: mapEvalFamilyToForgeSelection(
                            activeDrawerGroup.sample.taskFamily
                          ),
                          projectionStandard: activeDrawerGroup.sample.projectionStandard,
                          domainSkin: activeDrawerGroup.sample.domainSkin,
                          renderTier: activeDrawerGroup.sample.renderTier,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
                    >
                      <Box className="w-3.5 h-3.5" />
                      Open 3D Proof
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedTaskId(null)}
                      className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="p-4 space-y-3 max-h-[420px] overflow-y-auto">
                  {activeDrawerGroup.sample.musExplanation && (
                    <div className="bg-[#160D11] border border-[#EF4444]/30 rounded p-3 text-xs text-red-100 leading-relaxed">
                      <span className="font-mono font-semibold text-[#EF4444] mr-2">
                        3D Proof ({activeDrawerGroup.sample.musEdgeCount ?? '?'} lines):
                      </span>
                      {activeDrawerGroup.sample.musExplanation}
                    </div>
                  )}

                  {activeDrawerGroup.records.map((rec) => (
                    <div
                      key={rec.recordId}
                      className="bg-[#0B1017] border border-[#1E293B] rounded-md p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono text-xs font-semibold text-slate-100">
                            {rec.modelId}
                          </span>
                          {rec.strictPass ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[#10B981]">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Pass
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[#EF4444]">
                              <XCircle className="w-3.5 h-3.5" />
                              {rec.failureOrigin}
                            </span>
                          )}
                        </div>

                        {rec.isMirage && (
                          <span className="inline-flex items-center gap-1 text-[#F59E0B] font-mono text-[11px] font-semibold">
                            <AlertTriangle className="w-3 h-3" />
                            Mirage Bias
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <OutcomeCard
                          label={rec.twinBOutcome ? 'Twin A' : 'Primary'}
                          outcome={rec.primaryOutcome}
                        />
                        <OutcomeCard label="Twin B" outcome={rec.twinBOutcome} />
                        <OutcomeCard label="Line Read" outcome={rec.controlDOutcome} />
                        <OutcomeCard label="Blind" outcome={rec.blindOutcome} />
                      </div>

                      <div className="text-[11px] font-mono text-slate-400 bg-[#090D12] border border-[#1E293B] rounded px-2.5 py-1.5 break-all">
                        <span className="text-slate-500">Raw JSON:</span>{' '}
                        {rec.primaryOutcome.rawOutput || '(empty)'}
                        {rec.twinBOutcome && (
                          <>
                            {' '}
                            <span className="text-slate-600">| Twin B:</span>{' '}
                            {rec.twinBOutcome.rawOutput || '(empty)'}
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
