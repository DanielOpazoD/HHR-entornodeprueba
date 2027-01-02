import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { PatientData } from '@/types/domain/patient';

import type { ApplyDailyRecordPatch } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';

import type { PatientFieldValue } from '@/types/valueTypes';
import { BEDS } from '@/constants/beds';
import { getBedTypeForRecord } from '@/utils/bedTypeUtils';
import { BedType } from '@/types/domain/beds';
import type { BedAction } from '@/hooks/contracts/bedManagementActionContracts';
import { bedManagementReducer } from '@/hooks/useBedManagementReducer';
import { bedManagementDispatchLogger } from '@/hooks/hookLoggers';
import { buildBedMovementAuditDetails } from '@/services/admin/auditClinicalEventCatalog';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { buildConfirmedBedOccupantIdentity } from '@/hooks/controllers/intentionalBedClearController';
import { isClinicalAuthorityCallablePatchPath } from '@/services/storage/dailyRecordAuthorityContract';
import { resolveSpecialtyEdit } from '@/hooks/controllers/bedManagementSpecialtyIntentController';
import { dailyRecordWrite } from '@/application/shared/dailyRecordCoreContracts';
import { isFutureDate } from '@/utils/dateCoreUtils';
import { capitalizeWords } from '@/utils/stringUtils';
import { formatRut, hasNonRutLetter, isValidRut } from '@/utils/rutUtils';

export const processFieldValue = (
  field: keyof PatientData,
  value: PatientFieldValue,
  context?: Pick<PatientData, 'documentType'> & { isCrib?: boolean }
): { valid: boolean; value: PatientFieldValue; error?: string } => {
  if (typeof value !== 'string' || !value.trim()) return { valid: true, value };
  switch (field) {
    case 'patientName':
    case 'firstName':
    case 'lastName':
    case 'secondLastName':
      // Preserve the exact newborn designation (including "RN") entered in the crib.
      return { valid: true, value: context?.isCrib ? value : capitalizeWords(value.trim()) };
    case 'rut': {
      const text = value.trim();
      // Numeric passports can also pass the Chilean RUT checksum.
      if (context?.documentType === 'Pasaporte' || hasNonRutLetter(text))
        return { valid: true, value: text };
      const formatted = formatRut(text);
      return { valid: true, value: isValidRut(formatted) ? formatted : text };
    }
    case 'admissionDate':
      if (isFutureDate(value))
        return { valid: false, value, error: 'La fecha de ingreso no puede ser futura' };
  }
  return { valid: true, value };
};

export interface BedManagementValidationPort {
  processFieldValue: typeof processFieldValue;
}

export interface BedManagementAuditPort {
  auditPatientChange: (
    bedId: string,
    field: keyof PatientData,
    oldPatient: PatientData,
    newValue: PatientFieldValue
  ) => void;
  auditPatientCleared: (bedId: string, patientName: string, rut?: string) => void;
  auditPatientModified: (bedId: string, details: Record<string, unknown>) => void;
  auditPatientMovement: (bedId: string, details: Record<string, unknown>, rut?: string) => void;
}

interface ExecuteBedManagementActionInput {
  currentRecord: DailyRecord | null;
  action: BedAction;
  validation?: BedManagementValidationPort;
  bedAudit: BedManagementAuditPort;
  patchRecord: ApplyDailyRecordPatch;
  /**
   * Optional gate: when the edited record's day is not the clinical "today", asks
   * the user to confirm editing a previous day. Returning false aborts before any
   * mutation. Receives the record date being edited.
   */
  ensureStaleDayEditAllowed?: (recordDate: string) => Promise<boolean>;
}

const MULTIPLE_PATIENT_AUDIT_FIELD_PRIORITY = ['rut', 'patientName'];

// Sobre clínico = CONTRATO ÚNICO de autoridad: la misma definición que usan
// el enrutamiento, el aplanador y las functions. La divergencia histórica de
// este splitter (no conocía bedTypeOverrides) dejaba la clasificación UPC a
// medias — verificado en vivo 31-08.
const isClinicalEnvelopeBedFieldPath = isClinicalAuthorityCallablePatchPath;

