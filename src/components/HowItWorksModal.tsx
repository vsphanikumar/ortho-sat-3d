import React, { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, Compass, X } from 'lucide-react';

interface HowItWorksModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToTab: (tab: 'FORGE' | 'HUMAN_TEST' | 'MODEL_LAB' | 'ENTERPRISE') => void;
}

interface TourStep {
  number: number;
  title: string;
  subtitle: string;
  body: string;
  bullets: Array<{ label: string; detail: string }>;
  ctaLabel: string;
  ctaTab: 'FORGE' | 'HUMAN_TEST' | 'MODEL_LAB' | 'ENTERPRISE';
}

const TOUR_STEPS: TourStep[] = [
  {
    number: 1,
    title: 'Three-Regime Dual-SAT Compiler',
    subtitle: 'Impossible (UNSAT), Provably Ambiguous (SAT ≥ 2), and Unique (SAT = 1).',
    body: 'Instead of discarding ambiguous puzzles, ORTHO-SAT uses exact blocking-clause Dual-SAT model counting to deliberately certify three CAD blueprint regimes: Uniquely Determinable (SAT = 1), Provably Ambiguous (SAT ≥ 2, two distinct 3D solids with bit-identical views), and Provably Impossible (UNSAT, 1-edge contradiction with MUS conflict localization).',
    bullets: [
      {
        label: 'Provably Ambiguous (SAT ≥ 2)',
        detail: 'Catches epistemic overconfidence when models invent a single 3D answer for an underconstrained CAD drawing.',
      },
      {
        label: 'Provably Impossible (UNSAT)',
        detail: 'All 3 views stay locally valid while a single flipped edge yields 0 valid 3D solids and an exact MUS clash.',
      },
    ],
    ctaLabel: 'Explore the 3 Regimes Live',
    ctaTab: 'FORGE',
  },
  {
    number: 2,
    title: 'Why Frontier VLMs Hallucinate',
    subtitle: 'High 2D line reading yet confident hallucinations on UNSAT & Ambiguous blueprints.',
    body: 'On Rung 0 perception controls using the exact same CAD sheet, frontier vision models accurately classify solid vs. dashed lines. Yet on Rung 3, they confidently hallucinate valid 3D solids for mathematically impossible (UNSAT) drawings and miss provable ambiguity (SAT ≥ 2)—exposing 2D heuristic pattern-matching.',
    bullets: [
      {
        label: 'Live Multi-Model Benchmark',
        detail: 'Probe real Gemini, OpenAI, and Anthropic checkpoints directly on any certified CAD blueprint.',
      },
      {
        label: 'Human Calibration Baseline',
        detail: 'Take the 60-second Human Test to plot real human 3D intuition alongside live model scores.',
      },
    ],
    ctaLabel: 'Compare Frontier AI Collapse',
    ctaTab: 'MODEL_LAB',
  },
  {
    number: 3,
    title: 'Deterministic Dual-SAT for RLVR & Release Gates',
    subtitle: 'Formal 3D mathematical proofs—zero LLM-as-a-Judge.',
    body: 'Our independent Dual-SAT solver and Minimal Unsatisfiable Core (MUS) extractor run deterministically in milliseconds. Beyond evaluation, ORTHO-SAT converts each 3D conflict proof into dense step-level RLVR rewards (+0.20 / +0.30 / +0.50) and signed Zero-PII CI/CD release passports.',
    bullets: [
      {
        label: 'Verifiable GRPO Step Rewards',
        detail: 'Reward models for accurate line perception, view localization, and solver-verified 3D repairs.',
      },
      {
        label: 'Bitwise-Reproducible Exports',
        detail: 'Deterministic seed compilation yields identical SHA-256 manifests on every machine.',
      },
    ],
    ctaLabel: 'Open Enterprise RLVR & Gate',
    ctaTab: 'ENTERPRISE',
  },
];

