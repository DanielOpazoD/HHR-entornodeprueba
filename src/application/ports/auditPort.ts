import {
  getAuditLogs,
  getAuditLogsByIds,
  getAuditLogsInRange,
  logAuditEvent,
} from '@/services/admin/auditService';
import { getCurrentUserUid } from '@/services/admin/utils/auditUtils';
import type { AuditAction } from '@/types/auditActionTypes';
import type { AuditLogEntry } from '@/types/auditLogTypes';

export interface AuditPort {
  writeEvent: (
    userId: string,
    action: AuditAction,
    entityType: AuditLogEntry['entityType'],
    entityId: string,
    details: Record<string, unknown>,
    patientRut?: string,
    recordDate?: string,
    authors?: string
  ) => Promise<void>;
  fetchLogs: (limit?: number | null) => Promise<AuditLogEntry[]>;
  fetchLogsInRange: (range: {
    fromIso: string;
    toIso: string;
    limit: number;
  }) => Promise<AuditLogEntry[]>;
  fetchLogsByIds: (ids: string[]) => Promise<AuditLogEntry[]>;
  /**
   * Closes the device connection of the user signing out (call before signing out). Pass `uid`,
   * read before any wait: a late call must not close the connection of whoever signed in next.
   */
  logUserLogout: (email: string, reason?: 'manual' | 'automatic', uid?: string) => Promise<void>;
}

const loadAuditConnectionRuntime = () =>
  import('@/services/admin/auditSession/auditConnectionRuntime');

export const defaultAuditPort: AuditPort = {
  writeEvent: async (
    userId,
    action,
    entityType,
    entityId,
    details,
    patientRut,
    recordDate,
    authors
  ) => {
    const delivery = await logAuditEvent(
      userId,
      action,
      entityType,
      entityId,
      details,
      patientRut,
      recordDate,
      authors
    );
    // Fail-closed mutations (deleting a day, a prescription) must not proceed without their event.
    if (delivery === 'rejected' || delivery === 'failed') {
      throw new Error('No se pudo guardar el evento de auditoría.');
    }
  },
  fetchLogs: async (limit?: number | null) => getAuditLogs(limit),
  fetchLogsInRange: async range => getAuditLogsInRange(range),
  fetchLogsByIds: async ids => getAuditLogsByIds(ids),
  logUserLogout: async (_email, reason = 'manual', uid) => {
    // Whose connection ends is fixed now: the module may finish loading after sign-out.
    const departingUid = uid ?? getCurrentUserUid();
    const { endCurrentAuditConnection } = await loadAuditConnectionRuntime();
    await endCurrentAuditConnection(reason, departingUid);
  },
};
