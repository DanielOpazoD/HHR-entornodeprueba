import {
  isAuthoringSessionCurrent,
  type AuthoringSession,
} from '@/services/session/authoringSession';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { saveRecordStrict as saveToIndexedDB } from '@/services/storage/indexeddb/indexedDbRecordService';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { resolveRemoteWriteRecovery } from '@/services/repositories/dailyRecordRemoteWriteController';
import {
  sessionEndedWriteOutcome,
  settleWriteResult,
  startWriteResult,
  type RemoteWriteStep,
} from '@/services/repositories/dailyRecordWriteState';
import type { SyncQueueEnqueueResult } from '@/services/storage/sync';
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
  runWithOptionalPreOutboxRenewal,
  unconfirmedRemoteAuthorityError,
  type PreOutboxHoldRenewal,
  type RemoteAuthorityWriteResult,
} from '@/services/repositories/dailyRecordRemoteAuthorityReadback';

export type { RemoteAuthorityWriteResult } from '@/services/repositories/dailyRecordRemoteAuthorityReadback';

/** The outbox refused the write before anything was stored with its task. */
const rejectedByOutbox = (
  current: Parameters<typeof notStored>[0],
  { mode }: SyncQueueEnqueueResult
) => {
  if (mode === 'retained_for_owner') {
    return notStored(
      current,
      new Error('La sesión cambió antes de guardar; el cambio quedó para su usuario original.'),
      'La sesión cambió antes de guardar. El cambio quedó pendiente para la persona que lo hizo.',
      'session_changed'
    );
  }
  return mode === 'rejected_backpressure'
    ? notStored(
        current,
        new Error(
          'La cola de sincronización alcanzó su límite operativo antes de confirmar la persistencia local.'
        ),
        'La cola de sincronización alcanzó su límite operativo. Revisa conectividad o libera tareas pendientes antes de reintentar.'
      )
    : notStored(
        current,
        new Error('La cola de sincronización no pudo confirmar la persistencia local.'),
        'No fue posible guardar el registro local junto a su tarea de sincronización.'
      );
};

/** What is written: the day, its record, the paths it changes and the version it expects. */
interface DailyRecordPersistedChange {
  date: string;
  record: DailyRecord;
  changedPaths: string[];
  expectedVersion?: string;
}

/** The server side: the write, the server read of what it committed, and the failure report. */
interface DailyRecordRemoteWriteAttempt {
  remoteWrite: () => Promise<RemoteAuthorityWriteResult | void>;
  /** Compatibility readback when a deployed callable confirms without returning recordState. */
  readRemoteConfirmedRecord?: () => Promise<DailyRecord | null>;
  onRemoteFailure: (error: unknown) => void;
}

/** The local outbox task written before the remote write, and how it is closed or released. */
interface PreOutboxLocalRetention {
  queueLocalBeforeRemote?: () => Promise<SyncQueueEnqueueResult>;
  ackLocalAfterRemote?: () => Promise<boolean | void>;
  /** Atomically completes only a confirmed local-first full save and returns retained work. */
  completeConfirmedLocalWrite?: (record: DailyRecord) => Promise<DailyRecord | undefined>;
  releaseLocalPreOutboxHold?: () => Promise<void>;
  preOutboxHoldRenewal?: PreOutboxHoldRenewal;
}

/** How a server-confirmed record is adopted locally. */
interface RemoteRecordAdoption {
  /**
   * A guarded command can lose its CAS race after another writer already reached the same desired
   * state. When that can be proven from a fresh authoritative read, adopt that exact record instead
   * of treating an idempotent command as a failed write.
   */
  resolveAlreadyAppliedRemoteRecord?: ResolveAlreadyAppliedRemoteRecord;
  /** Reconciles a confirmed guarded record with any exact pending local outbox projection. */
  adoptRemoteAuthorityRecord?: (record: DailyRecord) => Promise<DailyRecord>;
}

interface RemotePersistencePolicy {
  /**
   * Require the exact server-confirmed revision even when the remote adapter returns `void`.
   * Rayen structural imports need this handoff before starting their clinical stage; ordinary
   * application writes keep their existing local-first behaviour.
   */
  requireConfirmedRecord?: boolean;
  /** Some multi-field mutations must be retried from fresh state, never union-merged. */
  allowConflictAutoMerge?: boolean;
  /**
   * Fail-closed path for guarded writes: commit the atomic remote authority check before touching
   * IndexedDB, and never enqueue a rejected stale writer for later replay.
   */
  remoteAuthorityFirst?: boolean;
}

interface PersistLocalAndAttemptRemoteSyncInput {
  change: DailyRecordPersistedChange;
  authoringSession: AuthoringSession;
  remote: DailyRecordRemoteWriteAttempt;
  outbox?: PreOutboxLocalRetention;
  adoption?: RemoteRecordAdoption;
  /** Reintento acotado por versión vieja — ver dailyRecordStaleVersionRebase. */
  staleVersion?: StaleVersionRebaseRetryHooks<RemoteAuthorityWriteResult>;
  policy?: RemotePersistencePolicy;
}

