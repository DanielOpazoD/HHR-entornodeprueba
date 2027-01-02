import type { DailyRecordPartialWriteOptions } from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import { flattenObject } from '@/services/storage/firestore/firestoreShared';
import {
  isClinicalAuthorityCallablePatchPath,
  isDailyRecordBedTreePath,
} from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import { isMovementField } from '@/domain/movements/movementReclassificationConcurrencyPolicy';
import { isPlainObject } from '@/utils/recordGuards';
import type { SyncTaskContract } from '@/services/storage/syncQueueTypes';
import { isRayenOwnedClinicalField } from '@/types/domain/rayenClinicalFields';
import { firestoreWriteLogger } from '@/services/storage/storageLoggers';

const CLINICAL_CRIB_ROOT_PATH = /^beds\.([^.]+)\.clinicalCrib$/;
const WHOLE_BED_PATH = /^beds\.[^.]+$/;
// Day-level objects the server accepts only whole; flattening would also drop removed keys.
const WHOLE_DAY_OBJECT_PATHS = new Set(['rayenSync', 'staffingDetailsV1']);

const collectCreatedClinicalCribPrefixes = (partialData: Record<string, unknown>): string[] => {
  const dottedPrefixes = Object.entries(partialData)
    .filter(([path, value]) => CLINICAL_CRIB_ROOT_PATH.test(path) && isPlainObject(value))
    .map(([path]) => path);
  const nestedBeds = isPlainObject(partialData.beds) ? partialData.beds : {};
  const nestedPrefixes = Object.entries(nestedBeds)
    .filter(([, bed]) => isPlainObject(bed) && isPlainObject(bed.clinicalCrib))
    .map(([bedId]) => `beds.${bedId}.clinicalCrib`);

  return Array.from(new Set([...dottedPrefixes, ...nestedPrefixes]));
};

const stripServerOwnedFieldsFromClinicalCribCreates = (
  partialData: Record<string, unknown>,
  flattenedData: Record<string, unknown>
): Record<string, unknown> => {
  const createdCribPrefixes = collectCreatedClinicalCribPrefixes(partialData);

  if (createdCribPrefixes.length === 0) return flattenedData;

  const nextData = { ...flattenedData };
  for (const path of Object.keys(nextData)) {
    for (const prefix of createdCribPrefixes) {
      if (!path.startsWith(`${prefix}.`)) continue;
      const field = path.slice(prefix.length + 1).split('.', 1)[0];
      if (field && isRayenOwnedClinicalField(field)) delete nextData[path];
    }
  }
  return nextData;
};

export const buildAuthorityPatchSyncContract = (
  syncContract: SyncTaskContract | undefined,
  authorityPatch: Record<string, unknown>
): SyncTaskContract | undefined => {
  if (!syncContract) return undefined;
  const authorityPaths = Object.keys(authorityPatch);
  const changedPaths = (syncContract.changedPaths ?? []).filter(path =>
    authorityPaths.includes(path)
  );
  return {
    ...syncContract,
    changedPaths: changedPaths.length > 0 ? changedPaths : authorityPaths,
  };
};

/**
 * Keeps inherited invariant repairs scoped to the semantic authority/beds the caller touched:
 * - pure document/day edits drop inherited `beds.*` / `bedTypeOverrides.*` repairs (keeping SAVE-02
 *   plain-field reconciliation intact and avoiding non-existent bed rejections),
 * - pure clinical scalar edits drop inherited non-clinical repairs (keeping doctor writes authorized),
 * - targeted bed/movement edits drop inherited repairs for unrelated beds.
 */