/**
 * Con la autoridad clínica enforced, un patch que mezcla campos clínicos
 * (diagnóstico, estado, especialidad…) con campos estructurales/identidad es
 * rechazado por el servidor («debe guardarse por separado») y, al ser una
 * escritura local-first, quedaba reintentando para siempre en el outbox: así se
 * perdía en silencio una admisión con diagnóstico. Este split convierte ese
 * guardado en dos comandos secuenciales válidos.
 */
export const splitMixedClinicalStructuralPatch = (
  patch: DailyRecordPatch
): { structural: DailyRecordPatch; clinical: DailyRecordPatch } | null => {
  const entries = Object.entries(patch);
  const clinicalEntries = entries.filter(([path]) => isClinicalEnvelopeBedFieldPath(path));
  if (clinicalEntries.length === 0 || clinicalEntries.length === entries.length) {
    return null;
  }
  return {
    structural: Object.fromEntries(
      entries.filter(([path]) => !isClinicalEnvelopeBedFieldPath(path))
    ) as DailyRecordPatch,
    clinical: Object.fromEntries(clinicalEntries) as DailyRecordPatch,
  };
};

const getOrderedPatientAuditFields = (
  fields: Partial<PatientData>
): [keyof PatientData, PatientFieldValue][] =>
  Object.entries(fields)
    .sort(([fieldA], [fieldB]) => {
      const priorityA = MULTIPLE_PATIENT_AUDIT_FIELD_PRIORITY.indexOf(fieldA);
      const priorityB = MULTIPLE_PATIENT_AUDIT_FIELD_PRIORITY.indexOf(fieldB);
      if (priorityA === -1 && priorityB === -1) return 0;
      if (priorityA === -1) return 1;
      if (priorityB === -1) return -1;
      return priorityA - priorityB;
    })
    .map(([field, value]) => [field as keyof PatientData, value as PatientFieldValue]);

const validateAction = (
  action: BedAction,
  currentRecord: DailyRecord,
  validation: BedManagementValidationPort
): BedAction | null => {
  if (!('field' in action || 'fields' in action)) return action;
  const bed = currentRecord.beds[action.bedId];
  const isCrib =
    action.type === 'UPDATE_CLINICAL_CRIB' || action.type === 'UPDATE_CLINICAL_CRIB_MULTIPLE';
  const patient = isCrib ? bed?.clinicalCrib : bed;
  const fields: Partial<PatientData> =
    'fields' in action ? action.fields : { [action.field]: action.value };
  // Signed reviews require an awaitable action for this exact day and bed.
  const evaluation = fields.upcChecklist;
  if (
    evaluation?.evaluatedForDate &&
    ('field' in action ||
      evaluation.evaluatedForDate !== currentRecord.date ||
      evaluation.evaluatedBedId !== action.bedId)
  )
    return null;
  const documentType = fields.documentType ?? patient?.documentType;
  const context = isCrib ? { documentType, isCrib } : { documentType };
  const validated: Record<string, PatientFieldValue> = {};
  for (const [key, raw] of Object.entries(fields)) {
    const field = key as keyof PatientData;
    const value = raw as PatientFieldValue;
    const result =
      isCrib || (field === 'rut' && documentType)
        ? validation.processFieldValue(field, value, context)
        : validation.processFieldValue(field, value);
    if (!result.valid) {
      bedManagementDispatchLogger.warn(`Validation failed for ${field}`, result.error);
      return null;
    }
    // A full form may echo the original spelling from Eloísa. Only format edited values.
    const unchanged =
      value === patient?.[field] && (field !== 'rut' || documentType === patient?.documentType);
    validated[field] = unchanged ? value : result.value;
  }
  return 'field' in action
    ? { ...action, value: validated[action.field] }
    : { ...action, fields: validated };
};

