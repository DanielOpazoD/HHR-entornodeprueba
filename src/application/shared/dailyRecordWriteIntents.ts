import type { ApplyDailyRecordPatchOptions } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type {
  ClinicalCribCreateRequest,
  IntentionalBedClearRequest,
} from '@/types/domain/intentionalBedClear';
import type { SpecialtyManualIntent } from '@/types/domain/specialtyDecision';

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
