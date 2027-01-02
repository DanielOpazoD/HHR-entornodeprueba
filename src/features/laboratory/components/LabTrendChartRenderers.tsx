import React, { useMemo } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceArea,
} from 'recharts';
import type { LabTrendPoint } from '@/types/domain/labAnalyticsTypes';
import {
  DASH_PATTERNS,
  formatLabTrendAxisDate,
  formatLabTrendValue,
  LABEL_OFFSETS,
  LINE_COLORS,
  resolveSharedReferenceBand,
  sortByDate,
} from './LabTrendChartHelpers';

export interface LabChartRow {
  date: string;
  __points: Record<string, LabTrendPoint>;
  values: Record<string, number>;
}

/** Pure chart preparation; presentation never rounds the measurements themselves. */
export const buildLabTrendChartModel = (variables: Record<string, LabTrendPoint[]>) => {
  const rows = new Map<string, LabChartRow>();
  let min = Infinity;
  let max = -Infinity;
  for (const [name, points] of Object.entries(variables)) {
    for (const point of points) {
      if (!Number.isFinite(point.value)) continue;
      let row = rows.get(point.date);
      if (!row) {
        row = { date: point.date, __points: {}, values: {} };
        rows.set(point.date, row);
      }
      row.values[name] = point.value;
      row.__points[name] = point;
      for (const value of [point.value, point.refMin, point.refMax]) {
        if (value != null && Number.isFinite(value)) {
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      }
    }
  }
  const chartData = [...rows.values()].sort((a, b) => sortByDate(a.date, b.date));
  const hasValues = Number.isFinite(min) && Number.isFinite(max);
  const padding = hasValues ? Math.max((max - min) * 0.12, Math.abs(max) * 0.05, 0.001) : 0;
  // Rounded tick boundaries improve readability without rounding the actual values.
  const rawStep = hasValues ? (max - min + 2 * padding) / 4 : 0.25;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const factor = [1, 2, 5, 10].find(candidate => candidate * magnitude >= rawStep) ?? 10;
  const step = factor * magnitude;
  const lower = Math.floor((min - padding) / step) * step;
  const upper = Math.ceil((max + padding) / step) * step;
  const domain: [number, number] = hasValues
    ? [min >= 0 ? Math.max(0, lower) : lower, upper]
    : [0, 1];
  const seenMonths = new Set<string>();
  const axisTicks = chartData
    .filter(row => {
      const label = formatLabTrendAxisDate(row.date);
      if (seenMonths.has(label)) return false;
      seenMonths.add(label);
      return true;
    })
    .map(row => row.date);
  return {
    chartData,
    axisTicks,
    domain,
    sharedReference: resolveSharedReferenceBand(variables),
    showPointLabels: chartData.length <= 6 && Object.keys(variables).length <= 2,
  };
};

export const StaggeredLabel: React.FC<{
  x?: number;
  y?: number;
  value?: number;
  index?: number;
  lastIndex: number;
  color: string;
  labelConfig: { position: 'top' | 'bottom'; dy: number };
}> = ({ x, y, value, index, lastIndex, color, labelConfig }) => {
  if (x == null || y == null || value == null) return null;

  return (
    <text
      x={x + (index === 0 ? 6 : index === lastIndex ? -6 : 0)}
      y={y + labelConfig.dy}
      textAnchor={index === 0 ? 'start' : index === lastIndex ? 'end' : 'middle'}
      fill={color}
      fontSize={10.5}
      fontWeight={700}
      stroke="white"
      strokeWidth={3}
      paintOrder="stroke"
    >
      {formatLabTrendValue(value)}
    </text>
  );
};

export const LabTrendTooltip: React.FC<{
  active?: boolean;
  payload?: Array<{
    name: string;
    value: number;
    payload: { date: string; __points: Record<string, LabTrendPoint> };
  }>;
}> = ({ active, payload }) => {
  if (!active || !payload?.length) return null;

  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-lg">
      <p className="mb-1 text-[12px] font-semibold text-slate-700">{payload[0]?.payload?.date}</p>
      {payload.map(entry => {
        const point = entry.payload.__points[entry.name];
        return (
          <div key={entry.name} className="border-t border-slate-100 py-1 first:border-0">
            <p className="text-[13px]">
              <span className="font-bold">{entry.name}: </span>
              {formatLabTrendValue(entry.value)} {point?.unit}
            </p>
            {point?.rawValue ? (
              <p className="text-[11px] text-slate-500">Original Syslab: {point.rawValue}</p>
            ) : null}
            {point?.sourceSection ? (
              <p className="text-[11px] text-slate-500">Sección: {point.sourceSection}</p>
            ) : null}
            {point?.refMin != null && point.refMax != null ? (
              <p className="text-[11px] text-slate-500">
                Ref: {formatLabTrendValue(point.refMin)} - {formatLabTrendValue(point.refMax)}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

export const UnitSubChart: React.FC<{
  varEntries: Record<string, LabTrendPoint[]>;
  unit: string;
  colorOffset: number;
}> = ({ varEntries, unit, colorOffset }) => {
  const varNames = Object.keys(varEntries);
  const { chartData, axisTicks, domain, sharedReference, showPointLabels } = useMemo(
    () => buildLabTrendChartModel(varEntries),
    [varEntries]
  );
  const extraMargin = varNames.length > 2 ? 27 : 20;

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex flex-wrap gap-x-3 gap-y-1">
        {varNames.map((name, index) => {
          const colorIndex = (index + colorOffset) % LINE_COLORS.length;
          const dash = DASH_PATTERNS[index % DASH_PATTERNS.length];

          return (
            <span key={name} className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
              <svg width="18" height="8">
                <line
                  x1="0"
                  y1="4"
                  x2="18"
                  y2="4"
                  stroke={LINE_COLORS[colorIndex]}
                  strokeWidth={2.5}
                  strokeDasharray={dash || undefined}
                />
              </svg>
              <span style={{ color: LINE_COLORS[colorIndex] }}>{name}</span>
              <span className="text-slate-400">({unit})</span>
            </span>
          );
        })}
      </div>
      {!showPointLabels && (
        <p className="mb-1 text-[11px] text-slate-500">
          Pasa sobre un punto para ver su valor y referencia.
        </p>
      )}
      <div className="h-44 min-w-0">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={chartData} margin={{ top: extraMargin, right: 32, left: 12, bottom: 8 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis
              dataKey="date"
              padding={{ left: 14, right: 14 }}
              ticks={axisTicks}
              tick={{ fontSize: 11, fill: '#475569', fontWeight: 500 }}
              tickFormatter={formatLabTrendAxisDate}
              tickLine={false}
              axisLine={{ stroke: '#e2e8f0' }}
              minTickGap={24}
              interval="preserveStartEnd"
            />
            <YAxis
              domain={domain}
              tickFormatter={formatLabTrendValue}
              tick={{ fontSize: 11, fill: '#475569', fontWeight: 500 }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              content={<LabTrendTooltip />}
              cursor={{ stroke: '#0f766e', strokeWidth: 1.5, strokeDasharray: '4 3' }}
            />

            {sharedReference && (
              <ReferenceArea
                y1={sharedReference.min}
                y2={sharedReference.max}
                fill="#10b981"
                fillOpacity={0.06}
                stroke="#10b981"
                strokeOpacity={0.15}
                strokeDasharray="3 3"
              />
            )}

            {varNames.map((name, index) => {
              const colorIndex = (index + colorOffset) % LINE_COLORS.length;
              const dash = DASH_PATTERNS[index % DASH_PATTERNS.length];
              const labelConfig = LABEL_OFFSETS[index % LABEL_OFFSETS.length] ?? {
                position: 'top' as const,
                dy: -10,
              };
              const color = LINE_COLORS[colorIndex] ?? '#0f766e';

              return (
                <Line
                  key={name}
                  name={name}
                  type="linear"
                  dataKey={(row: LabChartRow) => row.values[name]}
                  stroke={color}
                  strokeWidth={2.5}
                  strokeDasharray={dash || undefined}
                  dot={{
                    r: 3 + (index % 2),
                    fill: color,
                    strokeWidth: 2,
                    stroke: '#fff',
                  }}
                  activeDot={{ r: 6, stroke: '#fff', strokeWidth: 2 }}
                  label={
                    showPointLabels ? (
                      <StaggeredLabel
                        color={color}
                        labelConfig={labelConfig}
                        lastIndex={chartData.length - 1}
                      />
                    ) : (
                      false
                    )
                  }
                  isAnimationActive={false}
                  connectNulls
                />
              );
            })}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};
