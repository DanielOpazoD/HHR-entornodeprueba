import type { UserRole } from '@/types/authRoleTypes';
import { getSessionOwner, sessionEpochGuard } from '../../session/sessionStorageTransition';
import { ErrorLog } from '@/services/logging/errorLogTypes';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';

import { ensureDbReady, hospitalDB as db } from './indexedDbCore';
import { canReadAllLocalDiagnostics } from '@/shared/access/operationalAccessPolicy';

export const MAX_LOCAL_ERROR_LOGS = 200;

export const pruneExcessErrorLogs = async (
  maxEntries: number = MAX_LOCAL_ERROR_LOGS
): Promise<number> => {
  if (typeof db.errorLogs.count !== 'function') return 0;
  const total = await db.errorLogs.count();
  if (total <= maxEntries) return 0;
  const excess = total - maxEntries;
  const ordered = db.errorLogs.orderBy('timestamp');
  if (typeof ordered.limit === 'function' && typeof db.errorLogs.bulkDelete === 'function') {
    const oldestKeys = (await ordered.limit(excess).primaryKeys()) as string[];
    if (oldestKeys.length > 0) {
      await db.errorLogs.bulkDelete(oldestKeys);
    }
    return oldestKeys.length;
  }
  const oldest = await ordered.toArray();
  const toDelete = oldest.slice(0, excess);
  await Promise.all(toDelete.map(entry => db.errorLogs.delete(entry.id)));
  return toDelete.length;
};

export const saveErrorLog = async (log: ErrorLog): Promise<void> => {
  const storedLog = { ...log, localOwnerKey: getSessionOwner() };
  try {
    await ensureDbReady();
    await db.errorLogs.add(storedLog);
    await pruneExcessErrorLogs();
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_save_error_log', error, {
      code: 'indexeddb_save_error_log_failed',
      message: 'No fue posible guardar el log de errores local.',
      severity: 'warning',
      userSafeMessage: 'No fue posible guardar el log de errores local.',
      context: { logId: log.id, severity: log.severity },
    });
  }
};

class ErrorLogSessionChangedError extends Error {
  constructor() {
    super('La sesión cambió durante la lectura de errores locales.');
    this.name = 'ErrorLogSessionChangedError';
  }
}

export const getErrorLogs = async (limit = 50, role?: UserRole): Promise<ErrorLog[]> => {
  const owner = getSessionOwner();
  // Shown only in this tab; the admitted owner never changes without the epoch.
  const isCurrent = sessionEpochGuard();
  try {
    await ensureDbReady();
    if (!owner) return [];
    const logs = await db.errorLogs
      .orderBy('timestamp')
      .reverse()
      .filter(
        log =>
          canReadAllLocalDiagnostics(role) ||
          ('localOwnerKey' in log && log.localOwnerKey === owner)
      )
      .limit(limit)
      .toArray();
    if (!isCurrent()) {
      throw new ErrorLogSessionChangedError();
    }
    return logs;
  } catch (error) {
    if (error instanceof ErrorLogSessionChangedError) {
      throw error;
    }
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_error_logs', error, {
      code: 'indexeddb_get_error_logs_failed',
      message: 'No fue posible recuperar logs de errores locales.',
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar logs de errores locales.',
      context: { limit },
    });
    throw error;
  }
};

/** Clears exactly what `getErrorLogs` shows this person: the team's for an admin, otherwise their own. */
export const clearErrorLogs = async (role?: UserRole): Promise<void> => {
  const owner = getSessionOwner();
  try {
    await ensureDbReady();
    if (canReadAllLocalDiagnostics(role)) await db.errorLogs.clear();
    else if (owner)
      await db.errorLogs
        .filter(log => 'localOwnerKey' in log && log.localOwnerKey === owner)
        .delete();
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_clear_error_logs', error, {
      code: 'indexeddb_clear_error_logs_failed',
      message: 'No fue posible limpiar logs de errores locales.',
      severity: 'warning',
      userSafeMessage: 'No fue posible limpiar logs de errores locales.',
    });
    throw error;
  }
};
