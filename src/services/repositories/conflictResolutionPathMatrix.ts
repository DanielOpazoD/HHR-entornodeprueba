import type { DailyRecord } from '@/types/domain/dailyRecord';
import { resolvePatientFieldSyncOwnership } from '@/services/repositories/dailyRecordSyncOwnershipPolicy';
import { getValueAtPath } from '@/services/repositories/conflictResolutionUtils';
import {
  ConflictResolutionTraceContext,
  resolveScalarWithTrace,
  staleEpisodeTrace,
} from '@/services/repositories/conflictResolutionTrace';
import {
  PATIENT_ID_ARRAY_FIELDS,
  mergeArrayById,
} from '@/services/repositories/conflictResolutionMergeUtils';
import {
  shouldPreserveLocalPatientNarrative,
  EPISODE_SCOPED_PATIENT_STRUCTURED_FIELDS,
} from '@/services/repositories/patientEpisodeNarrativePolicy';
import { explicitPatientDevices } from '@/services/repositories/conflictResolutionDeviceMergeUtils';
import { isSameEpisodeForExplicitCensusPatch } from '@/services/repositories/explicitLocalCensusPatchPolicy';
import { isClinicalAuthorityBedField } from '@/services/storage/dailyRecordAuthorityContract';

export const resolvePathValueWithMatrix = (
  remote: DailyRecord,
  local: DailyRecord,
  path: string,
  traceContext: ConflictResolutionTraceContext
): unknown => {
  const parts = path.split('.');
  const bedId = parts[1];
  const isCribPath = parts[2] === 'clinicalCrib' && Boolean(parts[3]);
  const patientField = isCribPath ? parts[3] : parts[2];

  const scalar = () =>
    resolveScalarWithTrace(
      path,
      getValueAtPath(remote, path),
      getValueAtPath(local, path),
      true,
      traceContext
    );
  if (!bedId || !patientField) return scalar();

  const remoteBed = remote.beds[bedId];
  const localBed = local.beds[bedId];
  const remotePatient = isCribPath ? remoteBed?.clinicalCrib : remoteBed;
  const localPatient = isCribPath ? localBed?.clinicalCrib : localBed;
  const isSameParentBed = !isCribPath || isSameEpisodeForExplicitCensusPatch(remoteBed, localBed);

  if (isClinicalAuthorityBedField(patientField)) {
    if (isSameParentBed && isSameEpisodeForExplicitCensusPatch(remotePatient, localPatient)) {
      traceContext.add({
        path,
        strategy: 'copy_local_value',
        winner: 'local',
        reason: 'explicit_local_census_patch_same_episode',
      });
      return getValueAtPath(local, path);
    }
    traceContext.add({
      path,
      strategy: 'copy_remote_value',
      winner: 'remote',
      reason: 'explicit_local_census_patch_different_episode',
    });
    return getValueAtPath(remote, path);
  }

  const ownership = resolvePatientFieldSyncOwnership(patientField);
  if (ownership === 'remoteCanonical') return scalar();

  const narrative = ownership === 'localNarrative';
  const structured = EPISODE_SCOPED_PATIENT_STRUCTURED_FIELDS.has(patientField);
  const keepRemote =
    !isSameParentBed ||
    ((narrative || structured) &&
      !shouldPreserveLocalPatientNarrative(remotePatient, localPatient));
  if (keepRemote) {
    traceContext.add(staleEpisodeTrace(path, narrative));
    return getValueAtPath(remote, path);
  }

  if (PATIENT_ID_ARRAY_FIELDS.has(patientField)) {
    return mergeArrayById(
      getValueAtPath(remote, path) as unknown[],
      getValueAtPath(local, path) as unknown[],
      traceContext,
      path
    );
  }

  if (patientField === 'devices') {
    return explicitPatientDevices(
      (getValueAtPath(local, path) as string[]) || [],
      path,
      traceContext
    );
  }

  return scalar();
};
