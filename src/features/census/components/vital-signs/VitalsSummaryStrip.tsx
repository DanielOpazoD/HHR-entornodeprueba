/** Latest value of every sign with its recent trend; each card opens the sign's own view. */
import React, { useState } from 'react';
import type { PatientFluidBalance } from '@/types/domain/patient';
import type { VitalsHistoryRow } from '@/features/census/controllers/vitalSignsView';
import {
  showVital,
  VITAL_DEVIATION_TEXT,
  VITAL_SIGNS,
  type VitalSignKey,
} from '@/features/census/controllers/vitalsDisplay';
import { describeVitalsAge } from '@/features/census/controllers/vitalsHistoryPeriod';
import { FluidBalanceDetail } from '../patient-row/FluidBalanceDetail';
import {
  VITAL_STATUS_CARD,
  VITAL_STATUS_FILL,
  VITAL_STATUS_TEXT,
  visibleVitalStatus,
} from '../patient-row/vitalStatusTone';
import { TextAction } from './vitalsUi';

const TREND_POINTS = 8;

const Sparkline: React.FC<{ values: number[]; fill: string }> = ({ values, fill }) => {
  const min = Math.min(...values);
  const spread = Math.max(...values) - min;
  const x = (index: number) => 3 + (index * 54) / (values.length - 1);
  const y = (value: number) => (spread ? 15 - ((value - min) / spread) * 12 : 9);
  return (
    <svg viewBox="0 0 60 18" aria-hidden="true" className="mx-auto mt-0.5 h-[18px] w-full max-w-16">
      <polyline
        points={values.map((value, index) => `${x(index)},${y(value)}`).join(' ')}
        fill="none"
        stroke="#475569"
        strokeWidth={1.6}
        strokeLinejoin="round"
      />
      <circle cx={x(values.length - 1)} cy={y(values.at(-1) ?? 0)} r={2.5} fill={fill} />
    </svg>
  );
};

const millilitres = (value: number): string =>
  value.toLocaleString('es-CL', { maximumFractionDigits: 0 });

interface VitalsSummaryStripProps {
  /** Newest first. */
  rows: VitalsHistoryRow[];
  censusDate?: string;
  fluidBalance?: PatientFluidBalance;
  colorsVisible: boolean;
  onOpenSign?: (sign: VitalSignKey) => void;
  /** Opens the balance by hours; without it the day's totals unfold here. */
  onOpenBalance?: () => void;
}

export const VitalsSummaryStrip: React.FC<VitalsSummaryStripProps> = ({
  rows,
  censusDate,
  fluidBalance,
  colorsVisible,
  onOpenSign,
  onOpenBalance,
}) => {
  const [showBalance, setShowBalance] = useState(false);
  const [latest] = rows;
  if (!latest) return null;
  const age = describeVitalsAge(latest.at, censusDate);
  const balance =
    fluidBalance &&
    (!censusDate || fluidBalance.censusDate === censusDate) &&
    fluidBalance.day.records + fluidBalance.night.records > 0
      ? fluidBalance
      : undefined;
  const net = balance
    ? balance.day.intakeMl +
      balance.night.intakeMl -
      balance.day.urineOutputMl -
      balance.night.urineOutputMl
    : 0;

  return (
    <section>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-slate-500">
        <span className="font-semibold text-slate-600">Última toma</span>
        <span className="tabular-nums">{[latest.when, age].filter(Boolean).join(' · ')}</span>
        {balance && (
          <TextAction
            className="tabular-nums sm:ml-auto"
            aria-expanded={onOpenBalance ? undefined : showBalance}
            title="Ingresos menos diuresis. No incluye otros egresos."
            onClick={onOpenBalance ?? (() => setShowBalance(value => !value))}
          >
            Ingresos − diuresis {net > 0 && '+'}
            {millilitres(net)} ml
          </TextAction>
        )}
      </div>
      {showBalance && (
        <div className="mb-1.5">
          <FluidBalanceDetail balance={balance} censusDate={censusDate} />
        </div>
      )}
      <div className="grid grid-cols-4 gap-1.5 sm:auto-cols-[minmax(0,1fr)] sm:grid-flow-col sm:grid-cols-none">
        {VITAL_SIGNS.map(sign => {
          const source = rows.find(row => row.cells[sign.key]);
          const cell = source?.cells[sign.key];
          if (!source || !cell) return null;
          const status = visibleVitalStatus(cell.status, colorsVisible);
          const trend = rows
            .map(row => row.values[sign.measure])
            .filter((value): value is number => value != null)
            .slice(0, TREND_POINTS)
            .reverse();
          // A value from an earlier control says so: it must not pass for the latest one.
          const older =
            source === latest
              ? ''
              : source.recordedDate === latest.recordedDate
                ? source.time
                : source.when.slice(0, 5);
          const spoken = `${sign.label} ${showVital(cell.value)} ${sign.unit}${
            colorsVisible && cell.deviation ? VITAL_DEVIATION_TEXT[cell.deviation] : ''
          }${older ? `, del ${source.when}` : ''}`;
          return (
            <button
              key={sign.key}
              type="button"
              disabled={!onOpenSign}
              aria-label={`${spoken}. Ver tendencia`}
              onClick={() => onOpenSign?.(sign.key)}
              className={`flex min-w-0 flex-col items-center rounded-lg border px-0.5 py-1 hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:hover:brightness-100 ${
                status === 'warn' || status === 'alert'
                  ? VITAL_STATUS_CARD[status]
                  : 'border-slate-200 bg-white'
              }`}
            >
              <span className="text-[11px] leading-tight text-slate-500">{sign.label}</span>
              <span
                className={`whitespace-nowrap text-base font-bold leading-tight tabular-nums ${
                  status === 'warn' || status === 'alert'
                    ? VITAL_STATUS_TEXT[status]
                    : 'text-slate-800'
                }`}
              >
                {showVital(cell.value)}
              </span>
              <span className="whitespace-nowrap text-[10px] leading-tight text-slate-500">
                {older ? `${sign.unit} · ${older}` : sign.unit}
              </span>
              {trend.length > 1 && <Sparkline values={trend} fill={VITAL_STATUS_FILL[status]} />}
            </button>
          );
        })}
      </div>
      {latest.observations && (
        <p className="mt-1.5 text-[12px] text-slate-600">
          <span className="font-medium text-slate-500">Observaciones:</span>{' '}
          <span>{latest.observations}</span>
        </p>
      )}
    </section>
  );
};