export const stripInheritedAuthorityRepair = (
  patch: Record<string, unknown>,
  semanticChangedPaths: readonly string[] | undefined
): Record<string, unknown> => {
  const semantic = (semanticChangedPaths ?? []).filter(
    path => path !== 'dateTimestamp' && path !== '*'
  );
  if (semantic.length === 0) return patch;

  const semanticSet = new Set(semantic);
  const paths = Object.keys(patch).filter(path => path !== 'dateTimestamp');
  const semanticIsDocument = semantic.every(path => !isDailyRecordBedTreePath(path));

  if (semanticIsDocument) {
    const deferred = paths.filter(path => isDailyRecordBedTreePath(path) && !semanticSet.has(path));
    if (deferred.length === 0) return patch;
    firestoreWriteLogger.warn(
      `Reparación heredada del árbol de camas pospuesta para no mezclarla con campos del registro ` +
        `(${deferred.length} ruta(s)): ${deferred.join(', ')}.`
    );
    return Object.fromEntries(
      Object.entries(patch).filter(
        ([path]) => !isDailyRecordBedTreePath(path) || semanticSet.has(path)
      )
    );
  }

  const semanticIsClinicalOnly = semantic.every(path => isClinicalAuthorityCallablePatchPath(path));
  if (semanticIsClinicalOnly) {
    const keeps = (path: string) =>
      path === 'dateTimestamp' ||
      semanticSet.has(path) ||
      isClinicalAuthorityCallablePatchPath(path);
    const deferred = paths.filter(path => !keeps(path));
    if (deferred.length === 0) return patch;
    firestoreWriteLogger.warn(
      `Reparación heredada no clínica pospuesta para no bloquear escritura clínica ` +
        `(${deferred.length} ruta(s)): ${deferred.join(', ')}.`
    );
    return Object.fromEntries(Object.entries(patch).filter(([path]) => keeps(path)));
  }

  if (!semanticSet.has('beds') && !semanticSet.has('bedTypeOverrides')) {
    const touchedBedIds = new Set(
      semantic
        .filter(isDailyRecordBedTreePath)
        .map(path => path.split('.')[1] || '')
        .filter(Boolean)
    );
    if (touchedBedIds.size > 0) {
      const keeps = (path: string) =>
        !isDailyRecordBedTreePath(path) ||
        semanticSet.has(path) ||
        touchedBedIds.has(path.split('.')[1] || '');
      const deferred = paths.filter(path => !keeps(path));
      if (deferred.length === 0) return patch;
      firestoreWriteLogger.warn(
        `Reparación heredada de otras camas pospuesta (${deferred.length} ruta(s)): ${deferred.join(', ')}.`
      );
      return Object.fromEntries(Object.entries(patch).filter(([path]) => keeps(path)));
    }
  }

  return patch;
};

export const prepareFirestorePartialData = ({
  partialData,
  clinicalEventsOnlyPatch,
  intentionalBedClear,
  clinicalCribCreate = false,
}: {
  partialData: Record<string, unknown>;
  clinicalEventsOnlyPatch: boolean;
  intentionalBedClear: DailyRecordPartialWriteOptions['intentionalBedClear'];
  clinicalCribCreate?: boolean;
}): Record<string, unknown> => {
  if (!intentionalBedClear) {
    if (clinicalEventsOnlyPatch) return partialData;
    const hasMovementList = Object.keys(partialData).some(isMovementField);
    // Preserve clinical objects (including UPC checklists) and whole-bed replacements paired
    // with movement lists (`discharges`/`transfers`/`cma`) at their authorized path in one pass.
    const flattenedData = flattenObject(
      partialData,
      '',
      path =>
        WHOLE_DAY_OBJECT_PATHS.has(path) ||
        isClinicalAuthorityCallablePatchPath(path) ||
        (hasMovementList && WHOLE_BED_PATH.test(path))
    );
    return clinicalCribCreate
      ? stripServerOwnedFieldsFromClinicalCribCreates(partialData, flattenedData)
      : flattenedData;
  }

  const bedPath = `beds.${intentionalBedClear.bedId}`;
  const targetPath =
    intentionalBedClear.target === 'clinicalCrib' ? `${bedPath}.clinicalCrib` : bedPath;
  const allowedPaths = new Set(
    intentionalBedClear.target === 'clinicalCrib'
      ? [targetPath, 'dateTimestamp']
      : [bedPath, `${bedPath}.clinicalEpisodeId`, 'dateTimestamp']
  );
  const generatedEpisodePath = `${bedPath}.clinicalEpisodeId`;
  const unexpectedPath = Object.keys(partialData).find(path => !allowedPaths.has(path));
  if (
    !intentionalBedClear.bedId ||
    intentionalBedClear.bedId.includes('.') ||
    !Object.prototype.hasOwnProperty.call(partialData, targetPath) ||
    unexpectedPath ||
    (intentionalBedClear.target !== 'clinicalCrib' &&
      partialData[generatedEpisodePath] !== undefined &&
      partialData[generatedEpisodePath] !== '')
  ) {
    throw new ConcurrencyError(
      'La limpieza confirmada debe contener únicamente una cama completa y sus metadatos vacíos.'
    );
  }
  if (
    intentionalBedClear.target === 'clinicalCrib' &&
    partialData[targetPath] !== null &&
    partialData[targetPath] !== undefined
  ) {
    throw new ConcurrencyError('La limpieza confirmada de la cuna debe dejarla vacía.');
  }
  return { [targetPath]: partialData[targetPath] ?? null };
};
