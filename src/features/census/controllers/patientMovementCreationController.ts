import type { DailyRecord } from '@/types/domain/dailyRecord';

import type { DischargeAddCommandPayload, TransferCommandPayload } from '@/types/movements';
import {
  ControllerError,
  ControllerResult,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';
import {
  resolveOccupiedMovementSource,
  buildClearedBedPatient,
  type MovementInput,
  type MovementAuditEntry,
  type MovementCreationErrorCode,
} from '@/features/census/controllers/patientMovementCreationSharedController';
import {
  buildDischargeEntries,
  resolveDischargeUpdatedBed,
} from '@/features/census/controllers/patientMovementDischargeMutationController';
import { buildTransferEntries } from '@/features/census/controllers/patientMovementTransferMutationController';

export type { MovementCreationErrorCode } from '@/features/census/controllers/patientMovementCreationSharedController';
export type MovementCreationError = ControllerError<MovementCreationErrorCode>;

type AddDischargeMovementResult = ControllerResult<
  { updatedRecord: DailyRecord; auditEntries: MovementAuditEntry[] },
  MovementCreationErrorCode,
  MovementCreationError
>;

type AddTransferMovementResult = ControllerResult<
  {
    updatedRecord: DailyRecord;
    auditEntry: { bedId: string; patientName: string; rut: string; receivingCenter: string };
  },
  MovementCreationErrorCode,
  MovementCreationError
>;

export const resolveAddDischargeMovement = (
  input: MovementInput<DischargeAddCommandPayload>
): AddDischargeMovementResult => {
  const source = resolveOccupiedMovementSource(input);
  if (!source.ok) return source;

  const { record, bedId, payload } = input;
  const target = payload.dischargeTarget ?? 'both';
  if (
    (target === 'both' || target === 'baby') &&
    source.value.patient.clinicalCrib?.patientName?.trim() &&
    !payload.cribStatus &&
    (target === 'baby' || payload.status === 'Fallecido')
  ) {
    return failWithCode(
      'CRIB_STATUS_REQUIRED',
      'Indica el estado de egreso de la cuna RN antes de registrar el alta.'
    );
  }
  const { discharges, auditEntries } = buildDischargeEntries(source.value, payload);
  return ok({
    updatedRecord: {
      ...record,
      beds: {
        ...record.beds,
        [bedId]: resolveDischargeUpdatedBed(source.value, payload.dischargeTarget),
      },
      discharges: [...(record.discharges || []), ...discharges],
    },
    auditEntries,
  });
};

export const resolveAddTransferMovement = (
  input: MovementInput<TransferCommandPayload>
): AddTransferMovementResult => {
  const source = resolveOccupiedMovementSource(input);
  if (!source.ok) return source;

  const { record, bedId, payload } = input;
  const { patient } = source.value;
  const transfers = buildTransferEntries(source.value, payload);
  return ok({
    updatedRecord: {
      ...record,
      beds: { ...record.beds, [bedId]: buildClearedBedPatient(source.value) },
      transfers: [...(record.transfers || []), ...transfers],
    },
    auditEntry: {
      bedId,
      patientName: patient.patientName,
      rut: patient.rut,
      receivingCenter: payload.receivingCenter,
    },
  });
};
