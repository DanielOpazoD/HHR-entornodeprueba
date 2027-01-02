import {
  isAuthoringSessionCurrent,
  type AuthoringSession,
} from '@/services/session/authoringSession';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { saveRecordStrict as saveToIndexedDB } from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  getFirestoreSyncState,
  isFirestoreEnabled,
} from '@/services/repositories/repositoryConfig';
import {
  settleWriteResult,
  startWriteResult,
  type RemoteWriteStep,
} from '@/services/repositories/dailyRecordWriteState';
import {
  confirmedByServer,
  localCopyStale,
  notStored,
  recoverAlreadyAppliedRemoteWrite,
  storedHere,
  toWriteError,
  type ResolveAlreadyAppliedRemoteRecord,
} from '@/services/repositories/dailyRecordRemotePersistenceState';
import {
  attemptStaleVersionRebaseRetry,
  type StaleVersionRebaseRetryHooks,
} from '@/services/repositories/dailyRecordStaleVersionRebase';
import {
  resolveRemoteAuthorityRecord,
  unconfirmedRemoteAuthorityError,
  type RemoteAuthorityWriteResult,
} from '@/services/repositories/dailyRecordRemoteAuthorityReadback';
import {
  ConcurrencyError,
  FIELD_CHANGED_ELSEWHERE_MESSAGE,
  classifySyncError,
  isFieldChangedElsewhereError,
} from '@/services/storage/syncErrorCatalog';
import { DataRegressionError, VersionMismatchError } from '@/utils/integrityGuard';

export type { RemoteAuthorityWriteResult } from '@/services/repositories/dailyRecordRemoteAuthorityReadback';

interface DailyRecordPersistedChange {
  date: string;
  record: DailyRecord;
  changedPaths: string[];
  expectedVersion?: string;
}

interface DailyRecordRemoteWriteAttempt {
  remoteWrite: () => Promise<RemoteAuthorityWriteResult | void>;
  readRemoteConfirmedRecord?: () => Promise<DailyRecord | null>;
  onRemoteFailure: (error: unknown) => void;
}

interface RemoteRecordAdoption {
  resolveAlreadyAppliedRemoteRecord?: ResolveAlreadyAppliedRemoteRecord;
  adoptRemoteAuthorityRecord?: (record: DailyRecord) => Promise<DailyRecord>;
}

interface RemotePersistencePolicy {
  requireConfirmedRecord?: boolean;
  allowConflictAutoMerge?: boolean;
  remoteAuthorityFirst?: boolean;
}

interface PersistLocalAndAttemptRemoteSyncInput {
  change: DailyRecordPersistedChange;
  authoringSession: AuthoringSession;
  remote: DailyRecordRemoteWriteAttempt;
  adoption?: RemoteRecordAdoption;
  staleVersion?: StaleVersionRebaseRetryHooks<RemoteAuthorityWriteResult>;
  policy?: RemotePersistencePolicy;
}

const OFFLINE_WRITE_BLOCKED_MESSAGE =
  'Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.';

const resolveOnlineFailureMessage = (error: unknown, allowConflictAutoMerge: boolean): string => {
  if (error instanceof DataRegressionError || error instanceof VersionMismatchError) {
    return error.message;
  }
  if (isFieldChangedElsewhereError(error)) {
    return FIELD_CHANGED_ELSEWHERE_MESSAGE;
  }
  if (error instanceof ConcurrencyError) {
    if (!allowConflictAutoMerge) {
      return 'El egreso fue modificado por otro usuario. Recarga el censo antes de reclasificarlo.';
    }
    return (
      error.message || 'Otro usuario actualizó este campo. Recarga el censo antes de reintentar.'
    );
  }
  const classification = classifySyncError(error);
  if (classification.category === 'network') {
    return OFFLINE_WRITE_BLOCKED_MESSAGE;
  }
  return 'No fue posible confirmar el cambio en el servidor. Revisa el censo y reintenta.';
};

