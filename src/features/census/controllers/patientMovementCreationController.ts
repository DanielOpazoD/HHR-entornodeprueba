import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { DischargeData, DischargeType, TransferData } from '@/types/domain/movements';
import type { DischargeAddCommandPayload, TransferCommandPayload } from '@/types/movements';
import { ensurePatientClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { buildMovementRow } from '@/domain/movements/movementRowBuilder';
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
  type MovementSource,
} from '@/features/census/controllers/patientMovementCreationSharedController';
import {
  getPreparedPaperworkForHospital,
  preferRecentTransferPaperwork,
} from './preTransferPaperworkController';
import { getTransferCenterLabel } from './censusTransfersTableController';
import { resolveTransferPaperworkPackSummary } from '@/features/census/services/transfer-paperwork/catalogSummary';

export type { MovementCreationErrorCode } from '@/features/census/controllers/patientMovementCreationSharedController';
export type MovementCreationError = ControllerError<MovementCreationErrorCode>;

export const buildDischargeEntries = (
  { patient, bedId, bedDef, stamp, createId, provenance }: MovementSource,
  payload: DischargeAddCommandPayload
): {
  discharges: DischargeData[];
  auditEntries: MovementAuditEntry[];
} => {
  const {
    status,
    cribStatus,
    type: dischargeType,
    typeOther: dischargeTypeOther,
    dischargeTarget: target = 'both',
  } = payload;
  const discharges: DischargeData[] = [];
  const auditEntries: MovementAuditEntry[] = [];
  const crib = patient.clinicalCrib;
  const recordDischarge = (
    person: PatientData,
    isNested: boolean,
    personStatus: DischargeData['status']
  ) => {
    const movementId = createId();
    const subtype = {
      dischargeType: personStatus === 'Vivo' ? (dischargeType as DischargeType) : undefined,
      dischargeTypeOther: dischargeType === 'Otra' ? dischargeTypeOther : undefined,
    };
    discharges.push({
      ...buildMovementRow({
        id: movementId,
        patient: person,
        bedId,
        bedDef,
        stamp,
        isNested,
        provenance,
      }),
      status: personStatus,
      ...(isNested ? {} : subtype),
    });
    auditEntries.push({
      movementId,
      bedId,
      patientName: person.patientName,
      rut: person.rut,
      status: personStatus,
      diagnosis: person.pathology,
      ...stamp,
      ...subtype,
      clinicalEpisodeId: person.clinicalEpisodeId,
    });
  };

  // When mother leaves alone, the newborn stays active in the bed, so strip clinicalCrib from
  // her undo snapshot to prevent duplicating the active newborn on undo. On a joint discharge
  // ('both'), keep clinicalCrib on the mother's snapshot and always record the newborn row too.
  const effectiveCribStatus =
    cribStatus ?? (target === 'both' && status === 'Vivo' ? 'Vivo' : undefined);
  if (target === 'mother' || target === 'both') {
    const motherForSnapshot =
      target === 'mother' && crib?.patientName?.trim()
        ? { ...patient, clinicalCrib: undefined }
        : patient;
    recordDischarge(ensurePatientClinicalEpisodeId(motherForSnapshot), false, status);
  }

  if (
    (target === 'baby' || target === 'both') &&
    crib?.patientName?.trim() &&
    effectiveCribStatus
  ) {
    recordDischarge(ensurePatientClinicalEpisodeId(crib), true, effectiveCribStatus);
  }

  return {
    discharges,
    auditEntries,
  };
};

export const resolveDischargeUpdatedBed = (
  source: MovementSource,
  target: DischargeAddCommandPayload['dischargeTarget'] = 'both'
): PatientData => {
  const { patient, bedId, createEmptyPatient } = source;
  if (target !== 'mother' && target !== 'both') return { ...patient, clinicalCrib: undefined };
  if (target === 'mother' && patient.clinicalCrib?.patientName) {
    return {
      ...createEmptyPatient(bedId),
      ...patient.clinicalCrib,
      location: patient.location,
      bedMode: 'Cuna',
      clinicalCrib: undefined,
      hasCompanionCrib: false,
    };
  }
  return buildClearedBedPatient(source);
};

export const buildTransferEntries = (
  { patient, bedId, bedDef, stamp, createId, provenance }: MovementSource,
  payload: TransferCommandPayload
): TransferData[] => {
  const {
    evacuationMethod: method,
    evacuationMethodOther: methodOther,
    receivingCenter: center,
    receivingCenterOther: centerOther,
    transferEscort: escort,
  } = payload;
  const crib = patient.clinicalCrib?.patientName ? patient.clinicalCrib : undefined;
  const pack = resolveTransferPaperworkPackSummary(
    getTransferCenterLabel({ receivingCenter: center, receivingCenterOther: centerOther })
  );
  const transferRow = (person: PatientData, isNested: boolean): TransferData => {
    const draft = pack
      ? preferRecentTransferPaperwork(
          getPreparedPaperworkForHospital(person, pack.id),
          isNested ? undefined : payload.paperwork?.[pack.id]
        )
      : undefined;
    return {
      ...buildMovementRow({
        id: createId(),
        patient: person,
        bedId,
        bedDef,
        stamp,
        isNested,
        provenance,
      }),
      evacuationMethod: method,
      ...(methodOther ? { evacuationMethodOther: methodOther } : {}),
      receivingCenter: center,
      receivingCenterOther: centerOther,
      transferEscort: escort,
      ...(pack && draft ? { paperwork: { [pack.id]: draft } } : {}),
    };
  };

  // A manual transfer undoes the mother together with her crib, so her copy keeps it.
  const transfers = [transferRow(ensurePatientClinicalEpisodeId(patient), false)];
  if (crib) transfers.push(transferRow(ensurePatientClinicalEpisodeId(crib), true));

  return transfers;
};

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
