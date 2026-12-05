import React, { useEffect, useRef, useState } from 'react';
import {
  Code2,
  Columns2,
  Eye,
  EyeOff,
  Layers,
  SlidersHorizontal,
  ZoomIn,
} from 'lucide-react';
import { EdgeRef, EdgeState, PixelRect, RenderedSheetArtifact } from '../engine/types';
import { SHEET_HEIGHT, SHEET_WIDTH } from '../engine/renderer';

type CompareViewMode = 'TOGGLE' | 'CURTAIN' | 'SIDE_BY_SIDE';

export interface BlueprintCalloutItem {
  label: string;
  edge: EdgeRef;
  musIndex: number | null;
}

export interface BlueprintRepairVisual {
  roi: PixelRect;
  orientation: 'H' | 'V';
  fromState: EdgeState;
  toState: EdgeState;
  applied: boolean;
}

interface RoiMagnifierCanvasProps {
  imageData: ImageData;
  roi: PixelRect;
  label: string;
  accentClass: string;
}

/**
 * 6x zoomed nearest-neighbor raster inspector over the exact surgical edit ROI Ω_Δ.
 * Draws directly from the audited PNG ImageData so every pixel is authentic.
 */
const RoiMagnifierCanvas: React.FC<RoiMagnifierCanvasProps> = ({
  imageData,
  roi,
  label,
  accentClass,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pad = 6;
    const sx = Math.max(0, Math.floor(roi.x - pad));
    const sy = Math.max(0, Math.floor(roi.y - pad));
    const sw = Math.min(imageData.width - sx, Math.ceil(roi.width + pad * 2));
    const sh = Math.min(imageData.height - sy, Math.ceil(roi.height + pad * 2));
    if (sw <= 0 || sh <= 0) return;

    const off = document.createElement('canvas');
    off.width = imageData.width;
    off.height = imageData.height;
    const offCtx = off.getContext('2d');
    if (!offCtx) return;
    offCtx.putImageData(imageData, 0, 0);

    const targetW = Math.min(340, sw * 6);
    const targetH = Math.max(72, Math.round((sh / sw) * targetW));
    canvas.width = targetW;
    canvas.height = targetH;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(off, sx, sy, sw, sh, 0, 0, targetW, targetH);
  }, [imageData, roi]);

  return (
    <div className="bg-[#090D12] border border-[#1E293B] rounded overflow-hidden">
      <div className="px-2.5 py-1 border-b border-[#1E293B] flex items-center justify-between text-xs">
        <span className={`font-medium ${accentClass}`}>{label}</span>
        <span className="font-mono text-[11px] text-slate-400 tabular-nums">6× Zoom</span>
      </div>
      <div className="p-2 flex items-center justify-center bg-[#F8FAFC]">
        <canvas
          ref={canvasRef}
          className="max-w-full h-16 object-contain border border-[#EF4444]/60 rounded-xs"
          style={{ imageRendering: 'pixelated' }}
        />
      </div>
    </div>
  );
};

interface BlueprintOverlaySvgProps {
  artifact: RenderedSheetArtifact;
  surgicalRoi?: PixelRect;
  musEdges?: EdgeRef[];
  highlightedMusIndex?: number | null;
  calloutCandidates?: BlueprintCalloutItem[];
  activeCalloutLabel?: string | null;
  showDefectSpotlight?: boolean;
  emphasizeCrimsonRing?: boolean;
  repairVisual?: BlueprintRepairVisual;
  onHoverMusIndex?: (idx: number | null) => void;
  onClickMusIndex?: (idx: number) => void;
  onHoverCallout?: (item: BlueprintCalloutItem | null) => void;
  onClickCallout?: (item: BlueprintCalloutItem) => void;
}

