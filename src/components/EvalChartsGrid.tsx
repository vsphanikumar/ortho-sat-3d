import React from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { ModelAggregateMetrics } from '../engine/evalMetrics';
import { HumanCalibrationSession } from '../types/studio';

interface EvalChartsGridProps {
  metrics: ModelAggregateMetrics[];
  humanSession: HumanCalibrationSession | null;
}

const MODEL_SERIES_COLORS = [
  '#06B6D4',
  '#F59E0B',
  '#EF4444',
  '#38BDF8',
  '#10B981',
  '#F97316',
  '#94A3B8',
];

function shortModelLabel(modelId: string): string {
  return modelId.replace(/^gemini-/, 'gem-').replace(/-preview$/, '');
}

export const EvalChartsGrid: React.FC<EvalChartsGridProps> = ({
  metrics,
  humanSession,
}) => {
  const humanRung0 = (() => {
    const r = humanSession?.records.filter((x) => x.rung === 0) ?? [];
    return r.length > 0
      ? Number(((r.filter((x) => x.isCorrect).length / r.length) * 100).toFixed(1))
      : null;
  })();
  const humanRung3 = (() => {
    const r = humanSession?.records.filter((x) => x.rung === 3) ?? [];
    return r.length > 0
      ? Number(((r.filter((x) => x.isCorrect).length / r.length) * 100).toFixed(1))
      : null;
  })();

  const rungChartData = ([0, 1, 2, 3] as const).map((rung) => {
    const row: Record<string, string | number | null> = {
      rungLabel:
        rung === 0
          ? 'R0 Line Read'
          : rung === 1
            ? 'R1 2-View'
            : rung === 2
              ? 'R2 Visible 3D'
              : 'R3 Hidden 3D',
    };
    for (const m of metrics) {
      row[m.modelId] = m.rungStats[rung].accuracyPct;
    }
    if (humanSession) {
      row.HumanCalibration = rung === 0 ? humanRung0 : rung === 3 ? humanRung3 : null;
    }
    return row;
  });

  const gapBarData = metrics.map((m) => ({
    model: shortModelLabel(m.modelId),
    fullModel: m.modelId,
    componentPass: m.componentPassPct ?? 0,
    casePass: m.casePassPct ?? 0,
    blindControl: m.blindAccuracyPct ?? 0,
  }));

  const scatterData = metrics
    .filter((m) => m.singleImageAccuracyPct !== null && m.strictTwinAccuracyPct !== null)
    .map((m, idx) => ({
      model: m.modelId,
      singleImageAcc: m.singleImageAccuracyPct ?? 0,
      strictTwinAcc: m.strictTwinAccuracyPct ?? 0,
      mirageRate: m.mirageConsistencyRatePct ?? 0,
      color: MODEL_SERIES_COLORS[idx % MODEL_SERIES_COLORS.length],
    }));

  const thinkingBarData = metrics.map((m) => ({
    model: shortModelLabel(m.modelId),
    fullModel: m.modelId,
    correctTokens: m.avgThinkingTokensCorrect ?? 0,
    incorrectTokens: m.avgThinkingTokensIncorrect ?? 0,
  }));

  const tooltipStyle = {
    backgroundColor: '#090D12',
    border: '1px solid #1E293B',
    borderRadius: '6px',
    fontSize: '12px',
    fontFamily: '"JetBrains Mono", monospace',
    color: '#F1F5F9',
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      {/* Chart 1: Spatial Reasoning Drop-Off */}
      <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg p-4">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h3 className="text-sm font-display font-semibold text-slate-100">
              1. Spatial Reasoning Drop-Off (Rung 0 → Rung 3)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Strict accuracy across increasing 3D complexity
              {humanSession ? ' compared with your human baseline' : ''}
            </p>
          </div>
          {humanSession && (
            <span className="font-mono text-xs text-[#10B981] shrink-0 tabular-nums">
              Human {humanSession.accuracyPct}%
            </span>
          )}
        </div>
        <div className="h-[250px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rungChartData} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
              <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" />
              <XAxis
                dataKey="rungLabel"
                tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                stroke="#334155"
              />
              <YAxis
                domain={[0, 100]}
                unit="%"
                tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                stroke="#334155"
              />
              <Tooltip contentStyle={tooltipStyle} />
              <Legend wrapperStyle={{ fontSize: '11px', fontFamily: 'JetBrains Mono' }} />
              {humanSession && (
                <ReferenceLine
                  y={humanSession.accuracyPct}
                  stroke="#10B981"
                  strokeDasharray="6 4"
                  label={{
                    value: `Human ${humanSession.accuracyPct}%`,
                    fill: '#10B981',
                    fontSize: 10,
                    position: 'insideTopRight',
                  }}
                />
              )}
              {metrics.map((m, idx) => (
                <Line
                  key={m.modelId}
                  type="monotone"
                  dataKey={m.modelId}
                  name={shortModelLabel(m.modelId)}
                  stroke={MODEL_SERIES_COLORS[idx % MODEL_SERIES_COLORS.length]}
                  strokeWidth={2.2}
                  dot={{ r: 4 }}
                  connectNulls
                />
              ))}
              {humanSession && (
                <Line
                  type="monotone"
                  dataKey="HumanCalibration"
                  name="Human"
                  stroke="#10B981"
                  strokeWidth={2}
                  strokeDasharray="5 5"
                  dot={{ r: 5 }}
                  connectNulls
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Chart 2: Perception vs. 3D Synthesis Gap */}
      <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg p-4">
        <div className="mb-3">
          <h3 className="text-sm font-display font-semibold text-slate-100">
            2. Line Reading (Rung 0) vs. 3D Synthesis (Rung 3)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Proves failures come from broken 3D reasoning rather than blurry images or text shortcuts
          </p>
        </div>
        <div className="h-[250px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={gapBarData} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
              <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" />
              <XAxis
                dataKey="model"
                tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                stroke="#334155"
              />
              <YAxis
                domain={[0, 100]}
                unit="%"
                tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                stroke="#334155"
              />
              <Tooltip contentStyle={tooltipStyle} />
              <Legend wrapperStyle={{ fontSize: '11px', fontFamily: 'JetBrains Mono' }} />
              <Bar dataKey="componentPass" name="Line Reading %" fill="#10B981" radius={[3, 3, 0, 0]} />
              <Bar dataKey="casePass" name="3D Synthesis %" fill="#06B6D4" radius={[3, 3, 0, 0]} />
              <Bar dataKey="blindControl" name="Blind Text-Only %" fill="#F59E0B" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Chart 3: Single-Image Guess vs. Strict Twin Accuracy */}
      <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg p-4">
        <div className="mb-3">
          <h3 className="text-sm font-display font-semibold text-slate-100">
            3. Single-Sheet Score vs. Strict Twin Accuracy (Acc_Δ)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Models below the diagonal guess “Possible” on both twins, exposing illusion hallucinations
          </p>
        </div>
        {scatterData.length > 0 ? (
          <div className="h-[250px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 8, right: 16, left: -12, bottom: 8 }}>
                <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" />
                <XAxis
                  type="number"
                  dataKey="singleImageAcc"
                  name="Single-Image Acc"
                  domain={[0, 100]}
                  unit="%"
                  tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                  stroke="#334155"
                />
                <YAxis
                  type="number"
                  dataKey="strictTwinAcc"
                  name="Strict Twin Acc_Δ"
                  domain={[0, 100]}
                  unit="%"
                  tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                  stroke="#334155"
                />
                <ZAxis type="number" dataKey="mirageRate" range={[80, 260]} name="Mirage Rate %" />
                <Tooltip
                  cursor={{ strokeDasharray: '3 3', stroke: '#475569' }}
                  contentStyle={tooltipStyle}
                />
                <ReferenceLine
                  segment={[
                    { x: 0, y: 0 },
                    { x: 100, y: 100 },
                  ]}
                  stroke="#475569"
                  strokeDasharray="4 4"
                />
                <Scatter name="Models (Size = Mirage %)" data={scatterData} fill="#06B6D4" />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="h-[250px] flex items-center justify-center text-xs font-mono text-slate-500 border border-dashed border-[#1E293B] rounded">
            Run at least one Twin Pair (Family A) to populate this scatter plot.
          </div>
        )}
      </div>

      {/* Chart 4: Thinking Tokens Spent */}
      <div className="bg-[#0F1620] border border-[#1E293B] rounded-lg p-4">
        <div className="mb-3">
          <h3 className="text-sm font-display font-semibold text-slate-100">
            4. Reasoning Effort: Correct vs. Incorrect Predictions
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Average thinking tokens spent before emitting a correct or hallucinated verdict
          </p>
        </div>
        <div className="h-[250px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={thinkingBarData} margin={{ top: 8, right: 16, left: -6, bottom: 4 }}>
              <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" />
              <XAxis
                dataKey="model"
                tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                stroke="#334155"
              />
              <YAxis
                tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                stroke="#334155"
              />
              <Tooltip contentStyle={tooltipStyle} />
              <Legend wrapperStyle={{ fontSize: '11px', fontFamily: 'JetBrains Mono' }} />
              <Bar dataKey="correctTokens" name="Tokens (Correct)" fill="#10B981" radius={[3, 3, 0, 0]} />
              <Bar dataKey="incorrectTokens" name="Tokens (Incorrect)" fill="#EF4444" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
};
