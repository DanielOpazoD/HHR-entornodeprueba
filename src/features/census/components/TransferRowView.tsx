import { TransferInlineField } from './TransferInlineField';
import { EVACUATION_METHODS, RECEIVING_CENTERS } from '@/constants/clinicalMovementConstants';
import React from 'react';
import { ClipboardList } from 'lucide-react';
import {
  CensusMovementPrimaryCells,
  UNREPORTED_MOVEMENT_VALUE,
} from '@/features/census/components/CensusMovementPrimaryCells';
import { CensusMovementDateActionsCells } from '@/features/census/components/CensusMovementDateActionsCells';
import type { TransferRowViewModel } from '@/features/census/types/censusMovementRowViewModelTypes';
import { CensusMovementEpicrisisButton } from './CensusMovementEpicrisisButton';
import { MOVEMENT_ACTION_BUTTON_CLASS } from './censusMovementActionPresentation';
interface TransferRowViewProps {
  viewModel: TransferRowViewModel;
  recordDate: string;
  clinicalEpisodeId?: string;
  onSaveField?: (field: 'method' | 'center', value: string) => Promise<boolean>;
  onOpenEpicrisis?: () => void;
  onOpenPaperwork?: () => void;
}

export const TransferRowView: React.FC<TransferRowViewProps> = ({
  viewModel,
  recordDate,
  clinicalEpisodeId,
  onSaveField,
  onOpenEpicrisis,
  onOpenPaperwork,
}) => (
  <tr className="border-b border-slate-100 last:border-0 hover:bg-slate-50 print:border-slate-300">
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
    </td>
    <CensusMovementDateActionsCells
      context={viewModel}
      recordDate={recordDate}
      movementDate={viewModel.movementDate}
      movementTime={viewModel.movementTime}
      movementProvenance={viewModel.movementProvenance}
      statisticalDischargeReport={
        viewModel.movementProvenance?.source === 'gestion_camas' &&
        /^\d+$/.test(clinicalEpisodeId || '')
          ? { clinicalEpisodeId: clinicalEpisodeId || '', patientName: viewModel.patientName }
          : undefined
      }
      actions={viewModel.actions}
    >
      {onOpenPaperwork && (
        <button
          type="button"
          onClick={onOpenPaperwork}
          aria-label={`Formularios de traslado de ${viewModel.patientName}`}
          className={`${MOVEMENT_ACTION_BUTTON_CLASS} gap-1 px-2 text-[11px] font-medium`}
        >
          <ClipboardList size={12} aria-hidden="true" />
          Formularios
        </button>
      )}
      {onOpenEpicrisis && (
        <CensusMovementEpicrisisButton
          patientName={viewModel.patientName}
          onClick={onOpenEpicrisis}
        />
      )}
    </CensusMovementDateActionsCells>
  </tr>
);
