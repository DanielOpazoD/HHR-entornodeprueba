import type { PatientData } from '@/types/domain/patient';

import { BedDefinition } from '@/types/domain/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';

import { ControllerResult, failWithCode, ok } from '@/features/census/controllers/controllerResult';

export type MovementCreationErrorCode = 'BED_NOT_FOUND' | 'SOURCE_BED_EMPTY';

export interface MovementAuditEntry {
  movementId?: string;
  bedId: string;
  patientName: string;
  rut: string;
  status: 'Vivo' | 'Fallecido';
  diagnosis?: string;
  movementDate?: string;
  time?: string;
  dischargeType?: string;
  dischargeTypeOther?: string;
  clinicalEpisodeId?: string;
}

export const resolveMovementBedDefinition = (
  bedId: string,
  bedsCatalog: readonly BedDefinition[]
): BedDefinition | undefined => bedsCatalog.find(bed => bed.id === bedId);

export const buildClearedBedPatient = ({
  bedId,
  location,
  createEmptyPatient,
}: {
  bedId: string;
  location?: string;
  createEmptyPatient: (bedId: string) => PatientData;
}): PatientData => {
  const cleanPatient = createEmptyPatient(bedId);
  cleanPatient.location = location;
  return cleanPatient;
};

export const resolveOccupiedMovementSource = ({
  record,
  bedId,
}: {
  record: DailyRecord;
  bedId: string;
}): ControllerResult<{ patient: PatientData }, MovementCreationErrorCode> => {
  const patient = record.beds[bedId];
  if (!patient) {
    return failWithCode('BED_NOT_FOUND', `No existe la cama ${bedId} en el registro actual.`);
  }
  if (!patient.patientName) {
    return failWithCode('SOURCE_BED_EMPTY', `No se puede operar una cama vacia: ${bedId}.`);
  }
  return ok({ patient });
};

const HH_MM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const isValidHourMinute = (value: string | undefined): boolean => {
  if (!value) {
    return false;
  }

  return HH_MM_REGEX.test(value.trim());
};

export const resolveValidHourMinuteOrFallback = (
  value: string | undefined,
  fallback: string
): string => {
  if (value && isValidHourMinute(value)) {
    return value.trim();
  }

  return fallback;
};
