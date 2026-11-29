import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { RAYEN_MANUALLY_MANAGED_DEVICE_FIELDS } from '@/services/storage/dailyRecordAuthorityContract';
import {
  getValueAtPath,
  hasSameComparableValue,
  hasSameValuesAtPaths,
  normalizeChangedPaths,
} from '@/services/repositories/conflictResolutionUtils';
import { NOTE_FIELDS, hasSameNoteValue } from './dayTaskReplayGuard';
import { resolveRecordBaseRevision, UNKNOWN_SERVER_VERSION } from './syncTaskContractPolicy';

const CONTEXT_FIELDS = [
  'patientName',
  'rut',
  'documentType',
  'clinicalEpisodeId',
  'admissionDate',
  'admissionTime',
  'firstSeenDate',
  ...NOTE_FIELDS,
] as const;

/** The original day's occupants and notes, including the newborn independently of the mother. */
export const capturePatchBaseContext = (record: DailyRecord): Record<string, unknown> =>
  Object.fromEntries(
    ['medicalHandoffNovedades', 'medicalHandoffBySpecialty']
      .map(path => [path, getValueAtPath(record, path)])
      .concat(
        Object.keys(record.beds ?? {}).flatMap(bedId =>
          [`beds.${bedId}`, `beds.${bedId}.clinicalCrib`].flatMap(slot => {
            const fields = CONTEXT_FIELDS.map(field => {
              const path = `${slot}.${field}`;
              return [path, getValueAtPath(record, path)];
            });
            // Server hydration can add empty bed rows. They have no occupant or note to own.
            const hasContext = CONTEXT_FIELDS.some(field => {
              if (field === 'documentType') return false;
              const value = getValueAtPath(record, `${slot}.${field}`);
              return value != null && value !== '' && (!Array.isArray(value) || value.length > 0);
            });
            return hasContext ? fields : [];
          })
        )
      )
  );

const SCALAR_REPLAY_FIELDS = new Set([
  'pathology',
  'status',
  'diagnosisManualOverride',
  'diagnosisManualOverrideBase',
  'age',
]);

const hasVerifiedClinicalTarget = (
  path: string,
  paths: string[],
  local: DailyRecord,
  remote: DailyRecord
): boolean => {
  const [, slot, bedId, crib, field] = /^(beds\.([^.]+)(\.clinicalCrib)?)\.(.+)$/.exec(path) ?? [];
  if (!slot || !bedId || !field) return false;
  const localBed = local.beds[bedId];
  const remoteBed = remote.beds[bedId];
  const pending = crib ? localBed?.clinicalCrib : localBed;
  const stored = crib ? remoteBed?.clinicalCrib : remoteBed;
  if (
    typeof pending?.rut !== 'string' ||
    !pending.rut.trim() ||
    !stored ||
    !resolveAccreditedClinicalEpisodeId(pending) ||
    (crib && !resolveAccreditedClinicalEpisodeId(localBed))
  ) {
    return false;
  }
  if (SCALAR_REPLAY_FIELDS.has(field)) return true;

  const device = /^deviceDetails\.([^.]+)\.note$/.exec(field)?.[1];
  if (device) {
    const installation = pending.deviceDetails?.[device];
    const confirmed = stored.deviceDetails?.[device];
    if (
      !pending.devices?.includes(device) ||
      !installation?.installationDate ||
      installation.installationDate !== confirmed?.installationDate ||
      installation.removalDate ||
      confirmed.removalDate
    ) {
      return false;
    }
  } else if (!RAYEN_MANUALLY_MANAGED_DEVICE_FIELDS.some(name => name === field)) {
    return false;
  }

  // A detail or history edit depends on the other device fields too. Either the task has their
  // original values, or they must still match its copy. An intervening removal or new instance
  // makes that base unsafe even if the note text itself stayed the same.
  return RAYEN_MANUALLY_MANAGED_DEVICE_FIELDS.every(
    name =>
      (device && name === 'deviceDetails') ||
      paths.includes(`${slot}.${name}`) ||
      hasSameComparableValue(pending[name], stored[name])
  );
};

const hasOriginalPatchContext = (
  context: Record<string, unknown> | undefined,
  local: DailyRecord,
  remote: DailyRecord
): boolean =>
  Boolean(
    context &&
    hasSameNoteValue(context, capturePatchBaseContext(local)) &&
    hasSameNoteValue(context, capturePatchBaseContext(remote))
  );

/** Original values alone cannot prove that a field still belongs to the same patient episode. */
export const hasUnchangedPatchBase = (
  task: SyncTask,
  remote: DailyRecord,
  local: DailyRecord
): boolean => {
  const paths = normalizeChangedPaths(task.syncContract?.changedPaths);
  const base = task.patchBaseValues;
  const expectedTime = Date.parse(task.syncContract?.expectedVersion ?? '');
  const remoteTime = Date.parse(remote.lastUpdated ?? '');
  return Boolean(
    !task.nursingHandoffRecovery &&
    task.syncContract?.expectedVersion !== UNKNOWN_SERVER_VERSION &&
    Number.isFinite(expectedTime) &&
    Number.isFinite(remoteTime) &&
    remoteTime >= expectedTime &&
    (task.syncContract?.baseRevision === undefined ||
      (resolveRecordBaseRevision(remote) ?? -1) >= task.syncContract.baseRevision) &&
    base &&
    paths.length &&
    paths.every(
      path => Object.hasOwn(base, path) && hasVerifiedClinicalTarget(path, paths, local, remote)
    ) &&
    hasOriginalPatchContext(task.patchBaseContext, local, remote) &&
    hasSameValuesAtPaths(remote, Object.fromEntries(paths.map(path => [path, base[path]])))
  );
};
