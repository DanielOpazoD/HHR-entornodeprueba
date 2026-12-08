import { createEmptyPatient } from '@/domain/patient/patientFactory';
import {
  buildBootstrapTimeoutAuthError,
  buildBootstrapTimeoutIssue,
  SESSION_PERMISSION_STORM_CAUSE,
  shouldAttemptAuthTimeoutRecovery,
  shouldDeferUnauthenticatedSessionState,
  shouldIgnoreTransientUnauthenticatedBootstrapEvent,
  shouldPreserveUnauthorizedSessionReason,
  shouldResolveAuthBootstrapImmediatelyAsUnauthenticated,
} from '@/hooks/controllers/authBootstrapController';
import { applyResolvedBootstrapSessionState } from '@/hooks/controllers/authResolvedBootstrapSessionController';
import {
  dispatchExportManagerNotice,
  presentBackupExportOutcome,
} from '@/hooks/controllers/backupExportOutcomeController';
import { presentBackupLookupOutcome } from '@/hooks/controllers/backupStorageOutcomeController';
import { resolvePatientChangeAudit } from '@/hooks/controllers/bedAuditController';
import { executeBedManagementAction } from '@/hooks/controllers/bedManagementDispatchController';
import type {
  BedManagementAuditPort,
  BedManagementValidationPort,
} from '@/hooks/controllers/bedManagementDispatchController';
import { buildBedPatchFailureTelemetryEvent } from '@/hooks/controllers/bedManagementHealthTelemetry';
import {
  createApplicationFailed,
  createApplicationPartial,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import { sanitizeOperationalTelemetryEvent } from '@/shared/observability/operationalTelemetryPrivacy';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { AuthSessionState } from '@/types/authSessionTypes';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { describe, expect, it, vi } from 'vitest';

describe('authBootstrapController', () => {
  describe('authBootstrapController', () => {
    const unauthenticatedSession: AuthSessionState = {
      status: 'unauthenticated',
      user: null,
    };

    const authorizedSession: AuthSessionState = {
      status: 'authorized',
      user: {
        uid: 'user-1',
        email: 'auth@test.cl',
        displayName: 'Auth Test',
        role: 'admin',
      },
    };

    it('ignores only transient unauthenticated events while bootstrap is still rehydrating', () => {
      expect(
        shouldIgnoreTransientUnauthenticatedBootstrapEvent({
          isBootstrapLoading: true,
          sessionState: unauthenticatedSession,
          hasRecentManualLogout: false,
          hasAuthRehydrationHint: true,
        })
      ).toBe(true);

      expect(
        shouldIgnoreTransientUnauthenticatedBootstrapEvent({
          isBootstrapLoading: false,
          sessionState: unauthenticatedSession,
          hasRecentManualLogout: false,
          hasAuthRehydrationHint: true,
        })
      ).toBe(false);
    });

    it('defers unauthenticated state only while bootstrap redirect is pending', () => {
      expect(
        shouldDeferUnauthenticatedSessionState({
          sessionState: unauthenticatedSession,
          isAuthBootstrapPending: true,
        })
      ).toBe(true);

      expect(
        shouldDeferUnauthenticatedSessionState({
          sessionState: authorizedSession,
          isAuthBootstrapPending: true,
        })
      ).toBe(false);
    });

    it('attempts timeout recovery only when there is persisted auth and no recent manual logout', () => {
      expect(
        shouldAttemptAuthTimeoutRecovery({
          hasRecentManualLogout: false,
          hasAuthRehydrationHint: true,
        })
      ).toBe(true);

      expect(
        shouldAttemptAuthTimeoutRecovery({
          hasRecentManualLogout: true,
          hasAuthRehydrationHint: true,
        })
      ).toBe(false);
    });

    it('resolves immediately as unauthenticated only when no rehydration hint exists', () => {
      expect(
        shouldResolveAuthBootstrapImmediatelyAsUnauthenticated({
          hasPendingRedirect: false,
          hasAuthRehydrationHint: false,
          hasActiveFirebaseSession: false,
        })
      ).toBe(true);

      expect(
        shouldResolveAuthBootstrapImmediatelyAsUnauthenticated({
          hasPendingRedirect: false,
          hasAuthRehydrationHint: true,
          hasActiveFirebaseSession: false,
        })
      ).toBe(false);
    });

    it('un evento unauthenticated no degrada SOLO el unauthorized de la guarda de sesión (por su causa)', () => {
      const guardState = {
        status: 'unauthorized',
        user: null,
        reason: 'Tu sesión perdió los permisos. Vuelve a iniciar sesión.',
        technicalContext: { cause: SESSION_PERMISSION_STORM_CAUSE },
      } as AuthSessionState;
      const unauthenticated = { status: 'unauthenticated', user: null } as AuthSessionState;
      // Otros unauthorized llevan códigos crudos y deben poder ser reemplazados.
      const roleNotResolved = {
        status: 'unauthorized',
        user: null,
        reason: 'role_not_resolved',
      } as AuthSessionState;

      expect(shouldPreserveUnauthorizedSessionReason(guardState, unauthenticated)).toBe(true);
      expect(shouldPreserveUnauthorizedSessionReason(roleNotResolved, unauthenticated)).toBe(false);
      expect(
        shouldPreserveUnauthorizedSessionReason(guardState, {
          status: 'authorized',
          user: { uid: 'u1', email: 'u1@h.test', role: 'nurse' },
        } as unknown as AuthSessionState)
      ).toBe(false);
      expect(shouldPreserveUnauthorizedSessionReason(unauthenticated, unauthenticated)).toBe(false);
    });

    it('keeps the timeout issue string centralized', () => {
      expect(buildBootstrapTimeoutIssue()).toBe(
        'La inicializacion de autenticacion excedio el tiempo esperado.'
      );
    });

    it('builds a retryable auth error for bootstrap timeouts', () => {
      expect(buildBootstrapTimeoutAuthError()).toMatchObject({
        code: 'auth/bootstrap-timeout',
        message: 'La inicializacion de autenticacion excedio el tiempo esperado.',
        retryable: true,
        severity: 'warning',
        telemetryTags: ['auth', 'bootstrap_timeout'],
      });
    });
  });
});

describe('authResolvedBootstrapSessionController', () => {
  describe('authResolvedBootstrapSessionController', () => {
    const authorizedSession: AuthSessionState = {
      status: 'authorized',
      user: {
        uid: 'user-1',
        email: 'doctor@hospital.cl',
        displayName: 'Doctor',
        role: 'admin',
      },
    };

    it('applies an authenticated session and clears bootstrap state', () => {
      const setSessionState = vi.fn();
      const setAuthLoading = vi.fn();
      const markPerf = vi.fn();
      const clearAuthBootstrapPending = vi.fn();
      const clearRecentManualLogout = vi.fn();
      const restoreAuthBootstrapReturnTo = vi.fn();
      const markRecentAuthenticatedSessionHint = vi.fn();

      applyResolvedBootstrapSessionState({
        sessionState: authorizedSession,
        setSessionState,
        setAuthLoading,
        dependencies: {
          markPerf,
          isAuthBootstrapPending: () => true,
          restoreAuthBootstrapReturnTo,
          clearRecentManualLogout,
          clearAuthBootstrapPending,
          markRecentAuthenticatedSessionHint,
        },
      });

      expect(markRecentAuthenticatedSessionHint).toHaveBeenCalled();
      expect(markPerf).toHaveBeenCalledWith('auth-bootstrap:apply-session', 'authorized');
      expect(restoreAuthBootstrapReturnTo).toHaveBeenCalled();
      expect(clearRecentManualLogout).toHaveBeenCalled();
      expect(setSessionState).toHaveBeenCalledWith(authorizedSession);
      expect(setAuthLoading).toHaveBeenCalledWith(false);
      expect(clearAuthBootstrapPending).toHaveBeenCalled();
    });

    it('keeps the recent-logout marker and the session hint untouched while nobody is signed in', () => {
      const clearRecentManualLogout = vi.fn();
      const markRecentAuthenticatedSessionHint = vi.fn();

      applyResolvedBootstrapSessionState({
        sessionState: { status: 'unauthenticated', user: null } as AuthSessionState,
        setSessionState: vi.fn(),
        setAuthLoading: vi.fn(),
        dependencies: {
          markPerf: vi.fn(),
          isAuthBootstrapPending: () => false,
          restoreAuthBootstrapReturnTo: vi.fn(),
          clearRecentManualLogout,
          clearAuthBootstrapPending: vi.fn(),
          markRecentAuthenticatedSessionHint,
        },
      });

      expect(clearRecentManualLogout).not.toHaveBeenCalled();
      expect(markRecentAuthenticatedSessionHint).not.toHaveBeenCalled();
    });
  });
});

describe('backupExportOutcomeController', () => {
  describe('backupExportOutcomeController', () => {
    it('maps success to success notification', () => {
      const notice = presentBackupExportOutcome(createApplicationSuccess(null), {
        successTitle: 'ok',
        partialTitle: 'partial',
        failedTitle: 'failed',
        fallbackErrorMessage: 'fallback',
      });

      expect(notice).toEqual({
        channel: 'success',
        title: 'ok',
        message: undefined,
        state: 'ok',
        actionRequired: false,
      });
    });

    it('maps partial to warning notification', () => {
      const notice = presentBackupExportOutcome(
        createApplicationPartial(null, [
          { kind: 'unknown', message: 'backup warning', userSafeMessage: 'warning safe' },
        ]),
        {
          successTitle: 'ok',
          partialTitle: 'partial',
          failedTitle: 'failed',
          fallbackErrorMessage: 'fallback',
        }
      );

      expect(notice.channel).toBe('warning');
      expect(notice.message).toContain('warning safe');
      expect(notice.state).toBe('pending');
      expect(notice.actionRequired).toBe(false);
    });

    it('maps failed to error notification', () => {
      const notice = presentBackupExportOutcome(
        createApplicationFailed(null, [
          { kind: 'unknown', message: 'broken', userSafeMessage: 'broken safe' },
        ]),
        {
          successTitle: 'ok',
          partialTitle: 'partial',
          failedTitle: 'failed',
          fallbackErrorMessage: 'fallback',
        }
      );

      expect(notice).toEqual({
        channel: 'error',
        title: 'failed',
        message: 'broken safe',
        state: 'blocked',
        actionRequired: true,
      });
    });

    it('dispatches each notification channel to the matching port method', () => {
      const port = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
      dispatchExportManagerNotice({ channel: 'success', title: 'Ok', message: 'Saved' }, port);
      dispatchExportManagerNotice({ channel: 'warning', title: 'Warn', message: 'Partial' }, port);
      dispatchExportManagerNotice({ channel: 'error', title: 'Err', message: 'Failed' }, port);

      expect(port.success).toHaveBeenCalledWith('Ok', 'Saved');
      expect(port.warning).toHaveBeenCalledWith('Warn', 'Partial');
      expect(port.error).toHaveBeenCalledWith('Err', 'Failed');
    });
  });
});

describe('backupStorageOutcomeController', () => {
  describe('backupStorageOutcomeController', () => {
    it('downgrades permission-like lookup failures to informational copy', () => {
      expect(
        presentBackupLookupOutcome({
          status: 'failed',
          data: {
            exists: false,
            lookup: { exists: false, status: 'error' },
          },
          issues: [
            {
              kind: 'unknown',
              message: 'No se pudo confirmar el respaldo por permisos de Storage.',
            },
          ],
        })
      ).toEqual({
        channel: 'info',
        title: 'Respaldo no verificable',
        message: 'No se pudo confirmar el respaldo remoto por permisos de Storage.',
        state: 'not_verified',
        actionRequired: false,
      });
    });

    it('prefers userSafeMessage for listing failures', () => {
      expect(
        presentBackupLookupOutcome({
          status: 'failed',
          data: {
            exists: false,
            lookup: { exists: false, status: 'error' },
          },
          userSafeMessage: 'La verificación remota no está disponible por ahora.',
          issues: [{ kind: 'unknown', message: 'raw lookup failure' }],
        })
      ).toEqual({
        channel: 'error',
        title: 'Verificación de respaldo fallida',
        message: 'La verificación remota no está disponible por ahora.',
        state: 'blocked',
        actionRequired: true,
      });
    });
  });
});

describe('bedAuditController', () => {
  const buildPatient = (overrides: Partial<PatientData> = {}): PatientData => ({
    bedId: 'B1',
    isBlocked: false,
    bedMode: 'Cama',
    hasCompanionCrib: false,
    patientName: '',
    rut: '',
    age: '',
    pathology: '',
    specialty: Specialty.MEDICINA,
    status: PatientStatus.ESTABLE,
    admissionDate: '',
    hasWristband: false,
    devices: [],
    surgicalComplication: false,
    isUPC: false,
    ...overrides,
  });

  describe('bedAuditController', () => {
    it('should resolve admissions and patient modifications', () => {
      const admission = resolvePatientChangeAudit(
        'patientName',
        buildPatient({ patientName: '', rut: '1-9' }),
        'Paciente Nuevo'
      );
      const statusChange = resolvePatientChangeAudit(
        'status',
        buildPatient({ patientName: 'John', status: PatientStatus.ESTABLE }),
        PatientStatus.DE_CUIDADO
      );

      expect(admission).toEqual({
        kind: 'admission',
        patientName: 'Paciente Nuevo',
        rut: '1-9',
      });
      expect(statusChange).toEqual({
        kind: 'modified',
        patientRut: '',
        details: {
          patientName: 'John',
          changes: {
            status: {
              old: PatientStatus.ESTABLE,
              new: PatientStatus.DE_CUIDADO,
            },
          },
        },
      });
    });

    it('should ignore unchanged patient updates and build device details diffs', () => {
      const unchanged = resolvePatientChangeAudit(
        'age',
        buildPatient({ patientName: 'John', age: '40' }),
        '40'
      );
      const deviceChange = resolvePatientChangeAudit(
        'deviceDetails',
        buildPatient({
          patientName: 'John',
          rut: '123-4',
          deviceDetails: { CVP: { installationDate: '2026-01-18' } },
        }),
        { CVP: { installationDate: '2026-01-18', note: 'Cambio' } }
      );

      expect(unchanged).toBeNull();
      expect(deviceChange).toEqual({
        kind: 'modified',
        patientRut: '123-4',
        details: {
          patientName: 'John',
          changes: {
            deviceDetails: {
              CVP: {
                old: { installationDate: '2026-01-18' },
                new: { installationDate: '2026-01-18', note: 'Cambio' },
              },
            },
          },
        },
      });
    });
  });
});

describe('bedManagementDispatchController.clinicalCrib', () => {
  const buildRecord = (): DailyRecord => ({
    date: '2026-03-06',
    beds: {
      R1: {
        bedId: 'R1',
        isBlocked: false,
        bedMode: 'Cama',
        hasCompanionCrib: false,
        patientName: 'Paciente',
        rut: '11.111.111-1',
        age: '20',
        pathology: 'Patologia',
        specialty: Specialty.MEDICINA,
        status: PatientStatus.ESTABLE,
        admissionDate: '2026-03-06',
        hasWristband: false,
        devices: [],
        surgicalComplication: false,
        isUPC: false,
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '2026-03-06T10:00:00.000Z',
    activeExtraBeds: [],
  });

  describe('bedManagementDispatchController clinical crib commands', () => {
    it('creates a clinical crib only after remote authority confirms it', async () => {
      const patchRecord = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
      const validation: BedManagementValidationPort = {
        processFieldValue: vi.fn((_field, value) => ({ valid: true, value })),
      };
      const bedAudit: BedManagementAuditPort = {
        auditPatientChange: vi.fn(),
        auditPatientCleared: vi.fn(),
        auditPatientModified: vi.fn(),
        auditPatientMovement: vi.fn(),
      };

      await executeBedManagementAction({
        currentRecord: buildRecord(),
        action: { type: 'CREATE_CLINICAL_CRIB', bedId: 'R1' },
        validation,
        bedAudit,
        patchRecord,
      });

      expect(patchRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          'beds.R1.clinicalCrib': expect.objectContaining({ patientName: 'RN de Paciente' }),
        }),
        {
          consistency: 'remote_confirmed',
          optimisticRemoteConfirmed: true,
          clinicalCribCreate: {
            bedId: 'R1',
            confirmedLastUpdated: '2026-03-06T10:00:00.000Z',
            confirmedParent: expect.objectContaining({
              patientName: 'Paciente',
              rut: '11.111.111-1',
            }),
          },
        }
      );
    });
  });
});

describe('bedManagementHealthTelemetry', () => {
  const record = DataFactory.createMockDailyRecord('2026-01-01', {
    ...DataFactory.createMockDailyRecord('2026-05-21'),
    beds: {
      R1: {
        ...createEmptyPatient('R1'),
        patientName: 'Paciente Sintético',
        rut: '11.111.111-1',
        clinicalEpisodeId: 'episodio-sintetico',
        pathology: 'Neumonia sintética',
      },
    },
  });
  const event = () =>
    buildBedPatchFailureTelemetryEvent(
      record,
      { type: 'UPDATE_PATIENT', bedId: 'R1', field: 'pathology', value: 'x' } as never,
      new Error('Rechazada')
    );

  describe('telemetry of a refused bed edit', () => {
    it('records who the refused edit was about', () => {
      expect(event().context).toMatchObject({
        bedId: 'R1',
        patientName: 'Paciente Sintético',
        rut: '11.111.111-1',
        clinicalEpisodeId: 'episodio-sintetico',
        pathology: 'Neumonia sintética',
      });
    });

    it('keeps that identity out of what leaves through external telemetry while preserving errorName and errorCode', () => {
      const patchError = Object.assign(new Error('Conflict'), {
        name: 'ConcurrencyError',
        code: 'aborted',
      });
      const sanitized = sanitizeOperationalTelemetryEvent({
        ...buildBedPatchFailureTelemetryEvent(
          record,
          { type: 'UPDATE_PATIENT', bedId: 'R1', field: 'pathology', value: 'x' } as never,
          patchError
        ),
        timestamp: '2026-05-21T14:03:00.000Z',
      });
      const external = JSON.stringify(sanitized);

      expect(sanitized.context).toEqual({
        errorName: 'ConcurrencyError',
        errorCode: 'aborted',
      });
      expect(external).not.toContain('Paciente Sintético');
      expect(external).not.toContain('11.111.111-1');
      expect(external).not.toContain('Neumonia sintética');
    });
  });
});
