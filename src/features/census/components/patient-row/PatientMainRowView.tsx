import React, { useCallback, useMemo, useState } from 'react';
import {
  buildPatientActionSectionBinding,
  buildPatientClinicalAccessBinding,
} from '../../controllers/patientRowActionSectionBindingsController';
import { PatientBedConfig } from './PatientBedConfig';
import { PatientInputCells } from './PatientInputCells';
import { PatientMainRowActionCell } from './PatientMainRowActionCell';
import { PatientMainRowBlockedCell } from './PatientMainRowBlockedCell';
import type { PatientMainRowViewProps } from './patientRowContracts';
import { NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE } from '@/shared/census/neonatalHospitalizationPolicy';

const LazyHospitalizeNewbornModal = React.lazy(() =>
  import('./HospitalizeNewbornModal').then(module => ({
    default: module.HospitalizeNewbornModal,
  }))
);

export const PatientMainRowView: React.FC<PatientMainRowViewProps> = ({
  bed,
  data,
  currentDateString,
  style,
  readOnly,
  clinicalEditingDisabled,
  actionMenuAlign,
  isBlocked,
  isEmpty,
  hasCompanion,
  hasClinicalCrib,
  isCunaMode,
  indicators,
  mainRowViewState,
  accessProfile = 'default',
  onAction,
  onOpenDemographics,
  onOpenClinicalDocuments,
  onOpenExamRequest,
  onOpenImagingRequest,
  onOpenHistory,
  onToggleMode,
  onToggleCompanion,
  onToggleClinicalCrib,
  onUpdateClinicalCrib,
  onUpdateBlockedReason,
  onUnblockBed,
  onChange,
  isPendingClear = false,
  clinicalDocumentCount,
}) => {
  const actionSectionBinding = useMemo(
    () =>
      buildPatientActionSectionBinding({
        isBlocked,
        readOnly,
        clinicalEditingDisabled,
        actionMenuAlign,
        data,
        currentDateString,
        indicators,
        mainRowViewState,
        accessProfile,
        onAction,
        onOpenDemographics,
        onOpenClinicalDocuments,
        onOpenExamRequest,
        onOpenImagingRequest,
        onOpenHistory,
        clinicalDocumentCount,
      }),
    [
      accessProfile,
      actionMenuAlign,
      clinicalDocumentCount,
      clinicalEditingDisabled,
      currentDateString,
      data,
      indicators,
      isBlocked,
      mainRowViewState,
      onAction,
      onOpenClinicalDocuments,
      onOpenDemographics,
      onOpenExamRequest,
      onOpenHistory,
      onOpenImagingRequest,
      readOnly,
    ]
  );

  const clinicalAccess = useMemo(
    () => buildPatientClinicalAccessBinding(actionSectionBinding),
    [actionSectionBinding]
  );

  const [showHospitalizeModal, setShowHospitalizeModal] = useState(false);

  const handleDismissCmaBedReminder = useCallback(async () => {
    if (!data.bedReview?.fromBedId) return;
    const { fromBedId: _cleared, ...remainingReview } = data.bedReview;
    await onChange.multiple({ bedReview: remainingReview });
  }, [data.bedReview, onChange]);

  const handleDismissNeonatalBedReminder = useCallback(async () => {
    if (data.bedReview?.evidence !== NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE) return;
    await onChange.multiple({ bedReview: undefined });
  }, [data.bedReview, onChange]);

  const clinicalStatusTone =
    data.status === 'Grave' ? 'grave' : data.status === 'De cuidado' ? 'cuidado' : undefined;

  return (
    <>
      <tr
        className={`${mainRowViewState.rowClassName} group/patient-row ${isPendingClear ? 'bg-amber-50/70 opacity-75' : ''}`}
        style={style}
        data-testid="patient-row"
        data-bed-id={bed.id}
        data-clinical-status={clinicalStatusTone}
        data-clear-pending={isPendingClear || undefined}
        aria-busy={isPendingClear}
      >
        <PatientMainRowActionCell {...actionSectionBinding} isPendingClear={isPendingClear} />

        <PatientBedConfig
          bed={bed}
          data={data}
          currentDateString={currentDateString}
          isBlocked={isBlocked}
          hasCompanion={hasCompanion}
          hasClinicalCrib={hasClinicalCrib}
          isCunaMode={isCunaMode}
          onToggleMode={onToggleMode}
          onToggleCompanion={onToggleCompanion}
          onToggleClinicalCrib={onToggleClinicalCrib}
          onUpdateClinicalCrib={onUpdateClinicalCrib}
          onDismissCmaBedReminder={
            data.bedReview?.fromBedId?.startsWith('CMA_') ? handleDismissCmaBedReminder : undefined
          }
          onDismissNeonatalBedReminder={
            data.bedReview?.evidence === NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE
              ? handleDismissNeonatalBedReminder
              : undefined
          }
          onHospitalizeNewborn={
            isCunaMode && !readOnly && !clinicalEditingDisabled && Boolean(data.patientName?.trim())
              ? () => setShowHospitalizeModal(true)
              : undefined
          }
          readOnly={readOnly || clinicalEditingDisabled}
          align={actionMenuAlign}
        />

        {/* Columna "Tipo de cama" oculta (rediseño 2026): el estado clínico ocupa ahora este lugar,
            renderizado como primera celda de PatientInputCells. */}

        {mainRowViewState.showBlockedContent ? (
          <PatientMainRowBlockedCell
            bedName={bed.name}
            blockedReason={data.blockedReason}
            accessProfile={accessProfile}
            canEdit={!readOnly && !clinicalEditingDisabled && !isPendingClear}
            onUpdateBlockedReason={onUpdateBlockedReason}
            onUnblockBed={onUnblockBed}
          />
        ) : (
          <PatientInputCells
            data={data}
            currentDateString={currentDateString}
            isNewAdmission={indicators.isNewAdmission}
            isEmpty={isEmpty}
            onChange={onChange}
            onDemo={onOpenDemographics}
            readOnly={readOnly}
            clinicalEditingDisabled={clinicalEditingDisabled}
            accessProfile={accessProfile}
            clinicalAccess={clinicalAccess}
          />
        )}
      </tr>
      {showHospitalizeModal && (
        <React.Suspense fallback={null}>
          <LazyHospitalizeNewbornModal
            isOpen={showHospitalizeModal}
            onClose={() => setShowHospitalizeModal(false)}
            patient={data}
            sourceBedId={bed.id}
            isNestedCrib={false}
            censusDate={currentDateString}
            onSaveStandalone={onChange.multiple}
          />
        </React.Suspense>
      )}
    </>
  );
};
