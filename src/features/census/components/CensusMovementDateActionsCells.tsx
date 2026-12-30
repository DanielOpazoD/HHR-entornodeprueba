import React from 'react';
import { CalendarOff } from 'lucide-react';
import {
  formatMovementOutsideExportDayNotice,
  isCmaIncludedInCensusExportDay,
  isDischargeOrTransferIncludedInCensusExportDay,
} from '@/domain/movements/movementExportDatePolicy';
import { resolveMovementDateTimeDisplayValue } from '@/features/census/controllers/censusMovementDatePresentationController';
import type { StatisticalDischargeReportAction } from '@/features/census/controllers/movementProvenancePresentationController';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
import type { MovementProvenance } from '@/types/domain/movements';
import { MovementProvenanceBadge } from '@/features/census/components/MovementProvenanceBadge';
import { StatisticalDischargeProvenanceBadge } from '@/features/census/components/StatisticalDischargeProvenanceBadge';
import {
  CensusMovementActionsMenu,
  type CensusMovementMenuContext,
} from './CensusMovementActionsMenu';

type CensusMovementKind = 'discharge' | 'transfer' | 'cma';

const resolveOutsideExportDayNotice = ({
  movementKind,
  recordDate,
  movementDate,
  movementTime,
}: {
  movementKind?: CensusMovementKind;
  recordDate: string;
  movementDate?: string;
  movementTime?: string;
}): string | undefined => {
  if (!recordDate || !movementDate?.trim()) return undefined;
  const included =
    movementKind === 'cma'
      ? isCmaIncludedInCensusExportDay({ movementDate }, recordDate)
      : isDischargeOrTransferIncludedInCensusExportDay(
          { movementDate, time: movementTime },
          recordDate
        );
  if (included) return undefined;
  const subjectLabel =
    movementKind === 'transfer' ? 'traslado' : movementKind === 'cma' ? 'registro' : 'egreso';
  return formatMovementOutsideExportDayNotice(recordDate, subjectLabel);
};

interface CensusMovementDateTimeCellProps {
  recordDate: string;
  movementDate?: string;
  movementTime?: string;
  movementKind?: CensusMovementKind;
}

export const CensusMovementDateTimeCell: React.FC<CensusMovementDateTimeCellProps> = ({
  recordDate,
  movementDate,
  movementTime,
  movementKind,
}) => {
  const displayValue = resolveMovementDateTimeDisplayValue(recordDate, movementDate, movementTime);
  const outsideExportDayNotice = resolveOutsideExportDayNotice({
    movementKind,
    recordDate,
    movementDate,
    movementTime,
  });

  return (
    <div className="inline-flex items-baseline justify-center gap-1 whitespace-nowrap tabular-nums leading-tight">
      <span className="text-[11px] font-semibold text-slate-700">{displayValue.timeLabel}</span>
      <span
        className={
          outsideExportDayNotice
            ? 'inline-flex items-center gap-0.5 text-[10px] font-medium text-amber-700'
            : 'text-[10px] text-slate-400'
        }
        title={outsideExportDayNotice}
      >
        {displayValue.dateLabel}
        {outsideExportDayNotice ? (
          <span
            data-testid="movement-outside-export-day"
            aria-label={outsideExportDayNotice}
            title={outsideExportDayNotice}
            className="inline-flex items-center text-amber-600 print:hidden"
          >
            <CalendarOff size={10} aria-hidden="true" />
          </span>
        ) : null}
      </span>
    </div>
  );
};

interface CensusMovementActionsCellProps {
  actions: CensusMovementActionDescriptor[];
  context: CensusMovementMenuContext;
  children?: React.ReactNode;
}

export const CensusMovementActionsCell: React.FC<CensusMovementActionsCellProps> = ({
  actions,
  context,
  children,
}) => (
  <td className="py-1.5 px-2.5 print:hidden align-middle">
    <div className="flex flex-wrap items-center justify-end gap-1.5 h-full">
      <CensusMovementActionsMenu actions={actions} context={context} />
      {children}
    </div>
  </td>
);

interface CensusMovementDateActionsCellsProps {
  context: CensusMovementMenuContext;
  recordDate: string;
  movementDate?: string;
  movementTime?: string;
  movementKind?: CensusMovementKind;
  movementProvenance?: MovementProvenance;
  statisticalDischargeReport?: StatisticalDischargeReportAction;
  actions: CensusMovementActionDescriptor[];
  children?: React.ReactNode;
}

export const CensusMovementDateActionsCells: React.FC<CensusMovementDateActionsCellsProps> = ({
  context,
  recordDate,
  movementDate,
  movementTime,
  movementKind,
  movementProvenance,
  statisticalDischargeReport,
  actions,
  children,
}) => (
  <>
    <td className="py-1.5 px-2.5 text-center align-middle">
      <div className="flex flex-col items-center gap-0.5">
        <CensusMovementDateTimeCell
          recordDate={recordDate}
          movementDate={movementDate}
          movementTime={movementTime}
          movementKind={movementKind}
        />
        {movementProvenance && statisticalDischargeReport ? (
          <StatisticalDischargeProvenanceBadge
            provenance={movementProvenance}
            clinicalEpisodeId={statisticalDischargeReport.clinicalEpisodeId}
            patientName={statisticalDischargeReport.patientName}
          />
        ) : (
          <MovementProvenanceBadge provenance={movementProvenance} />
        )}
      </div>
    </td>
    <CensusMovementActionsCell actions={actions} context={context}>
      {children}
    </CensusMovementActionsCell>
  </>
);
