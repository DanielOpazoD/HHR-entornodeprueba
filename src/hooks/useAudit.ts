/**
 * useAudit Hook
 * Provides audit logging functions with user context.
 * Must be used within a component that has access to authenticated user.
 */

import { useCallback } from 'react';
import { AuditAction } from '@/types/auditActionTypes';
import { AuditLogEntry } from '@/types/auditLogTypes';
import { logger } from '@/services/utils/loggerService';
import {
  buildMeaningfulAuditDetails,
  reportAuditOutcome,
} from '@/hooks/controllers/auditLogPolicyController';
import { useCoalescedAuditLogger } from '@/hooks/controllers/useCoalescedAuditLogger';
import {
  VIEW_THROTTLE_KEY,
  VIEW_THROTTLE_WINDOW_MS,
  buildNextViewThrottleState,
  parseViewThrottleState,
  serializeViewThrottleState,
  shouldExcludeAuditEmail,
  shouldThrottleAuditViewAction,
  type ViewThrottleState,
} from '@/services/admin/auditViewThrottle';
import { useClinicalDocumentAuditLoggers } from '@/hooks/controllers/useClinicalDocumentAuditLoggers';
import { loadWriteAuditEventUseCase } from '@/application/audit/writeAuditEventUseCaseLoader';

const loadFetchAuditLogsUseCase = () => import('@/application/audit/fetchAuditLogsUseCase');

const getViewThrottleState = (): ViewThrottleState => {
  if (typeof sessionStorage === 'undefined') return {};
  return parseViewThrottleState(sessionStorage.getItem(VIEW_THROTTLE_KEY));
};

const updateViewThrottleState = (action: AuditAction, subject: string): void => {
  if (typeof sessionStorage === 'undefined') return;
  const nextState = buildNextViewThrottleState(
    action,
    getViewThrottleState(),
    new Date().toISOString(),
    subject
  );
  sessionStorage.setItem(VIEW_THROTTLE_KEY, serializeViewThrottleState(nextState));
};

/**
 * Reads are counted once per patient and screen. Document, name and bed together: a newborn may
 * carry the mother's document but is another patient.
 */
const resolveViewSubject = (
  entityId: string,
  details: Record<string, unknown>,
  patientRut?: string
): string => [patientRut || details.rut, details.patientName, entityId].filter(Boolean).join('|');

/**
 * What the app can audit, declared once: `useAudit` implements it and `AuditContext` shares it.
 * Code that needs one logger takes it as `AuditLoggers['logEvent']`, not a hand-written copy.
 */
export interface AuditLoggers {
  logPatientAdmission: (
    bedId: string,
    patientName: string,
    rut: string,
    recordDate: string
  ) => void;
  logPatientDischarge: (
    bedId: string,
    patientName: string,
    rut: string,
    status: string,
    recordDate: string
  ) => void;
  logPatientTransfer: (
    bedId: string,
    patientName: string,
    rut: string,
    destination: string,
    recordDate: string
  ) => void;
  logPatientCleared: (bedId: string, patientName: string, rut: string, recordDate: string) => void;
  logDailyRecordDeleted: (date: string) => void;
  logDailyRecordCreated: (date: string, copiedFrom?: string) => void;
  logHandoffNovedadesModified: (
    shift: string,
    content: string,
    oldContent: string,
    recordDate: string,
    authors?: string
  ) => void;
  logPatientView: (
    bedId: string,
    patientName: string,
    rut: string,
    recordDate: string,
    authors?: string
  ) => void;
  logClinicalDocumentCreated: (
    documentId: string,
    templateId: string,
    documentTitle: string,
    patientRut?: string,
    recordDate?: string
  ) => void;
  logClinicalDocumentEdited: (
    documentId: string,
    templateId: string,
    documentTitle: string,
    patientRut?: string,
    recordDate?: string
  ) => void;
  logClinicalDocumentDeleted: (
    documentId: string,
    templateId: string,
    documentTitle: string,
    patientRut?: string,
    recordDate?: string
  ) => void;
  logViewEvent: (
    action: AuditAction,
    entityType: AuditLogEntry['entityType'],
    entityId: string,
    details: Record<string, unknown>,
    patientRut?: string,
    recordDate?: string,
    authors?: string
  ) => void;
  // Generic logger
  logEvent: (
    action: AuditAction,
    entityType: AuditLogEntry['entityType'],
    entityId: string,
    details: Record<string, unknown>,
    patientRut?: string,
    recordDate?: string,
    authors?: string
  ) => void;
  // Smart logger (debounced)
  logDebouncedEvent: (
    action: AuditAction,
    entityType: AuditLogEntry['entityType'],
    entityId: string,
    details: Record<string, unknown>,
    patientRut?: string,
    recordDate?: string,
    authors?: string,
    waitMs?: number
  ) => void;
  // Fetching
  fetchLogs: (limit?: number) => Promise<AuditLogEntry[]>;
}