/** Online-first daily-record persistence: commits on server, then mirrors confirmed state locally. */
export const persistLocalAndAttemptRemoteSync = async ({
  change: { date, record, expectedVersion },
  authoringSession,
  remote: { remoteWrite, readRemoteConfirmedRecord, onRemoteFailure },
  adoption: { resolveAlreadyAppliedRemoteRecord, adoptRemoteAuthorityRecord } = {},
  staleVersion = {},
  policy: {
    requireConfirmedRecord = false,
    allowConflictAutoMerge = true,
    remoteAuthorityFirst = false,
  } = {},
}: PersistLocalAndAttemptRemoteSyncInput): Promise<RemoteWriteStep> => {
  let result = startWriteResult(date);
  let confirmedConflictRecord: DailyRecord | undefined;

  const rejectForeignWrite = (): RemoteWriteStep => {
    recordOperationalTelemetry({
      category: 'sync',
      operation: 'remote_first_write_session_changed',
      status: 'degraded',
      runtimeState: 'recoverable',
      issues: ['La sesión de autoría terminó antes del despacho remoto.'],
    });
    return {
      result: notStored(
        result,
        new Error('La sesión cambió antes de enviar la escritura.'),
        'La sesión cambió. La operación no fue enviada ni guardada.',
        'session_changed'
      ),
      next: 'return',
    };
  };

  if (!isAuthoringSessionCurrent(authoringSession)) {
    return rejectForeignWrite();
  }

  if (!isFirestoreEnabled()) {
    // Demo / local-only E2E mode writes directly to IndexedDB when Firestore is manually disabled.
    if (!remoteAuthorityFirst && getFirestoreSyncState().reason === 'manual_override') {
      const localResult = await saveToIndexedDB(record);
      if (!localResult.ok) {
        const userSafeMessage =
          localResult.userSafeMessage || 'No fue posible guardar el registro local.';
        return {
          result: notStored(
            result,
            toWriteError(localResult.error, userSafeMessage),
            userSafeMessage
          ),
          next: 'return',
        };
      }
      return { result: storedHere(result), next: 'continue' };
    }
    if (remoteAuthorityFirst) {
      throw new Error('La autoridad remota no está disponible para esta escritura clínica.');
    }
    const offlineError = Object.assign(new Error(OFFLINE_WRITE_BLOCKED_MESSAGE), {
      code: 'unavailable',
    });
    return {
      result: notStored(result, offlineError, OFFLINE_WRITE_BLOCKED_MESSAGE, 'blocked'),
      next: 'return',
    };
  }

  const send = async () => {
    try {
      return await remoteWrite();
    } catch (writeError) {
      const retry = await attemptStaleVersionRebaseRetry({
        writeError,
        date,
        hooks: staleVersion,
        readRemoteConfirmedRecord,
        authoringSession,
      });
      if ('result' in retry) return retry.result;
      confirmedConflictRecord = retry.confirmedRecord;
      throw writeError;
    }
  };

  const storeConfirmed = async (
    remoteResult: RemoteAuthorityWriteResult | void
  ): Promise<RemoteWriteStep> => {
    const authority = await resolveRemoteAuthorityRecord(
      record,
      remoteResult,
      readRemoteConfirmedRecord,
      expectedVersion
    );
    if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
    if (authority.kind !== 'confirmed') {
      return {
        result: localCopyStale(result, unconfirmedRemoteAuthorityError(authority)),
        next: 'return',
      };
    }
    result = { ...result, confirmedRecord: authority.record };
    if (adoptRemoteAuthorityRecord) {
      try {
        const localProjectionRecord = await adoptRemoteAuthorityRecord(authority.record);
        if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
        return { result: storedHere({ ...result, localProjectionRecord }), next: 'continue' };
      } catch (error) {
        if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
        const failure = toWriteError(
          error,
          'El cambio quedó confirmado en el servidor, pero no se pudo actualizar la copia local.'
        );
        return { result: localCopyStale(result, failure), next: 'return' };
      }
    }
    if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
    const saved = await saveToIndexedDB(authority.record);
    if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
    if (saved.ok) return { result: storedHere(result), next: 'continue' };
    const failure = toWriteError(
      saved.error,
      saved.userSafeMessage || 'No fue posible guardar el registro local.'
    );
    return { result: localCopyStale(result, failure), next: 'return' };
  };

  let remoteResult: RemoteAuthorityWriteResult | void;
  try {
    remoteResult = await send();
  } catch (error) {
    if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
    const alreadyApplied = await recoverAlreadyAppliedRemoteWrite({
      error,
      date,
      current: result,
      resolveAlreadyAppliedRemoteRecord,
      confirmedConflictRecord,
      adoptAlreadyAppliedRemoteRecord: adoptRemoteAuthorityRecord,
      isCurrent: () => isAuthoringSessionCurrent(authoringSession),
    });
    if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
    if (alreadyApplied) return alreadyApplied;

    onRemoteFailure(error);
    if (remoteAuthorityFirst) {
      throw error;
    }
    const userSafeMessage = resolveOnlineFailureMessage(error, allowConflictAutoMerge);
    return {
      result: settleWriteResult(
        result,
        { state: 'not_saved', reason: 'blocked' },
        {
          userSafeMessage,
          blockingError: toWriteError(error, userSafeMessage),
          concurrencyConflict: error instanceof ConcurrencyError,
        }
      ),
      next: 'return',
    };
  }

  if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
  result = confirmedByServer(result);
  if (remoteResult !== undefined || requireConfirmedRecord || remoteAuthorityFirst) {
    return storeConfirmed(remoteResult);
  }

  const saved = await saveToIndexedDB(record);
  if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
  if (saved.ok) return { result: storedHere(result), next: 'continue' };
  const failure = toWriteError(
    saved.error,
    saved.userSafeMessage || 'No fue posible guardar el registro local.'
  );
  return { result: localCopyStale(result, failure), next: 'return' };
};
