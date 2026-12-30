import React, { useMemo, useState } from 'react';
import { Scissors } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { SPECIALTY_OPTIONS } from '@/constants/clinicalSpecialtyConstants';
import {
  resolveAccreditedClinicalEpisodeId,
  type AccreditedEpisodeId,
} from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import type { CMAData } from '@/types/domain/movements';
import {
  formatMovementOutsideExportDayNotice,
  isCmaIncludedInCensusExportDay,
} from '@/domain/movements/movementExportDatePolicy';
import { resolveEditedMovementDateTimeValidationError } from '@/features/census/controllers/clinicalShiftCalendarController';
import { buildCmaClinicalDocumentsPatientSnapshot } from '@/features/census/controllers/movementClinicalDocumentsController';
import { MovementDateTimeField } from '@/features/census/components/movements/shared/MovementDateTimeField';
import { resolveCmaUndoButtonTitle } from '@/features/census/controllers/censusMovementTableHeaders';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
import { CensusMovementPrimaryCells } from './CensusMovementPrimaryCells';
import { CensusMovementDateActionsCells } from './CensusMovementDateActionsCells';
import { resolveStatisticalDischargeReportAction } from '@/features/census/controllers/movementProvenancePresentationController';
import { CensusMovementEpicrisisButton } from './CensusMovementEpicrisisButton';
import { DeferredHospitalizationReportsDialog } from './DeferredHospitalizationReportsDialog';
import { DeferredMovementClinicalDocumentsModal } from './DeferredMovementClinicalDocumentsModal';
import {
  resolveCmaHistoricalAdmissionDate,
  resolveMovementDocumentType,
} from '@/types/domain/movements';

interface CmaSectionRowProps {
  item: CMAData;
  recordDate: string;
  onUpdate: (id: string, updates: Partial<CMAData>) => void;
  onUndo: (item: CMAData) => Promise<void>;
  onDelete: (item: CMAData) => void | Promise<void>;
  onConvertToDischarge: (item: CMAData) => void | Promise<void>;
  onConvertToTransfer?: (item: CMAData) => void | Promise<void>;
  onMarkInvalid?: (item: CMAData, clinicalEpisodeId: AccreditedEpisodeId) => void | Promise<void>;
}

