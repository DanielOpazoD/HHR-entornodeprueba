import type { PatientData } from '@/types/domain/patient';

import { resolveConflictDomainContextForPath } from '@/services/repositories/conflictResolutionDomainPolicy';
import { isEmptyClinicalValue } from '@/services/repositories/conflictResolutionPolicy';
import { resolvePatientFieldSyncOwnership } from '@/services/repositories/dailyRecordSyncOwnershipPolicy';
import { isSameEpisodeForExplicitCensusPatch } from '@/services/repositories/explicitLocalCensusPatchPolicy';
import { isClinicalAuthorityBedField } from '@/services/storage/dailyRecordAuthorityContract';
import {
  hasPatientIdentityOrClinicalContent,
  shouldPreserveLocalPatientNarrative,
  EPISODE_SCOPED_PATIENT_STRUCTURED_FIELDS,
} from '@/services/repositories/patientEpisodeNarrativePolicy';
import {
  indexItemsById,
  isPlainObject,
  isPrimitive,
  readField,
} from '@/services/repositories/conflictResolutionUtils';
import {
  mergePatientDevices,
  filterDeviceDetailsToActiveOrRetired,
} from '@/services/repositories/conflictResolutionDeviceMergeUtils';
import {
  ConflictResolutionTraceContext,
  resolveScalarWithTrace,
  staleEpisodeTrace,
} from '@/services/repositories/conflictResolutionTrace';

export const PATIENT_ID_ARRAY_FIELDS = new Set([
  'clinicalEvents',
  'deviceInstanceHistory',
  'medicalHandoffEntries',
]);

const resolveArrayMergeReason = (path: string): string => {
  const context = resolveConflictDomainContextForPath(path);
  if (context === 'movements') {
    return 'movements_union_preserve_local_override';
  }
  return 'union_preserve_local_override';
};

const resolveUniqueArrayMergeReason = (path: string, preferLocal: boolean): string => {
  const context = resolveConflictDomainContextForPath(path);
  if (context === 'staffing') {
    return preferLocal ? 'staffing_union_prefer_local_order' : 'staffing_union_prefer_remote_order';
  }
  return preferLocal ? 'union_prefer_local_order' : 'union_prefer_remote_order';
};

const resolveObjectMergeReason = (path: string): string => {
  const context = resolveConflictDomainContextForPath(path);
  if (context === 'handoff') {
    return 'handoff_merge_object_fields';
  }
  return 'merge_object_fields';
};

export const mergeArrayById = <T>(
  remote: T[] = [],
  local: T[] = [],
  traceContext?: ConflictResolutionTraceContext,
  path = ''
): T[] => {
  const output = indexItemsById(remote, local);
  traceContext?.add({
    path,
    strategy: 'merge_array_by_id',
    winner: 'merged',
    reason: resolveArrayMergeReason(path),
  });

  return Array.from(output.values());
};

export const mergeUniquePrimitiveArray = (
  remote: string[] = [],
  local: string[] = [],
  preferLocal: boolean,
  traceContext?: ConflictResolutionTraceContext,
  path = ''
): string[] => {
  const preferred = preferLocal ? local : remote;
  const secondary = preferLocal ? remote : local;
  traceContext?.add({
    path,
    strategy: 'merge_unique_primitive_array',
    winner: 'merged',
    reason: resolveUniqueArrayMergeReason(path, preferLocal),
  });
  return Array.from(new Set([...(preferred || []), ...(secondary || [])]));
};

export const mergeUnknown = (
  remote: unknown,
  local: unknown,
  preferLocal: boolean,
  path = '',
  traceContext?: ConflictResolutionTraceContext
): unknown => {
  if (Array.isArray(remote) || Array.isArray(local)) {
    const remoteArray = Array.isArray(remote) ? remote : [];
    const localArray = Array.isArray(local) ? local : [];
    const hasObjectItem =
      remoteArray.some(item => item !== null && typeof item === 'object') ||
      localArray.some(item => item !== null && typeof item === 'object');
    if (hasObjectItem) {
      return mergeArrayById(remoteArray, localArray, traceContext, path);
    }
    return mergeUniquePrimitiveArray(
      remoteArray.filter(isPrimitive).map(String),
      localArray.filter(isPrimitive).map(String),
      preferLocal,
      traceContext,
      path
    );
  }

  if (isPlainObject(remote) || isPlainObject(local)) {
    return mergeObject(
      isPlainObject(remote) ? remote : {},
      isPlainObject(local) ? local : {},
      preferLocal,
      traceContext,
      path
    );
  }
  return resolveScalarWithTrace(path, remote, local, preferLocal, traceContext);
};

export const mergeObject = (
  remote: object | undefined,
  local: object | undefined,
  preferLocal: boolean,
  traceContext?: ConflictResolutionTraceContext,
  pathPrefix = ''
): object | undefined => {
  if (!remote && !local) return undefined;
  if (!remote) return local;
  if (!local) return remote;

  const result: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(remote), ...Object.keys(local)]);
  traceContext?.add({
    path: pathPrefix || '*',
    strategy: 'merge_object',
    winner: 'merged',
    reason: resolveObjectMergeReason(pathPrefix || '*'),
  });

  keys.forEach(key => {
    const childPath = pathPrefix ? `${pathPrefix}.${key}` : key;
    result[key] = mergeUnknown(
      readField(remote, key),
      readField(local, key),
      preferLocal,
      childPath,
      traceContext
    );
  });

  return result;
};

