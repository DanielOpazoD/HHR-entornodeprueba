import type { PatientData } from '@/types/domain/patient';

import { useMemo } from 'react';
import { useMutationState } from '@tanstack/react-query';
import {
  getDailyRecordPatchMutationKey,
  resolvePendingClinicalCribCreateTarget,
  resolvePendingIntentionalClearTarget,
  type PendingClinicalCribCreateTarget,
  type PendingIntentionalClearTarget,
} from '@/hooks/controllers/dailyRecordPatchMutationController';

export interface PendingIntentionalClearTargets {
  bedIds: ReadonlySet<string>;
  clinicalCribBedIds: ReadonlySet<string>;
}

const EMPTY_CLEAR_TARGETS: PendingIntentionalClearTargets = Object.freeze({
  bedIds: new Set<string>(),
  clinicalCribBedIds: new Set<string>(),
});

const EMPTY_CRIB_CREATES: ReadonlyMap<string, PatientData> = new Map<string, PatientData>();

export const usePendingIntentionalClearTargets = (date: string): PendingIntentionalClearTargets => {
  const pendingTargets = useMutationState<PendingIntentionalClearTarget>({
    filters: {
      mutationKey: getDailyRecordPatchMutationKey(date),
      status: 'pending',
      predicate: mutation =>
        resolvePendingIntentionalClearTarget(mutation.state.variables) !== null,
    },
    select: mutation => resolvePendingIntentionalClearTarget(mutation.state.variables)!,
  });

  return useMemo(() => {
    if (pendingTargets.length === 0) return EMPTY_CLEAR_TARGETS;
    const bedIds = new Set<string>();
    const clinicalCribBedIds = new Set<string>();
    pendingTargets.forEach(target => {
      if (target.target === 'clinicalCrib') clinicalCribBedIds.add(target.bedId);
      else bedIds.add(target.bedId);
    });
    return { bedIds, clinicalCribBedIds };
  }, [pendingTargets]);
};

/**
 * Crib drafts whose guarded creation is pending confirmation, keyed by bed.
 * Mirrors the pending-clear projection: the mutation enters `pending` before
 * onMutate waits for the per-date turn, so the provisional row can appear at
 * click time while remote authority stays the only durable source.
 */
export const usePendingClinicalCribCreates = (date: string): ReadonlyMap<string, PatientData> => {
  const pendingTargets = useMutationState<PendingClinicalCribCreateTarget>({
    filters: {
      mutationKey: getDailyRecordPatchMutationKey(date),
      status: 'pending',
      predicate: mutation =>
        resolvePendingClinicalCribCreateTarget(mutation.state.variables) !== null,
    },
    select: mutation => resolvePendingClinicalCribCreateTarget(mutation.state.variables)!,
  });

  return useMemo(() => {
    if (pendingTargets.length === 0) return EMPTY_CRIB_CREATES;
    const cribsByBedId = new Map<string, PatientData>();
    pendingTargets.forEach(target => {
      cribsByBedId.set(target.bedId, target.crib);
    });
    return cribsByBedId;
  }, [pendingTargets]);
};