export const CmaSectionRow: React.FC<CmaSectionRowProps> = React.memo(
  ({
    item,
    recordDate,
    onUpdate,
    onUndo,
    onDelete,
    onConvertToDischarge,
    onConvertToTransfer,
    onMarkInvalid,
  }) => {
    const [showClinicalDocuments, setShowClinicalDocuments] = useState(false);
    const [showHospitalizationReports, setShowHospitalizationReports] = useState(false);
    const [showEditDialog, setShowEditDialog] = useState(false);
    const [draftMovementDate, setDraftMovementDate] = useState(item.movementDate || recordDate);
    const [draftDischargeTime, setDraftDischargeTime] = useState(item.dischargeTime || '');
    const [draftSpecialty, setDraftSpecialty] = useState(item.specialty || '');
    const [draftDiagnosis, setDraftDiagnosis] = useState(item.diagnosis || '');
    const [draftDateTimeError, setDraftDateTimeError] = useState<string | undefined>(undefined);
    const effectiveMovementDate = item.movementDate || recordDate;
    const admissionDate = resolveCmaHistoricalAdmissionDate(item);
    const clinicalDocumentsPatient = useMemo(
      () => buildCmaClinicalDocumentsPatientSnapshot(item, effectiveMovementDate),
      [effectiveMovementDate, item]
    );
    const specialtyOptions = useMemo(() => {
      const normalized = draftSpecialty.trim();
      if (!normalized || SPECIALTY_OPTIONS.some(option => option === normalized)) {
        return SPECIALTY_OPTIONS;
      }
      return [normalized, ...SPECIALTY_OPTIONS];
    }, [draftSpecialty]);
    const openEditDialog = () => {
      setDraftMovementDate(item.movementDate || recordDate);
      setDraftDischargeTime(item.dischargeTime || '');
      setDraftSpecialty(item.specialty || '');
      setDraftDiagnosis(item.diagnosis || '');
      setDraftDateTimeError(undefined);
      setShowEditDialog(true);
    };
    const invalidEpisodeId = resolveAccreditedClinicalEpisodeId(item);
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
      ...(onMarkInvalid && invalidEpisodeId
        ? [
            {
              kind: 'invalid' as const,
              title: 'Paciente no válido',
              onClick: () => void onMarkInvalid(item, invalidEpisodeId),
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
      const normalizedDate = draftMovementDate.trim();
      const validationError = normalizedDate
        ? resolveEditedMovementDateTimeValidationError({
            recordDate,
            movementDate: normalizedDate,
            movementTime: draftDischargeTime,
            allowEmptyTime: true,
          })
        : 'Ingresa una fecha válida.';
      if (validationError) {
        setDraftDateTimeError(validationError);
        return;
      }
      onUpdate(item.id, {
        movementDate: normalizedDate,
        dischargeTime: draftDischargeTime,
        specialty: draftSpecialty,
        diagnosis: draftDiagnosis,
      });
      setShowEditDialog(false);
    };
    const cmaOutsideExportDayHint =
      recordDate &&
      draftMovementDate &&
      !isCmaIncludedInCensusExportDay({ movementDate: draftMovementDate }, recordDate)
        ? formatMovementOutsideExportDayNotice(recordDate, 'registro')
        : undefined;

    return (
      <>
        <tr className="border-b border-slate-100 last:border-0 hover:bg-slate-50 print:border-slate-300">
          <CensusMovementPrimaryCells
            viewModel={{
              bedName: item.bedName || '-',
              bedType: '',
              patientName: item.patientName,
              rut: item.rut,
              admissionDate,
              diagnosis: item.diagnosis,
            }}
            showBedType={false}
          />
          <CensusMovementDateActionsCells
            context={item}
            recordDate={recordDate}
            movementDate={item.movementDate}
            movementTime={item.dischargeTime}
            movementKind="cma"
            movementProvenance={item.movementProvenance}
            statisticalDischargeReport={resolveStatisticalDischargeReportAction({
              provenance: item.movementProvenance,
              clinicalEpisodeId: item.clinicalEpisodeId,
              patientName: item.patientName,
            })}
            actions={actionViewModels}
          >
            <CensusMovementEpicrisisButton
              patientName={item.patientName}
              onClick={() => setShowHospitalizationReports(true)}
            />
          </CensusMovementDateActionsCells>
        </tr>

        {showHospitalizationReports && (
          <DeferredHospitalizationReportsDialog
            isOpen={showHospitalizationReports}
            onClose={() => setShowHospitalizationReports(false)}
            patientName={item.patientName}
            patientRun={item.rut}
            patientDocumentType={resolveMovementDocumentType(item)}
            currentEpisodeId={item.clinicalEpisodeId}
            admissionDate={admissionDate}
            censusDate={effectiveMovementDate}
          />
        )}

        <DeferredMovementClinicalDocumentsModal
          isOpen={showClinicalDocuments}
          onClose={() => setShowClinicalDocuments(false)}
          patient={clinicalDocumentsPatient}
          currentDateString={effectiveMovementDate}
          bedId={item.originalBedId || item.id}
        />

        {showEditDialog && (
          <BaseModal
            isOpen
            onClose={() => setShowEditDialog(false)}
            onConfirm={saveEditDialog}
            title={`Editar datos CMA — ${item.patientName}`}
            icon={<Scissors size={16} />}
            headerIconColor="text-teal-700"
            size="md"
          >
            <div className="space-y-3.5">
              <MovementDateTimeField
                label="Fecha y Hora de Egreso"
                dateValue={draftMovementDate}
                timeValue={draftDischargeTime}
                dateTimeError={draftDateTimeError}
                outsideExportDayHint={cmaOutsideExportDayHint}
                onDateChange={nextDate => {
                  setDraftMovementDate(nextDate);
                  setDraftDateTimeError(undefined);
                }}
                onTimeChange={nextTime => {
                  setDraftDischargeTime(nextTime);
                  setDraftDateTimeError(undefined);
                }}
              />
              <label className="block text-[11px] font-medium text-slate-600">
                Especialidad
                <select
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-800 transition-colors hover:border-slate-300"
                  value={draftSpecialty}
                  onChange={event => setDraftSpecialty(event.target.value)}
                >
                  <option value="">Sin especificar</option>
                  {specialtyOptions.map(option => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-[11px] font-medium text-slate-600">
                Diagnóstico de egreso
                <textarea
                  className="mt-1 min-h-20 w-full rounded-lg border border-slate-200 bg-white p-2.5 text-sm text-slate-700 transition-colors hover:border-slate-300"
                  value={draftDiagnosis}
                  onChange={event => setDraftDiagnosis(event.target.value)}
                />
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                className={buttonClassName('ghost')}
                onClick={() => setShowEditDialog(false)}
              >
                Cancelar
              </button>
              <button type="button" className={buttonClassName('primary')} onClick={saveEditDialog}>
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
