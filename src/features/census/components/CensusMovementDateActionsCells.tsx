import React from 'react';
import { resolveMovementDateTimeDisplayValue } from '@/features/census/controllers/censusMovementDatePresentationController';
import { useCensusMovementActionsCellModel } from '@/features/census/hooks/useCensusMovementActionsCellModel';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
import type { MovementProvenance } from '@/types/domain/movements';
import { MovementProvenanceBadge } from '@/features/census/components/MovementProvenanceBadge';
import { StatisticalDischargeProvenanceBadge } from '@/features/census/components/StatisticalDischargeProvenanceBadge';
import {
  CensusMovementActionsMenu,
  type CensusMovementMenuContext,
} from './CensusMovementActionsMenu';

interface CensusMovementDateTimeCellProps {
  recordDate: string;
  movementDate?: string;
  movementTime?: string;
}

export const CensusMovementDateTimeCell: React.FC<CensusMovementDateTimeCellProps> = ({
  recordDate,
  movementDate,
  movementTime,
}) => {
  const displayValue = resolveMovementDateTimeDisplayValue(recordDate, movementDate, movementTime);

  return (
    <div className="inline-flex items-baseline justify-center gap-1 whitespace-nowrap tabular-nums leading-tight">
      <span className="text-[11px] font-semibold text-slate-700">{displayValue.timeLabel}</span>
      <span className="text-[10px] text-slate-400">{displayValue.dateLabel}</span>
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
}) => {
  const actionViewModels = useCensusMovementActionsCellModel(actions);

  return (
    <td className="py-1.5 px-2.5 print:hidden align-middle">
      <div className="flex flex-wrap items-center justify-end gap-1.5 h-full">
        <CensusMovementActionsMenu actions={actionViewModels} context={context} />
        {children}
      </div>
    </td>
  );
};

interface StatisticalDischargeReportAction {
  clinicalEpisodeId: string;
  patientName: string;
}

interface CensusMovementDateActionsCellsProps {
  context: CensusMovementMenuContext;
  recordDate: string;
  movementDate?: string;
  movementTime?: string;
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
