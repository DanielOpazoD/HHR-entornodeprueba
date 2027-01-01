import { useQueryClient } from '@tanstack/react-query';
import { useRepositories } from '@/context/RepositoryContext';
import { setAcknowledgedDailyRecordQueryData } from '@/hooks/controllers/dailyRecordConfirmedCacheController';
import { markDailyRecordRemoteConfirmed } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import { runExclusiveDailyRecordWrite } from '@/services/repositories/dailyRecordWriteCoordinator';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import { canReviewCase } from '../domain/reviewHistory';
import { rayenStructuralSaveOptions } from '../workflow/rayenCensusPersistenceGuard';
import { ownerKey } from '../domain/reviewReceipt';
import type { RecoveryCase } from '../domain/rayenRecoveryCases';
import { movementPatch } from '../workflow/movementReview';

// A partial update flattens bed objects and can leave the old episode behind.
// Replace both occupants on the exact server revision, as for a structural import.
export function useReviewedBedMove() {
  const { dailyRecord } = useRepositories();
  const queryClient = useQueryClient();
  return async (
    base: DailyRecord,
    item: RecoveryCase,
    target: string,
    receipt: RayenManualReview,
    session: AuthoringSessionGuard,
    swapKey?: string
  ) => {
    const day = base.date;
    return runExclusiveDailyRecordWrite(
      day,
      async dailyRecordWriteLease => {
        session.check();
        const local = await dailyRecord.getLocalForDateWithMeta(day);
        session.check();
        if (local.hasPendingWritesForDate || local.writeState !== 'none')
          throw new Error('Revisa los cambios locales antes de mover al paciente.');
        const remote = await dailyRecord.getAuthoritativeForDate(day);
        session.check();
        if (
          !remote?.lastUpdated ||
          remote.date !== day ||
          remote.lastUpdated !== base.lastUpdated ||
          !remote.beds[target] ||
          !base.beds[target] ||
          ownerKey(base.beds[target]) !== ownerKey(remote.beds[target]) ||
          !canReviewCase(remote, item)
        )
          throw new Error('Revisa el censo actualizado.');
        const patch = movementPatch(remote, item, target, receipt, swapKey);
        const beds = {
          ...remote.beds,
          [item.bed]: patch['beds.' + item.bed] as PatientData,
          [target]: patch['beds.' + target] as PatientData,
        };
        const result = await dailyRecord.save({ ...remote, beds }, remote.lastUpdated, {
          authoringSession: session.session,
          baseRecord: remote,
          ...rayenStructuralSaveOptions,
          dailyRecordWriteLease,
        });
        session.check();
        if (result.state === 'local' && result.savedHere) return null;
        const confirmed = result.confirmedRecord;
        if (
          result.state !== 'confirmed' ||
          !confirmed ||
          confirmed.date !== day ||
          confirmed.beds[item.bed]?.clinicalEpisodeId === item.episode ||
          (swapKey &&
            (confirmed.beds[item.bed]?.clinicalEpisodeId !==
              remote.beds[target].clinicalEpisodeId ||
              confirmed.beds[item.bed]?.bedReview?.at !== receipt.at)) ||
          confirmed.beds[target]?.clinicalEpisodeId !== item.episode ||
          confirmed.beds[target]?.bedReview?.at !== receipt.at
        )
          throw new Error('Comprueba la ubicación en el censo.');
        // A failure updating this tab cannot undo a verified server receipt.
        try {
          markDailyRecordRemoteConfirmed(day, {
            source: 'write',
            remoteLastUpdated: confirmed.lastUpdated,
            previousRecord: remote,
            confirmedRecord: confirmed,
          });
          const displayed = await setAcknowledgedDailyRecordQueryData(
            queryClient,
            day,
            result.localProjectionRecord ?? confirmed,
            confirmed,
            undefined,
            { stillCurrent: session.isCurrent, retainedProjection: !!result.localProjectionRecord }
          );
          return { confirmed, stale: result.localCopy === 'stale' || displayed === false };
        } catch {
          session.check();
          return { confirmed, stale: true };
        }
      },
      { kind: 'structural_sync' }
    );
  };
}
