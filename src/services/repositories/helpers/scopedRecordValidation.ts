import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { DailyRecordFieldsSchema } from '@/schemas/zod/dailyRecord';
import { PatientDataSchema } from '@/schemas/zod/patient';

const validatedDailyRecords = new WeakSet<DailyRecord>();
const dailyRecordFieldSchemas = new Map(Object.entries(DailyRecordFieldsSchema.shape));

const STAFFING_COMPATIBILITY_KEYS = new Set([
  'nurses',
  'nurseName',
  'nursesDayShift',
  'nursesNightShift',
]);

export const markValidatedDailyRecord = (record: DailyRecord): DailyRecord => {
  validatedDailyRecords.add(record);
  return record;
};

/**
 * Fast-path Zod validation for granular patches applied on top of an already strictly validated
 * `DailyRecord`. Validates only the touched top-level keys and touched `beds[bedId]` entries so
 * scalar edits do not re-parse 20+ untouched patients. Returns `null` whenever full validation or
 * salvage is required (unvalidated base, whole-record/whole-beds change, staffing compatibility
 * preprocess, or any field validation failure).
 */
export const tryValidatePatchedDailyRecord = (
  baseRecord: DailyRecord,
  patchedRecord: DailyRecord,
  touchedPaths: readonly string[]
): DailyRecord | null => {
  if (!validatedDailyRecords.has(baseRecord) || touchedPaths.length === 0) {
    return null;
  }

  const rootKeys = new Set<string>(['lastUpdated']);
  const touchedBedIds = new Set<string>();

  for (const rawPath of touchedPaths) {
    const path = rawPath.trim();
    if (!path || path === '*' || path === 'beds') {
      return null;
    }
    const [rootKey, bedId] = path.split('.');
    if (!rootKey || STAFFING_COMPATIBILITY_KEYS.has(rootKey)) {
      return null;
    }
    if (rootKey === 'beds') {
      if (!bedId) return null;
      touchedBedIds.add(bedId);
    } else {
      rootKeys.add(rootKey);
    }
  }

  const nextOverrides: Record<string, unknown> = {};
  for (const key of rootKeys) {
    const schema = dailyRecordFieldSchemas.get(key);
    if (!schema) continue;
    const parsed = schema.safeParse(Reflect.get(patchedRecord, key));
    if (!parsed.success) return null;
    nextOverrides[key] = parsed.data;
  }

  let validatedBeds: Record<string, PatientData> | null = null;
  if (touchedBedIds.size > 0) {
    if (!patchedRecord.beds || typeof patchedRecord.beds !== 'object') {
      return null;
    }
    validatedBeds = { ...patchedRecord.beds };
    for (const bedId of touchedBedIds) {
      if (!Object.hasOwn(patchedRecord.beds, bedId)) {
        return null;
      }
      const parsedBed = PatientDataSchema.safeParse(patchedRecord.beds[bedId]);
      if (!parsedBed.success) return null;
      validatedBeds[bedId] = parsedBed.data;
    }
  }

  const validated = {
    ...patchedRecord,
    ...nextOverrides,
    ...(validatedBeds ? { beds: validatedBeds } : {}),
  } as DailyRecord;
  return markValidatedDailyRecord(validated);
};