export const useAudit = (userId: string): AuditLoggers => {
  const recordEvent = useCallback(
    async (
      action: AuditAction,
      entityType: AuditLogEntry['entityType'],
      entityId: string,
      details: Record<string, unknown>,
      patientRut?: string,
      recordDate?: string,
      authors?: string
    ): Promise<void> => {
      const normalizedDetails = buildMeaningfulAuditDetails(details);
      if (!normalizedDetails) {
        return;
      }

      try {
        const { executeWriteAuditEvent } = await loadWriteAuditEventUseCase();
        const outcome = await executeWriteAuditEvent({
          userId,
          action,
          entityType,
          entityId,
          details: normalizedDetails,
          patientRut,
          recordDate,
          authors,
        });
        reportAuditOutcome(outcome, { userId, action, entityType, entityId });
      } catch (error) {
        logger.warn('Failed to record audit event', error);
      }
    },
    [userId]
  );

  const logEvent = useCallback(
    (
      action: AuditAction,
      entityType: AuditLogEntry['entityType'],
      entityId: string,
      details: Record<string, unknown>,
      patientRut?: string,
      recordDate?: string,
      authors?: string
    ) => {
      void recordEvent(action, entityType, entityId, details, patientRut, recordDate, authors);
    },
    [recordEvent]
  );

  const logDebouncedEvent = useCoalescedAuditLogger(recordEvent, userId);

  const {
    logPatientAdmission,
    logPatientDischarge,
    logPatientTransfer,
    logPatientCleared,
    logDailyRecordDeleted,
    logDailyRecordCreated,
  } = usePatientLifecycleAuditLoggers(logEvent);

  const { logHandoffNovedadesModified } = useHandoffAuditLoggers(logDebouncedEvent);

  const logViewEvent = useCallback(
    (
      action: AuditAction,
      entityType: AuditLogEntry['entityType'],
      entityId: string,
      details: Record<string, unknown>,
      patientRut?: string,
      recordDate?: string,
      authors?: string
    ) => {
      if (shouldExcludeAuditEmail(userId)) {
        return;
      }

      const subject = resolveViewSubject(entityId, details, patientRut);
      if (
        shouldThrottleAuditViewAction(
          action,
          getViewThrottleState(),
          Date.now(),
          VIEW_THROTTLE_WINDOW_MS,
          subject
        )
      ) {
        return;
      }

      updateViewThrottleState(action, subject);
      logEvent(action, entityType, entityId, details, patientRut, recordDate, authors);
    },
    [logEvent, userId]
  );

  const logPatientView = useCallback(
    (bedId: string, patientName: string, rut: string, recordDate: string, authors?: string) => {
      logViewEvent(
        'PATIENT_VIEWED',
        'patient',
        bedId,
        { patientName, bedId },
        rut,
        recordDate,
        authors
      );
    },
    [logViewEvent]
  );

  const { logClinicalDocumentCreated, logClinicalDocumentEdited, logClinicalDocumentDeleted } =
    useClinicalDocumentAuditLoggers(logEvent);

  const fetchLogs = useCallback(async (limit: number = 100): Promise<AuditLogEntry[]> => {
    const { executeFetchAuditLogs } = await loadFetchAuditLogsUseCase();
    const result = await executeFetchAuditLogs({ limit });
    // Deliberately retain the legacy empty result without a UI error channel, pending a product decision.
    if (result.status === 'failed') return [];
    return result.data;
  }, []);

  return {
    logPatientAdmission,
    logPatientDischarge,
    logPatientTransfer,
    logPatientCleared,
    logDailyRecordDeleted,
    logDailyRecordCreated,
    logHandoffNovedadesModified,
    logPatientView,
    logClinicalDocumentCreated,
    logClinicalDocumentEdited,
    logClinicalDocumentDeleted,
    logViewEvent,
    logEvent,
    logDebouncedEvent,
    fetchLogs,
  };
};