const BlueprintOverlaySvg: React.FC<BlueprintOverlaySvgProps> = ({
  artifact,
  surgicalRoi,
  musEdges = [],
  highlightedMusIndex = null,
  calloutCandidates = [],
  activeCalloutLabel = null,
  showDefectSpotlight = true,
  emphasizeCrimsonRing = true,
  repairVisual,
  onHoverMusIndex,
  onClickMusIndex,
  onHoverCallout,
  onClickCallout,
}) => {
  const musMatches = musEdges.map((m, idx) => ({
    idx,
    edge: m,
    box: artifact.edgeBoxes.find(
      (b) =>
        b.view === m.view &&
        b.orientation === m.orientation &&
        b.r === m.r &&
        b.c === m.c
    ),
  }));

  const candidateMatches = calloutCandidates.map((cand) => ({
    cand,
    box: artifact.edgeBoxes.find(
      (b) =>
        b.view === cand.edge.view &&
        b.orientation === cand.edge.orientation &&
        b.r === cand.edge.r &&
        b.c === cand.edge.c
    ),
  }));

  const cx = surgicalRoi ? surgicalRoi.x + surgicalRoi.width / 2 : 0;
  const cy = surgicalRoi ? surgicalRoi.y + surgicalRoi.height / 2 : 0;
  const ringRadius = surgicalRoi
    ? Math.max(surgicalRoi.width, surgicalRoi.height) * 0.68 + 14
    : 28;

  const isRepaired = Boolean(repairVisual?.applied);

  return (
    <svg
      viewBox={`0 0 ${SHEET_WIDTH} ${SHEET_HEIGHT}`}
      className="absolute inset-0 w-full h-full pointer-events-none"
      aria-label="Interactive CAD edge overlay"
    >
      {/* Interactive MUS edge overlays (always spotlighted when hovered/selected, or when Spotlight is active) */}
      {!isRepaired &&
        musMatches.map(({ idx, box }) => {
          if (!box) return null;
          const isSpot = highlightedMusIndex === idx;
          if (!showDefectSpotlight && !isSpot) return null;
          return (
            <rect
              key={`mus-ov-${idx}`}
              x={box.roi.x}
              y={box.roi.y}
              width={box.roi.width}
              height={box.roi.height}
              fill={isSpot ? 'rgba(245, 158, 11, 0.30)' : 'rgba(239, 68, 68, 0.13)'}
              stroke={isSpot ? '#D97706' : '#EF4444'}
              strokeWidth={isSpot ? 4.5 : 2.25}
              strokeDasharray={isSpot ? undefined : '7 4'}
              rx="4"
              className="pointer-events-auto cursor-pointer transition-all duration-150"
              onMouseEnter={() => onHoverMusIndex?.(idx)}
              onMouseLeave={() => onHoverMusIndex?.(null)}
              onClick={(e) => {
                e.stopPropagation();
                onClickMusIndex?.(idx);
              }}
            />
          );
        })}

      {/* Interactive E1-E4 Callout Hitboxes & Synced Highlights */}
      {!isRepaired &&
        candidateMatches.map(({ cand, box }) => {
          if (!box) return null;
          const isActive =
            activeCalloutLabel === cand.label ||
            (cand.musIndex !== null && highlightedMusIndex === cand.musIndex);
          return (
            <g
              key={`cand-ov-${cand.label}`}
              className="pointer-events-auto cursor-pointer"
              onMouseEnter={() => onHoverCallout?.(cand)}
              onMouseLeave={() => onHoverCallout?.(null)}
              onClick={(e) => {
                e.stopPropagation();
                onClickCallout?.(cand);
              }}
            >
              <rect
                x={box.roi.x - 4}
                y={box.roi.y - 4}
                width={box.roi.width + 8}
                height={box.roi.height + 8}
                fill={isActive ? 'rgba(6, 182, 212, 0.24)' : 'rgba(6, 182, 212, 0.02)'}
                stroke={isActive ? '#0891B2' : 'transparent'}
                strokeWidth={isActive ? 4 : 1.5}
                rx="4"
                className="transition-all duration-150"
              />
              {isActive && (
                <g>
                  <rect
                    x={box.roi.x + box.roi.width / 2 - 17}
                    y={Math.max(6, box.roi.y - 26)}
                    width={34}
                    height={20}
                    rx="4"
                    fill="#0F172A"
                    stroke="#22D3EE"
                    strokeWidth="2"
                  />
                  <text
                    x={box.roi.x + box.roi.width / 2}
                    y={Math.max(6, box.roi.y - 26) + 14}
                    textAnchor="middle"
                    fill="#22D3EE"
                    fontSize="12"
                    fontWeight="700"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {cand.label}
                  </text>
                </g>
              )}
            </g>
          );
        })}

      {/* Unmistakable Crimson Spotlight Ring around the single changed edge (when UNSAT & Spotlight enabled) */}
      {!isRepaired && showDefectSpotlight && surgicalRoi && (
        <g className="pointer-events-none">
          {emphasizeCrimsonRing && (
            <circle
              cx={cx}
              cy={cy}
              r={ringRadius}
              fill="rgba(239, 68, 68, 0.08)"
              stroke="#EF4444"
              strokeWidth="4"
              className="animate-spotlight-ring"
            />
          )}
          <rect
            x={surgicalRoi.x - 3}
            y={surgicalRoi.y - 3}
            width={surgicalRoi.width + 6}
            height={surgicalRoi.height + 6}
            fill="rgba(239, 68, 68, 0.16)"
            stroke="#DC2626"
            strokeWidth="3.5"
            rx="4"
          />
        </g>
      )}

      {/* Animated Emerald 1-Edge Repair Overlay (SOLID <-> DASHED / BLANK flip verified SAT) */}
      {isRepaired && repairVisual && (() => {
        const r = repairVisual.roi;
        const midX = r.x + r.width / 2;
        const midY = r.y + r.height / 2;
        const pad = 4;
        const x1 = repairVisual.orientation === 'H' ? r.x + pad : midX;
        const y1 = repairVisual.orientation === 'H' ? midY : r.y + pad;
        const x2 = repairVisual.orientation === 'H' ? r.x + r.width - pad : midX;
        const y2 = repairVisual.orientation === 'H' ? midY : r.y + r.height - pad;
        const emeraldRadius = Math.max(r.width, r.height) * 0.65 + 14;

        return (
          <g className="pointer-events-none transition-all duration-300">
            {/* Soft clean paper mask over defective segment before drawing repaired stroke */}
            <rect
              x={r.x + 1}
              y={r.y + 1}
              width={Math.max(4, r.width - 2)}
              height={Math.max(4, r.height - 2)}
              fill="#F8FAFC"
              fillOpacity={0.92}
              rx="3"
            />
            {/* Repaired CAD line in verified emerald */}
            {repairVisual.toState !== 'BLANK' && (
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#059669"
                strokeWidth={repairVisual.toState === 'SOLID' ? 5 : 3.5}
                strokeLinecap="square"
                strokeDasharray={repairVisual.toState === 'DASHED' ? '10 7' : undefined}
              />
            )}
            <circle
              cx={midX}
              cy={midY}
              r={emeraldRadius}
              fill="rgba(16, 185, 129, 0.08)"
              stroke="#10B981"
              strokeWidth="3.5"
            />
            <rect
              x={r.x - 3}
              y={r.y - 3}
              width={r.width + 6}
              height={r.height + 6}
              fill="rgba(16, 185, 129, 0.14)"
              stroke="#059669"
              strokeWidth="3"
              rx="4"
            />
            {/* Compact inline flip badge */}
            <g>
              <rect
                x={Math.max(8, Math.min(SHEET_WIDTH - 186, midX - 88))}
                y={Math.max(8, r.y - 30)}
                width={176}
                height={22}
                rx="4"
                fill="#064E3B"
                stroke="#34D399"
                strokeWidth="1.5"
              />
              <text
                x={Math.max(8, Math.min(SHEET_WIDTH - 186, midX - 88)) + 88}
                y={Math.max(8, r.y - 30) + 15}
                textAnchor="middle"
                fill="#ECFDF5"
                fontSize="11"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
              >
                {repairVisual.fromState} → {repairVisual.toState} · SAT
              </text>
            </g>
          </g>
        );
      })()}
    </svg>
  );
};

