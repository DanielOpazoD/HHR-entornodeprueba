/**
 * Data Migration Service
 * Handles read-side normalization of historical data formats to the current schema.
 *
 * Clinical Justification: Ensures that clinical data recorded in older versions
 * of the app remains consistent and usable for audits, even as data structures evolve.
 * Prevents "silent corruption" of historical patient records.
 */

import { CURRENT_SCHEMA_VERSION, LEGACY_SCHEMA_VERSION } from '@/constants/version';
import { DailyRecord } from '@/types/domain/dailyRecord';
import { hasNonRutLetter, isValidRut } from '@/utils/rutUtils';
import { parseDailyRecordWithDefaultsReport } from '@/schemas/zodSchemas';
import { normalizeDailyRecordInvariants } from '@/utils/recordInvariants';
import { recoverImportedMovementCalendarDate } from '@/utils/movementCalendarDate';
import { applyDailyRecordStaffingCompatibility } from '@/services/staff/dailyRecordStaffing';
import {
  hasMismatchedExplicitNameParts,
  inferDocumentTypeFromIdentity,
  normalizeLegacyIdentityValue,
  resolveLegacyNameParts,
} from '@/schemas/zod/helpers';

export interface DailyRecordMigrationResult {
  record: DailyRecord;
  salvagedLegacyBeds: boolean;
}

type LegacyDailyRecordInput = DailyRecord | Record<string, unknown>;

type LegacyDailyRecordShape = Partial<DailyRecord> & {
  nurseName?: string;
  tens?: string[];
};

const normalizeSchemaVersion = (
  record: LegacyDailyRecordShape
): { record: LegacyDailyRecordShape; isLegacyBridge: boolean } => {
  const rawVersion = record?.schemaVersion;
  const normalizedVersion =
    typeof rawVersion === 'number' && Number.isFinite(rawVersion)
      ? Math.floor(rawVersion)
      : LEGACY_SCHEMA_VERSION;

  if (normalizedVersion > CURRENT_SCHEMA_VERSION) {
    return { record, isLegacyBridge: false };
  }

  if (normalizedVersion <= LEGACY_SCHEMA_VERSION) {
    return {
      record: { ...record, schemaVersion: CURRENT_SCHEMA_VERSION },
      isLegacyBridge: true,
    };
  }

  return { record, isLegacyBridge: false };
};

const migrateLegacyNurses = (migrated: DailyRecord): void => {
  const normalized = applyDailyRecordStaffingCompatibility({
    nurses: migrated.nurses,
    nurseName: migrated.nurseName,
    nursesDayShift: migrated.nursesDayShift,
    nursesNightShift: migrated.nursesNightShift,
  });

  Object.assign(migrated, {
    nurses: normalized.nurses,
    nursesDayShift: normalized.nursesDayShift,
    nursesNightShift: normalized.nursesNightShift,
  });
};

const migrateLegacyTens = (record: LegacyDailyRecordShape, migrated: DailyRecord): void => {
  const rawTens = record.tens;
  if (!Array.isArray(rawTens) || rawTens.length === 0) return;

  const hasTens = rawTens.some(t => !!t);
  const isDayTensEmpty = !migrated.tensDayShift || migrated.tensDayShift.every(t => !t);
  if (!hasTens || !isDayTensEmpty) return;

  const paddedTens = [...rawTens];
  while (paddedTens.length < 3) paddedTens.push('');
  migrated.tensDayShift = paddedTens.slice(0, 3);
};

