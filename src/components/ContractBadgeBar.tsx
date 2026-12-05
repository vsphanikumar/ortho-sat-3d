import React from 'react';

interface ContractBadgeBarProps {
  syntheticId: string;
  answerHidden?: boolean;
  extraMeta?: string;
}

/**
 * Track 2 Visual Task Factory provenance bar rendered with clean unboxed typography:
 * SYNTHETIC IMAGE #<id> · VERIFIED · Needs vision · Answer known
 */
export const ContractBadgeBar: React.FC<ContractBadgeBarProps> = ({
  syntheticId,
  answerHidden = false,
  extraMeta,
}) => {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-[#0B1017] border-b border-[#1E293B] text-xs">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-300">
        <span className="font-mono text-[11px] text-slate-100 font-semibold whitespace-nowrap">
          SYNTHETIC IMAGE #{syntheticId}
        </span>
        <span className="text-slate-500" aria-hidden="true">
          ·
        </span>
        <span className="text-[#34D399] font-medium whitespace-nowrap">VERIFIED</span>
        <span className="text-slate-500" aria-hidden="true">
          ·
        </span>
        <span className="text-[#22D3EE] whitespace-nowrap">Needs vision</span>
        <span className="text-slate-500" aria-hidden="true">
          ·
        </span>
        <span className="text-[#FBBF24] whitespace-nowrap">
          {answerHidden ? 'Answer known (sealed)' : 'Answer known'}
        </span>
      </div>

      {extraMeta && (
        <span className="font-mono text-[11px] text-slate-300 tabular-nums whitespace-nowrap">
          {extraMeta}
        </span>
      )}
    </div>
  );
};