const auditActionIntent = (
  action: BedAction,
  currentRecord: DailyRecord,
  bedAudit: BedManagementAuditPort
) => {
  switch (action.type) {
    case 'UPDATE_PATIENT': {
      const oldPatient = currentRecord.beds[action.bedId];
      if (!oldPatient) {
        break;
      }
      bedAudit.auditPatientChange(action.bedId, action.field, oldPatient, action.value);
      break;
    }
    case 'UPDATE_PATIENT_MULTIPLE': {
      const patientSnapshot = currentRecord.beds[action.bedId];
      if (!patientSnapshot) {
        break;
      }

      const auditSnapshot: PatientData = { ...patientSnapshot };
      getOrderedPatientAuditFields(action.fields).forEach(([field, value]) => {
        const previousSnapshot: PatientData = { ...auditSnapshot };
        bedAudit.auditPatientChange(action.bedId, field, previousSnapshot, value);
        Object.assign(auditSnapshot, { [field]: value });
      });
      break;
    }
    case 'CLEAR_PATIENT': {
      const bed = currentRecord.beds[action.bedId];
      if (!bed) {
        break;
      }
      if (bed.patientName) {
        bedAudit.auditPatientCleared(action.bedId, bed.patientName, bed.rut);
      }
      if (bed.clinicalCrib?.patientName) {
        bedAudit.auditPatientCleared(
          `${action.bedId} (cuna RN)`,
          bed.clinicalCrib.patientName,
          bed.clinicalCrib.rut
        );
      }
      break;
    }
    case 'REMOVE_CLINICAL_CRIB': {
      const crib = currentRecord.beds[action.bedId]?.clinicalCrib;
      if (crib?.patientName) {
        bedAudit.auditPatientCleared(`${action.bedId} (cuna RN)`, crib.patientName, crib.rut);
      }
      break;
    }
    case 'MOVE_PATIENT':
    case 'COPY_PATIENT': {
      const sourceBed = currentRecord.beds[action.sourceBedId];
      if (!sourceBed?.patientName) {
        break;
      }

      bedAudit.auditPatientMovement(
        action.targetBedId,
        buildBedMovementAuditDetails({
          movementKind: action.type === 'MOVE_PATIENT' ? 'move' : 'copy',
          sourceBed: action.sourceBedId,
          targetBed: action.targetBedId,
          patientName: sourceBed.patientName,
          diagnosis: sourceBed.pathology,
          previousLocation: action.type === 'MOVE_PATIENT' ? sourceBed.location : undefined,
          newLocation: currentRecord.beds[action.targetBedId]?.location,
        }),
        sourceBed.rut
      );
      break;
    }
    case 'TOGGLE_BED_TYPE': {
      const bedDef = BEDS.find(bed => bed.id === action.bedId);
      if (!bedDef) {
        break;
      }

      const fromType = getBedTypeForRecord(bedDef, currentRecord);
      const toType = fromType === BedType.UTI ? BedType.UCI : BedType.UTI;
      bedAudit.auditPatientModified(action.bedId, {
        action: 'toggle_bed_type',
        from: fromType,
        to: toType,
      });
      break;
    }
  }
};

