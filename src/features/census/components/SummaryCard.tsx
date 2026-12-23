import React from 'react';
import type { CensusStatistics as Statistics } from '@/services/calculations/statsCalculator';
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

const Stat = React.memo(function Stat({
  label,
  value,
  tone,
  className = '',
}: {
  label: string;
  value: number;
  tone?: string;
  className?: string;
}) {
  const resolvedTone =
    tone ?? (value === 0 ? 'font-medium text-slate-500' : 'font-semibold text-slate-800');
  return (
    <span
      className={`inline-flex items-baseline justify-between gap-1 @max-[324px]:gap-0.5 whitespace-nowrap ${className}`}
    >
      <span>{label}</span>
      <strong className={resolvedTone}>{value}</strong>
    </span>
  );
});

export const CombinedSummaryCard: React.FC<SummaryCardProps> = ({
  stats,
  discharges,
  transfers,
  cmaCount,
  newAdmissions,
}) => {
  const movements = buildMovementSummaryModel(discharges, transfers, cmaCount, newAdmissions);
  const heading = 'census-toolbar-title flex items-center gap-1 text-slate-700';
  const metrics =
    'row-span-2 grid h-full auto-rows-fr grid-cols-[max-content_max-content] auto-cols-max items-center justify-between gap-y-0.5 @max-[290px]:tracking-tight';

  return (
    <div className="census-toolbar-card @container grid grid-cols-2 min-h-[76px] self-stretch tabular-nums text-[10px] xl:text-[10.5px] leading-tight text-slate-600 rounded-lg border border-slate-200 bg-white">
      <div className="census-toolbar-rows min-w-0 px-2 @max-[290px]:px-1.5">
        <div className={heading}>
          <Bed size={13} aria-hidden="true" className="text-teal-700" />
          <span>Censo Camas</span>
        </div>
        <div className={metrics}>
          <Stat label="Ocu." value={stats.occupiedBeds} tone="font-bold text-slate-900" />
          <Stat
            label="Cap."
            value={stats.serviceCapacity - stats.blockedBeds}
            tone="font-semibold text-slate-700"
          />
          <Stat
            label="Bloq."
            value={stats.blockedBeds}
            tone={
              stats.blockedBeds > 0 ? 'font-semibold text-amber-800' : 'font-medium text-slate-500'
            }
          />
          {stats.availableCapacity < 0 ? (
            <Stat label="Exceso" value={-stats.availableCapacity} tone="font-bold text-amber-800" />
          ) : (
            <Stat
              label="Lib."
              value={stats.availableCapacity}
              tone={
                stats.availableCapacity > 0
                  ? 'font-bold text-teal-800'
                  : 'font-semibold text-slate-700'
              }
            />
          )}
          {stats.totalCribsUsed > 0 && (
            <Stat
              label="Cunas"
              value={stats.totalCribsUsed}
              className="@min-[296px]:[grid-area:1/3]"
            />
          )}
        </div>
      </div>
      <div className="census-toolbar-rows min-w-0 px-2 @max-[290px]:px-1.5 border-l border-slate-100">
        <div className={`${heading} pr-5`}>
          <Activity size={13} aria-hidden="true" className="text-teal-700" />
          <span>Movimientos</span>
        </div>
        <div className={metrics}>
          <Stat label="Altas" value={movements.totalDischarges} />
          <Stat label="Traslados" value={movements.totalTransfers} />
          <Stat label="H. Diurna" value={movements.cmaCount} />
          <Stat
            label="Ingresos"
            value={movements.newAdmissions}
            tone={
              movements.newAdmissions > 0
                ? 'font-semibold text-teal-800'
                : 'font-medium text-slate-500'
            }
          />
          {movements.totalDeaths > 0 && (
            <Stat
              label="Fall."
              value={movements.totalDeaths}
              tone="font-semibold text-red-700"
              className="@min-[390px]:[grid-area:1/3]"
            />
          )}
        </div>
      </div>
    </div>
  );
};

export { CombinedSummaryCard as SummaryCard };
