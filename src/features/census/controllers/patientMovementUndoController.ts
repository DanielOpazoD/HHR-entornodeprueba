import type { PatientEpisodeContract } from '@/domain/clinical-episode/clinicalEpisodeContracts';
import { tombstoneMovementsWhere } from '@/domain/movements/movementTombstonePolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CMAData, DischargeData, TransferData } from '@/types/domain/movements';
import type { PatientData } from '@/types/domain/patient';

import {
  ControllerError,
  ControllerResult,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';

export type UndoPatientMovementErrorCode =
  | 'BED_NOT_FOUND'
  | 'ORIGINAL_DATA_MISSING'
  | 'ORIGINAL_DATA_INVALID'
  | 'MAIN_BED_BLOCKED'
  | 'MAIN_BED_OCCUPIED'
  | 'MAIN_BED_EMPTY'
  | 'CLINICAL_CRIB_OCCUPIED';

export type UndoPatientMovementError = ControllerError<UndoPatientMovementErrorCode>;
export type UndoPatientMovementResult = ControllerResult<
  { updatedBed: PatientData },
  UndoPatientMovementErrorCode,
  UndoPatientMovementError
>;

interface UndoPatientMovementInput {
  bedData: PatientData | undefined;
  bedId: string;
  isNested?: boolean;
  originalData?: PatientData;
  createEmptyPatient: (bedId: string) => PatientData;
}

const isPatientSnapshot = (value: unknown): value is PatientData =>
  typeof value === 'object' && value !== null;

export const resolveUndoPatientMovement = ({
  bedData,
  bedId,
  isNested,
  originalData,
  createEmptyPatient,
}: UndoPatientMovementInput): UndoPatientMovementResult => {
  if (!bedData) {
    return failWithCode('BED_NOT_FOUND', 'No se encontró la cama asociada al movimiento.');
  }

  if (!originalData) {
    return failWithCode('ORIGINAL_DATA_MISSING', 'No existe snapshot original para restaurar.');
  }

  if (!isPatientSnapshot(originalData)) {
    return failWithCode('ORIGINAL_DATA_INVALID', 'El snapshot original del paciente es inválido.');
  }

  if (bedData.isBlocked) {
    return failWithCode('MAIN_BED_BLOCKED', 'La cama principal está bloqueada.');
  }

  if (!isNested) {
    if (bedData.patientName) {
      return failWithCode('MAIN_BED_OCCUPIED', 'La cama principal está ocupada.');
    }

    const empty = createEmptyPatient(bedId);
    return ok({
      updatedBed: {
        ...empty,
        ...originalData,
        location: originalData.location ?? bedData.location,
      },
    });
  }

  if (!bedData.patientName) {
    return failWithCode(
      'MAIN_BED_EMPTY',
      'La cama principal debe estar ocupada para restaurar una cuna RN.'
    );
  }

  if (bedData.clinicalCrib?.patientName) {
    return failWithCode('CLINICAL_CRIB_OCCUPIED', 'Ya existe una cuna RN ocupada en la cama.');
  }

  return ok({
    updatedBed: {
      ...bedData,
      clinicalCrib: originalData,
    },
  });
};

export type UndoMovementKind = 'discharge' | 'transfer';

interface UndoMovementDescriptor {
  patientName: string;
  bedName: string;
}

const dischargeErrorMessageByCode = (
  code: UndoPatientMovementErrorCode,
  descriptor: UndoMovementDescriptor
): string => {
  switch (code) {
    case 'MAIN_BED_BLOCKED':
      return `No se puede deshacer el alta de ${descriptor.patientName} porque la cama ${descriptor.bedName} está bloqueada.`;
    case 'MAIN_BED_OCCUPIED':
      return `No se puede deshacer el alta de ${descriptor.patientName} porque la cama ${descriptor.bedName} ya está ocupada por otro paciente.`;
    case 'MAIN_BED_EMPTY':
      return 'Para restaurar la cuna RN, primero debe estar ocupada la cama principal (madre/tutor).';
    case 'CLINICAL_CRIB_OCCUPIED':
      return `No se puede deshacer el alta de ${descriptor.patientName} porque ya existe una cuna RN ocupada en esta cama.`;
    case 'BED_NOT_FOUND':
      return 'No se pudo restaurar el alta porque la cama asociada ya no existe en el registro.';
    case 'ORIGINAL_DATA_MISSING':
    case 'ORIGINAL_DATA_INVALID':
      return 'No se pudo restaurar el alta porque faltan datos originales del paciente.';
    default:
      return 'No se pudo deshacer el alta.';
  }
};

const transferErrorMessageByCode = (
  code: UndoPatientMovementErrorCode,
  descriptor: UndoMovementDescriptor
): string => {
  switch (code) {
    case 'MAIN_BED_BLOCKED':
      return `No se puede deshacer el traslado de ${descriptor.patientName} porque la cama ${descriptor.bedName} está bloqueada.`;
    case 'MAIN_BED_OCCUPIED':
      return `No se puede deshacer el traslado de ${descriptor.patientName} porque la cama ${descriptor.bedName} ya está ocupada.`;
    case 'MAIN_BED_EMPTY':
      return 'Para restaurar la cuna RN, primero debe estar ocupada la cama principal.';
    case 'CLINICAL_CRIB_OCCUPIED':
      return `No se puede deshacer el traslado de ${descriptor.patientName} porque ya existe una cuna RN ocupada.`;
    case 'BED_NOT_FOUND':
      return 'No se pudo restaurar el traslado porque la cama asociada ya no existe en el registro.';
    case 'ORIGINAL_DATA_MISSING':
    case 'ORIGINAL_DATA_INVALID':
      return 'No se pudo restaurar el traslado porque faltan datos originales del paciente.';
    default:
      return 'No se pudo deshacer el traslado.';
  }
};

export const getUndoMovementErrorMessage = (
  kind: UndoMovementKind,
  code: UndoPatientMovementErrorCode,
  descriptor: UndoMovementDescriptor
): string =>
  kind === 'discharge'
    ? dischargeErrorMessageByCode(code, descriptor)
    : transferErrorMessageByCode(code, descriptor);

type MovementIdentity = Pick<
  DischargeData | TransferData | CMAData,
  'patientName' | 'rut' | 'clinicalEpisodeId'
>;
type RestoredDestination = MovementIdentity &
  (Pick<DischargeData | TransferData, 'bedId'> | Pick<CMAData, 'originalBedId'>);

const normalizeIdentityValue = (value: string | undefined): string =>
  value?.trim().toLowerCase() ?? '';

const matchesRestoredPatient = (
  movement: MovementIdentity,
  patient: PatientEpisodeContract
): boolean => {
  // Compare the first available identity pair; different known episodes never collapse.
  for (const field of ['clinicalEpisodeId', 'rut', 'patientName'] as const) {
    const left = normalizeIdentityValue(movement[field]);
    const right = normalizeIdentityValue(patient[field]);
    if (left && right) return left === right;
  }
  return false;
};

export const matchesRestoredPatientDestination = (
  movement: RestoredDestination,
  bedId: string,
  patient: PatientEpisodeContract
): boolean => {
  const sourceBedId = 'bedId' in movement ? movement.bedId : movement.originalBedId;
  return sourceBedId === bedId && matchesRestoredPatient(movement, patient);
};

interface ApplyUndoDischargeInput {
  record: DailyRecord;
  dischargeId: string;
  bedId: string;
  updatedBed: PatientData;
}

interface ApplyUndoTransferInput {
  record: DailyRecord;
  transferId: string;
  bedId: string;
  updatedBed: PatientData;
}

interface RestoredPatientDestinationInput {
  record: DailyRecord;
  bedId: string;
  updatedBed: PatientData;
  dischargeId?: string;
  transferId?: string;
  cmaId?: string;
}

export const removeRestoredPatientDestinationEntries = ({
  record,
  bedId,
  updatedBed,
  dischargeId,
  transferId,
  cmaId,
}: RestoredPatientDestinationInput): DailyRecord => ({
  ...record,
  discharges: tombstoneMovementsWhere(
    record.discharges,
    discharge =>
      discharge.id === dischargeId ||
      matchesRestoredPatientDestination(discharge, bedId, updatedBed)
  ),
  transfers: tombstoneMovementsWhere(
    record.transfers,
    transfer =>
      transfer.id === transferId || matchesRestoredPatientDestination(transfer, bedId, updatedBed)
  ),
  cma: tombstoneMovementsWhere(
    record.cma,
    item => item.id === cmaId || matchesRestoredPatientDestination(item, bedId, updatedBed)
  ),
});

export const resolveApplyUndoDischargeRecord = ({
  record,
  dischargeId,
  bedId,
  updatedBed,
}: ApplyUndoDischargeInput): DailyRecord =>
  removeRestoredPatientDestinationEntries({
    record: {
      ...record,
      beds: {
        ...record.beds,
        [bedId]: updatedBed,
      },
    },
    bedId,
    updatedBed,
    dischargeId,
  });

export const resolveApplyUndoTransferRecord = ({
  record,
  transferId,
  bedId,
  updatedBed,
}: ApplyUndoTransferInput): DailyRecord =>
  removeRestoredPatientDestinationEntries({
    record: {
      ...record,
      beds: {
        ...record.beds,
        [bedId]: updatedBed,
      },
    },
    bedId,
    updatedBed,
    transferId,
  });
