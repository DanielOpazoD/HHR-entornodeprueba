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
  title,
  className = '',
}: {
  label: string;
  value: number;
  tone?: string;
  title?: string;
  className?: string;
}) {
  const resolvedTone =
    tone ?? (value === 0 ? 'font-medium text-slate-500' : 'font-semibold text-slate-800');
  return (
    <span
      title={title}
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
  const enabledCapacity = Math.max(0, stats.serviceCapacity - stats.blockedBeds);
  const totalSlots = Math.max(1, stats.serviceCapacity);
  const occupancyPct =
    enabledCapacity > 0
      ? Math.round((stats.occupiedBeds / enabledCapacity) * 100)
      : stats.occupiedBeds > 0
        ? 100
        : 0;
  const occupiedWidthPct = Math.min(100, (stats.occupiedBeds / totalSlots) * 100);
  const blockedWidthPct = Math.min(
    Math.max(0, 100 - occupiedWidthPct),
    (stats.blockedBeds / totalSlots) * 100
  );
  const occupancyToneClass =
    stats.availableCapacity < 0 || occupancyPct >= 95
      ? 'bg-rose-500'
      : occupancyPct >= 85
        ? 'bg-amber-500'
        : 'bg-teal-600';

  return (
    <div className="census-toolbar-card @container grid grid-cols-2 min-h-[76px] self-stretch tabular-nums text-[10px] xl:text-[10.5px] leading-tight text-slate-600 rounded-lg border border-slate-200 bg-white overflow-hidden">
      <div className="census-toolbar-rows relative min-w-0 px-2 @max-[290px]:px-1.5">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 flex h-[2.5px] overflow-hidden bg-slate-100"
          aria-hidden="true"
          data-testid="census-occupancy-bar"
        >
          <span
            className={`h-full transition-all duration-300 ${occupancyToneClass}`}
            style={{ width: `${occupiedWidthPct}%` }}
          />
          {blockedWidthPct > 0 && (
            <span
              className="h-full bg-amber-300/90 transition-all duration-300"
              style={{ width: `${blockedWidthPct}%` }}
            />
          )}
        </div>
        <div
          className={heading}
          title={`Ocupación: ${stats.occupiedBeds}/${enabledCapacity} camas habilitadas (${occupancyPct}%)`}
        >
          <Bed size={13} aria-hidden="true" className="text-teal-700" />
          <span>Censo Camas</span>
          <span className="ml-auto text-[10px] font-semibold tabular-nums text-slate-400">
            {occupancyPct}%
          </span>
        </div>
        <div className={metrics}>
          <Stat
            label="Ocu."
            value={stats.occupiedBeds}
            tone="font-bold text-slate-900"
            title="Camas ocupadas"
          />
          <Stat
            label="Cap."
            value={enabledCapacity}
            tone="font-semibold text-slate-700"
            title="Capacidad habilitada"
          />
          <Stat
            label="Bloq."
            value={stats.blockedBeds}
            title="Camas bloqueadas"
            tone={
              stats.blockedBeds > 0 ? 'font-semibold text-amber-800' : 'font-medium text-slate-500'
            }
          />
          {stats.availableCapacity < 0 ? (
            <Stat
              label="Exceso"
              value={-stats.availableCapacity}
              tone="font-bold text-amber-800"
              title="Camas sobre la capacidad habilitada"
            />
          ) : (
            <Stat
              label="Lib."
              value={stats.availableCapacity}
              title="Camas disponibles"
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
              title="Cunas en uso"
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
          <Stat label="Altas" value={movements.totalDischarges} title="Altas del día" />
          <Stat label="Traslados" value={movements.totalTransfers} title="Traslados del día" />
          <Stat label="H. Diurna" value={movements.cmaCount} title="Hospitalización diurna / CMA" />
          <Stat
            label="Ingresos"
            value={movements.newAdmissions}
            title="Ingresos nuevos del día"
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
              title="Fallecidos"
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
