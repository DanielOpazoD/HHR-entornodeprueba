/**
 * One sign over the period, drawn as plain SVG so it also works offline. The soft band is the
 * normal range for the patient's age; altered points carry the table's colour.
 */
import React from 'react';
import clsx from 'clsx';
import { vitalSignNormalRange } from '@/constants/vitalSignsThresholds';
import type { VitalsHistoryRow } from '@/features/census/controllers/vitalSignsView';
import { showVitalNumber, VITAL_SIGNS } from '@/features/census/controllers/vitalsDisplay';
import { VITAL_STATUS_FILL, visibleVitalStatus } from '../patient-row/vitalStatusTone';
import { VitalValue } from './VitalsTable';

export type VitalsChartSign = 'pa' | 'fc' | 'spo2' | 'temp' | 'fr' | 'eva' | 'hgt';

const DAY_MS = 24 * 3_600_000;
const PAD = { left: 30, right: 12, top: 12, bottom: 18 };
const INK = '#475569';

interface VitalsChartProps {
  sign: VitalsChartSign;
  /** Controls of the period, newest first. */
  rows: VitalsHistoryRow[];
  span: [number, number];
  width: number;
  height: number;
  colorsVisible: boolean;
  /** Control under the pointer or the keyboard, shared by the charts on screen. */
  cursor: string | null;
  onCursor: (key: string | null) => void;
  highlighted?: boolean;
}

