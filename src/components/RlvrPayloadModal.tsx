import React, { useEffect, useState } from 'react';
import { Check, Code2, Copy, ShieldCheck, X } from 'lucide-react';

export interface RlvrPayloadData {
  task_id: string;
  regime: string;
  sat_status: 'GLOBAL_SAT' | 'GLOBAL_UNSAT';
  projection_standard: string;
  grid_dimensions: string;
  solver_latency_ms: number;
  png_sha256: string;
  minimal_unsat_core: Array<{
    view: string;
    orientation: string;
    row: number;
    col: number;
    line_state: string;
  }>;
  repair_edge: {
    callout?: string;
    view: string;
    orientation: string;
    row: number;
    col: number;
    from_state: string;
    to_state: string;
    restored_status: 'GLOBAL_SAT';
  } | null;
  verifiable_reward_fn: {
    oracle: string;
    schema_key: string;
    expected_answer: string;
    scoring_stages: {
      perception_rung0: number;
      regime_or_edge_exact_match: number;
      solver_verified_witness_or_repair: number;
    };
    hallucination_penalty: number;
    deterministic: true;
  };
}

interface RlvrPayloadModalProps {
  open: boolean;
  onClose: () => void;
  payload: RlvrPayloadData | null;
}

export const RlvrPayloadModal: React.FC<RlvrPayloadModalProps> = ({
  open,
  onClose,
  payload,
}) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !payload) return null;

  const formattedJson = JSON.stringify(payload, null, 2);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formattedJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback copy via textarea if clipboard permission is blocked in iframe
      const textarea = document.createElement('textarea');
      textarea.value = formattedJson;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Inspect RLVR JSON Payload"
        className="w-full max-w-2xl max-h-[88vh] flex flex-col bg-[#0C121A] border border-[#263348] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[#1E293B] bg-[#0F1620]">
          <div className="flex items-center gap-2.5 min-w-0">
            <Code2 className="w-4 h-4 text-[#06B6D4] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-display font-semibold text-white truncate">
                RLVR Training &amp; Verification Payload
              </h2>
              <p className="text-xs text-slate-300 truncate">
                Deterministic GRPO reward schema compiled directly from Dual-SAT
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                copied
                  ? 'bg-[#10B981]/20 border-[#10B981]/60 text-[#34D399]'
                  : 'bg-[#090D12] hover:bg-[#192436] border-[#263348] text-slate-100'
              }`}
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  Copied JSON
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-[#06B6D4]" />
                  Copy JSON
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close RLVR payload modal"
              className="p-1.5 rounded-md hover:bg-[#192436] text-slate-300 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Summary Metadata Strip */}
        <div className="px-5 py-2.5 border-b border-[#1E293B] bg-[#090D12] flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400">Task ID:</span>
            <span className="font-mono text-slate-100 font-medium">{payload.task_id}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400">Status:</span>
            <span
              className={`font-mono font-semibold ${
                payload.sat_status === 'GLOBAL_SAT' ? 'text-[#34D399]' : 'text-[#FCA5A5]'
              }`}
            >
              {payload.sat_status}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400">MUS Core:</span>
            <span className="font-mono text-slate-100 tabular-nums">
              {payload.minimal_unsat_core.length} edges
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400">Repair:</span>
            <span className="font-mono text-[#22D3EE]">
              {payload.repair_edge
                ? `${payload.repair_edge.from_state} → ${payload.repair_edge.to_state}`
                : 'N/A'}
            </span>
          </div>
        </div>

        {/* Formatted JSON Body */}
        <div className="flex-1 min-h-0 overflow-auto p-5 bg-[#070B10]">
          <pre className="text-xs font-mono leading-relaxed text-slate-200 whitespace-pre overflow-x-auto select-all">
            {formattedJson}
          </pre>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#1E293B] bg-[#0F1620] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#34D399] shrink-0" />
            <span>Zero LLM-as-a-Judge · 100% solver-verified reward signal</span>
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            SHA-256: {payload.png_sha256.slice(0, 16)}…
          </span>
        </div>
      </div>
    </div>
  );
};
