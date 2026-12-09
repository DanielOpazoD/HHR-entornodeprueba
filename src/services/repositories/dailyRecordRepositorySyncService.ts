import { guardAuthoringSession } from '@/services/session/authoringSession';
import { captureLocalRecordBase } from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  subscribeToRecord,
  isServerConfirmedSnapshot,
} from '@/services/storage/firestore/firestoreRecordQueries';
import { describeRemoteDailyRecord } from '@/services/repositories/dailyRecordRemoteLoader';
import { resolveRemoteGoldenPathReadResult } from '@/services/repositories/dailyRecordRemoteReadController';
import {
  createUnavailableDailyRecordReadResult,
  type DailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import { dailyRecordSyncLogger } from '@/services/repositories/repositoryLoggers';

/**
 * The day as the listener sees it. Each server snapshot goes through the same admission as a point
 * read (`resolveRemoteGoldenPathReadResult`), so one server day is kept here in one form whichever
 * channel brought it. A snapshot with pending writes is this tab's own echo and is not resolved.
 */
export const subscribeDetailed = (
  date: string,
  callback: (result: DailyRecordReadResult) => void,
  onFailure?: (result: DailyRecordReadResult) => void
): (() => void) => {
  let active = true;
  let issued = 0;
  const session = guardAuthoringSession();
  const isCurrent = (revision: number) => active && revision === issued && session.isCurrent();
  const reportFailure = (stage: 'consumer' | 'resolution') =>
    dailyRecordSyncLogger.warn('Daily record subscription failed', { date, stage });
  const deliver = (notify: () => void) => {
    try {
      notify();
    } catch {
      reportFailure('consumer');
    }
  };
  const fail = () => deliver(() => onFailure?.(createUnavailableDailyRecordReadResult(date)));

  const unsubscribe = subscribeToRecord(
    date,
    (record, hasPendingWrites, metadata) => {
      if (!active) return;
      const revision = ++issued;
      if (hasPendingWrites) return;
      void (async () => {
        const [base, remoteReadResult] = await Promise.all([
          captureLocalRecordBase(date),
          describeRemoteDailyRecord(date, record, {
            serverConfirmed: isServerConfirmedSnapshot(metadata),
          }),
        ]);
        return resolveRemoteGoldenPathReadResult({
          date,
          remoteReadResult,
          base,
          isCurrent: () => isCurrent(revision),
        });
      })().then(
        result => {
          if (isCurrent(revision)) deliver(() => callback(result));
        },
        () => {
          if (!isCurrent(revision)) return;
          reportFailure('resolution');
          fail();
        }
      );
    },
    () => {
      if (!active) return;
      active = false;
      fail();
    }
  );

  return () => {
    active = false;
    unsubscribe();
  };
};
