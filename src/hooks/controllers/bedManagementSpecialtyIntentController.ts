import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { BedAction } from '@/hooks/contracts/bedManagementActionContracts';
import type { SpecialtyManualIntent } from '@/types/domain/specialtyDecision';
import type { PatientData } from '@/types/domain/patient';

const currentSpecialtyDecision = (patient: PatientData | undefined) => {
  const decision = patient?.specialtyAssignment;
  return patient?.clinicalEpisodeId &&
    decision?.schemaVersion === 3 &&
    decision.episodeId === patient.clinicalEpisodeId &&
    typeof decision.decisionId === 'string' &&
    decision.decisionId.trim() &&
    /^\d{4}-\d{2}-\d{2}$/.test(decision.recordDate)
    ? decision
    : null;
};

// null bloquea la edición completa antes de cualquier escritura. Un parche
// sin intención de especialidad sigue el guardado habitual.
export const resolveSpecialtyEdit = (
  action: BedAction,
  record: DailyRecord,
  patch: DailyRecordPatch
): { patch: DailyRecordPatch; specialtyIntent: SpecialtyManualIntent | null } | null => {
  const ordinary = { patch, specialtyIntent: null };
  if ('field' in action) {
    if (action.field !== 'specialty') return ordinary;
  } else if (
    !('fields' in action) ||
    !Object.prototype.hasOwnProperty.call(action.fields, 'specialty')
  ) {
    return ordinary;
  }

  const { bedId } = action;
  const crib =
    action.type === 'UPDATE_CLINICAL_CRIB' || action.type === 'UPDATE_CLINICAL_CRIB_MULTIPLE';
  const path = crib ? `beds.${bedId}.clinicalCrib.specialty` : `beds.${bedId}.specialty`;
  const hasSpecialty = Object.prototype.hasOwnProperty.call(patch, path);
  // El formulario completo puede reenviar una especialidad que no cambió.
  if ('fields' in action && !hasSpecialty) return ordinary;

  const value = 'field' in action ? action.value : action.fields.specialty;
  const patient = crib ? record.beds[bedId]?.clinicalCrib : record.beds[bedId];
  if (typeof value !== 'string' || !patient?.clinicalEpisodeId)
    return hasSpecialty ? null : ordinary;
  const decision = currentSpecialtyDecision(patient);
  if (decision?.source === 'manual' && value === patient.specialty)
    return hasSpecialty ? null : ordinary;

  // La confirmación remota solo admite la especialidad. Así quedan fuera
  // también los cambios simultáneos de episodio y de identidad.
  const count = Object.keys(patch).length;
  if (count && (count !== 1 || !hasSpecialty)) return null;
  if (!count && value === '' && decision?.source === 'manual') return null;
  return {
    patch: count ? patch : ({ [path]: value } as DailyRecordPatch),
    specialtyIntent: {
      kind: 'manual',
      bedId,
      target: crib ? 'clinicalCrib' : 'bed',
      episodeId: patient.clinicalEpisodeId,
      value,
      expectedDecisionId: decision?.decisionId ?? null,
    },
  };
};