const StepDiagram: React.FC<{ stepIndex: number }> = ({ stepIndex }) => {
  if (stepIndex === 0) {
    return (
      <svg
        viewBox="0 0 420 156"
        className="w-full h-36 rounded-md bg-[#F8FAFC] border border-slate-200"
        aria-label="Comparison of Valid Twin A and Impossible Twin B differing by one highlighted edge"
      >
        {/* Twin A box */}
        <rect x="20" y="18" width="166" height="120" rx="6" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1.5" />
        <text x="32" y="36" fill="#059669" fontSize="10" fontWeight="700" fontFamily="Plus Jakarta Sans, sans-serif">
          Twin A · Valid 3D Solid
        </text>
        <rect x="44" y="50" width="52" height="52" fill="none" stroke="#0F172A" strokeWidth="2.2" />
        <line x1="44" y1="76" x2="96" y2="76" stroke="#0F172A" strokeWidth="2" />
        <rect x="112" y="50" width="52" height="52" fill="none" stroke="#0F172A" strokeWidth="2.2" />
        <line x1="112" y1="76" x2="164" y2="76" stroke="#475569" strokeWidth="1.8" strokeDasharray="5 4" />
        <text x="44" y="122" fill="#475569" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
          Global-SAT · Witness V*
        </text>

        {/* Arrow */}
        <path d="M196 78 L222 78" stroke="#64748B" strokeWidth="2" strokeLinecap="round" />
        <path d="M217 73 L223 78 L217 83" fill="none" stroke="#64748B" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

        {/* Twin B box */}
        <rect x="234" y="18" width="166" height="120" rx="6" fill="#FFFFFF" stroke="#FCA5A5" strokeWidth="1.5" />
        <text x="246" y="36" fill="#DC2626" fontSize="10" fontWeight="700" fontFamily="Plus Jakarta Sans, sans-serif">
          Twin B · Impossible 3D
        </text>
        <rect x="258" y="50" width="52" height="52" fill="none" stroke="#0F172A" strokeWidth="2.2" />
        {/* Pulsing crimson spotlight around single mutated line */}
        <rect
          x="253"
          y="68"
          width="62"
          height="16"
          rx="8"
          fill="rgba(239,68,68,0.16)"
          stroke="#EF4444"
          strokeWidth="2"
          className="animate-spotlight-ring"
        />
        <line x1="258" y1="76" x2="310" y2="76" stroke="#DC2626" strokeWidth="2.2" strokeDasharray="5 4" />
        <rect x="326" y="50" width="52" height="52" fill="none" stroke="#0F172A" strokeWidth="2.2" />
        <line x1="326" y1="76" x2="378" y2="76" stroke="#475569" strokeWidth="1.8" strokeDasharray="5 4" />
        <text x="256" y="122" fill="#DC2626" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
          1 Line Flipped · 0px diff else
        </text>
      </svg>
    );
  }

  if (stepIndex === 1) {
    return (
      <svg
        viewBox="0 0 420 156"
        className="w-full h-36 rounded-md bg-[#090D12] border border-[#1E293B]"
        aria-label="Conceptual chart illustrating high 2D line reading versus 3D synthesis collapse"
      >
        <line x1="48" y1="24" x2="48" y2="120" stroke="#334155" strokeWidth="1.2" />
        <line x1="48" y1="120" x2="388" y2="120" stroke="#334155" strokeWidth="1.2" />
        <line x1="48" y1="42" x2="388" y2="42" stroke="#1E293B" strokeDasharray="4 4" />
        <line x1="48" y1="80" x2="388" y2="80" stroke="#1E293B" strokeDasharray="4 4" />

        {/* Human steady intuition line */}
        <path d="M72 34 L182 38 L286 44 L366 48" fill="none" stroke="#10B981" strokeWidth="2.2" strokeDasharray="5 4" />
        <text x="296" y="34" fill="#10B981" fontSize="10" fontFamily="Plus Jakarta Sans, sans-serif" fontWeight="600">
          Human 3D Intuition
        </text>

        {/* Frontier VLM collapse line */}
        <path d="M72 36 L182 62 L286 92 L366 108" fill="none" stroke="#EF4444" strokeWidth="2.6" />
        <circle cx="72" cy="36" r="4" fill="#10B981" />
        <circle cx="366" cy="108" r="4.5" fill="#EF4444" />
        <text x="242" y="108" fill="#FCA5A5" fontSize="10" fontFamily="Plus Jakarta Sans, sans-serif" fontWeight="600">
          Frontier VLM 3D Collapse
        </text>

        <text x="56" y="138" fill="#94A3B8" fontSize="10" fontFamily="JetBrains Mono, monospace">
          Rung 0 (2D Line)
        </text>
        <text x="190" y="138" fill="#94A3B8" fontSize="10" fontFamily="JetBrains Mono, monospace">
          Rung 2
        </text>
        <text x="292" y="138" fill="#94A3B8" fontSize="10" fontFamily="JetBrains Mono, monospace">
          Rung 3 (3D Twins)
        </text>
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 420 156"
      className="w-full h-36 rounded-md bg-[#090D12] border border-[#1E293B]"
      aria-label="Deterministic Dual-SAT solver pipeline producing MUS proofs, RLVR step rewards, and CI/CD release gates"
    >
      {/* Box 1 */}
      <rect x="18" y="42" width="108" height="70" rx="6" fill="#0F1620" stroke="#06B6D4" strokeWidth="1.5" />
      <text x="30" y="68" fill="#E2E8F0" fontSize="10.5" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
        Dual-SAT Solver
      </text>
      <text x="30" y="85" fill="#94A3B8" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
        Exact 3D Proof
      </text>
      <text x="30" y="100" fill="#06B6D4" fontSize="9" fontFamily="JetBrains Mono, monospace">
        &lt; 2 ms · 0 Mocks
      </text>

      <path d="M132 77 L154 77" stroke="#64748B" strokeWidth="1.8" />
      <path d="M149 72 L155 77 L149 82" fill="none" stroke="#64748B" strokeWidth="1.8" />

      {/* Box 2 */}
      <rect x="160" y="42" width="108" height="70" rx="6" fill="#0F1620" stroke="#EF4444" strokeWidth="1.5" />
      <text x="172" y="68" fill="#E2E8F0" fontSize="10.5" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
        MUS Core Proof
      </text>
      <text x="172" y="85" fill="#94A3B8" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
        Minimal Conflict
      </text>
      <text x="172" y="100" fill="#FCA5A5" fontSize="9" fontFamily="JetBrains Mono, monospace">
        Exact Broken Edge
      </text>

      <path d="M274 77 L296 77" stroke="#64748B" strokeWidth="1.8" />
      <path d="M291 72 L297 77 L291 82" fill="none" stroke="#64748B" strokeWidth="1.8" />

      {/* Box 3 */}
      <rect x="302" y="24" width="100" height="46" rx="6" fill="#0F1620" stroke="#10B981" strokeWidth="1.4" />
      <text x="313" y="45" fill="#10B981" fontSize="10" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
        RLVR Rewards
      </text>
      <text x="313" y="60" fill="#CBD5E1" fontSize="9" fontFamily="JetBrains Mono, monospace">
        +0.20 +0.30 +0.50
      </text>

      <rect x="302" y="84" width="100" height="46" rx="6" fill="#0F1620" stroke="#F59E0B" strokeWidth="1.4" />
      <text x="313" y="105" fill="#F59E0B" fontSize="10" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
        CI/CD Gate
      </text>
      <text x="313" y="120" fill="#CBD5E1" fontSize="9" fontFamily="JetBrains Mono, monospace">
        JSON + JUnit XML
      </text>
    </svg>
  );
};

export const HowItWorksModal: React.FC<HowItWorksModalProps> = ({
  open,
  onClose,
  onJumpToTab,
}) => {
  const [stepIndex, setStepIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') setStepIndex((i) => Math.min(TOUR_STEPS.length - 1, i + 1));
      if (e.key === 'ArrowLeft') setStepIndex((i) => Math.max(0, i - 1));
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const step = TOUR_STEPS[stepIndex];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="how-it-works-title"
        className="w-full max-w-2xl bg-[#0F1620] border border-[#1E293B] rounded-xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="px-6 py-4 border-b border-[#1E293B] flex items-center justify-between gap-4 bg-[#0B1017]">
          <div className="flex items-center gap-2.5">
            <Compass className="w-4 h-4 text-[#06B6D4]" />
            <h2
              id="how-it-works-title"
              className="text-sm font-display font-semibold text-slate-100"
            >
              How ORTHO-SAT Works · 30-Second Executive Tour
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close tour"
            className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-[#1E293B] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step selector tabs */}
        <div className="grid grid-cols-3 border-b border-[#1E293B] bg-[#0B1017]/60">
          {TOUR_STEPS.map((s, idx) => {
            const active = idx === stepIndex;
            return (
              <button
                key={s.number}
                type="button"
                onClick={() => setStepIndex(idx)}
                className={`px-4 py-2.5 text-left text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                  active
                    ? 'border-[#06B6D4] text-slate-100 bg-[#0F1620]'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="font-mono text-[11px] text-[#06B6D4] mr-1.5">0{s.number}.</span>
                <span className="truncate">{s.title.replace(/^The /, '')}</span>
              </button>
            );
          })}
        </div>

        {/* Step Content */}
        <div className="p-6 space-y-5">
          <StepDiagram stepIndex={stepIndex} />

          <div className="space-y-1.5">
            <h3 className="text-lg font-display font-semibold text-slate-100">{step.title}</h3>
            <p className="text-xs font-medium text-[#06B6D4]">{step.subtitle}</p>
            <p className="text-sm text-slate-300 leading-relaxed pt-1">{step.body}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {step.bullets.map((b) => (
              <div
                key={b.label}
                className="bg-[#090D12] border border-[#1E293B] rounded-lg p-3.5 space-y-1"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                  {b.label}
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{b.detail}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Footer controls */}
        <div className="px-6 py-4 border-t border-[#1E293B] bg-[#0B1017] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={stepIndex === 0}
              onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0F1620] hover:bg-[#1E293B] border border-[#1E293B] text-xs font-medium text-slate-200 disabled:opacity-40 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>
            {stepIndex < TOUR_STEPS.length - 1 && (
              <button
                type="button"
                onClick={() => setStepIndex((i) => Math.min(TOUR_STEPS.length - 1, i + 1))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#141D2A] hover:bg-[#1E293B] border border-[#1E293B] text-xs font-medium text-slate-100 transition-colors cursor-pointer"
              >
                Next
                <ArrowRight className="w-3.5 h-3.5 text-[#06B6D4]" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              onJumpToTab(step.ctaTab);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#06B6D4] hover:bg-[#0891B2] text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
          >
            {step.ctaLabel}
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