interface TwinBlueprintComparatorProps {
  twinA: RenderedSheetArtifact;
  twinB: RenderedSheetArtifact;
  labelA: string;
  labelB: string;
  surgicalRoi?: PixelRect;
  musEdges?: EdgeRef[];
  highlightedMusIndex?: number | null;
  outsideRoiMaxDiff: number | null;
  insideRoiChangedPixels: number | null;
  onSelectTwin?: (which: 'A' | 'B') => void;
  activeTwin?: 'A' | 'B';
  repairVisual?: BlueprintRepairVisual;
  onHoverMusIndex?: (idx: number | null) => void;
  onClickMusIndex?: (idx: number) => void;
  onInspectRlvr?: () => void;
  hideProofFooter?: boolean;
}

export const TwinBlueprintComparator: React.FC<TwinBlueprintComparatorProps> = ({
  twinA,
  twinB,
  labelA,
  labelB,
  surgicalRoi,
  musEdges = [],
  highlightedMusIndex = null,
  outsideRoiMaxDiff,
  insideRoiChangedPixels,
  onSelectTwin,
  activeTwin = 'B',
  repairVisual,
  onHoverMusIndex,
  onClickMusIndex,
  onInspectRlvr,
  hideProofFooter = false,
}) => {
  const [compareMode, setCompareMode] = useState<CompareViewMode>('TOGGLE');
  const [curtainPct, setCurtainPct] = useState<number>(50);
  const [showOverlay, setShowOverlay] = useState<boolean>(true);
  const [showZoomInset, setShowZoomInset] = useState<boolean>(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<boolean>(false);

  const updateCurtainFromClientX = (clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setCurtainPct(Math.max(2, Math.min(98, pct)));
  };

  const shownArtifact = activeTwin === 'A' ? twinA : twinB;
  const isRepaired = Boolean(repairVisual?.applied);

  return (
    <div className="flex flex-col flex-1 h-full">
      {/* Compact Pane Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[#1E293B] bg-[#0C121A]">
        {/* Left: Primary Twin Switcher (Syncs with 3D Canvas) */}
        <div className="inline-flex items-center p-0.5 bg-[#090D12] border border-[#1E293B] rounded-md">
          <button
            type="button"
            onClick={() => {
              onSelectTwin?.('A');
              if (compareMode === 'CURTAIN') setCompareMode('TOGGLE');
            }}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
              compareMode !== 'CURTAIN' && activeTwin === 'A'
                ? 'bg-[#10B981]/20 text-[#34D399]'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Valid Twin A
          </button>
          <button
            type="button"
            onClick={() => {
              onSelectTwin?.('B');
              if (compareMode === 'CURTAIN') setCompareMode('TOGGLE');
            }}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
              compareMode !== 'CURTAIN' && activeTwin === 'B'
                ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Impossible Twin B
          </button>
        </div>

        {/* Right: View Mode + Spotlight + 6x Lens + Inspect RLVR JSON */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex items-center p-0.5 bg-[#090D12] border border-[#1E293B] rounded-md">
            <button
              type="button"
              onClick={() => setCompareMode('TOGGLE')}
              title="Switch between Twin A and Twin B to spot the 1-edge flip"
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                compareMode === 'TOGGLE'
                  ? 'bg-[#1E293B] text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Layers className="w-3 h-3" />
              Switch
            </button>
            <button
              type="button"
              onClick={() => setCompareMode('CURTAIN')}
              title="Drag curtain divider across Twin A and Twin B"
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                compareMode === 'CURTAIN'
                  ? 'bg-[#1E293B] text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" />
              Wipe
            </button>
            <button
              type="button"
              onClick={() => setCompareMode('SIDE_BY_SIDE')}
              title="View both drawings side by side"
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                compareMode === 'SIDE_BY_SIDE'
                  ? 'bg-[#1E293B] text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Columns2 className="w-3 h-3" />
              Split
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowOverlay((v) => !v)}
            title="Highlight the single changed edge with a crimson spotlight ring"
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer whitespace-nowrap ${
              showOverlay
                ? 'bg-[#EF4444]/15 border-[#EF4444]/60 text-[#FCA5A5]'
                : 'bg-[#090D12] border-[#1E293B] text-slate-300 hover:text-white'
            }`}
          >
            {showOverlay ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            Spotlight
          </button>

          {surgicalRoi && (
            <button
              type="button"
              onClick={() => setShowZoomInset((v) => !v)}
              title="Inspect 6x magnified pixels of the single changed edge"
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono rounded border transition-colors cursor-pointer whitespace-nowrap ${
                showZoomInset
                  ? 'bg-[#06B6D4]/15 border-[#06B6D4]/60 text-[#22D3EE]'
                  : 'bg-[#090D12] border-[#1E293B] text-slate-300 hover:text-white'
              }`}
            >
              <ZoomIn className="w-3 h-3" />
              6×
            </button>
          )}

          {onInspectRlvr && (
            <button
              type="button"
              onClick={onInspectRlvr}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border bg-[#090D12] hover:bg-[#192436] border-[#263348] text-slate-100 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Code2 className="w-3 h-3 text-[#06B6D4]" />
              Inspect RLVR JSON
            </button>
          )}
        </div>
      </div>

      {/* Crisp Architectural White/Slate (#F8FAFC) Blueprint Viewport */}
      <div className="p-3 bg-[#F1F5F9] flex-1 flex flex-col justify-center">
        {compareMode === 'TOGGLE' && (
          <div className="relative aspect-[4/3] w-full bg-[#F8FAFC] border border-slate-300 rounded-md overflow-hidden shadow-xs">
            <img
              src={shownArtifact.pngDataUrl}
              alt={activeTwin === 'A' ? labelA : labelB}
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain block transition-opacity duration-200"
            />
            <BlueprintOverlaySvg
              artifact={shownArtifact}
              surgicalRoi={surgicalRoi}
              musEdges={activeTwin === 'B' ? musEdges : []}
              highlightedMusIndex={activeTwin === 'B' ? highlightedMusIndex : null}
              showDefectSpotlight={showOverlay}
              emphasizeCrimsonRing={!isRepaired}
              repairVisual={repairVisual}
              onHoverMusIndex={onHoverMusIndex}
              onClickMusIndex={onClickMusIndex}
            />
            <div className="absolute top-2.5 left-2.5 px-2.5 py-1 bg-slate-950/90 border border-slate-700 rounded text-[11px] font-medium pointer-events-none flex items-center gap-2">
              <span
                className={
                  activeTwin === 'A' || isRepaired ? 'text-[#34D399]' : 'text-[#FCA5A5]'
                }
              >
                {isRepaired ? 'Repaired · Verified SAT = 1' : activeTwin === 'A' ? labelA : labelB}
              </span>
            </div>
            {!isRepaired && showOverlay && surgicalRoi && (
              <div className="absolute top-2.5 right-2.5 px-2.5 py-1 bg-[#7F1D1D]/92 border border-[#EF4444]/60 rounded text-[11px] font-medium text-red-100 pointer-events-none">
                Crimson ring = 1 changed line
              </div>
            )}
          </div>
        )}

        {compareMode === 'CURTAIN' && (
          <div className="space-y-2">
            <div
              ref={stageRef}
              onPointerDown={(e) => {
                draggingRef.current = true;
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                updateCurtainFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (draggingRef.current) {
                  updateCurtainFromClientX(e.clientX);
                }
              }}
              onPointerUp={() => {
                draggingRef.current = false;
              }}
              className="relative aspect-[4/3] w-full bg-[#F8FAFC] border border-slate-300 rounded-md overflow-hidden select-none cursor-ew-resize"
            >
              <img
                src={twinB.pngDataUrl}
                alt={labelB}
                draggable={false}
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain block"
              />
              {showOverlay && (
                <BlueprintOverlaySvg
                  artifact={twinB}
                  surgicalRoi={surgicalRoi}
                  musEdges={musEdges}
                  highlightedMusIndex={highlightedMusIndex}
                  showDefectSpotlight={showOverlay}
                  emphasizeCrimsonRing={true}
                />
              )}

              <div
                className="absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 ${100 - curtainPct}% 0 0)` }}
              >
                <img
                  src={twinA.pngDataUrl}
                  alt={labelA}
                  draggable={false}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain block"
                />
                {showOverlay && (
                  <BlueprintOverlaySvg
                    artifact={twinA}
                    surgicalRoi={surgicalRoi}
                    showDefectSpotlight={showOverlay}
                    emphasizeCrimsonRing={true}
                  />
                )}
              </div>

              <div
                className="absolute top-0 bottom-0 w-0.5 bg-[#EF4444] pointer-events-none"
                style={{ left: `${curtainPct}%` }}
              >
                <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-6 h-6 rounded-full bg-slate-950 border-2 border-[#EF4444] flex items-center justify-center text-red-200 text-[10px] font-mono font-bold">
                  ↔
                </div>
              </div>

              <div className="absolute top-2 left-2 px-2 py-0.5 bg-slate-950/90 border border-[#10B981]/50 rounded text-[10px] font-medium text-[#34D399] pointer-events-none">
                {labelA}
              </div>
              <div className="absolute top-2 right-2 px-2 py-0.5 bg-slate-950/90 border border-[#EF4444]/50 rounded text-[10px] font-medium text-[#FCA5A5] pointer-events-none">
                {labelB}
              </div>
            </div>

            <div className="flex items-center gap-3 text-xs font-medium text-slate-700">
              <span className="text-emerald-700 shrink-0">Valid Twin A</span>
              <input
                type="range"
                min={2}
                max={98}
                value={Math.round(curtainPct)}
                onChange={(e) => setCurtainPct(Number(e.target.value))}
                aria-label="Curtain wipe comparison position"
                className="w-full accent-[#EF4444] cursor-pointer"
              />
              <span className="text-red-700 shrink-0">Impossible Twin B</span>
            </div>
          </div>
        )}

        {compareMode === 'SIDE_BY_SIDE' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => onSelectTwin?.('A')}
              className={`text-left rounded-md overflow-hidden border transition-colors cursor-pointer bg-[#F8FAFC] ${
                activeTwin === 'A'
                  ? 'border-emerald-600 ring-1 ring-emerald-600'
                  : 'border-slate-300 hover:border-slate-400'
              }`}
            >
              <div className="px-2.5 py-1 bg-slate-900 border-b border-slate-700 flex items-center justify-between text-[11px]">
                <span className="text-[#34D399] font-medium">{labelA}</span>
                <span className="text-slate-300">Focus 3D</span>
              </div>
              <div className="relative aspect-[4/3] w-full">
                <img
                  src={twinA.pngDataUrl}
                  alt={labelA}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain block"
                />
                {showOverlay && (
                  <BlueprintOverlaySvg
                    artifact={twinA}
                    surgicalRoi={surgicalRoi}
                    showDefectSpotlight={showOverlay}
                    emphasizeCrimsonRing={true}
                  />
                )}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onSelectTwin?.('B')}
              className={`text-left rounded-md overflow-hidden border transition-colors cursor-pointer bg-[#F8FAFC] ${
                activeTwin === 'B'
                  ? 'border-red-600 ring-1 ring-red-600'
                  : 'border-slate-300 hover:border-slate-400'
              }`}
            >
              <div className="px-2.5 py-1 bg-slate-900 border-b border-slate-700 flex items-center justify-between text-[11px]">
                <span className="text-[#FCA5A5] font-medium">{labelB}</span>
                <span className="text-slate-300">Focus 3D</span>
              </div>
              <div className="relative aspect-[4/3] w-full">
                <img
                  src={twinB.pngDataUrl}
                  alt={labelB}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain block"
                />
                {showOverlay && (
                  <BlueprintOverlaySvg
                    artifact={twinB}
                    surgicalRoi={surgicalRoi}
                    musEdges={musEdges}
                    highlightedMusIndex={highlightedMusIndex}
                    showDefectSpotlight={showOverlay}
                    emphasizeCrimsonRing={true}
                  />
                )}
              </div>
            </button>
          </div>
        )}
      </div>

      {/* Optional Zero-Shortcut Pixel Proof Bar */}
      {!hideProofFooter && (
        <div className="px-4 py-2 border-t border-[#1E293B] bg-[#0B1017] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
          <span>
            Outside 1-edge spotlight:{' '}
            <span className="font-mono text-[#34D399] font-semibold tabular-nums">
              {outsideRoiMaxDiff ?? 0} px diff
            </span>
          </span>
          {insideRoiChangedPixels !== null && (
            <span>
              Changed pixels in edit region:{' '}
              <span className="font-mono text-[#FBBF24] font-semibold tabular-nums">
                {insideRoiChangedPixels} px
              </span>
            </span>
          )}
        </div>
      )}

      {/* Optional 6x Zoomed Surgical Edit ROI Ω_Δ Inset */}
      {showZoomInset && surgicalRoi && (
        <div className="px-4 py-3 border-t border-[#1E293B] bg-[#0C121A] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[#FCA5A5] font-semibold">
              6× Pixel Magnifier — Single Changed Edge
            </span>
            <span className="font-mono text-[11px] text-slate-300 tabular-nums">
              {Math.round(surgicalRoi.width)}×{Math.round(surgicalRoi.height)} px region
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <RoiMagnifierCanvas
              imageData={twinA.imageData}
              roi={surgicalRoi}
              label="Twin A · Valid"
              accentClass="text-[#34D399]"
            />
            <RoiMagnifierCanvas
              imageData={twinB.imageData}
              roi={surgicalRoi}
              label="Twin B · Mutated"
              accentClass="text-[#FCA5A5]"
            />
          </div>
        </div>
      )}
    </div>
  );
};

