/** Bars of the balance by stretch; what was recorded on one side only grows upwards from zero. */
import React, { useState } from 'react';
import {
  fluidDay,
  fluidHour,
  showMl,
  showSignedMl,
  type FluidContent,
  type FluidGrouping,
  type FluidStretch,
} from '@/features/census/controllers/fluidBalanceWindows';
import { useElementWidth } from './vitalsUi';

const INTAKE = '#0f766e';
const OUTPUT = '#94a3b8';
const TEXT = '#475569';
const PAD = { left: 44, right: 6, top: 14, bottom: 18 };
const HEIGHT = 120;

interface FluidBalanceChartProps {
  stretches: FluidStretch[];
  grouping: FluidGrouping;
  content: FluidContent;
  accumulated: boolean;
  /** Volume per hour drawn as a faint line, and how it is called. */
  reference?: { perHour: number; name: string };
  /** What the chart says in words. */
  label: string;
  /** Reading of the stretch under the cursor. */
  describe: (stretch: FluidStretch) => string;
}

export const FluidBalanceChart: React.FC<FluidBalanceChartProps> = ({
  stretches,
  grouping,
  content,
  accumulated,
  reference,
  label,
  describe,
}) => {
  const [host, width] = useElementWidth();
  const [cursor, setCursor] = useState<number | null>(null);
  const read = cursor === null ? undefined : stretches[cursor];
  const balanced = content === 'balance';
  const side = (item: FluidStretch) => item.intake ?? item.output ?? 0;
  const values = accumulated
    ? stretches.map(item => item.accumulated)
    : balanced
      ? stretches.flatMap(item => [item.intake ?? 0, -(item.output ?? 0)])
      : stretches.map(side);
  // Each stretch against its own hours: an open one is not measured with a whole night, and one with
  // volume from outside the hours read has nothing fair to be compared with.
  const expected = stretches.map(item =>
    reference && item.urineHours && item.ratedUrine === item.urine
      ? reference.perHour * item.urineHours
      : null
  );
  const high = Math.max(0, ...values, ...expected.map(value => value ?? 0));
  const low = Math.min(0, ...values);
  const plot = HEIGHT - PAD.top - PAD.bottom;
  const step = (width - PAD.left - PAD.right) / stretches.length;
  const bar = Math.max(2, Math.min(balanced ? 24 : 36, step - 3));
  const x = (index: number) => PAD.left + step * (index + 0.5);
  const y = (value: number) => PAD.top + ((high - value) / (high - low || 1)) * plot;
  const every = Math.ceil(stretches.length / Math.max(2, Math.floor((width - PAD.left) / 62)));
  // With room for it, each bar says its own volume and nobody has to read the axis.
  const named = !balanced && step >= 38;
  // With room for each one, day and night say which they are. Short stretches name their hour,
  // and the day where it changes.
  const axisLabel = ({ start, name }: FluidStretch, index: number) => {
    if (grouping === 12 && every === 1) return name;
    return grouping >= 12 || index === 0 || fluidHour(start) === '00:00'
      ? fluidDay(start)
      : fluidHour(start);
  };
  const moveTo = (clientX: number, box: DOMRect) => {
    const index = Math.floor((((clientX - box.left) / box.width) * width - PAD.left) / step);
    setCursor(Math.min(stretches.length - 1, Math.max(0, index)));
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const current = cursor ?? stretches.length;
    const next = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      Home: 0,
      End: stretches.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setCursor(Math.min(stretches.length - 1, Math.max(0, next)));
  };
  return (
    <figure ref={host as React.RefObject<HTMLElement>} className="min-w-0">
      <figcaption className="flex min-h-4 flex-wrap items-center gap-x-3 text-[11px] text-slate-500">
        {accumulated ? (
          <span>Balance acumulado, ml</span>
        ) : balanced ? (
          <>
            <span>
              <i className="mr-1 inline-block h-2 w-2.5" style={{ background: INTAKE }} />
              Ingresos
            </span>
            <span>
              <i className="mr-1 inline-block h-2 w-2.5" style={{ background: OUTPUT }} />
              Egresos
            </span>
            <span>
              <i className="mr-1 inline-block w-3 border-t-2 border-slate-900 align-middle" />
              diferencia
            </span>
          </>
        ) : (
          <span>
            {{ urine: 'Diuresis', output: 'Egresos', intake: 'Ingresos', empty: '' }[content]} por
            tramo, ml
          </span>
        )}
        {reference && expected.some(value => value !== null) && (
          <span>
            <i className="mr-1 inline-block w-3 border-t border-dashed border-slate-500 align-middle" />
            {reference.name}
          </span>
        )}
        <output className="ml-auto tabular-nums text-slate-700">{read && describe(read)}</output>
      </figcaption>
      <svg
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        tabIndex={0}
        aria-label={`${label} Flechas para recorrer los tramos.`}
        className="block h-auto w-full touch-pan-y focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
        onPointerMove={event => moveTo(event.clientX, event.currentTarget.getBoundingClientRect())}
        onPointerDown={event => moveTo(event.clientX, event.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setCursor(null)}
        onBlur={() => setCursor(null)}
        onKeyDown={onKeyDown}
      >
        {cursor !== null && (
          <rect
            x={PAD.left + step * cursor}
            y={PAD.top}
            width={step}
            height={plot}
            fill="#eef4f3"
          />
        )}
        {[...new Set([high, 0, low])].map(value => (
          <text
            key={value}
            x={PAD.left - 5}
            y={y(value) + 3.5}
            textAnchor="end"
            fontSize={10}
            fill="#64748b"
          >
            {accumulated ? showSignedMl(value) : showMl(Math.abs(value))}
          </text>
        ))}
        {expected.map(
          (value, index) =>
            value !== null && (
              <line
                key={stretches[index]!.start}
                x1={PAD.left + step * index}
                x2={PAD.left + step * (index + 1)}
                y1={y(value)}
                y2={y(value)}
                stroke="#475569"
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.6}
              />
            )
        )}
        {stretches.map((item, index) => (
          <g key={item.start}>
            {!accumulated && balanced && (
              <g opacity={item.state ? 0.55 : 1}>
                <rect
                  x={x(index) - bar / 2}
                  width={bar}
                  y={y(item.intake ?? 0)}
                  height={y(0) - y(item.intake ?? 0)}
                  fill={INTAKE}
                />
                <rect
                  x={x(index) - bar / 2}
                  width={bar}
                  y={y(0)}
                  height={y(-(item.output ?? 0)) - y(0)}
                  fill={OUTPUT}
                />
              </g>
            )}
            {!accumulated && balanced && item.records.length > 0 && (
              <line
                x1={x(index) - bar / 2 - 2}
                x2={x(index) + bar / 2 + 2}
                y1={y(item.net)}
                y2={y(item.net)}
                stroke="#0f172a"
                strokeWidth={2}
              />
            )}
            {!balanced && item.records.length > 0 && (
              <>
                <rect
                  x={x(index) - bar / 2}
                  width={bar}
                  y={y(side(item))}
                  height={y(0) - y(side(item))}
                  rx={2}
                  fill={content === 'intake' ? INTAKE : OUTPUT}
                  opacity={item.state ? 0.55 : 1}
                />
                {named && (
                  <text
                    x={x(index)}
                    y={y(side(item)) - 4}
                    textAnchor="middle"
                    fontSize={10.5}
                    fontWeight={600}
                    fill={TEXT}
                    stroke="#fff"
                    strokeWidth={3}
                    paintOrder="stroke"
                  >
                    {showMl(side(item))}
                  </text>
                )}
              </>
            )}
            {index % every === 0 && (
              <text x={x(index)} y={HEIGHT - 4} textAnchor="middle" fontSize={10} fill="#64748b">
                {axisLabel(item, index)}
              </text>
            )}
          </g>
        ))}
        <line x1={PAD.left} x2={width - PAD.right} y1={y(0)} y2={y(0)} stroke="#94a3b8" />
        {accumulated && (
          <>
            <polyline
              points={stretches
                .map((item, index) => `${x(index).toFixed(1)},${y(item.accumulated).toFixed(1)}`)
                .join(' ')}
              fill="none"
              stroke={INTAKE}
              strokeWidth={2}
              strokeLinejoin="round"
            />
            {stretches.map((item, index) => (
              <circle
                key={item.start}
                cx={x(index)}
                cy={y(item.accumulated)}
                r={stretches.length > 40 ? 2 : 3.5}
                fill={INTAKE}
                stroke="#fff"
              />
            ))}
          </>
        )}
      </svg>
    </figure>
  );
};
