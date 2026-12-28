import React, { Suspense, useMemo, useState } from 'react';
import { Scissors } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { Time24Input } from '@/components/ui/Time24Input';
import { createPortal } from 'react-dom';

import type { CMAData } from '@/types/domain/movements';
import { CensusMovementActionsMenu } from '@/features/census/components/CensusMovementActionsMenu';
import { CMA_INTERVENTION_TYPES } from '@/features/census/controllers/censusCmaController';
import { buildCmaClinicalDocumentsPatientSnapshot } from '@/features/census/controllers/movementClinicalDocumentsController';
import { resolveCmaUndoButtonTitle } from '@/features/census/controllers/censusMovementTableHeaders';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
import { MovementProvenanceBadge } from '@/features/census/components/MovementProvenanceBadge';
import { CensusMovementPatientIdentity } from './CensusMovementPatientIdentity';
import { UNREPORTED_MOVEMENT_VALUE } from './CensusMovementPrimaryCells';
import { CensusMovementEpicrisisButton } from './CensusMovementEpicrisisButton';
import { DeferredHospitalizationReportsDialog } from './DeferredHospitalizationReportsDialog';
import {
  resolveCmaHistoricalAdmissionDate,
  resolveMovementDocumentType,
} from '@/types/domain/movements';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';

const LazyClinicalDocumentsModal = lazyWithRetry(() =>
  import('@/features/clinical-documents').then(module => ({
    default: module.ClinicalDocumentsModal,
  }))
);

interface CmaSectionRowProps {
  item: CMAData;
  recordDate: string;
  onUpdate: (id: string, updates: Partial<CMAData>) => void;
  onUndo: (item: CMAData) => Promise<void>;
  onDelete: (item: CMAData) => void | Promise<void>;
  onConvertToDischarge: (item: CMAData) => void | Promise<void>;
  onConvertToTransfer?: (item: CMAData) => void | Promise<void>;
}