interface SingleBlueprintViewerProps {
  artifact: RenderedSheetArtifact;
  title: string;
  surgicalRoi?: PixelRect;
  musEdges?: EdgeRef[];
  highlightedMusIndex?: number | null;
  allowOverlay?: boolean;
  calloutCandidates?: BlueprintCalloutItem[];
  activeCalloutLabel?: string | null;
  onHoverCallout?: (item: BlueprintCalloutItem | null) => void;
  onClickCallout?: (item: BlueprintCalloutItem) => void;
  onHoverMusIndex?: (idx: number | null) => void;
  onClickMusIndex?: (idx: number) => void;
  repairVisual?: BlueprintRepairVisual;
  onInspectRlvr?: () => void;
}

export const SingleBlueprintViewer: React.FC<SingleBlueprintViewerProps> = ({
  artifact,
  title,
  surgicalRoi,
  musEdges = [],
  highlightedMusIndex = null,
  allowOverlay = true,
  calloutCandidates = [],
  activeCalloutLabel = null,
  onHoverCallout,
  onClickCallout,
  onHoverMusIndex,
  onClickMusIndex,
  repairVisual,
  onInspectRlvr,
}) => {
  const [showOverlay, setShowOverlay] = useState<boolean>(false);
  const isRepaired = Boolean(repairVisual?.applied);

  return (
    <div className="flex flex-col flex-1 h-full">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[#1E293B] bg-[#0C121A]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-slate-100 truncate">{title}</span>
          {calloutCandidates.length > 0 && (
            <div className="inline-flex items-center gap-1 shrink-0">
              {calloutCandidates.map((cand) => {
                const isActive =
                  activeCalloutLabel === cand.label ||
                  (cand.musIndex !== null && highlightedMusIndex === cand.musIndex);
                return (
                  <button
                    key={cand.label}
                    type="button"
                    onMouseEnter={() => onHoverCallout?.(cand)}
                    onMouseLeave={() => onHoverCallout?.(null)}
                    onClick={() => onClickCallout?.(cand)}
                    title={`Spotlight ${cand.label} in 2D & 3D`}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono font-semibold border transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[#06B6D4]/20 border-[#22D3EE] text-[#22D3EE]'
                        : 'bg-[#090D12] border-[#263348] text-slate-200 hover:border-[#06B6D4]/60 hover:text-white'
                    }`}
                  >
                    {cand.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {allowOverlay && !isRepaired && (surgicalRoi || musEdges.length > 0) && (
            <button
              type="button"
              onClick={() => setShowOverlay((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer whitespace-nowrap ${
                showOverlay
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/60 text-[#FCA5A5]'
                  : 'bg-[#090D12] border-[#1E293B] text-slate-300 hover:text-white'
              }`}
            >
              {showOverlay ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
              Spotlight Defect
            </button>
          )}

          {onInspectRlvr && (
            <button
              type="button"
              onClick={onInspectRlvr}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border bg-[#090D12] hover:bg-[#192436] border-[#263348] text-slate-100 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Code2 className="w-3 h-3 text-[#06B6D4]" />
              Inspect RLVR JSON
            </button>
          )}
        </div>
      </div>

      <div className="p-3 bg-[#F1F5F9] flex-1 flex flex-col justify-center">
        <div className="relative aspect-[4/3] w-full bg-[#F8FAFC] border border-slate-300 rounded-md overflow-hidden shadow-xs">
          <img
            src={artifact.pngDataUrl}
            alt={title}
            referrerPolicy="no-referrer"
            className="w-full h-full object-contain block"
          />
          <BlueprintOverlaySvg
            artifact={artifact}
            surgicalRoi={allowOverlay ? surgicalRoi : undefined}
            musEdges={allowOverlay ? musEdges : []}
            highlightedMusIndex={allowOverlay ? highlightedMusIndex : null}
            calloutCandidates={calloutCandidates}
            activeCalloutLabel={activeCalloutLabel}
            showDefectSpotlight={allowOverlay && showOverlay}
            emphasizeCrimsonRing={!isRepaired}
            repairVisual={repairVisual}
            onHoverMusIndex={onHoverMusIndex}
            onClickMusIndex={onClickMusIndex}
            onHoverCallout={onHoverCallout}
            onClickCallout={onClickCallout}
          />
        </div>
      </div>
    </div>
  );
};
