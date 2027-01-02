import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordWritePort } from '@/application/ports/dailyRecordPort';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';

import type {
  ClinicalCribCreateRequest,
  IntentionalBedClearRequest,
} from '@/types/domain/intentionalBedClear';
import type { SpecialtyManualIntent } from '@/types/domain/specialtyDecision';

/** Options for this layer's daily-record writes. */

export type ApplyDailyRecordPatchOptions = {
  /**
   * Wait for the remote authority to return the exact committed record before
   * exposing the mutation as successful. Used for destructive actions and
   * signed evaluations whose optimistic state must not imply durable persistence.
   */
  consistency?: 'eventual' | 'remote_confirmed';
  /** Reject concurrent journal writes instead of merging a stale signed evaluation. */
  requireAtomicCas?: boolean;
  /** Exact census revision on which the signed round was prepared. */
  baseRecord?: DailyRecord;
  /**
   * Reflect a remote-confirmed mutation immediately in the census while retaining rollback on
   * rejection. Reserved for narrow, reversible UI transitions such as clinical-crib lifecycle.
   */
  optimisticRemoteConfirmed?: boolean;
  /** Create-only intent bound to the parent episode and an empty remote crib slot. */
  clinicalCribCreate?: ClinicalCribCreateRequest;
  /** Explicit user-confirmed destructive intent; never inferred from an empty patch. */
  intentionalBedClear?: IntentionalBedClearRequest;
  /** Exact online decision; cannot enter the generic offline merge queue. */
  specialtyIntent?: SpecialtyManualIntent;
};

export type ApplyDailyRecordPatch = (
  patch: DailyRecordPatch,
  options?: ApplyDailyRecordPatchOptions
) => Promise<void>;
export type PersistDailyRecord = (record: DailyRecord, baseRecord?: DailyRecord) => Promise<void>;

/**
 * The server-confirmed writes a census action may ask for. A caller names what it is doing; the
 * options each one needs are written once, here. An ordinary edit passes no options at all.
 */
export const dailyRecordWrite = {
  /**
   * A signed evaluation or paperwork prepared on one exact census revision. The server rejects
   * it, never merges it, if the day changed since `baseRecord` (the census on screen by default).
   */
  signedRevision: (baseRecord?: DailyRecord): ApplyDailyRecordPatchOptions => ({
    consistency: 'remote_confirmed',
    requireAtomicCas: true,
    ...(baseRecord && { baseRecord }),
  }),

  /** An exact online specialty decision; it cannot enter the offline merge queue. */
  specialtyDecision: (specialtyIntent: SpecialtyManualIntent): ApplyDailyRecordPatchOptions => ({
    consistency: 'remote_confirmed',
    requireAtomicCas: true,
    specialtyIntent,
  }),

  /**
   * A user-confirmed clear of an occupied bed or clinical crib. Shown at once and rolled back if
   * the server rejects it.
   */
  bedClear: (intentionalBedClear: IntentionalBedClearRequest): ApplyDailyRecordPatchOptions => ({
    consistency: 'remote_confirmed',
    optimisticRemoteConfirmed: true,
    intentionalBedClear,
  }),

  /**
   * A new clinical crib bound to its confirmed parent. Shown at once and rolled back if the
   * server rejects it.
   */
  cribCreate: (clinicalCribCreate: ClinicalCribCreateRequest): ApplyDailyRecordPatchOptions => ({
    consistency: 'remote_confirmed',
    optimisticRemoteConfirmed: true,
    clinicalCribCreate,
  }),
} as const;

// A background edit can stay in its author's queue. Resolving an admin conflict needs server confirmation.
export async function updateHistoricalPatient(
  repository: Pick<DailyRecordWritePort, 'updatePartial'>,
  author: AuthoringSessionGuard,
  baseRecord: DailyRecord,
  patch: DailyRecordPatch,
  mode: 'background' | 'resolve'
) {
  author.check();
  const result = await repository.updatePartial(baseRecord.date, patch, {
    baseRecord,
    authoringSession: author.session,
    requireAtomicCas: true,
    requireRemoteAuthorityFirst: mode === 'resolve',
  });
  author.check();
  if (
    result.date !== baseRecord.date ||
    (result.state !== 'confirmed' &&
      !(mode === 'background' && result.state === 'local' && result.savedHere))
  )
    throw new Error('No se confirmó la corrección del historial.');
}
