/** Latest value of every sign; each one opens its own view. */
import React, { useState } from 'react';
import type { PatientFluidBalance } from '@/types/domain/patient';
import { showMl, showSignedMl } from '@/features/census/controllers/fluidBalanceWindows';
import type { VitalsHistoryRow } from '@/features/census/controllers/vitalSignsView';
import {
  showVital,
  VITAL_SIGNS,
  type VitalSignKey,
} from '@/features/census/controllers/vitalsDisplay';
import { describeVitalsAge } from '@/features/census/controllers/vitalsHistoryPeriod';
import { FluidBalanceDetail } from '../patient-row/FluidBalanceDetail';
import { TextAction } from './vitalsUi';

interface VitalsSummaryStripProps {
  /** Newest first. */
  rows: VitalsHistoryRow[];
  censusDate?: string;
  fluidBalance?: PatientFluidBalance;
  onOpenSign?: (sign: VitalSignKey) => void;
  /** Opens the balance by hours; without it the day's totals unfold here. */
  onOpenBalance?: () => void;
}

export const VitalsSummaryStrip: React.FC<VitalsSummaryStripProps> = ({
  rows,
  censusDate,
  fluidBalance,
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
  const intake = balance ? balance.day.intakeMl + balance.night.intakeMl : 0;
  const urine = balance ? balance.day.urineOutputMl + balance.night.urineOutputMl : 0;
  // One side alone is not a balance: it is shown by its own name.
  const balanceText =
    intake > 0 === urine > 0
      ? `Ingresos − diuresis ${showSignedMl(intake - urine)} ml`
      : `${intake ? 'Ingresos' : 'Diuresis'} ${showMl(intake || urine)} ml`;

  return (
    <section>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-slate-500">
        <span className="font-semibold text-slate-600">Última toma</span>
        <span className="tabular-nums">{[latest.when, age].filter(Boolean).join(' · ')}</span>
        {balance && (
          <TextAction
            className="tabular-nums sm:ml-auto"
            aria-expanded={onOpenBalance ? undefined : showBalance}
            title="Totales del día del censo. No incluye otros egresos."
            onClick={onOpenBalance ?? (() => setShowBalance(value => !value))}
          >
            {balanceText}
          </TextAction>
        )}
      </div>
      {showBalance && (
        <div className="mb-1.5">
          <FluidBalanceDetail balance={balance} censusDate={censusDate} />
        </div>
      )}
      <div className="-mx-1.5 grid grid-cols-4 gap-x-1 gap-y-0.5 sm:auto-cols-[minmax(0,1fr)] sm:grid-flow-col sm:grid-cols-none">
        {VITAL_SIGNS.map(sign => {
          const source = rows.find(row => row.cells[sign.key]);
          const cell = source?.cells[sign.key];
          if (!source || !cell) return null;
          // A value from an earlier control says so: it must not pass for the latest one.
          const older =
            source === latest
              ? ''
              : source.recordedDate === latest.recordedDate
                ? source.time
                : source.when.slice(0, 5);
          const spoken = `${sign.label} ${showVital(cell.value)} ${sign.unit}${older ? `, del ${source.when}` : ''}`;
          return (
            <button
              key={sign.key}
              type="button"
              disabled={!onOpenSign}
              aria-label={`${spoken}. Ver tendencia`}
              onClick={() => onOpenSign?.(sign.key)}
              className="min-w-0 rounded-md px-1.5 py-1 text-left hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:hover:bg-transparent"
            >
              <span className="block truncate text-[11px] leading-tight text-slate-500">
                {sign.label} <small className="text-[10px]">{sign.unit}</small>
                {older && <small className="text-[10px]"> · {older}</small>}
              </span>
              <span className="block whitespace-nowrap text-[15px] font-semibold leading-tight tabular-nums text-slate-800">
                {showVital(cell.value)}
              </span>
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
