import { TransferInlineField } from './TransferInlineField';
import { EVACUATION_METHODS, RECEIVING_CENTERS } from '@/constants/clinicalMovementConstants';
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
interface TransferRowViewProps {
  viewModel: TransferRowViewModel;
  recordDate: string;
  clinicalEpisodeId?: string;
  onSaveField?: (field: 'method' | 'center', value: string) => Promise<boolean>;
  onOpenEpicrisis?: () => void;
}

export const TransferRowView: React.FC<TransferRowViewProps> = ({
  viewModel,
  recordDate,
  clinicalEpisodeId,
  onSaveField,
  onOpenEpicrisis,
}) => {
  const missingFields = viewModel.missingFields ?? [];
  const hasMissingFields = missingFields.length > 0;
  return (
    <tr
      data-transfer-id={viewModel.id}
      className={clsx(
        'border-b border-slate-100 last:border-0 hover:bg-slate-50 print:border-slate-300',
        hasMissingFields && 'border-l-2 border-l-amber-400/80 print:border-l-0'
      )}
    >
      <CensusMovementPrimaryCells viewModel={viewModel} showBedType={false} />
      <td className="py-1.5 px-2.5 text-xs text-slate-600">
        {onSaveField ? (
          <TransferInlineField
            label="Medio de traslado"
            value={viewModel.evacuationMethodLabel}
            options={EVACUATION_METHODS.filter(value => value !== 'Otro')}
            onSave={value => onSaveField('method', value)}
          />
        ) : (
          viewModel.evacuationMethodLabel.trim() || UNREPORTED_MOVEMENT_VALUE
        )}
      </td>
      <td className="py-1.5 px-2.5 text-xs text-slate-600">
        <div>
          {onSaveField ? (
            <TransferInlineField
              label="Centro destino"
              value={viewModel.receivingCenterLabel}
              options={RECEIVING_CENTERS.filter(
                value => value !== 'Otro' && value !== 'Extrasistema'
              )}
              onSave={value => onSaveField('center', value)}
            />
          ) : (
            viewModel.receivingCenterLabel.trim() || UNREPORTED_MOVEMENT_VALUE
          )}
        </div>
        {viewModel.transferEscortLabel && (
          <div className="mt-0.5 text-[10px] italic text-slate-400">
            {viewModel.transferEscortLabel}
          </div>
        )}
        {hasMissingFields && (
          <div
            data-testid="transfer-incomplete-indicator"
            title={`Datos pendientes para envío de censo: ${missingFields.join(', ')}`}
            className="mt-1 inline-flex items-center gap-1 rounded border border-amber-200/90 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-800 print:hidden"
          >
            <AlertCircle size={10} aria-hidden="true" className="shrink-0" />
            <span>Falta: {missingFields.join(', ')}</span>
          </div>
        )}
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
