import { isPathWithin, pathsOverlap, readPatchPath } from '@/utils/patchUtils';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PendingDailyRecordSyncTaskSnapshot } from '@/services/storage/sync/syncQueuePorts';
import { preparePatchedRecordPersistence } from '@/services/repositories/dailyRecordPatchPersistenceController';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import { RAYEN_OWNED_CLINICAL_FIELDS } from '@/types/domain/rayenClinicalFields';
import { RAYEN_BATCH_ONLY_CLINICAL_FIELDS } from '@/services/storage/dailyRecordAuthorityContract';
import { hasSamePatientEpisodeIdentity } from '@/domain/clinical-episode/patientEpisodeIdentityPolicy';
import { hasSameEpisodeAtPath } from '@/services/repositories/explicitLocalCensusPatchPolicy';
import { isPlainObject } from '@/utils/recordGuards';

const BED_METADATA = /^beds\.[^.]+\.(?:isBlocked|blockedReason)(?:\.|$)/;
const RAYEN_BATCH_ONLY_FIELDS = new Set<string>(RAYEN_BATCH_ONLY_CLINICAL_FIELDS);

const resolveOwnedPaths = (snapshot: PendingDailyRecordSyncTaskSnapshot): string[] => {
  const paths = Array.from(new Set(snapshot.changedPaths.filter(Boolean)));
  if (paths.length === 0 || paths.includes('*')) {
    throw new ConcurrencyError(
      'La sincronización local pendiente no declara cambios granulares y debe resolverse antes de confirmar esta limpieza.'
    );
  }
  return paths.sort((left, right) => left.split('.').length - right.split('.').length);
};

const occupantChanged = () =>
  new ConcurrencyError(
    'La cama o la cuna cambió de paciente mientras existía una sincronización local pendiente. Recargue el censo antes de continuar.'
  );

const buildSafePendingPatch = ({
  authoritativeRecord,
  pendingTask,
  alreadyAppliedPatch,
}: {
  authoritativeRecord: DailyRecord;
  pendingTask: PendingDailyRecordSyncTaskSnapshot;
  alreadyAppliedPatch: DailyRecordPatch;
}): DailyRecordPatch => {
  const appliedPaths = Object.keys(alreadyAppliedPatch);
  const pending = pendingTask.record;
  const patch: DailyRecordPatch = {};
  for (const path of resolveOwnedPaths(pendingTask)) {
    if (appliedPaths.some(applied => isPathWithin(path, applied))) continue;
    if (!BED_METADATA.test(path) && !hasSameEpisodeAtPath(path, pending, authoritativeRecord)) {
      throw occupantChanged();
    }
    const value = readPatchPath(pending, path);
    patch[path] = value;
    // A whole bed also carries its crib. Only a confirmed crib change can replace a different newborn.
    const bedId = /^beds\.([^.]+)$/.exec(path)?.[1];
    if (!bedId) continue;
    const crib = authoritativeRecord.beds[bedId]?.clinicalCrib;
    if (hasSamePatientEpisodeIdentity(pending.beds[bedId]?.clinicalCrib, crib)) continue;
    if (!appliedPaths.some(applied => pathsOverlap(`${path}.clinicalCrib`, applied))) {
      throw occupantChanged();
    }
    if (isPlainObject(value)) patch[path] = { ...value, clinicalCrib: crib };
  }
  return patch;
};

