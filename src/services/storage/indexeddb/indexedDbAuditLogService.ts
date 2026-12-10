import { AuditLogEntry } from '@/types/auditLogTypes';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';

import { ensureDbReady, hospitalDB as db, isDatabaseInFallbackMode } from './indexedDbCore';

export const MAX_LOCAL_AUDIT_LOGS = 2000;

export const pruneExcessAuditLogs = async (
  maxEntries: number = MAX_LOCAL_AUDIT_LOGS
): Promise<number> => {
  if (typeof db.auditLogs.count !== 'function') return 0;
  const total = await db.auditLogs.count();
  if (total <= maxEntries) return 0;
  const excess = total - maxEntries;
  const ordered = db.auditLogs.orderBy('timestamp');
  if (typeof ordered.limit === 'function' && typeof db.auditLogs.bulkDelete === 'function') {
    const oldestKeys = (await ordered.limit(excess).primaryKeys()) as string[];
    if (oldestKeys.length > 0) {
      await db.auditLogs.bulkDelete(oldestKeys);
    }
    return oldestKeys.length;
  }
  const oldest = await ordered.toArray();
  const toDelete = oldest.slice(0, excess);
  await Promise.all(toDelete.map(entry => db.auditLogs.delete(entry.id)));
  return toDelete.length;
};

export const saveAuditLog = async (log: AuditLogEntry): Promise<void> => {
  try {
    await ensureDbReady();
    await db.auditLogs.put(log);
    await pruneExcessAuditLogs();
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_save_audit_log', error, {
      code: 'indexeddb_save_audit_log_failed',
      message: 'No fue posible guardar el log de auditoria local.',
      severity: 'warning',
      userSafeMessage: 'No fue posible guardar el log de auditoria local.',
      context: { logId: log.id, action: log.action },
    });
  }
};

export const getAuditLogs = async (limitCount?: number | null): Promise<AuditLogEntry[]> => {
  try {
    await ensureDbReady();
    const orderedLogs = db.auditLogs.orderBy('timestamp').reverse();
    if (typeof limitCount === 'number') {
      return await orderedLogs.limit(limitCount).toArray();
    }

    return await orderedLogs.toArray();
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_audit_logs', error, {
      code: 'indexeddb_get_audit_logs_failed',
      message: 'No fue posible recuperar logs de auditoria locales.',
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar logs de auditoria locales.',
      context: { limitCount },
    });
    throw error;
  }
};

export const getAuditLogsInRange = async ({
  fromIso,
  toIso,
  limit,
}: {
  fromIso: string;
  toIso: string;
  limit: number;
}): Promise<AuditLogEntry[]> => {
  try {
    await ensureDbReady();
    // Deliberately retain unsupported memory-range behavior pending a product decision.
    if (isDatabaseInFallbackMode()) return [];
    return await db.auditLogs
      .where('timestamp')
      .between(fromIso, toIso, true, false)
      .reverse()
      .limit(limit)
      .toArray();
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_audit_logs', error, {
      code: 'indexeddb_get_audit_logs_failed',
      message: 'No fue posible recuperar logs de auditoria locales.',
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar logs de auditoria locales.',
      context: { fromIso, toIso, limit },
    });
    throw error;
  }
};

export const getAuditLogsForDate = async (date: string): Promise<AuditLogEntry[]> => {
  try {
    await ensureDbReady();
    return await db.auditLogs.where('recordDate').equals(date).toArray();
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_audit_logs_for_date', error, {
      code: 'indexeddb_get_audit_logs_for_date_failed',
      message: `No fue posible recuperar logs de auditoria para ${date}.`,
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar logs de auditoria del dia solicitado.',
      context: { date },
    });
    throw error;
  }
};
