import React, { Suspense, useState } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import clsx from 'clsx';
import {
  CensusMovementPrimaryCells,
  UNREPORTED_MOVEMENT_VALUE,
} from '@/features/census/components/CensusMovementPrimaryCells';
import { CensusMovementDateActionsCells } from '@/features/census/components/CensusMovementDateActionsCells';
import { resolveStatisticalDischargeReportAction } from '@/features/census/controllers/movementProvenancePresentationController';
import type { DischargeRowViewModel } from '@/features/census/types/censusMovementRowViewModelTypes';
import type { DischargeData } from '@/types/domain/movements';
import { MailWarning } from 'lucide-react';
import { CensusMovementEpicrisisButton } from './CensusMovementEpicrisisButton';
import { openFugaNotificationModal } from './fugaNotificationHostStore';

const LazyFugaNotificationModal = lazyWithRetry(() =>
  import('@/features/census/components/FugaNotificationModal').then(module => ({
    default: module.FugaNotificationModal,
  }))
);
interface DischargeRowViewProps {
  viewModel: DischargeRowViewModel;
  recordDate: string;
  dischargeItem?: DischargeData;
  onOpenEpicrisis?: () => void;
}

export const DischargeRowView: React.FC<DischargeRowViewProps> = ({
  viewModel,
  recordDate,
  dischargeItem,
  onOpenEpicrisis,
}) => {
  const [showFugaNotificationModal, setShowFugaNotificationModal] = useState(false);

  const isFugaDischarge = dischargeItem?.dischargeType === 'Fuga';

  return (
    <>
      <tr
        className={clsx(
          'border-b border-slate-100 last:border-0 hover:bg-slate-50 print:border-slate-300',
          viewModel.isAssociatedClinicalCrib && 'bg-sky-50/40'
        )}
      >
        <CensusMovementPrimaryCells viewModel={viewModel} showBedType={false} />
        <td className="py-1.5 px-2.5 text-xs text-slate-500">
          {viewModel.dischargeTypeLabel.trim()
            ? viewModel.dischargeTypeLabel
            : UNREPORTED_MOVEMENT_VALUE}
        </td>
        <td className="py-1.5 px-2.5">
          <span
            className={clsx(
              'inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none print:border print:border-slate-400',
              viewModel.statusBadgeClassName
            )}
          >
            {viewModel.statusLabel}
          </span>
        </td>
        <CensusMovementDateActionsCells
          context={viewModel}
          recordDate={recordDate}
          movementDate={viewModel.movementDate}
          movementTime={viewModel.movementTime}
          movementKind="discharge"
          movementProvenance={viewModel.movementProvenance}
          statisticalDischargeReport={resolveStatisticalDischargeReportAction({
            provenance: viewModel.movementProvenance,
            clinicalEpisodeId: dischargeItem?.clinicalEpisodeId,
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
          {isFugaDischarge && dischargeItem && (
            <button
              type="button"
              onClick={() => {
                if (!openFugaNotificationModal(dischargeItem, recordDate)) {
                  setShowFugaNotificationModal(true);
                }
              }}
              title="Notificar fuga por correo"
              className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100 hover:border-blue-300 transition-colors h-7"
            >
              <MailWarning size={12} />
              FUGA
            </button>
          )}
        </CensusMovementDateActionsCells>
      </tr>

      {dischargeItem && isFugaDischarge && (
        <Suspense fallback={null}>
          <LazyFugaNotificationModal
            isOpen={showFugaNotificationModal}
            onClose={() => setShowFugaNotificationModal(false)}
            dischargeItem={dischargeItem}
            recordDate={recordDate}
          />
        </Suspense>
      )}
    </>
  );
};
