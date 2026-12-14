import {
  loadExecuteWriteAuditEvent,
  type WriteAuditEvent,
} from '@/application/audit/writeAuditEventUseCaseLoader';
import { isAnonymousActor } from '@/domain/audit/auditActorPolicy';
import {
  createApplicationDegraded,
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import {
  buildRuntimeOperationStatusSnapshot,
  type RuntimeOperationStatusSnapshot,
} from '@/features/census/commands/runtimeOperationStatus';
import { resolveClinicalEpisodeIdForAdmission } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import type {
  AdmitPatientInput,
  AdmitPatientPort,
  AdmittedPatientSnapshot,
  EloisaManualAdmissionSource,
} from '@/features/census/contracts/admitPatientContracts';

export type {
  AdmitPatientInput,
  AdmitPatientPort,
  AdmittedPatientSnapshot,
  EloisaManualAdmissionSource,
};

export interface AdmitPatientCommandDependencies {
  port: AdmitPatientPort;
  writeAuditEvent?: WriteAuditEvent;
  createClinicalEpisodeId?: () => string;
  now?: () => Date;
}

export interface AdmitPatientOutcome {
  status: RuntimeOperationStatusSnapshot;
  patient: AdmittedPatientSnapshot | null;
  applicationOutcome: ApplicationOutcome<AdmittedPatientSnapshot | null>;
}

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

export const executeAdmitPatientCommand = async (
  input: AdmitPatientInput,
  deps: AdmitPatientCommandDependencies
): Promise<AdmitPatientOutcome> => {
  if (isAnonymousActor(input.actor)) {
    return {
      status: buildRuntimeOperationStatusSnapshot('blocked'),
      patient: null,
      applicationOutcome: createApplicationFailed(null, [
        {
          kind: 'permission',
          message: 'Admisión bloqueada: el actor no se puede atribuir a un usuario autenticado.',
        },
      ]),
    };
  }

  const validation = validateAdmitPatientInput(input);
  if (!validation.ok) {
    return {
      status: buildRuntimeOperationStatusSnapshot('blocked'),
      patient: null,
      applicationOutcome: createApplicationFailed(null, [
        {
          kind: 'validation',
          message: validation.message,
          technicalContext: { field: validation.field },
        },
      ]),
    };
  }

  let snapshot: AdmittedPatientSnapshot;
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
  try {
    snapshot = await deps.port.persistAdmission(inputWithEpisodeId);
  } catch (error) {
    return {
      status: buildRuntimeOperationStatusSnapshot('failed'),
      patient: null,
      applicationOutcome: createApplicationFailed(null, [
        {
          kind: 'unknown',
          message:
            error instanceof Error ? error.message : 'Error desconocido al persistir la admisión.',
        },
      ]),
    };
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
    return {
      status: buildRuntimeOperationStatusSnapshot('degraded'),
      patient: snapshot,
      applicationOutcome: createApplicationDegraded<AdmittedPatientSnapshot | null>(
        snapshot,
        auditOutcome.issues,
        {
          userSafeMessage: 'Paciente admitido, pero el evento de auditoría no pudo registrarse.',
        }
      ),
    };
  }

  return {
    status: buildRuntimeOperationStatusSnapshot('ready'),
    patient: snapshot,
    applicationOutcome: createApplicationSuccess<AdmittedPatientSnapshot | null>(snapshot),
  };
};
