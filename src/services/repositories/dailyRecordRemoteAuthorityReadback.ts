import type { DailyRecord } from '@/types/domain/dailyRecord';
import { logger } from '@/services/utils/loggerService';
import { isValidRemoteAuthorityRecord } from '@/services/repositories/dailyRecordRemotePersistenceState';

export interface RemoteAuthorityWriteResult {
  recordState?: {
    lastUpdated: string;
    meta: Record<string, unknown>;
    record?: DailyRecord;
  };
}

/**
 * `missing`: the server has no confirmed version of this write yet. `unavailable`: the readback
 * itself failed, so nothing is known about the server copy. Both keep the edit blocked.
 */
export type RemoteAuthorityReadback =
  | { kind: 'confirmed'; record: DailyRecord }
  | { kind: 'missing' }
  | { kind: 'unavailable'; error: unknown };

const applyRemoteAuthorityState = (
  record: DailyRecord,
  result: RemoteAuthorityWriteResult | void
): DailyRecord | null => {
  const recordState = result?.recordState;
  const authoritativeRecord = recordState?.record;
  if (
    !recordState ||
    typeof recordState.lastUpdated !== 'string' ||
    !recordState.lastUpdated ||
    !recordState.meta ||
    typeof recordState.meta !== 'object' ||
    Array.isArray(recordState.meta) ||
    !authoritativeRecord ||
    typeof authoritativeRecord !== 'object' ||
    Array.isArray(authoritativeRecord) ||
    authoritativeRecord.date !== record.date ||
    authoritativeRecord.lastUpdated !== recordState.lastUpdated
  ) {
    return null;
  }
  return authoritativeRecord;
};

/** Waits before re-reading a readback that still shows the pre-write version. */
const PRE_COMMIT_READBACK_RETRY_DELAYS_MS = [250, 750] as const;

const isSameVersion = (left: string, right: string | undefined): boolean =>
  right !== undefined && (left === right || Date.parse(left) === Date.parse(right));

const wait = (ms: number) => new Promise<void>(resolve => globalThis.setTimeout(resolve, ms));

export const resolveRemoteAuthorityRecord = async (
  record: DailyRecord,
  result: RemoteAuthorityWriteResult | void,
  readRemoteConfirmedRecord?: () => Promise<DailyRecord | null>,
  expectedVersion?: string
): Promise<RemoteAuthorityReadback> => {
  const responseRecord = applyRemoteAuthorityState(record, result);
  if (responseRecord) return { kind: 'confirmed', record: responseRecord };
  if (!readRemoteConfirmedRecord) return { kind: 'missing' };

  for (let attempt = 0; ; attempt += 1) {
    let remoteRecord: DailyRecord | null;
    try {
      remoteRecord = await readRemoteConfirmedRecord();
    } catch (error) {
      logger.warn('Could not read back the server-confirmed daily record', error);
      return { kind: 'unavailable', error };
    }
    if (!isValidRemoteAuthorityRecord(remoteRecord, record.date)) return { kind: 'missing' };
    if (!isSameVersion(remoteRecord.lastUpdated, expectedVersion))
      return { kind: 'confirmed', record: remoteRecord };

    const delayMs = PRE_COMMIT_READBACK_RETRY_DELAYS_MS[attempt];
    if (delayMs === undefined) {
      logger.warn('The server readback still shows the pre-write daily record', {
        date: record.date,
      });
      return { kind: 'missing' };
    }
    await wait(delayMs);
  }
};

export const unconfirmedRemoteAuthorityError = (
  readback: Exclude<RemoteAuthorityReadback, { kind: 'confirmed' }>
): Error =>
  readback.kind === 'unavailable'
    ? new Error('No se pudo leer en el servidor la versión confirmada del registro.', {
        cause: readback.error,
      })
    : new Error('La autoridad remota no devolvió la versión confirmada del registro.');
