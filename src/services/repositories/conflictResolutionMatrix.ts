import { toRecordTimestamp } from './contracts/dailyRecordConsistency';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { applyPatches } from '@/utils/patchUtils';
import {
  CONFLICT_RESOLUTION_POLICY_VERSION,
  mergeRayenSyncHistory,
} from '@/services/repositories/conflictResolutionPolicy';
import {
  getValueAtPath,
  normalizeChangedPaths,
  readField,
  toIso,
} from '@/services/repositories/conflictResolutionUtils';
import {
  ConflictResolutionTrace,
  ConflictResolutionTraceContext,
  createConflictResolutionTraceContext,
  resolveScalarWithTrace,
  staleEpisodeTrace,
} from '@/services/repositories/conflictResolutionTrace';
import {
  PATIENT_ID_ARRAY_FIELDS,
  mergeObject,
  mergeArrayById,
  mergeBeds,
  mergeUniquePrimitiveArray,
  mergePatientData,
} from '@/services/repositories/conflictResolutionMergeUtils';
import { mergeMovementArrayById } from '@/services/repositories/conflictResolutionMovementMergePolicy';
import {
  isMovementField,
  type MovementField,
} from '@/domain/movements/movementReclassificationConcurrencyPolicy';
import {
  buildCompatibleDayShiftStaffingMirror,
  resolveStoredDayShiftSlots,
} from '@/services/staff/dailyRecordStaffing';
import { normalizeMovementBedConsistency } from '@/services/repositories/clinicalMovementBedConsistencyPolicy';
import { resolvePatientFieldSyncOwnership } from '@/services/repositories/dailyRecordSyncOwnershipPolicy';
import {
  shouldPreserveLocalPatientNarrative,
  EPISODE_SCOPED_PATIENT_STRUCTURED_FIELDS,
} from '@/services/repositories/patientEpisodeNarrativePolicy';
import { explicitPatientDevices } from '@/services/repositories/conflictResolutionDeviceMergeUtils';
import { isSameEpisodeForExplicitCensusPatch } from '@/services/repositories/explicitLocalCensusPatchPolicy';
import { isClinicalAuthorityBedField } from '@/services/storage/dailyRecordAuthorityContract';
import { CLINICAL_DERIVED_LAYOUT_FIELD } from '@/constants/clinicalDerived';
import { adoptStoredClinicalDerivedState } from '@/domain/clinical-derived/clinicalDerivedWriteHygiene';

const isVacantStaffingSlot = (value: string | null | undefined): boolean => {
  const normalized = String(value ?? '').trim();
  return normalized === '' || normalized === '--' || normalized === 'Vacante';
};

const STAFFING_SLOT_ARRAY_FIELDS = ['nursesNightShift', 'tensDayShift', 'tensNightShift'] as const;
type StaffingField = 'nursesDayShift' | (typeof STAFFING_SLOT_ARRAY_FIELDS)[number];

const resolveStaffingSlotArray = (
  remote: DailyRecord,
  local: DailyRecord,
  path: StaffingField,
  preferLocal: boolean,
  traceContext: ConflictResolutionTraceContext,
  preservePreferredVacancies = false
): string[] => {
  const slots = (record: DailyRecord) =>
    path === 'nursesDayShift' ? resolveStoredDayShiftSlots(record) : record[path] || [];
  const preferred = slots(preferLocal ? local : remote);
  const secondary = slots(preferLocal ? remote : local);
  const length = Math.max(preferred.length, secondary.length);

  traceContext.add({
    path,
    strategy: 'merge_fixed_staffing_slots',
    winner: 'merged',
    reason: preservePreferredVacancies
      ? 'staffing_slots_preserve_explicit_preferred_vacancies'
      : preferLocal
        ? 'staffing_slots_prefer_local_fill_vacancies'
        : 'staffing_slots_prefer_remote_fill_vacancies',
  });

  return Array.from({ length }, (_, index) => {
    const preferredValue = preferred[index] ?? '';
    const secondaryValue = secondary[index] ?? '';
    if (preservePreferredVacancies || !isVacantStaffingSlot(preferredValue)) {
      return preferredValue;
    }
    return isVacantStaffingSlot(secondaryValue) ? preferredValue : secondaryValue;
  });
};

