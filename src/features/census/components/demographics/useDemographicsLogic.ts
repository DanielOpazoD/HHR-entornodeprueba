import { useState, useEffect } from 'react';
import { PatientInputSchema } from '@/features/census/validation/inputSchemas';
import { useAuditContext } from '@/context/AuditContext';
import type { DemographicsModalProps, LocalDemographicsState } from './types';
import type { AdmissionOrigin } from '@/types/domain/patient';
import {
  buildLocalData,
  composeFullName,
  calculateFormattedAge,
  hasMeaningfulDemographicSubset,
  missingDemographics,
} from './utils';
import { normalizeNameSpacing } from '@/utils/legacyNameParts';
// Save structural fields only. Diagnosis and specialty use separate clinical writes.
export const useDemographicsLogic = ({
  data,
  isClinicalCribPatient = false,
  isOpen,
  bedId,
  recordDate,
  onSave,
  onClose,
  onEmptySave,
  requiresCompleteDemographics = false,
}: DemographicsModalProps) => {
  const { logPatientView } = useAuditContext();
  const [localData, setLocalData] = useState<LocalDemographicsState>(() =>
    buildLocalData(data, isClinicalCribPatient)
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && data.patientName) {
      logPatientView(bedId, data.patientName, data.rut, recordDate);
    }
  }, [isOpen, data.patientName, data.rut, bedId, recordDate, logPatientView]);

  const isProvisionalRnMode = isClinicalCribPatient && localData.identityStatus === 'provisional';

  const patientName = isProvisionalRnMode
    ? normalizeNameSpacing(localData.provisionalName)
    : composeFullName(localData.firstName, localData.lastName, localData.secondLastName);
  const displayName =
    patientName ||
    (isProvisionalRnMode
      ? 'RN provisional'
      : normalizeNameSpacing(data.patientName || '') || 'Paciente Nuevo');
  const displayRut = isProvisionalRnMode
    ? 'Sin RUT (RN provisional)'
    : localData.rut || 'RUT No especificado';
  const missingFields = requiresCompleteDemographics
    ? missingDemographics(localData, isProvisionalRnMode)
    : [];
  const requiredCompletionMessage = missingFields.length ? `Faltan ${missingFields.length}` : null;

  const handleSave = () => {
    if (requiredCompletionMessage) {
      setError(requiredCompletionMessage);
      return;
    }

    if (!hasMeaningfulDemographicSubset(localData)) {
      onEmptySave?.();
      onClose();
      return;
    }

    if (localData.birthDate) {
      const birthDateValidation = PatientInputSchema.shape.birthDate.safeParse(localData.birthDate);
      if (!birthDateValidation.success) {
        setError(birthDateValidation.error.issues[0]?.message ?? 'Fecha de nacimiento inválida.');
        return;
      }
    }

    if (isProvisionalRnMode || patientName) {
      const nameValidation = PatientInputSchema.shape.patientName.safeParse(patientName);
      if (!nameValidation.success) {
        setError(nameValidation.error.issues[0]?.message ?? 'Nombre inválido.');
        return;
      }
    }
    const identity = isProvisionalRnMode
      ? ({
          identityStatus: 'provisional',
          firstName: '',
          lastName: '',
          secondLastName: '',
          rut: '',
          documentType: 'RUT',
        } as const)
      : ({
          identityStatus: 'official',
          firstName: normalizeNameSpacing(localData.firstName),
          lastName: normalizeNameSpacing(localData.lastName),
          secondLastName: normalizeNameSpacing(localData.secondLastName),
          rut: localData.rut.trim(),
          documentType: localData.documentType,
        } as const);
    onSave({
      ...identity,
      patientName,
      birthDate: localData.birthDate,
      admissionDate: localData.admissionDate,
      admissionTime: localData.admissionTime,
      insurance: localData.insurance,
      admissionOrigin: localData.admissionOrigin as AdmissionOrigin,
      admissionOriginDetails: localData.admissionOriginDetails,
      origin: localData.origin,
      isRapanui: localData.isRapanui,
      biologicalSex: localData.biologicalSex,
      age: localData.birthDate ? calculateFormattedAge(localData.birthDate) : data.age,
    });
    onClose();
  };

  return {
    localData,
    setLocalData,
    error,
    setError,
    isProvisionalRnMode,
    displayName,
    displayRut,
    handleSave,
    missingFields,
    requiredCompletionMessage,
  };
};