export const executeBedManagementAction = async ({
  currentRecord,
  action,
  validation = { processFieldValue },
  bedAudit,
  patchRecord,
  ensureStaleDayEditAllowed,
}: ExecuteBedManagementActionInput): Promise<boolean> => {
  if (!currentRecord) {
    return false;
  }
  const validatedAction = validateAction(action, currentRecord, validation);
  if (!validatedAction) return false;

  try {
    const originalPatch = bedManagementReducer(currentRecord, validatedAction);
    if (!originalPatch) {
      return false;
    }
    const edit = resolveSpecialtyEdit(validatedAction, currentRecord, originalPatch);
    if (!edit) return false;
    const { patch, specialtyIntent } = edit;
    if (Object.keys(patch).length === 0) {
      // Diff vacío: el gesto no cambia nada respecto del registro vigente.
      // No hay nada que escribir, auditar ni confirmar (tampoco prompt de día
      // anterior) — el gesto se considera aplicado.
      return true;
    }

    // Wrong-day guard: only after we know there is a real patch (no prompt on no-ops)
    // and before any local/remote mutation, so a cancel aborts cleanly.
    const session = guardAuthoringSession();
    if (ensureStaleDayEditAllowed && !(await ensureStaleDayEditAllowed(currentRecord.date))) {
      return false;
    }

    if (!session.isCurrent()) return false;
    try {
      if (validatedAction.type === 'CONFIRM_UPC_ROUND') {
        await patchRecord(patch, dailyRecordWrite.signedRevision(currentRecord));
      } else if (validatedAction.type === 'CLEAR_PATIENT') {
        const currentBed = currentRecord.beds[validatedAction.bedId]!;
        await patchRecord(
          patch,
          dailyRecordWrite.bedClear({
            bedId: validatedAction.bedId,
            confirmedLastUpdated: validatedAction.confirmedLastUpdated ?? currentRecord.lastUpdated,
            confirmedOccupant:
              validatedAction.confirmedOccupant ?? buildConfirmedBedOccupantIdentity(currentBed),
            ...(validatedAction.confirmedAssociatedCrib !== undefined
              ? { confirmedAssociatedCrib: validatedAction.confirmedAssociatedCrib }
              : {}),
          })
        );
      } else if (validatedAction.type === 'REMOVE_CLINICAL_CRIB') {
        if (!validatedAction.confirmedLastUpdated || !validatedAction.confirmedOccupant) {
          return false;
        }
        const confirmedCrib = currentRecord.beds[validatedAction.bedId]?.clinicalCrib;
        if (!confirmedCrib) {
          return false;
        }
        await patchRecord(
          patch,
          dailyRecordWrite.bedClear({
            bedId: validatedAction.bedId,
            target: 'clinicalCrib',
            confirmedLastUpdated: validatedAction.confirmedLastUpdated,
            confirmedOccupant: validatedAction.confirmedOccupant,
          })
        );
      } else if (validatedAction.type === 'CREATE_CLINICAL_CRIB') {
        // Reflect the reversible row immediately, while remote authority remains the only durable
        // source and a rejection restores the previous census.
        await patchRecord(
          patch,
          dailyRecordWrite.cribCreate({
            bedId: validatedAction.bedId,
            confirmedLastUpdated: currentRecord.lastUpdated,
            confirmedParent: buildConfirmedBedOccupantIdentity(
              currentRecord.beds[validatedAction.bedId]!
            ),
          })
        );
      } else {
        const signedReview =
          'fields' in validatedAction && validatedAction.fields.upcChecklist?.evaluatedForDate;
        const mixedSplit = splitMixedClinicalStructuralPatch(patch);
        if (mixedSplit) {
          // Never split a signed review into two independently recoverable commands.
          if (
            signedReview &&
            Object.keys(mixedSplit.clinical).some(path => path.endsWith('.upcChecklist'))
          )
            return false;
          await patchRecord(mixedSplit.structural);
          if (!session.isCurrent()) return false;
          await patchRecord(mixedSplit.clinical);
        } else if (signedReview || specialtyIntent) {
          await patchRecord(
            patch,
            specialtyIntent
              ? dailyRecordWrite.specialtyDecision(specialtyIntent)
              : dailyRecordWrite.signedRevision()
          );
        } else {
          await patchRecord(patch);
        }
      }
      try {
        auditActionIntent(validatedAction, currentRecord, bedAudit);
      } catch (error) {
        bedManagementDispatchLogger.error('Audit logging failed', error);
      }
      return true;
    } catch (error) {
      bedManagementDispatchLogger.warn('Bed management patch failed', error);
      // Only a failed patch needs the event builder, so it loads here instead of at startup.
      void import('@/hooks/controllers/bedManagementHealthTelemetry')
        .then(({ buildBedPatchFailureTelemetryEvent }) =>
          recordOperationalTelemetry(
            buildBedPatchFailureTelemetryEvent(currentRecord, validatedAction, error)
          )
        )
        .catch(loadError =>
          bedManagementDispatchLogger.warn('Bed patch failure telemetry unavailable', loadError)
        );
      return false;
    }
  } catch (error) {
    bedManagementDispatchLogger.warn('Bed management action failed', error);
    return false;
  }
};
