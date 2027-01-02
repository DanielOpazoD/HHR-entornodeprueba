import { collection, doc, type DocumentReference, FieldValue, Timestamp } from 'firebase/firestore';
import { DailyRecord } from '@/types/domain/dailyRecord';
import { COLLECTIONS, getActiveHospitalId, HOSPITAL_COLLECTIONS } from '@/constants/firestorePaths';
import {
  ensureArray,
  normalizeFirestoreDailyRecordDoc,
} from '@/services/storage/firestore/firestoreRecordNormalizer';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';
import { flattenPlainObject } from '@/utils/objectFlatten';

export const getRecordsCollection = (
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
) =>
  collection(
    runtime.getDb(),
    COLLECTIONS.HOSPITALS,
    getActiveHospitalId(),
    HOSPITAL_COLLECTIONS.DAILY_RECORDS
  );

export const getRecordDocRef = (
  date: string,
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): DocumentReference => doc(getRecordsCollection(runtime), date);

export const createDeletedRecordRef = (
  date: string,
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): DocumentReference =>
  doc(
    runtime.getDb(),
    COLLECTIONS.HOSPITALS,
    getActiveHospitalId(),
    HOSPITAL_COLLECTIONS.DELETED_RECORDS,
    `${date}_trash_${Date.now()}`
  );

const isFirestorePreservedValue = (value: unknown): boolean =>
  value instanceof Date ||
  (typeof Timestamp === 'function' && value instanceof Timestamp) ||
  (typeof FieldValue === 'function' && value instanceof FieldValue);

export const sanitizeForFirestore = (obj: unknown): unknown => {
  if (obj === undefined) {
    return null;
  }
  if (Array.isArray(obj)) {
    return obj.map(sanitizeForFirestore);
  }
  if (obj !== null && typeof obj === 'object' && !isFirestorePreservedValue(obj)) {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      result[k] = sanitizeForFirestore(v);
    }
    return result;
  }
  return obj;
};

export { ensureArray };

export const flattenObject = (
  obj: object,
  prefix = '',
  atomic?: (path: string) => boolean
): Record<string, unknown> =>
  flattenPlainObject(
    obj,
    prefix,
    (value, path) => isFirestorePreservedValue(value) || Boolean(atomic?.(path))
  );

export const docToRecord = (docData: Record<string, unknown>, docId: string): DailyRecord =>
  normalizeFirestoreDailyRecordDoc(docData, docId);

export const readStringCatalogFromSnapshot = (
  docSnap: { exists: () => boolean; data: () => Record<string, unknown> | undefined },
  legacyField: 'nurses' | 'tens'
): string[] => {
  if (!docSnap.exists()) return [];

  const data = docSnap.data() || {};
  const primary = data.list;
  if (Array.isArray(primary)) return primary as string[];

  const legacy = data[legacyField];
  if (Array.isArray(legacy)) return legacy as string[];

  return [];
};