export const mergePatientData = (
  remotePatient: PatientData | undefined,
  localPatient: PatientData | undefined,
  preferLocal: boolean,
  traceContext?: ConflictResolutionTraceContext,
  pathPrefix = 'beds',
  // True when the caller knows this specific bed was explicitly modified
  // locally (e.g. came from `resolveByChangedPaths` with a `beds.<id>` path
  // in `changedPaths`). False when merging a whole record where we cannot
  // distinguish "intentionally cleared by user" from "never touched, just
  // the bootstrap default". Without this flag the "preserve local clear"
  // branch would silently drop legitimate concurrent updates from another
  // user/tab on beds that the local actor never edited (issue #16).
  isExplicitlyChangedPath = false
): PatientData => {
  if (!remotePatient || !localPatient) {
    if (!remotePatient && !localPatient) return {} as PatientData;
    traceContext?.add({
      path: pathPrefix,
      strategy: 'copy_local_value',
      winner: localPatient ? 'local' : 'remote',
      reason: localPatient ? 'remote_patient_missing' : 'local_patient_missing',
    });
    return (localPatient || remotePatient) as PatientData;
  }

  if (preferLocal) {
    const occupied = hasPatientIdentityOrClinicalContent(localPatient);
    if (
      (occupied || isExplicitlyChangedPath) &&
      occupied !== hasPatientIdentityOrClinicalContent(remotePatient)
    ) {
      traceContext?.add({
        path: pathPrefix,
        strategy: 'copy_local_value',
        winner: 'local',
        reason: occupied ? 'local_patient_replacement' : 'intentional_local_bed_clear',
      });
      return localPatient;
    }
  }

  const merged: Partial<PatientData> & Record<string, unknown> = {};
  const keys = new Set([...Object.keys(remotePatient), ...Object.keys(localPatient)]);
  const preserveLocalNarrative = shouldPreserveLocalPatientNarrative(remotePatient, localPatient);
  const sameEpisode = isSameEpisodeForExplicitCensusPatch(remotePatient, localPatient);
  traceContext?.add({
    path: pathPrefix,
    strategy: 'merge_patient',
    winner: 'merged',
    reason: 'clinical_merge_patient_fields',
  });

  keys.forEach(key => {
    const remoteValue = readField(remotePatient, key);
    const localValue = readField(localPatient, key);

    const path = `${pathPrefix}.${key}`;
    if (
      isClinicalAuthorityBedField(key) &&
      isEmptyClinicalValue(remoteValue) &&
      !isEmptyClinicalValue(localValue) &&
      sameEpisode
    ) {
      merged[key] = localValue;
      traceContext?.add({
        path,
        strategy: 'copy_local_value',
        winner: 'local',
        reason: 'explicit_local_census_patch_same_episode',
      });
      return;
    }

    const ownership = resolvePatientFieldSyncOwnership(key);
    if (ownership === 'remoteCanonical') {
      merged[key] = resolveScalarWithTrace(
        path,
        remoteValue,
        localValue,
        preferLocal,
        traceContext
      );
      return;
    }

    const narrative = ownership === 'localNarrative';
    if (
      !preserveLocalNarrative &&
      (narrative || EPISODE_SCOPED_PATIENT_STRUCTURED_FIELDS.has(key))
    ) {
      merged[key] = remoteValue;
      traceContext?.add(staleEpisodeTrace(path, narrative));
      return;
    }

    if (PATIENT_ID_ARRAY_FIELDS.has(key)) {
      merged[key] = mergeArrayById(
        (remoteValue as unknown[]) || [],
        (localValue as unknown[]) || [],
        traceContext,
        path
      );
      return;
    }

    if (key === 'devices') {
      merged[key] = mergePatientDevices(
        (remoteValue as string[]) || [],
        (localValue as string[]) || [],
        localPatient.deviceDetails,
        localPatient.deviceInstanceHistory,
        preferLocal,
        traceContext,
        path,
        isExplicitlyChangedPath
      );
      return;
    }

    if (key === 'clinicalCrib') {
      if (!remoteValue && !localValue) {
        merged[key] = undefined;
        return;
      }
      merged[key] = mergePatientData(
        remoteValue as PatientData | undefined,
        localValue as PatientData | undefined,
        preferLocal,
        traceContext,
        path,
        isExplicitlyChangedPath
      );
      return;
    }

    merged[key] = mergeUnknown(remoteValue, localValue, preferLocal, path, traceContext);
  });

  filterDeviceDetailsToActiveOrRetired(merged);

  // Built key by key from two PatientData values; the compiler cannot follow a merge by run-time key.
  return merged as PatientData;
};

export const mergeBeds = (
  remoteBeds: Record<string, PatientData>,
  localBeds: Record<string, PatientData>,
  preferLocal: boolean,
  traceContext?: ConflictResolutionTraceContext,
  pathPrefix = 'beds',
  // Forwarded to `mergePatientData` for every bed in this merge. Pass `true`
  // only when the caller knows every bed under `pathPrefix` was explicitly
  // edited locally (e.g. `resolveByChangedPaths` with a `'beds'` root path).
  // Default `false` keeps the safe whole-record semantics where we cannot
  // tell intentional clears apart from untouched bootstrap defaults.
  isExplicitlyChangedPath = false
): Record<string, PatientData> => {
  const merged: Record<string, PatientData> = {};
  const bedIds = new Set([...Object.keys(remoteBeds || {}), ...Object.keys(localBeds || {})]);
  traceContext?.add({
    path: pathPrefix,
    strategy: 'merge_beds',
    winner: 'merged',
    reason: 'clinical_merge_union_by_bed_id',
  });

  bedIds.forEach(bedId => {
    merged[bedId] = mergePatientData(
      remoteBeds?.[bedId],
      localBeds?.[bedId],
      preferLocal,
      traceContext,
      `beds.${bedId}`,
      isExplicitlyChangedPath
    );
  });

  return merged;
};
