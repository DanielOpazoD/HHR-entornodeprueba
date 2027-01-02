import {
  loadExecuteWriteAuditEvent,
  type WriteAuditEvent,
} from '@/application/audit/writeAuditEventUseCaseLoader';
import { isAnonymousActor } from '@/domain/audit/auditActorPolicy';
import { resolveClinicalEpisodeIdForAdmission } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { PartialUpdateDailyRecordOptions } from '@/services/repositories/contracts/dailyRecordCommands';
import {
  isDailyRecordWriteRejectedResult,
  toDailyRecordWriteError,
  type DailyRecordWriteResult,
} from '@/services/repositories/contracts/dailyRecordResults';
import { updatePartialDetailed } from '@/services/repositories/dailyRecordRepositoryWriteService';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import {
  createApplicationDegraded,
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import type { EloisaManualImportAudit } from '@/shared/contracts/eloisaManualImport';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { DeviceDetails, DeviceInstance } from '@/types/domain/devices';
import type { PatientData } from '@/types/domain/patient';
import { hasMeaningfulPatientIdentity } from '@/utils/patientDocumentIdentity';

export interface EloisaManualAdmissionSource {
  method: 'eloisa_manual_code';
  capturedAt: string;
  formatVersion: 1 | 2;
  encounterId: string;
  encounterRoute?: 'medical' | 'nurse';
}

export interface AdmitPatientInput {
  bedId: string;
  patientName: string;
  rut: string;
  pathology?: string;
  admissionDate: string;
  admissionTime?: string;
  firstName?: string;
  lastName?: string;
  secondLastName?: string;
  birthDate?: string;
  biologicalSex?: 'Masculino' | 'Femenino' | 'Indeterminado';
  devices?: string[];
  deviceDetails?: DeviceDetails;
  deviceInstanceHistory?: DeviceInstance[];
  clinicalEpisodeId?: string;
  eloisaManualAdmissionSource?: EloisaManualAdmissionSource;
  eloisaManualImportAudit?: EloisaManualImportAudit;
  baseRecord?: DailyRecord | null;
  recordDate: string;
  /** uid / email of the authenticated actor performing the admission. */
  actor: string;
}

export interface AdmittedPatientSnapshot {
  bedId: string;
  patientName: string;
  rut: string;
  admissionDate: string;
  clinicalEpisodeId: string;
  recordDate: string;
}

export type AdmitPatientPersistenceFn = (
  date: string,
  patch: DailyRecordPatch,
  options: PartialUpdateDailyRecordOptions
) => Promise<void | DailyRecordWriteResult>;

export interface AdmitPatientCommandDependencies {
  persist?: AdmitPatientPersistenceFn;
  writeAuditEvent?: WriteAuditEvent;
  createClinicalEpisodeId?: () => string;
  now?: () => Date;
}

export type AdmitPatientOutcome = ApplicationOutcome<AdmittedPatientSnapshot | null>;

export type AdmitPatientValidation =
  { ok: true } | { ok: false; field: keyof AdmitPatientInput; message: string };

export const validateAdmitPatientInput = (input: AdmitPatientInput): AdmitPatientValidation => {
  if (!input.bedId.trim()) return { ok: false, field: 'bedId', message: 'bedId es requerido' };
  if (!input.patientName.trim())
    return { ok: false, field: 'patientName', message: 'patientName es requerido' };
  if (!input.rut.trim()) return { ok: false, field: 'rut', message: 'rut es requerido' };
  if (!input.admissionDate.trim())
    return { ok: false, field: 'admissionDate', message: 'admissionDate es requerido' };
  if (!input.recordDate.trim())
    return { ok: false, field: 'recordDate', message: 'recordDate es requerido' };
  return { ok: true };
};

const buildManualEloisaAdmissionPatient = (input: AdmitPatientInput) => {
  const emptyPatient = createEmptyPatient(input.bedId);
  const currentBed = input.baseRecord?.beds?.[input.bedId];
  return {
    ...emptyPatient,
    bedName: currentBed?.bedName,
    location: currentBed?.location ?? emptyPatient.location,
    bedMode: currentBed?.bedMode ?? emptyPatient.bedMode,
    isBlocked: currentBed?.isBlocked ?? emptyPatient.isBlocked,
    blockedReason: currentBed?.blockedReason ?? emptyPatient.blockedReason,
    patientName: input.patientName,
    firstName: input.firstName ?? '',
    lastName: input.lastName ?? '',
    secondLastName: input.secondLastName ?? '',
    rut: input.rut,
    birthDate: input.birthDate ?? '',
    biologicalSex: input.biologicalSex ?? 'Indeterminado',
    pathology: input.pathology ?? '',
    admissionDate: input.admissionDate,
    admissionTime: input.admissionTime ?? '',
    devices: input.devices ?? [],
    deviceDetails: input.deviceDetails ?? {},
    deviceInstanceHistory: input.deviceInstanceHistory ?? [],
    clinicalEpisodeId: resolveClinicalEpisodeIdForAdmission(input),
    eloisaManualImportAudit: input.eloisaManualImportAudit,
  };
};

export const buildAdmitPatientPatch = (input: AdmitPatientInput): DailyRecordPatch => {
  if (input.eloisaManualAdmissionSource) {
    return {
      [`beds.${input.bedId}`]: buildManualEloisaAdmissionPatient(input),
    } as DailyRecordPatch;
  }
  const patch: Record<string, unknown> = {
    [`beds.${input.bedId}.patientName`]: input.patientName,
    [`beds.${input.bedId}.rut`]: input.rut,
    [`beds.${input.bedId}.admissionDate`]: input.admissionDate,
    [`beds.${input.bedId}.clinicalEpisodeId`]: resolveClinicalEpisodeIdForAdmission(input),
  };
  if (input.pathology !== undefined) {
    patch[`beds.${input.bedId}.pathology`] = input.pathology;
  }
  const optionalFields = {
    admissionTime: input.admissionTime,
    firstName: input.firstName,
    lastName: input.lastName,
    secondLastName: input.secondLastName,
    birthDate: input.birthDate,
    biologicalSex: input.biologicalSex,
    devices: input.devices,
    deviceDetails: input.deviceDetails,
    deviceInstanceHistory: input.deviceInstanceHistory,
    eloisaManualImportAudit: input.eloisaManualImportAudit,
  };
  Object.entries(optionalFields).forEach(([field, value]) => {
    if (value !== undefined) patch[`beds.${input.bedId}.${field}`] = value;
  });
  return patch as DailyRecordPatch;
};

export const persistAdmitPatient = async (
  input: AdmitPatientInput,
  persist: AdmitPatientPersistenceFn = updatePartialDetailed
): Promise<AdmittedPatientSnapshot> => {
  const clinicalEpisodeId = resolveClinicalEpisodeIdForAdmission(input);
  const inputWithEpisodeId: AdmitPatientInput = {
    ...input,
    clinicalEpisodeId,
  };
  const patch = buildAdmitPatientPatch(inputWithEpisodeId);
  const result = await persist(inputWithEpisodeId.recordDate, patch, {
    baseRecord: inputWithEpisodeId.baseRecord,
    authoringSession: captureAuthoringSession(),
  });
  if (result && isDailyRecordWriteRejectedResult(result)) {
    throw toDailyRecordWriteError(
      result,
      'La admisión quedó bloqueada por una validación de consistencia.'
    );
  }
  return {
    bedId: inputWithEpisodeId.bedId,
    patientName: inputWithEpisodeId.patientName,
    rut: inputWithEpisodeId.rut,
    admissionDate: inputWithEpisodeId.admissionDate,
    clinicalEpisodeId,
    recordDate: inputWithEpisodeId.recordDate,
  };
};

export const executeAdmitPatientCommand = async (
  input: AdmitPatientInput,
  deps: AdmitPatientCommandDependencies = {}
): Promise<AdmitPatientOutcome> => {
  if (isAnonymousActor(input.actor)) {
    return createApplicationFailed(null, [
      {
        kind: 'permission',
        message: 'Admisión bloqueada: el actor no se puede atribuir a un usuario autenticado.',
      },
    ]);
  }

  const validation = validateAdmitPatientInput(input);
  if (!validation.ok) {
    return createApplicationFailed(null, [
      {
        kind: 'validation',
        message: validation.message,
        technicalContext: { field: validation.field },
      },
    ]);
  }

  const inputWithEpisodeId: AdmitPatientInput = {
    ...input,
    clinicalEpisodeId: resolveClinicalEpisodeIdForAdmission(input, deps.createClinicalEpisodeId),
    ...(input.eloisaManualAdmissionSource
      ? {
          eloisaManualImportAudit: {
            ...input.eloisaManualAdmissionSource,
            importedBy: input.actor,
            importedAt: (deps.now?.() ?? new Date()).toISOString(),
            integrity: 'sha256_checksum',
            sourceTrust: 'user_confirmed_unverified',
          },
        }
      : {}),
  };

  let snapshot: AdmittedPatientSnapshot;
  try {
    snapshot = await persistAdmitPatient(inputWithEpisodeId, deps.persist);
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message:
          error instanceof Error ? error.message : 'Error desconocido al persistir la admisión.',
      },
    ]);
  }

  const writeAudit = deps.writeAuditEvent ?? (await loadExecuteWriteAuditEvent());
  const auditOutcome = await writeAudit({
    userId: input.actor,
    action: 'PATIENT_ADMITTED',
    entityType: 'patient',
    entityId: input.bedId,
    details: {
      patientName: input.patientName,
      bedId: input.bedId,
      rut: input.rut,
      pathology: input.pathology ?? '',
      clinicalEpisodeId: inputWithEpisodeId.clinicalEpisodeId,
      ...(input.eloisaManualAdmissionSource
        ? {
            admissionMethod: input.eloisaManualAdmissionSource.method,
            formatVersion: input.eloisaManualAdmissionSource.formatVersion,
            sourceTrust: 'user_confirmed_unverified',
          }
        : {}),
    },
    patientRut: input.rut,
    recordDate: input.recordDate,
  });

  if (auditOutcome.status === 'failed') {
    return createApplicationDegraded<AdmittedPatientSnapshot | null>(
      snapshot,
      auditOutcome.issues,
      {
        userSafeMessage: 'Paciente admitido, pero el evento de auditoría no pudo registrarse.',
      }
    );
  }

  return createApplicationSuccess<AdmittedPatientSnapshot | null>(snapshot);
};

const admissionFields = ['patientName', 'rut', 'admissionDate', 'pathology'] as const;
const allowedFields = new Set<string>(admissionFields);

const trimmedText = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export type EmptyBedSaveAction =
  | { kind: 'noop' }
  | { kind: 'admit-command'; input: Pick<AdmitPatientInput, (typeof admissionFields)[number]> }
  | { kind: 'legacy-dispatch'; input: Partial<PatientData> };

export const resolveEmptyBedSaveAction = (fields: Partial<PatientData>): EmptyBedSaveAction => {
  if (!hasMeaningfulPatientIdentity(fields)) return { kind: 'noop' };

  const patientName = trimmedText(fields.patientName);
  const rut = trimmedText(fields.rut);
  const admissionDate = trimmedText(fields.admissionDate);

  // Keep mixed edits together so no field is dropped and the save is audited only once.
  if (
    !patientName ||
    !rut ||
    !admissionDate ||
    Object.keys(fields).some(key => !allowedFields.has(key))
  ) {
    return { kind: 'legacy-dispatch', input: fields };
  }

  const pathology = typeof fields.pathology === 'string' ? fields.pathology : undefined;
  return { kind: 'admit-command', input: { patientName, rut, admissionDate, pathology } };
};
