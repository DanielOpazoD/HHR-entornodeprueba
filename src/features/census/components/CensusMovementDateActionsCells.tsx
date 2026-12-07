import React from 'react';
import { Clock3 } from 'lucide-react';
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
    <div className="flex flex-col items-center">
      <div className="min-w-20 px-1 py-0.5 tabular-nums">
        <div className="flex items-center justify-center gap-1 text-[12px] font-semibold text-slate-700 leading-tight">
          <span>{displayValue.timeLabel}</span>
          <Clock3 size={11} className="text-slate-500" />
        </div>
        <div className="text-[10px] text-slate-500 leading-tight">({displayValue.dateLabel})</div>
      </div>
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
    <td className="p-2 print:hidden align-middle">
      <div className="flex flex-wrap items-center justify-end gap-2 h-full">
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
    <td className="p-2 text-center align-middle">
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
    </td>
    <CensusMovementActionsCell actions={actions} context={context}>
      {children}
    </CensusMovementActionsCell>
  </>
);
