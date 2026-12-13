import { captureAuthoringSession } from '@/services/session/authoringSession';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  isDailyRecordWriteRejectedResult,
  toDailyRecordWriteError,
  type DailyRecordWriteResult,
} from '@/services/repositories/contracts/dailyRecordResults';
import { assertRayenCensusPersistenceConfirmed } from '../hooks/rayenCensusPersistenceGuard';

/**
 * Whether a cross-day patch waits in this computer's queue instead of counting as applied: the
 * server did not take it and only this computer keeps it. A refusal that kept nothing throws.
 */
export const isHistoricalPatchOnlyQueued = (result: DailyRecordWriteResult): boolean => {
  if (result.state === 'confirmed' || !isDailyRecordWriteRejectedResult(result)) return false;
  // Only proven local persistence can be described as queued after a remote rejection.
  if (result.savedHere) return true;
  throw toDailyRecordWriteError(result, 'No se confirmó el guardado histórico.');
};

/** Movement and matching occupancy repair must reach authority together, without an invalid midpoint. */
export const persistHistoricalOccupancyCorrection = async (
  repository: DailyRecordRepositoryPort,
  base: DailyRecord,
  corrected: DailyRecord,
  authoringSession = captureAuthoringSession()
): Promise<void> => {
  const result = await repository.save(corrected, base.lastUpdated, {
    authoringSession,
    rayenStructuralWriteGuard: true,
    requireConfirmedRecord: true,
  });
  assertRayenCensusPersistenceConfirmed({ record: corrected, result });
  if (result.state !== 'confirmed' || result.confirmedRecord?.date !== base.date)
    throw new Error('No se confirmó la conciliación del censo histórico.');
};
