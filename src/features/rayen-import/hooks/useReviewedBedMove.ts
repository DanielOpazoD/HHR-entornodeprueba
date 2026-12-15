import { useQueryClient } from '@tanstack/react-query';
import { useRepositories } from '@/context/RepositoryContext';
import { setAcknowledgedDailyRecordQueryData } from '@/hooks/controllers/dailyRecordConfirmedCacheController';
import { markDailyRecordRemoteConfirmed } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import { runExclusiveDailyRecordWrite } from '@/services/repositories/dailyRecordWriteCoordinator';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import { recoveryCases, recoveryCaseKey, type RecoveryCase } from '../domain/rayenRecoveryCases';
import { movementPatch } from '../domain/movementReview';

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
    session: AuthoringSessionGuard
  ) => {
    const day = base.date;
    await runExclusiveDailyRecordWrite(
      day,
      async dailyRecordWriteLease => {
        session.check();
        const [remote, local] = await Promise.all([
          dailyRecord.getAuthoritativeForDate(day),
          dailyRecord.getLocalForDateWithMeta(day),
        ]);
        session.check();
        if (
          !remote?.lastUpdated ||
          remote.date !== day ||
          remote.lastUpdated !== base.lastUpdated ||
          local.hasPendingWritesForDate ||
          local.writeState !== 'none' ||
          !recoveryCases(remote).some(c => recoveryCaseKey(c) === recoveryCaseKey(item))
        )
          throw new Error('Revisa el censo actualizado.');
        const patch = movementPatch(remote, item, target, receipt);
        const beds = {
          ...remote.beds,
          [item.bed]: patch['beds.' + item.bed] as PatientData,
          [target]: patch['beds.' + target] as PatientData,
        };
        const result = await dailyRecord.save({ ...remote, beds }, remote.lastUpdated, {
          authoringSession: session.session,
          baseRecord: remote,
          requireConfirmedRecord: true,
          rayenStructuralWriteGuard: true,
          dailyRecordWriteLease,
        });
        session.check();
        const confirmed = result.confirmedRecord;
        if (
          result.state !== 'confirmed' ||
          !confirmed ||
          confirmed.date !== day ||
          confirmed.beds[item.bed]?.clinicalEpisodeId === item.episode ||
          confirmed.beds[target]?.clinicalEpisodeId !== item.episode ||
          confirmed.beds[target]?.bedReview?.at !== receipt.at
        )
          throw new Error('Comprueba la ubicación en el censo.');
        markDailyRecordRemoteConfirmed(day, {
          source: 'write',
          remoteLastUpdated: confirmed.lastUpdated,
          previousRecord: remote,
          confirmedRecord: confirmed,
        });
        await setAcknowledgedDailyRecordQueryData(
          queryClient,
          day,
          result.localProjectionRecord ?? confirmed,
          confirmed,
          undefined,
          { stillCurrent: session.isCurrent, retainedProjection: !!result.localProjectionRecord }
        );
      },
      { kind: 'structural_sync' }
    );
  };
}
