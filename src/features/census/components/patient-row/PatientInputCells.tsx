/**
 * PatientInputCells - Orchestrator component for patient data input cells
 *
 * This component composes atomic sub-components for each input field.
 * Each sub-component is independently testable and maintainable.
 */

import React, { useMemo } from 'react';
import { useDailyRecordStability } from '@/context/DailyRecordContext';
import {
  resolvePatientInputCellsLock,
  resolvePatientRutValidationError,
} from '@/features/census/controllers/patientInputCellsController';
import {
  PatientInputClinicalSection,
  PatientInputFlagsSection,
  PatientInputFlowSection,
  PatientInputIdentitySection,
  PatientInputStatusSection,
} from '@/features/census/components/patient-row/PatientInputCellSections';
import type { PatientInputSectionSharedProps } from '@/features/census/components/patient-row/patientInputSectionContracts';
import type { PatientInputCellsProps } from '@/features/census/components/patient-row/patientRowContracts';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { PatientClinicalAccess } from '@/features/census/components/patient-row/PatientClinicalAccess';

export const PatientInputCells: React.FC<PatientInputCellsProps> = ({
  data,
  parentBedId,
  currentDateString,
  isNewAdmission = false,
  isSubRow = false,
  isEmpty = false,
  onChange,
  onDemo,
  readOnly = false,
  clinicalEditingDisabled = false,
  accessProfile = 'default',
  clinicalAccess,
}) => {
  const stabilityRules = useDailyRecordStability();
  const isLocked = useMemo(
    () =>
      resolvePatientInputCellsLock({
        readOnly,
        canEditField: stabilityRules?.canEditField,
      }),
    [readOnly, stabilityRules]
  );
  const hasRutError = useMemo(
    () =>
      resolvePatientRutValidationError({
        documentType: data.documentType,
        rut: data.rut,
      }),
    [data.documentType, data.rut]
  );
  const shared = useMemo<PatientInputSectionSharedProps>(
    () => ({
      data,
      currentDateString,
      isNewAdmission,
      isSubRow,
      isEmpty,
      isLocked,
      clinicalEditingDisabled,
    }),
    [data, currentDateString, isNewAdmission, isSubRow, isEmpty, isLocked, clinicalEditingDisabled]
  );
  const specialistAccess = isSpecialistCensusAccessProfile(accessProfile);

  return (
    <>
      {/* Estado clínico primero (columna movida al lugar de "Tipo de cama"). */}
      <PatientInputStatusSection
        shared={shared}
        handleDebouncedText={onChange.textValue}
        onChange={onChange}
        accessProfile={accessProfile}
      />

      <PatientInputIdentitySection
        shared={shared}
        hasRutError={hasRutError}
        handleDebouncedText={onChange.textValue}
        onDemo={onDemo}
        onChange={onChange}
        parentBedId={parentBedId}
      />

      <td className="census-access-cell border-r border-slate-200 px-0.5 py-1 align-middle">
        {clinicalAccess && <PatientClinicalAccess {...clinicalAccess} />}
      </td>

      <PatientInputClinicalSection
        shared={shared}
        handleDebouncedText={onChange.textValue}
        onChange={onChange}
        accessProfile={accessProfile}
      />

      <PatientInputFlowSection
        shared={shared}
        handleDebouncedText={onChange.textValue}
        onChange={onChange}
        accessProfile={accessProfile}
      />

      {!specialistAccess && <PatientInputFlagsSection shared={shared} onChange={onChange} />}
    </>
  );
};
