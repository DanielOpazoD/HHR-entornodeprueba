import type { DailyRecord } from '@/types/domain/dailyRecord';
import { migrateLegacyData } from '@/services/repositories/dataMigration';
import { normalizeUnknownDailyRecordStaffing } from '@/services/staff/dailyRecordStaffing';

/** Staff lists are positional, so a stored item that is not text reads as an empty slot. */
const slotText = (item: unknown): string => (typeof item === 'string' ? item : '');

export const ensureArray = (value: unknown, defaultLength: number): string[] => {
  if (Array.isArray(value)) {
    const result = value.map(slotText);
    while (result.length < defaultLength) {
      result.push('');
    }
    return result.slice(0, defaultLength);
  }

  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const result: string[] = [];
    for (let i = 0; i < defaultLength; i++) {
      result.push(slotText(obj[String(i)]));
    }
    return result;
  }

  return Array(defaultLength).fill('');
};

const isTimestampLike = (value: unknown): value is { toDate: () => Date } =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { toDate?: unknown }).toDate === 'function';

/**
 * Normalizes a raw Firestore `dailyRecords/{YYYY-MM-DD}` document into a canonical `DailyRecord`.
 * SDK-agnostic: works identically with both browser `firebase/firestore` and Admin SDK `Timestamp`s.
 */
export const normalizeFirestoreDailyRecordDoc = (
  docData: Record<string, unknown>,
  docId: string
): DailyRecord => {
  const rawData = { ...docData };

  if (isTimestampLike(rawData.lastUpdated)) {
    rawData.lastUpdated = rawData.lastUpdated.toDate().toISOString();
  }

  const normalizedStaffing = normalizeUnknownDailyRecordStaffing(rawData, value =>
    ensureArray(value, 2)
  );
  const nurses = normalizedStaffing['nurses'];
  const nursesDayShift = normalizedStaffing['nursesDayShift'];
  const nursesNightShift = normalizedStaffing['nursesNightShift'];

  Object.assign(rawData, {
    nurses,
    nursesDayShift,
    nursesNightShift,
    tensDayShift: ensureArray(rawData.tensDayShift, 3),
    tensNightShift: ensureArray(rawData.tensNightShift, 3),
    activeExtraBeds: Array.isArray(rawData.activeExtraBeds) ? rawData.activeExtraBeds : [],
  });

  // Stored data is untyped; migrateLegacyData is what turns it into a DailyRecord.
  return migrateLegacyData(rawData, docId);
};
