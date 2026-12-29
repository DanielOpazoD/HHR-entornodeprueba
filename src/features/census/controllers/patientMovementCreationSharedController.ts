import type { PatientData } from '@/types/domain/patient';

import type { BedDefinition } from '@/types/domain/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';

import type { MovementProvenanceSeed } from '@/application/census/movementProvenancePolicy';
import type { MovementStamp } from '@/application/census/movementRowBuilder';
import { resolveMovementDisplayDate } from './censusMovementDatePresentationController';
import {
  type ControllerResult,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';

export type MovementCreationErrorCode =
  'BED_NOT_FOUND' | 'SOURCE_BED_EMPTY' | 'CRIB_STATUS_REQUIRED';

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

export interface MovementInput<TPayload> {
  record: DailyRecord;
  bedId: string;
  payload: TPayload;
  bedsCatalog: readonly BedDefinition[];
  createEmptyPatient: (bedId: string) => PatientData;
  createId?: () => string;
  provenance?: MovementProvenanceSeed;
}

export interface MovementSource {
  patient: PatientData;
  bedId: string;
  bedDef?: BedDefinition;
  stamp: MovementStamp;
  createEmptyPatient: (bedId: string) => PatientData;
  createId: () => string;
  provenance?: MovementProvenanceSeed;
}

export const buildClearedBedPatient = ({
  bedId,
  patient,
  createEmptyPatient,
}: MovementSource): PatientData => {
  const cleanPatient = createEmptyPatient(bedId);
  cleanPatient.location = patient.location;
  return cleanPatient;
};

const defaultCreateId = () => crypto.randomUUID();

export const resolveOccupiedMovementSource = ({
  record,
  bedId,
  bedsCatalog,
  payload,
  createEmptyPatient,
  createId = defaultCreateId,
  provenance,
}: MovementInput<{ movementDate?: string; time: string }>): ControllerResult<
  MovementSource,
  MovementCreationErrorCode
> => {
  const patient = record.beds[bedId];
  if (!patient) {
    return failWithCode('BED_NOT_FOUND', `No existe la cama ${bedId} en el registro actual.`);
  }
  if (!patient.patientName) {
    return failWithCode('SOURCE_BED_EMPTY', `No se puede operar una cama vacia: ${bedId}.`);
  }
  return ok({
    patient,
    bedId,
    bedDef: bedsCatalog.find(bed => bed.id === bedId),
    stamp: {
      movementDate: resolveMovementDisplayDate(record.date, payload.movementDate, payload.time),
      time: payload.time || '',
    },
    createEmptyPatient,
    createId,
    provenance,
  });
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
