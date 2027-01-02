import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportAuditOutcome } from '@/hooks/controllers/auditLogPolicyController';
import { logger } from '@/services/utils/loggerService';
import {
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';

describe('reportAuditOutcome', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not log on a successful audit outcome', () => {
    reportAuditOutcome(createApplicationSuccess(null), {
      userId: 'nurse@hospital.cl',
      action: 'PATIENT_ADMITTED',
      entityType: 'patient',
      entityId: 'R1',
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('emits a structured warn including the rejection issues when the outcome is failed', () => {
    const outcome = createApplicationFailed(null, [
      {
        kind: 'permission',
        message: 'No se persistió evento clínico PATIENT_ADMITTED (entidad R1)',
      },
    ]);

    reportAuditOutcome(outcome, {
      userId: 'anon',
      action: 'PATIENT_ADMITTED',
      entityType: 'patient',
      entityId: 'R1',
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('AuditHook', 'Audit event rejected', {
      userId: 'anon',
      action: 'PATIENT_ADMITTED',
      entityType: 'patient',
      entityId: 'R1',
      issues: outcome.issues,
    });
  });
});