const dayMonth = (at: number): string => {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(date.getUTCDate())}-${two(date.getUTCMonth() + 1)}`;
};

/** Above a high value, below a low one, or beside it when the dates are right underneath. */
const AlertLabel: React.FC<{
  x: number;
  y: number;
  width: number;
  below: boolean;
  bottom: number;
  children: string;
}> = ({ x, y, width, below, bottom, children }) => {
  const beside = below && y + 14 > bottom;
  const toTheLeft = x > width / 2;
  return (
    <text
      x={beside ? x + (toTheLeft ? -7 : 7) : Math.min(Math.max(x, PAD.left + 12), width - 18)}
      y={beside ? y + 3 : y + (below ? 13 : -6)}
      textAnchor={beside ? (toTheLeft ? 'end' : 'start') : 'middle'}
      fontSize={10}
      fontWeight={700}
      fill="#b91c1c"
      stroke="#fff"
      strokeWidth={3}
      paintOrder="stroke"
    >
      {children}
    </text>
  );
};

export const VitalsChart: React.FC<VitalsChartProps> = ({
  sign,
  rows,
  span: [start, end],
  width,
  height,
  colorsVisible,
  cursor,
  onCursor,
  highlighted = false,
}) => {
  const { label, unit, measure } = VITAL_SIGNS.find(item => item.key === sign) ?? VITAL_SIGNS[0]!;
  const points = rows
    .flatMap(row => {
      const value = row.values[measure];
      return value == null || Number.isNaN(row.at) ? [] : [{ row, value }];
    })
    .reverse();
  const last = points.at(-1);
  if (!last) {
    return (
      <figure>
        <figcaption className="text-[12px] font-semibold text-slate-700">{label}</figcaption>
        <p className="py-4 text-center text-[12px] text-slate-500">
          Sin controles de {label} en el período.
        </p>
      </figure>
    );
  }

  const range = colorsVisible ? vitalSignNormalRange(last.row.profile, sign) : null;
  const values = points.flatMap(({ row, value }) =>
    sign === 'pa' && row.values.diastolic != null ? [value, row.values.diastolic] : [value]
  );
  const limits = [range?.min, range?.max].filter((value): value is number => value != null);
  const low = Math.min(...values, ...limits);
  const high = Math.max(...values, ...limits);
  const air = (high - low) * 0.08 || 1;
  const plotWidth = width - PAD.left - PAD.right;
  const plotHeight = height - PAD.top - PAD.bottom;
  const x = (at: number) => PAD.left + ((at - start) / (end - start || 1)) * plotWidth;
  const y = (value: number) =>
    PAD.top + ((high + air - value) / (high - low + 2 * air)) * plotHeight;
  const line = (pick: (row: VitalsHistoryRow) => number | null | undefined) =>
    points.flatMap(({ row }) => {
      const value = pick(row);
      return value == null ? [] : [`${x(row.at).toFixed(1)},${y(value).toFixed(1)}`];
    });

  const days: number[] = [];
  for (let at = Math.ceil(start / DAY_MS) * DAY_MS; at <= end; at += DAY_MS) days.push(at);
  const dayStep = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor(plotWidth / 48))));
  const ticks = [...new Set(limits.length ? limits : [low, high])];
  const active = points.find(({ row }) => row.key === cursor) ?? null;
  const read = active ?? last;
  const readCell = read.row.cells[sign];

  const moveTo = (clientX: number, box: DOMRect) => {
    const at =
      start + (((clientX - box.left) / box.width) * width - PAD.left) * ((end - start) / plotWidth);
    const nearest = points.reduce((best, point) =>
      Math.abs(point.row.at - at) < Math.abs(best.row.at - at) ? point : best
    );
    onCursor(nearest.row.key);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const current = active ? points.indexOf(active) : points.length - 1;
    const next = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      Home: 0,
      End: points.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onCursor(points[Math.min(points.length - 1, Math.max(0, next))]?.row.key ?? null);
  };

  // Alert values are written next to their point unless the previous one is too close to read both.
  const named = new Set<string>();
  points.reduce((previous, { row }) => {
    const alerted =
      visibleVitalStatus(row.cells[sign]?.status ?? 'neutral', colorsVisible) === 'alert';
    if (!alerted || x(row.at) - previous <= 30) return previous;
    named.add(row.key);
    return x(row.at);
  }, -Infinity);

  return (
    <figure className={clsx('min-w-0 rounded-lg', highlighted && 'bg-teal-50/60')}>
      <figcaption className="flex items-baseline gap-1 text-[12px] text-slate-700">
        <b className="font-semibold">{label}</b>
        <span className="text-[11px] text-slate-500">{unit}</span>
        <output className="ml-auto text-[11.5px] tabular-nums text-slate-500">
          {readCell && <VitalValue cell={readCell} colorsVisible={colorsVisible} />}
          {sign === 'pa' && read.row.values.pam != null && ` (${Math.round(read.row.values.pam)})`}
          {` · ${read.row.when}`}
        </output>
      </figcaption>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        tabIndex={0}
        aria-label={`${label}: ${points.length} controles, de ${showVitalNumber(Math.min(...points.map(point => point.value)))} a ${showVitalNumber(Math.max(...points.map(point => point.value)))} ${unit}. Flechas para recorrerlos.`}
        className="block h-auto w-full touch-pan-y focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
        onPointerMove={event => moveTo(event.clientX, event.currentTarget.getBoundingClientRect())}
        onPointerDown={event => moveTo(event.clientX, event.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => onCursor(null)}
        onBlur={() => onCursor(null)}
        onKeyDown={onKeyDown}
      >
        {range && (
          <rect
            x={PAD.left}
            width={plotWidth}
            y={range.max == null ? PAD.top : y(range.max)}
            height={Math.max(
              0,
              (range.min == null ? PAD.top + plotHeight : y(range.min)) -
                (range.max == null ? PAD.top : y(range.max))
            )}
            fill="#eef4f3"
          />
        )}
        {days.map((at, index) => (
          <g key={at}>
            <line x1={x(at)} x2={x(at)} y1={PAD.top} y2={height - PAD.bottom} stroke="#eaeff4" />
            {index % dayStep === 0 && (
              <text
                x={Math.min(x(at), width - 16)}
                y={height - 4}
                textAnchor="middle"
                fontSize={10}
                fill="#64748b"
              >
                {dayMonth(at)}
              </text>
            )}
          </g>
        ))}
        {ticks.map(value => (
          <text
            key={value}
            x={PAD.left - 5}
            y={y(value) + 3.5}
            textAnchor="end"
            fontSize={10}
            fill="#64748b"
          >
            {showVitalNumber(value)}
          </text>
        ))}
        {sign === 'pa' && (
          <>
            <polygon
              points={[
                ...line(row => (row.values.diastolic == null ? null : row.values.systolic)),
                ...line(row => row.values.diastolic).reverse(),
              ].join(' ')}
              fill="#94a3b8"
              opacity={0.28}
            />
            <polyline
              points={line(row => row.values.diastolic).join(' ')}
              fill="none"
              stroke={INK}
            />
            <polyline
              points={line(row => row.values.pam).join(' ')}
              fill="none"
              stroke={INK}
              strokeWidth={1.3}
              strokeDasharray="4 3"
            />
          </>
        )}
        <polyline
          points={line(row => row.values[measure]).join(' ')}
          fill="none"
          stroke={INK}
          strokeWidth={1.6}
          strokeLinejoin="round"
        />
        {points.map(({ row, value }) => {
          const cell = row.cells[sign];
          const status = visibleVitalStatus(cell?.status ?? 'neutral', colorsVisible);
          const altered = status === 'warn' || status === 'alert';
          const px = x(row.at);
          return (
            <g key={row.key}>
              <circle
                cx={px}
                cy={y(value)}
                r={altered ? 3.8 : 2.2}
                fill={VITAL_STATUS_FILL[status]}
                stroke="#fff"
              />
              {named.has(row.key) && (
                <AlertLabel
                  x={px}
                  y={y(value)}
                  width={width}
                  below={cell?.deviation === 'low'}
                  bottom={height - PAD.bottom}
                >
                  {showVitalNumber(value)}
                </AlertLabel>
              )}
            </g>
          );
        })}
        {active && (
          <line
            x1={x(active.row.at)}
            x2={x(active.row.at)}
            y1={PAD.top}
            y2={height - PAD.bottom}
            stroke="#0f766e"
          />
        )}
      </svg>
    </figure>
  );
};
