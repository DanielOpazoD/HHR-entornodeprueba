import * as auditUtilsModule from '@/services/admin/utils/auditUtils';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';

const auditMocks = vi.hoisted(() => ({
  logAuditEvent: vi.fn(),
  getCurrentUserEmail: vi.fn(() => 'doctor@hospital.cl'),
}));

vi.mock('@/services/admin/auditService', () => ({
  logAuditEvent: auditMocks.logAuditEvent,
}));
let auditEmailSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  auditEmailSpy = vi
    .spyOn(auditUtilsModule, 'getCurrentUserEmail')
    .mockImplementation(
      auditMocks.getCurrentUserEmail as typeof auditUtilsModule.getCurrentUserEmail
    );
});
afterEach(() => {
  auditEmailSpy?.mockRestore();
});

import {
  logRepositoryConflictAutoMerged,
  logRepositoryConflictVersionRestored,
} from '@/services/repositories/ports/repositoryAuditPort';

describe('repositoryAuditPort', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auditMocks.getCurrentUserEmail.mockReturnValue('doctor@hospital.cl');
    auditMocks.logAuditEvent.mockResolvedValue('queued');
  });

  it('writes conflict auto-merge events through the audit service', async () => {
    const details = {
      changedPaths: ['beds.R1.pathology'],
      policyVersion: '2026-02-v2',
      entryCount: 1,
      strategyBreakdown: { scalar_policy: 1 },
      winnerBreakdown: { local: 1 },
      reasonBreakdown: { default_local_priority: 1 },
      samplePaths: ['beds.R1.pathology'],
      assessment: {
        riskLevel: 'low' as const,
        reviewRecommended: false,
        reviewReasons: [],
        localDominantPaths: ['beds.R1.pathology'],
        remoteProtectedPaths: [],
      },
    };

    await logRepositoryConflictAutoMerged('2026-02-19', details);

    expect(auditMocks.logAuditEvent).toHaveBeenCalledWith(
      'doctor@hospital.cl',
      'CONFLICT_AUTO_MERGED',
      'dailyRecord',
      '2026-02-19',
      details,
      undefined,
      '2026-02-19'
    );
  });

  it('throws when the auto-merge audit delivery fails (no longer silently dropped)', async () => {
    auditMocks.logAuditEvent.mockResolvedValueOnce('failed');

    await expect(
      logRepositoryConflictAutoMerged('2026-02-19', {
        changedPaths: ['beds.R1.pathology'],
        policyVersion: '2026-02-v2',
        entryCount: 1,
        strategyBreakdown: { scalar_policy: 1 },
        winnerBreakdown: { local: 1 },
        reasonBreakdown: { default_local_priority: 1 },
        samplePaths: ['beds.R1.pathology'],
        assessment: {
          riskLevel: 'low' as const,
          reviewRecommended: false,
          reviewReasons: [],
          localDominantPaths: ['beds.R1.pathology'],
          remoteProtectedPaths: [],
        },
      })
    ).rejects.toThrow('No se pudo registrar la auditoría de auto-merge de conflicto.');
  });

  it('writes conflict version restore events through the audit service', async () => {
    await logRepositoryConflictVersionRestored('2026-02-19', {
      snapshotId: 'cid__remote_premerge',
      origin: 'remote_premerge',
      conflictId: 'cid',
      reviewContext: {
        source: 'clinical_conflict_center',
        scope: 'nursing_handoff',
        reason: 'manual_preserve_selected_truth',
        selectedVersionLabel: 'Versión en la nube',
        modules: [{ key: 'nursing_handoff', label: 'Entrega enfermería' }],
        patientContexts: [
          { patientName: 'Pierre Jean', rut: '25DF52626', bedName: 'H1', bedId: 'H1' },
        ],
        changedFields: [
          {
            path: 'beds.H1.handoffNoteDayShift',
            module: 'nursing_handoff',
            label: 'Nota enfermería turno largo',
            before: 'A',
            after: 'B',
            bedId: 'H1',
          },
        ],
      },
    });

    expect(auditMocks.logAuditEvent).toHaveBeenCalledWith(
      'doctor@hospital.cl',
      'CONFLICT_VERSION_RESTORED',
      'dailyRecord',
      '2026-02-19',
      {
        snapshotId: 'cid__remote_premerge',
        origin: 'remote_premerge',
        conflictId: 'cid',
        reviewContext: expect.objectContaining({
          source: 'clinical_conflict_center',
          scope: 'nursing_handoff',
          selectedVersionLabel: 'Versión en la nube',
        }),
      },
      undefined,
      '2026-02-19'
    );
  });

  it('throws fail-closed when the clinical actor is anonymous', async () => {
    auditMocks.getCurrentUserEmail.mockReturnValueOnce('anon');

    await expect(
      logRepositoryConflictVersionRestored('2026-02-19', {
        snapshotId: 's1',
        origin: 'incoming_premerge',
      })
    ).rejects.toThrow(/CONFLICT_VERSION_RESTORED/);
    expect(auditMocks.logAuditEvent).not.toHaveBeenCalled();
  });
});