const reconcileLegacyPatientIdentity = (patient: DailyRecord['beds'][string] | undefined): void => {
  if (!patient) {
    return;
  }

  const normalizedIdentityValue = normalizeLegacyIdentityValue(patient.rut);
  if (normalizedIdentityValue !== patient.rut) {
    patient.rut = normalizedIdentityValue;
  }

  if (
    hasMismatchedExplicitNameParts({
      patientName: patient.patientName,
      firstName: patient.firstName,
      lastName: patient.lastName,
      secondLastName: patient.secondLastName,
    })
  ) {
    Object.assign(patient, resolveLegacyNameParts(patient.patientName));
  }

  const inferredDocumentType = inferDocumentTypeFromIdentity(patient.rut);
  if (
    inferredDocumentType &&
    (!patient.documentType ||
      (patient.documentType === 'RUT' && inferredDocumentType === 'Pasaporte') ||
      (!patient.rut && patient.documentType !== inferredDocumentType))
  ) {
    patient.documentType = inferredDocumentType;
  }

  const isNeonatal =
    patient.bedMode === 'Cuna' ||
    Boolean(patient.neonatalPlacementDecision || patient.neonatalMaternalRut) ||
    /^\s*R\.?\s*N\.?\s+de\b/i.test(patient.patientName ?? '') ||
    /^\d+d$/.test(patient.age ?? '');
  const hasUnusableNeonatalDoc =
    isNeonatal &&
    Boolean(patient.rut?.trim()) &&
    patient.documentType !== 'Pasaporte' &&
    !hasNonRutLetter(patient.rut) &&
    !isValidRut(patient.rut);
  if (!patient.rut || hasUnusableNeonatalDoc) {
    patient.identityStatus = 'provisional';
  } else if (!patient.identityStatus || patient.identityStatus === 'provisional') {
    patient.identityStatus = 'official';
  }

  if (patient.clinicalCrib) {
    reconcileLegacyPatientIdentity(patient.clinicalCrib);
  }
};

const reconcileLegacyPatientIdentityAcrossBeds = (migrated: DailyRecord): void => {
  Object.values(migrated.beds || {}).forEach(patient => {
    reconcileLegacyPatientIdentity(patient);
  });
};

const recentMigrationReports = new WeakMap<
  DailyRecord,
  { date: string; result: DailyRecordMigrationResult }
>();

/**
 * One-shot handoff of the result produced by `docToRecord` -> `migrateLegacyData`
 * so `describeRemoteDailyRecord` avoids running the full Zod parse and bed normalization twice
 * on the exact same freshly deserialized object.
 */
export const consumeRecentMigrationReport = (
  record: DailyRecord,
  date: string
): DailyRecordMigrationResult | null => {
  const cached = recentMigrationReports.get(record);
  if (!cached || cached.date !== date) {
    return null;
  }
  recentMigrationReports.delete(record);
  return cached.result;
};

/**
 * Migrates legacy data formats to the current schema using Zod for robust validation.
 */
export const migrateLegacyDataWithReport = (
  record: LegacyDailyRecordInput,
  date: string
): DailyRecordMigrationResult => {
  const normalizedRecord = record as LegacyDailyRecordShape;
  const { record: versionNormalized, isLegacyBridge } = normalizeSchemaVersion(normalizedRecord);

  // 1. Initial pass through Zod to apply defaults and salvage malformed legacy beds.
  const schemaParse = parseDailyRecordWithDefaultsReport(versionNormalized, date);
  let migrated = schemaParse.record;

  // 2. Apply invariants so the current runtime never sees sparse bed maps.
  migrated = normalizeDailyRecordInvariants(migrated).record;

  // Correct the former import contract on both Firebase and local-cache reads, without remote writes.
  const recoverMovement = <
    T extends DailyRecord['discharges'][number] | DailyRecord['transfers'][number],
  >(
    movement: T
  ): T => recoverImportedMovementCalendarDate(movement, date);
  migrated.discharges = migrated.discharges.map(recoverMovement);
  migrated.transfers = migrated.transfers.map(recoverMovement);

  // 3. Apply explicit legacy compatibility rules that are still supported on read.
  migrateLegacyNurses(migrated);
  migrateLegacyTens(normalizedRecord, migrated);
  if (isLegacyBridge) {
    reconcileLegacyPatientIdentityAcrossBeds(migrated);
  }
  migrated.schemaVersion = Math.max(migrated.schemaVersion || 0, 1);

  const result: DailyRecordMigrationResult = {
    record: migrated,
    salvagedLegacyBeds: schemaParse.report.salvagedBeds.length > 0,
  };
  recentMigrationReports.set(migrated, { date, result });
  return result;
};

export const migrateLegacyData = (record: LegacyDailyRecordInput, date: string): DailyRecord =>
  migrateLegacyDataWithReport(record, date).record;