export const CmaSectionRow: React.FC<CmaSectionRowProps> = React.memo(
  ({ item, recordDate, onUpdate, onUndo, onDelete, onConvertToDischarge, onConvertToTransfer }) => {
    const [showClinicalDocuments, setShowClinicalDocuments] = useState(false);
    const [showHospitalizationReports, setShowHospitalizationReports] = useState(false);
    const [showEditDialog, setShowEditDialog] = useState(false);
    const [draftInterventionType, setDraftInterventionType] = useState(item.interventionType);
    const [draftDischargeTime, setDraftDischargeTime] = useState(item.dischargeTime || '');
    const [draftDiagnosis, setDraftDiagnosis] = useState(item.diagnosis || '');
    const clinicalDocumentsPatient = useMemo(
      () => buildCmaClinicalDocumentsPatientSnapshot(item, recordDate),
      [item, recordDate]
    );
    const openEditDialog = () => {
      setDraftInterventionType(item.interventionType);
      setDraftDischargeTime(item.dischargeTime || '');
      setDraftDiagnosis(item.diagnosis || '');
      setShowEditDialog(true);
    };
    const actionViewModels: CensusMovementActionDescriptor[] = [
      {
        kind: 'undo',
        title: resolveCmaUndoButtonTitle(item),
        onClick: () => void onUndo(item),
      },
      {
        kind: 'viewDocuments',
        title: 'Documentos clínicos',
        onClick: () => setShowClinicalDocuments(true),
      },
      {
        kind: 'edit',
        title: 'Editar datos CMA',
        onClick: openEditDialog,
      },
      {
        kind: 'convert',
        title: 'Convertir a alta domicilio',
        onClick: () => void onConvertToDischarge(item),
      },
      ...(onConvertToTransfer
        ? [
            {
              kind: 'convert' as const,
              title: 'Convertir a traslado',
              onClick: () => void onConvertToTransfer(item),
            },
          ]
        : []),
      {
        kind: 'delete',
        title: 'Eliminar registro',
        onClick: () => void onDelete(item),
      },
    ];

    const saveEditDialog = () => {
      onUpdate(item.id, {
        interventionType: draftInterventionType,
        dischargeTime: draftDischargeTime,
        diagnosis: draftDiagnosis,
      });
      setShowEditDialog(false);
    };

    return (
      <>
        <tr className="hover:bg-slate-50 group border-b border-slate-100 last:border-0">
          <td className="py-1.5 px-2.5">
            <span className="text-xs font-medium text-slate-700">{item.bedName || '-'}</span>
          </td>
          <td className="py-1.5 px-2.5">
            <select
              className="h-7 w-full rounded border border-slate-200 bg-white px-1.5 text-xs text-slate-600 transition-colors hover:border-slate-300"
              value={item.interventionType || 'Cirugía Mayor Ambulatoria'}
              onChange={event =>
                onUpdate(item.id, {
                  interventionType: event.target.value as CMAData['interventionType'],
                })
              }
            >
              {CMA_INTERVENTION_TYPES.map(option => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </td>
          <CensusMovementPatientIdentity
            name={item.patientName}
            identifier={item.rut}
            admissionDate={resolveCmaHistoricalAdmissionDate(item)}
          />
          <td className="py-1.5 px-2.5">
            <span className="text-xs text-slate-600">
              {item.diagnosis.trim() ? item.diagnosis : UNREPORTED_MOVEMENT_VALUE}
            </span>
          </td>
          <td className="py-1.5 px-2.5 text-center">
            <div className="flex flex-col items-center gap-0.5">
              <div className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
                <Time24Input
                  aria-label="Hora de egreso CMA"
                  className="h-6 w-[62px] rounded border border-slate-200 bg-slate-50 px-1.5 py-0 text-center text-[11px] font-semibold tabular-nums text-slate-700"
                  value={item.dischargeTime || ''}
                  onValueChange={dischargeTime => onUpdate(item.id, { dischargeTime })}
                />
                <span className="text-[10px] tabular-nums text-slate-400">
                  {formatDateDDMMYYYY(recordDate)}
                </span>
              </div>
              <MovementProvenanceBadge provenance={item.movementProvenance} />
            </div>
          </td>
          <td className="py-1.5 px-2.5 text-right print:hidden">
            <div className="flex items-center justify-end gap-1.5">
              <CensusMovementActionsMenu actions={actionViewModels} context={item} />
              <CensusMovementEpicrisisButton
                patientName={item.patientName}
                onClick={() => setShowHospitalizationReports(true)}
              />
            </div>
          </td>
        </tr>

        {showHospitalizationReports && (
          <DeferredHospitalizationReportsDialog
            isOpen={showHospitalizationReports}
            onClose={() => setShowHospitalizationReports(false)}
            patientName={item.patientName}
            patientRun={item.rut}
            patientDocumentType={resolveMovementDocumentType(item)}
            currentEpisodeId={item.clinicalEpisodeId}
            admissionDate={resolveCmaHistoricalAdmissionDate(item)}
            censusDate={recordDate}
          />
        )}

        {showClinicalDocuments &&
          createPortal(
            <Suspense fallback={null}>
              <LazyClinicalDocumentsModal
                isOpen={showClinicalDocuments}
                onClose={() => setShowClinicalDocuments(false)}
                patient={clinicalDocumentsPatient}
                currentDateString={recordDate}
                bedId={item.originalBedId || item.id}
              />
            </Suspense>,
            document.body
          )}

        {showEditDialog && (
          <BaseModal
            isOpen
            onClose={() => setShowEditDialog(false)}
            title={`Editar datos CMA — ${item.patientName}`}
            icon={<Scissors size={16} />}
            size="sm"
          >
            <div className="space-y-3">
              <label className="block text-xs font-medium text-slate-600">
                Tipo
                <select
                  className="mt-1 w-full rounded border border-slate-200 bg-white p-2 text-sm"
                  value={draftInterventionType}
                  onChange={event =>
                    setDraftInterventionType(event.target.value as CMAData['interventionType'])
                  }
                >
                  {CMA_INTERVENTION_TYPES.map(option => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-600">
                Hora egreso
                <Time24Input
                  className="mt-1 w-full rounded border border-slate-200 p-2 text-sm tabular-nums"
                  value={draftDischargeTime}
                  onValueChange={setDraftDischargeTime}
                />
              </label>
              <label className="block text-xs font-medium text-slate-600">
                Diagnóstico de egreso
                <textarea
                  className="mt-1 min-h-20 w-full rounded border border-slate-200 p-2 text-sm text-slate-700"
                  value={draftDiagnosis}
                  onChange={event => setDraftDiagnosis(event.target.value)}
                />
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className="rounded border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                onClick={() => setShowEditDialog(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="rounded bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-700"
                onClick={saveEditDialog}
              >
                Guardar
              </button>
            </div>
          </BaseModal>
        )}
      </>
    );
  }
);

CmaSectionRow.displayName = 'CmaSectionRow';