const resolvePathValueWithMatrix = (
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

interface ConflictResolutionOptions {
  changedPaths?: string[];
}

export interface ConflictResolutionResult {
  record: DailyRecord;
  trace: ConflictResolutionTrace;
}

export const resolveDailyRecordConflict = (
  remote: DailyRecord,
  local: DailyRecord,
  options: ConflictResolutionOptions = {}
): DailyRecord => {
  return resolveDailyRecordConflictWithTrace(remote, local, options).record;
};

export const resolveDailyRecordConflictWithTrace = (
  remote: DailyRecord,
  local: DailyRecord,
  options: ConflictResolutionOptions = {}
): ConflictResolutionResult => {
  const traceContext = createConflictResolutionTraceContext();
  const changedPaths = normalizeChangedPaths(options.changedPaths);
  const resolved =
    changedPaths.length === 0 || changedPaths.includes('*')
      ? resolveWholeRecord(remote, local, traceContext)
      : resolveByChangedPaths(remote, local, changedPaths, traceContext);
  return {
    record: adoptRemoteClinicalDerivedState(
      remote,
      normalizeMovementBedConsistency(resolved).record,
      traceContext
    ),
    trace: {
      policyVersion: CONFLICT_RESOLUTION_POLICY_VERSION,
      entries: traceContext.entries,
    },
  };
};

/**
 * Split days (D9): the marker, and on a marked remote also `meta` and each episode's moved
 * clinical fields, come only from the remote; when the remote lacks them, so does the result.
 * Without a marker on either side the merge is returned untouched.
 */
const adoptRemoteClinicalDerivedState = (
  remote: DailyRecord,
  resolved: DailyRecord,
  traceContext: ConflictResolutionTraceContext
): DailyRecord => {
  const adopted = adoptStoredClinicalDerivedState(resolved, remote);
  if (adopted !== resolved) {
    traceContext.add({
      path: CLINICAL_DERIVED_LAYOUT_FIELD,
      strategy: 'copy_remote_value',
      winner: 'remote',
      reason: 'clinical_derived_remote_only',
    });
  }
  return adopted;
};

const HANDOFF_OBJECT_FIELDS = [
  'handoffSharedChecklist',
  'handoffDayChecklist',
  'handoffNightChecklist',
  'medicalHandoffBySpecialty',
  'medicalSignature',
  'medicalSignatureByScope',
  'medicalHandoffSentAtByScope',
  'medicalSignatureLinkTokenByScope',
] as const;

const resolveWholeRecord = (
  remote: DailyRecord,
  local: DailyRecord,
  traceContext: ConflictResolutionTraceContext
): DailyRecord => {
  const localTs = toRecordTimestamp(local.lastUpdated);
  const remoteTs = toRecordTimestamp(remote.lastUpdated);
  const preferLocal = localTs >= remoteTs;
  const preferred = preferLocal ? local : remote;
  const secondary = preferLocal ? remote : local;
  const staffing = (field: StaffingField) =>
    resolveStaffingSlotArray(remote, local, field, preferLocal, traceContext);
  const movements = <K extends MovementField>(field: K) =>
    mergeMovementArrayById<DailyRecord[K][number]>(
      remote[field],
      local[field],
      preferLocal,
      traceContext,
      field
    );
  const nursesDayShift = staffing('nursesDayShift');

  const structural = {
    date: remote.date || local.date,
    beds: mergeBeds(remote.beds, local.beds, preferLocal, traceContext, 'beds'),
    discharges: movements('discharges'),
    transfers: movements('transfers'),
    cma: movements('cma'),
    // Legacy nurses mirrors the day shift without sharing its mutable array.
    nurses: [...nursesDayShift],
    nursesDayShift,
    nursesNightShift: staffing('nursesNightShift'),
    tensDayShift: staffing('tensDayShift'),
    tensNightShift: staffing('tensNightShift'),
    activeExtraBeds: mergeUniquePrimitiveArray(
      remote.activeExtraBeds || [],
      local.activeExtraBeds || [],
      preferLocal,
      traceContext,
      'activeExtraBeds'
    ),
    rayenSyncHistory: mergeRayenSyncHistory(remote.rayenSyncHistory, local.rayenSyncHistory),
    rayenBedCollisionResolutions: mergeArrayById(
      remote.rayenBedCollisionResolutions || [],
      local.rayenBedCollisionResolutions || [],
      traceContext,
      'rayenBedCollisionResolutions'
    ),
    ...Object.fromEntries(
      HANDOFF_OBJECT_FIELDS.map(key => [
        key,
        mergeObject(remote[key], local[key], preferLocal, traceContext, key),
      ])
    ),
    lastUpdated: toIso(Math.max(remoteTs, localTs)),
  };

  const resolved: DailyRecord & Record<string, unknown> = {
    ...secondary,
    ...preferred,
    ...structural,
  };
  const scalarKeys = new Set([...Object.keys(remote), ...Object.keys(local)]);
  scalarKeys.forEach(key => {
    if (Object.hasOwn(structural, key)) return;
    resolved[key] = resolveScalarWithTrace(
      key,
      readField(remote, key),
      readField(local, key),
      preferLocal,
      traceContext
    );
  });

  return resolved;
};

const resolveByChangedPaths = (
  remote: DailyRecord,
  local: DailyRecord,
  changedPaths: string[],
  traceContext: ConflictResolutionTraceContext
): DailyRecord => {
  const patches: DailyRecordPatch = {};

  for (const path of changedPaths) {
    const [root = '', second, third] = path.split('.');

    if (root === 'beds') {
      if (!second) {
        patches.beds = mergeBeds(
          remote.beds,
          local.beds,
          true,
          traceContext,
          'beds',
          // The caller explicitly listed `beds` as a changed path, so every
          // bed under it is treated as locally edited. This preserves the
          // "intentional clear" semantics for bulk bed clears while still
          // letting `resolveWholeRecord` (without paths) drop the heuristic
          // for beds that were never touched. See issue #16.
          true
        );
        continue;
      }

      if (!third) {
        const remoteBed = remote.beds[second];
        const localBed = local.beds[second];
        patches[`beds.${second}`] = mergePatientData(
          remoteBed,
          localBed,
          true,
          traceContext,
          `beds.${second}`,
          // Single-bed path: caller asserts this bed was explicitly edited
          // locally, so an empty local payload counts as intentional clear.
          true
        );
        continue;
      }

      patches[path] = resolvePathValueWithMatrix(remote, local, path, traceContext);
      continue;
    }

    if (isMovementField(root) || root === 'rayenBedCollisionResolutions') {
      Object.assign(patches, {
        [root]: mergeMovementArrayById<unknown>(
          remote[root],
          local[root],
          true,
          traceContext,
          root
        ),
      });
      continue;
    }

    if (root === 'nurses' || root === 'nursesDayShift') {
      const day = resolveStaffingSlotArray(
        remote,
        local,
        'nursesDayShift',
        true,
        traceContext,
        true
      );
      Object.assign(patches, buildCompatibleDayShiftStaffingMirror(day));
      continue;
    }
    const shift = STAFFING_SLOT_ARRAY_FIELDS.find(field => field === root);
    if (shift) {
      patches[shift] = resolveStaffingSlotArray(remote, local, shift, true, traceContext, true);
      continue;
    }

    if (root === 'activeExtraBeds') {
      patches[root] = mergeUniquePrimitiveArray(
        remote[root] || [],
        local[root] || [],
        true,
        traceContext,
        root
      );
      continue;
    }

    if (root === 'rayenSyncHistory') {
      patches[root] = mergeRayenSyncHistory(remote.rayenSyncHistory, local.rayenSyncHistory);
      traceContext.add({
        path: root,
        strategy: 'merge_array_by_id',
        winner: 'merged',
        reason: 'union_preserve_local_override',
      });
      continue;
    }

    patches[path] = resolveScalarWithTrace(
      path,
      getValueAtPath(remote, path),
      getValueAtPath(local, path),
      true,
      traceContext
    );
  }

  const merged = applyPatches(remote, patches);
  merged.lastUpdated = toIso(
    Math.max(toRecordTimestamp(remote.lastUpdated), toRecordTimestamp(local.lastUpdated))
  );
  return merged;
};
