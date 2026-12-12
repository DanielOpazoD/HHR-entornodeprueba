import React from 'react';
import type { Statistics } from '@/features/census/types/statistics';
import { DischargeData, TransferData } from '@/types/domain/movements';
import { Activity, Bed } from 'lucide-react';
import { getStatisticalDischarges } from '@/domain/movements/movementTombstonePolicy';

const buildMovementSummaryModel = (
  discharges: DischargeData[] = [],
  transfers: TransferData[] = [],
  cmaCount: number = 0,
  newAdmissions: number = 0
) => {
  const statisticalDischarges = getStatisticalDischarges(discharges);
  return {
    totalDeaths: statisticalDischarges.filter(discharge => discharge.status === 'Fallecido').length,
    totalDischarges: statisticalDischarges.filter(discharge => discharge.status === 'Vivo').length,
    totalTransfers: transfers.length,
    cmaCount,
    newAdmissions,
  };
};

interface SummaryCardProps {
  stats: Statistics;
  discharges?: DischargeData[];
  transfers?: TransferData[];
  cmaCount?: number;
  newAdmissions?: number;
}

const Stat = ({
  label,
  value,
  tone = 'text-slate-800',
}: {
  label: string;
  value: number;
  tone?: string;
}) => (
  <span className="inline-flex items-baseline gap-0.5 xl:gap-1 whitespace-nowrap">
    <span>{label}</span>
    <strong className={`text-[11px] xl:text-xs font-semibold ${tone}`}>{value}</strong>
  </span>
);

export const CombinedSummaryCard: React.FC<SummaryCardProps> = ({
  stats,
  discharges,
  transfers,
  cmaCount,
  newAdmissions,
}) => {
  const movements = buildMovementSummaryModel(discharges, transfers, cmaCount, newAdmissions);
  const section = 'flex min-w-0 flex-col justify-between gap-0.5';
  const heading =
    'flex items-center gap-1 pb-0.5 border-b border-slate-100 font-semibold text-xs text-slate-800';
  const row = 'flex flex-wrap items-baseline gap-x-1 xl:gap-x-1.5 2xl:gap-x-3';

  return (
    <div className="census-toolbar-card flex min-h-[76px] self-stretch tabular-nums text-[10px] 2xl:text-[11px] leading-4 text-slate-600 rounded-lg border border-slate-200 bg-white px-2.5 py-1">
      <div className={`${section} flex-[1.05] pr-1.5`}>
        <div className={heading}>
          <Bed size={13} aria-hidden="true" className="text-teal-700" />
          <span>Censo Camas</span>
        </div>
        <div className={row}>
          <Stat label="Ocu." value={stats.occupiedBeds} />
          <Stat label="Cap." value={stats.serviceCapacity - stats.blockedBeds} />
        </div>
        <div className={row}>
          <Stat
            label="Bloq."
            value={stats.blockedBeds}
            tone={stats.blockedBeds ? 'text-amber-800' : undefined}
          />
          {stats.availableCapacity < 0 ? (
            <Stat label="Exceso" value={-stats.availableCapacity} tone="text-amber-800" />
          ) : (
            <Stat label="Lib." value={stats.availableCapacity} tone="text-teal-800" />
          )}
          <Stat label="Cunas" value={stats.totalCribsUsed} />
        </div>
      </div>
      <div className={`${section} flex-1 pl-2 border-l border-slate-200`}>
        <div className={`${heading} pr-5`}>
          <Activity size={13} aria-hidden="true" className="text-teal-700" />
          <span>Movimientos</span>
        </div>
        <div className={row}>
          <Stat label="Altas" value={movements.totalDischarges} />
          <Stat label="Traslados" value={movements.totalTransfers} />
        </div>
        <div className={row}>
          <Stat label="H.Diurna" value={movements.cmaCount} />
          <Stat label="Ingresos" value={movements.newAdmissions} tone="text-teal-800" />
          {movements.totalDeaths > 0 && (
            <Stat label="Fall." value={movements.totalDeaths} tone="text-red-700" />
          )}
        </div>
      </div>
    </div>
  );
};

export { CombinedSummaryCard as SummaryCard };