type CoalescedAuditLogger = (
  action: AuditAction,
  entityType: AuditLogEntry['entityType'],
  entityId: string,
  details: Record<string, unknown>,
  patientRut?: string,
  recordDate?: string,
  authors?: string,
  waitMs?: number
) => void;

/**
 * Novedades are typed in many saves; the trail keeps one event per editing burst with the text
 * before the first save and after the last one. Each shift is its own field, so day and night
 * novedades never mix in one before/after.
 */
export const HANDOFF_AUDIT_COALESCE_MS = 60 * 1000;

const NOVEDADES_FIELDS: Record<string, string> = {
  day: 'handoffNovedadesDayShift',
  night: 'handoffNovedadesNightShift',
};

export const useHandoffAuditLoggers = (logCoalescedEvent: CoalescedAuditLogger) => {
  const logHandoffNovedadesModified = useCallback(
    (shift: string, content: string, oldContent: string, recordDate: string, authors?: string) => {
      logCoalescedEvent(
        'HANDOFF_NOVEDADES_MODIFIED',
        'dailyRecord',
        recordDate,
        {
          shift,
          changes: {
            [NOVEDADES_FIELDS[shift] ?? 'novedades']: { old: oldContent, new: content },
          },
        },
        undefined,
        recordDate,
        authors,
        HANDOFF_AUDIT_COALESCE_MS
      );
    },
    [logCoalescedEvent]
  );

  return { logHandoffNovedadesModified };
};

type AuditLogger = (
  action: AuditAction,
  entityType: AuditLogEntry['entityType'],
  entityId: string,
  details: Record<string, unknown>,
  patientRut?: string,
  recordDate?: string,
  authors?: string
) => void;

/**
 * Patient + DailyRecord lifecycle audit emitters: thin shape adapters over the
 * canonical `logEvent` provided by `useAudit`.
 */
export const usePatientLifecycleAuditLoggers = (logEvent: AuditLogger) => {
  const logPatientAdmission = useCallback(
    (bedId: string, patientName: string, rut: string, recordDate: string) => {
      logEvent('PATIENT_ADMITTED', 'patient', bedId, { patientName, bedId }, rut, recordDate);
    },
    [logEvent]
  );

  const logPatientDischarge = useCallback(
    (bedId: string, patientName: string, rut: string, status: string, recordDate: string) => {
      logEvent(
        'PATIENT_DISCHARGED',
        'discharge',
        bedId,
        { patientName, status, bedId, rut },
        rut,
        recordDate
      );
    },
    [logEvent]
  );

  const logPatientTransfer = useCallback(
    (bedId: string, patientName: string, rut: string, destination: string, recordDate: string) => {
      logEvent(
        'PATIENT_TRANSFERRED',
        'transfer',
        bedId,
        { patientName, destination, bedId, rut },
        rut,
        recordDate
      );
    },
    [logEvent]
  );

  const logPatientCleared = useCallback(
    (bedId: string, patientName: string, rut: string, recordDate: string) => {
      logEvent('PATIENT_CLEARED', 'patient', bedId, { patientName, bedId }, rut, recordDate);
    },
    [logEvent]
  );

  const logDailyRecordDeleted = useCallback(
    (date: string) => {
      logEvent('DAILY_RECORD_DELETED', 'dailyRecord', date, { date }, undefined, date);
    },
    [logEvent]
  );

  const logDailyRecordCreated = useCallback(
    (date: string, copiedFrom?: string) => {
      logEvent('DAILY_RECORD_CREATED', 'dailyRecord', date, { date, copiedFrom }, undefined, date);
    },
    [logEvent]
  );

  return {
    logPatientAdmission,
    logPatientDischarge,
    logPatientTransfer,
    logPatientCleared,
    logDailyRecordDeleted,
    logDailyRecordCreated,
  };
};