const buildAuthoritativeClinicalFieldProtection = (
  authoritativeRecord: DailyRecord,
  pendingPatch: DailyRecordPatch
): DailyRecordPatch => {
  const protectedFields = new Map<string, Set<string>>();
  const protect = (rootPath: string, fields: readonly string[]) => {
    const current = protectedFields.get(rootPath) ?? new Set<string>();
    fields.forEach(field => current.add(field));
    protectedFields.set(rootPath, current);
  };
  Object.keys(pendingPatch).forEach(path => {
    const match = /^beds\.([^.]+)(?:\.(clinicalCrib))?(?:\.(.+))?$/.exec(path);
    if (!match) return;
    const [, bedId, clinicalCrib, fieldPath] = match;
    const rootPath = `beds.${bedId}${clinicalCrib ? '.clinicalCrib' : ''}`;
    const field = fieldPath?.split('.')[0];
    if (!fieldPath) {
      protect(rootPath, RAYEN_OWNED_CLINICAL_FIELDS);
      if (!clinicalCrib) protect(`${rootPath}.clinicalCrib`, RAYEN_OWNED_CLINICAL_FIELDS);
    } else if (field && RAYEN_BATCH_ONLY_FIELDS.has(field)) {
      protect(rootPath, [field]);
    }
  });
  return Array.from(protectedFields).reduce<DailyRecordPatch>((patch, [rootPath, fields]) => {
    const authoritativePatient = readPatchPath(authoritativeRecord, rootPath);
    if (!isPlainObject(authoritativePatient)) return patch;
    fields.forEach(field => {
      patch[`${rootPath}.${field}`] = Object.prototype.hasOwnProperty.call(
        authoritativePatient,
        field
      )
        ? authoritativePatient[field]
        : undefined;
    });
    return patch;
  }, {});
};

export const rebasePendingDailyRecordWrite = ({
  authoritativeRecord,
  pendingTask,
  alreadyAppliedPatch,
}: {
  authoritativeRecord: DailyRecord;
  pendingTask: PendingDailyRecordSyncTaskSnapshot;
  alreadyAppliedPatch: DailyRecordPatch;
}): { record: DailyRecord; changedPaths: string[]; pendingPaths: string[] } => {
  const pendingPatch = buildSafePendingPatch({
    authoritativeRecord,
    pendingTask,
    alreadyAppliedPatch,
  });
  const pendingPaths = Object.keys(pendingPatch);
  const authoritativeClinicalProtection = buildAuthoritativeClinicalFieldProtection(
    authoritativeRecord,
    pendingPatch
  );
  const { record, mergedPatches } = preparePatchedRecordPersistence(
    authoritativeRecord,
    authoritativeRecord.date,
    { ...pendingPatch, ...alreadyAppliedPatch, ...authoritativeClinicalProtection }
  );
  // El replacement sólo declara lo genuinamente pendiente. Los paths del comando
  // ya aplicado son durables en el registro autoritativo: volver a declararlos
  // mantenía viva la propiedad del subárbol cama–cuna y hacía que la adopción del
  // siguiente comando (p. ej. recrear la cuna) fallara contra la guardia de
  // identidad. La protección clínica autoritativa tampoco es un cambio: fija los
  // valores que el registro base ya tiene.
  const replacementChangedPaths = Object.keys(mergedPatches).filter(path =>
    pendingPaths.some(pending => pathsOverlap(path, pending))
  );
  return {
    record,
    changedPaths: replacementChangedPaths.length > 0 ? replacementChangedPaths : pendingPaths,
    pendingPaths,
  };
};

/**
 * What a read shows for one pending write: the server's day with the write's own paths on top,
 * exactly as the write holds them, lists included. Unlike a confirmed command, the server has not
 * applied this write, so no Rayen-owned field the person changed (a device, its history) is put
 * back from the server over it. Throws, as the rebase does, for a write without its paths or a bed
 * or crib that now holds another patient.
 */
export const overlayPendingDailyRecordWrite = ({
  authoritativeRecord,
  pendingTask,
}: {
  authoritativeRecord: DailyRecord;
  pendingTask: PendingDailyRecordSyncTaskSnapshot;
}): DailyRecord =>
  preparePatchedRecordPersistence(
    authoritativeRecord,
    authoritativeRecord.date,
    buildSafePendingPatch({ authoritativeRecord, pendingTask, alreadyAppliedPatch: {} })
  ).record;
