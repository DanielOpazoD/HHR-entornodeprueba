import { admitRemoteDailyRecords } from './dailyRecordLocalCachePersistence';
import {
  inspectLocalRecordAdmission,
  type LocalRecordBase,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  createLocalRuntimeReadResult,
  createNotFoundDailyRecordReadResult,
} from './dailyRecordReadResultController';
import {
  createDailyRecordReadResult,
  createUnavailableDailyRecordReadResult,
  type DailyRecordReadResult,
} from './contracts/dailyRecordQueries';
import type { DailyRecordRemoteLoadResult } from './dailyRecordRemoteLoader';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';

interface ResolveRemoteGoldenPathReadResultInput {
  date: string;
  remoteReadResult: DailyRecordRemoteLoadResult;
  base?: LocalRecordBase;
  isCurrent?: () => boolean;
}
/**
 * What the server answered for one day, admitted against this computer's copy. The only resolver
 * of a server observation: the point read and the listener both pass through it, so this computer
 * keeps the server's day exactly as the server has it (migrated only), whichever channel brought
 * it. A copy prepared here would differ from the server and give the next edit a base the server
 * never had (SAVE-02); writes prepare the day themselves.
 */
export const resolveRemoteGoldenPathReadResult = async ({
  date,
  remoteReadResult: remote,
  base = remote.issuedAgainst,
  isCurrent,
}: ResolveRemoteGoldenPathReadResultInput): Promise<DailyRecordReadResult> => {
  const candidate = remote.record;
  const decision =
    candidate && !remote.hasPendingWrites
      ? (
          await admitRemoteDailyRecords([
            {
              record: candidate,
              remoteRecord: remote.serverConfirmed ? remote.record : null,
              serverConfirmed: remote.serverConfirmed,
              expectedBase: base,
              isCurrent,
            },
          ])
        )[0]
      : undefined;
  const admission =
    decision ?? (await inspectLocalRecordAdmission(date, base ?? { kind: 'unknown' }, null));
  const record = 'stored' in admission ? admission.stored : admission.record;
  if (admission.status === 'superseded' || (isCurrent && !isCurrent())) {
    const result = record
      ? createLocalRuntimeReadResult(date, record)
      : createNotFoundDailyRecordReadResult(date, 'not_requested');
    return { ...result, publication: 'superseded' };
  }
  if (!record) {
    if (!remote.serverConfirmed) return createUnavailableDailyRecordReadResult(date);
    return { ...createNotFoundDailyRecordReadResult(date, 'missing'), serverConfirmed: true };
  }
  // Only admission of a candidate can compose pending writes. Inspection alone
  // can still prove a remote absence while keeping the local day (SAVE-01).
  const retained = decision?.status === 'retained_pending';
  if (
    retained ||
    !candidate ||
    !remote.serverConfirmed ||
    !arePatchValuesDeepEqual(record, candidate)
  ) {
    return createLocalRuntimeReadResult(date, record, 'retained', {
      // A pending copy is confirmed only when composed over the confirmed server day.
      serverConfirmed: remote.serverConfirmed && (!retained || decision.serverComposed),
      conflictSummary:
        remote.serverConfirmed && !candidate
          ? { kind: 'remote_missing', sourceOfTruth: 'local' }
          : null,
    });
  }
  return createDailyRecordReadResult(date, record, remote.source, {
    serverConfirmed: remote.serverConfirmed,
    compatibilityTier: remote.compatibilityTier,
    compatibilityIntensity: remote.compatibilityIntensity,
    migrationRulesApplied: remote.migrationRulesApplied,
    consistencyState: 'remote_authoritative',
    sourceOfTruth: 'remote',
  });
};
