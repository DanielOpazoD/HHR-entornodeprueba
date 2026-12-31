import React from 'react';
import clsx from 'clsx';
import { AlertCircle } from 'lucide-react';
import {
  CensusMovementPrimaryCells,
  UNREPORTED_MOVEMENT_VALUE,
} from '@/features/census/components/CensusMovementPrimaryCells';
import { CensusMovementDateActionsCells } from '@/features/census/components/CensusMovementDateActionsCells';
import { resolveStatisticalDischargeReportAction } from '@/features/census/controllers/movementProvenancePresentationController';
import type { TransferRowViewModel } from '@/features/census/types/censusMovementRowViewModelTypes';
import { CensusMovementEpicrisisButton } from './CensusMovementEpicrisisButton';

const TRANSFER_EDIT_BUTTON_CLASS =
  'rounded text-left underline decoration-slate-300 decoration-dotted underline-offset-4 transition-colors hover:text-teal-700 hover:decoration-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600/40 print:no-underline';

interface TransferRowViewProps {
  viewModel: TransferRowViewModel;
  recordDate: string;
  clinicalEpisodeId?: string;
  onEdit?: () => void;
  onOpenEpicrisis?: () => void;
}

export const TransferRowView: React.FC<TransferRowViewProps> = ({
  viewModel,
  recordDate,
  clinicalEpisodeId,
  onEdit,
  onOpenEpicrisis,
}) => {
  const missingFields = viewModel.missingFields ?? [];
  const hasMissingFields = missingFields.length > 0;
  const evacuationMethodContent =
    viewModel.evacuationMethodLabel.trim() || UNREPORTED_MOVEMENT_VALUE;
  const receivingCenterContent = viewModel.receivingCenterLabel.trim() || UNREPORTED_MOVEMENT_VALUE;

  return (
    <tr
      data-transfer-id={viewModel.id}
      className={clsx(
        'border-b border-slate-100 last:border-0 hover:bg-slate-50 print:border-slate-300',
        hasMissingFields && 'border-l-2 border-l-amber-400/80 print:border-l-0'
      )}
    >
      <CensusMovementPrimaryCells
        viewModel={viewModel}
        showBedType={false}
        onEditDiagnosis={onEdit}
        editDiagnosisLabel="Editar diagnóstico de traslado"
      />
      <td className="py-1.5 px-2.5 text-xs text-slate-600">
        {onEdit ? (
          <button
            type="button"
            onClick={onEdit}
            aria-label="Editar medio de traslado"
            className={TRANSFER_EDIT_BUTTON_CLASS}
          >
            {evacuationMethodContent}
          </button>
        ) : (
          evacuationMethodContent
        )}
      </td>
      <td className="py-1.5 px-2.5 text-xs text-slate-600">
        <div>
          {onEdit ? (
            <button
              type="button"
              onClick={onEdit}
              aria-label="Editar centro destino"
              className={TRANSFER_EDIT_BUTTON_CLASS}
            >
              {receivingCenterContent}
            </button>
          ) : (
            receivingCenterContent
          )}
        </div>
        {viewModel.transferEscortLabel && (
          <div className="mt-0.5 text-[10px] italic text-slate-400">
            {onEdit ? (
              <button
                type="button"
                onClick={onEdit}
                aria-label="Editar acompañante de traslado"
                className="rounded text-left italic underline decoration-slate-300/80 decoration-dotted underline-offset-2 transition-colors hover:text-teal-700 hover:decoration-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600/40 print:no-underline"
              >
                {viewModel.transferEscortLabel}
              </button>
            ) : (
              viewModel.transferEscortLabel
            )}
          </div>
        )}
        {hasMissingFields &&
          (onEdit ? (
            <button
              type="button"
              onClick={onEdit}
              data-testid="transfer-incomplete-indicator"
              title={`Completar datos pendientes para envío de censo: ${missingFields.join(', ')}`}
              className="mt-1 inline-flex items-center gap-1 rounded border border-amber-200/90 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-800 transition-colors hover:border-amber-300 hover:bg-amber-100/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/40 print:hidden"
            >
              <AlertCircle size={10} aria-hidden="true" className="shrink-0" />
              <span>Falta: {missingFields.join(', ')}</span>
            </button>
          ) : (
            <div
              data-testid="transfer-incomplete-indicator"
              title={`Datos pendientes para envío de censo: ${missingFields.join(', ')}`}
              className="mt-1 inline-flex items-center gap-1 rounded border border-amber-200/90 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-800 print:hidden"
            >
              <AlertCircle size={10} aria-hidden="true" className="shrink-0" />
              <span>Falta: {missingFields.join(', ')}</span>
            </div>
          ))}
      </td>
      <CensusMovementDateActionsCells
        context={viewModel}
        recordDate={recordDate}
        movementDate={viewModel.movementDate}
        movementTime={viewModel.movementTime}
        movementKind="transfer"
        movementProvenance={viewModel.movementProvenance}
        statisticalDischargeReport={resolveStatisticalDischargeReportAction({
          provenance: viewModel.movementProvenance,
          clinicalEpisodeId,
          patientName: viewModel.patientName,
        })}
        actions={viewModel.actions}
        onEditDateTime={onEdit}
        editDateTimeLabel="Editar fecha y hora de traslado"
      >
        {onOpenEpicrisis && (
          <CensusMovementEpicrisisButton
            patientName={viewModel.patientName}
            onClick={onOpenEpicrisis}
          />
        )}
      </CensusMovementDateActionsCells>
    </tr>
  );
};