/** Stores the write here and on the server; the step's result says where it ended up. */
export const persistLocalAndAttemptRemoteSync = async ({
  change: { date, record, changedPaths, expectedVersion },
  authoringSession,
  remote: { remoteWrite, readRemoteConfirmedRecord, onRemoteFailure },
  outbox = {},
  adoption: { resolveAlreadyAppliedRemoteRecord, adoptRemoteAuthorityRecord } = {},
  staleVersion = {},
  policy: {
    requireConfirmedRecord = false,
    allowConflictAutoMerge = true,
    remoteAuthorityFirst = false,
  } = {},
}: PersistLocalAndAttemptRemoteSyncInput): Promise<RemoteWriteStep> => {
  let result = startWriteResult(date);
  // A server-first command cannot own, renew or complete a local task before confirmation.
  const local = remoteAuthorityFirst ? {} : outbox;
  const { queueLocalBeforeRemote, releaseLocalPreOutboxHold, preOutboxHoldRenewal } = local;
  let confirmedConflictRecord: DailyRecord | undefined;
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
    const authority = await runWithOptionalPreOutboxRenewal(
      () =>
        resolveRemoteAuthorityRecord(
          record,
          remoteResult,
          readRemoteConfirmedRecord,
          expectedVersion
        ),
      preOutboxHoldRenewal
    );
    if (authority.kind !== 'confirmed') {
      await releaseLocalPreOutboxHold?.();
      return {
        result: localCopyStale(result, unconfirmedRemoteAuthorityError(authority)),
        next: 'return',
      };
    }
    // Preserve the receipt even when copying it or acknowledging its outbox task throws.
    result = { ...result, confirmedRecord: authority.record };
    const reconcile = local.completeConfirmedLocalWrite ?? adoptRemoteAuthorityRecord;
    if (reconcile) {
      try {
        const localProjectionRecord = await reconcile(authority.record);
        return { result: storedHere({ ...result, localProjectionRecord }), next: 'continue' };
      } catch (error) {
        await releaseLocalPreOutboxHold?.();
        const failure = toWriteError(
          error,
          'El cambio quedó confirmado en el servidor, pero la cola local no pudo reconciliarse.'
        );
        return { result: localCopyStale(result, failure), next: 'return' };
      }
    }
    const saved = await saveToIndexedDB(authority.record);
    if (saved.ok) return { result: storedHere(result), next: 'continue' };
    await releaseLocalPreOutboxHold?.();
    const failure = toWriteError(
      saved.error,
      saved.userSafeMessage || 'No fue posible guardar el registro local.'
    );
    return { result: localCopyStale(result, failure), next: 'return' };
  };

  if (remoteAuthorityFirst) {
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
    if (!isAuthoringSessionCurrent(authoringSession)) return rejectForeignWrite();
    if (!isFirestoreEnabled()) {
      throw new Error('La autoridad remota no está disponible para esta escritura clínica.');
    }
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
      });
      if (alreadyApplied) return alreadyApplied;

      onRemoteFailure(error);
      throw error;
    }
    result = confirmedByServer(result);

    return storeConfirmed(remoteResult);
  }

  if (queueLocalBeforeRemote) {
    const outboxResult = await queueLocalBeforeRemote();
    if (!outboxResult.accepted) {
      return { result: rejectedByOutbox(result, outboxResult), next: 'return' };
    }
  } else {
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
  }
  result = storedHere(result);

  if (!isFirestoreEnabled()) {
    return { result, next: 'continue' };
  }

  try {
    const remoteResult = await runWithOptionalPreOutboxRenewal(send, preOutboxHoldRenewal);
    result = confirmedByServer(result);
    // Callable-backed writes return an authority payload. A Rayen structural import can also use
    // the direct Firestore adapter (which returns `void`), so that one flow explicitly requests a
    // readback before handing control to the clinical stage.
    if (remoteResult !== undefined || requireConfirmedRecord) {
      const persisted = await storeConfirmed(remoteResult);
      if (persisted.next === 'return' || local.completeConfirmedLocalWrite) return persisted;
      result = persisted.result;
    }
    await local.ackLocalAfterRemote?.();
    return { result, next: 'continue' };
  } catch (err) {
    // The send stopped because its session ended: the edit stays in its author's queue, for that
    // person to review and resend. Nothing is recovered or shown in the next session.
    if (!isAuthoringSessionCurrent(authoringSession)) {
      await releaseLocalPreOutboxHold?.();
      recordOperationalTelemetry({
        category: 'sync',
        operation: 'direct_send_session_changed',
        status: 'degraded',
        runtimeState: 'recoverable',
        issues: ['La sesión de autoría terminó antes de que el envío directo llegara al servidor.'],
      });
      return {
        result: settleWriteResult(result, sessionEndedWriteOutcome(result)),
        next: 'return',
      };
    }
    onRemoteFailure(err);
    // The write stays held while its recovery runs. Released first, the queue could replay it
    // meanwhile, and a recovery that stores it again would leave a second task for the same edit.
    const current = result;
    try {
      return await runWithOptionalPreOutboxRenewal(
        () =>
          resolveRemoteWriteRecovery({
            date,
            record,
            changedPaths,
            error: err,
            current,
            authoringSession,
            expectedVersion,
            allowConflictAutoMerge,
            localWriteAlreadyQueued: Boolean(queueLocalBeforeRemote),
          }),
        preOutboxHoldRenewal
      );
    } finally {
      await releaseLocalPreOutboxHold?.();
    }
  }
};
