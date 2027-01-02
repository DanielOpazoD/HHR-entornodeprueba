import { captureAuthoringSession } from '@/services/session/authoringSession';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as repositoryAuditPort from '@/services/repositories/ports/repositoryAuditPort';
import * as conflictSnapshotService from '@/services/storage/firestore/dailyRecordConflictSnapshotService';
import * as conflictResolutionMatrix from '@/services/repositories/conflictResolutionMatrix';
import * as conflictResolutionAuditSummary from '@/services/repositories/conflictResolutionAuditSummary';
import * as postMergeInvariantChecker from '@/services/repositories/dailyRecordConflictPostMergeInvariantChecker';
import { attemptConflictAutoMergeRecovery } from '@/services/repositories/dailyRecordConflictAutoMergeController';
import {
  clearOperationalTelemetryEvents,
  getOperationalTelemetryEvents,
} from '@/services/observability/operationalTelemetryRecorder';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { DataFactory } from '@/tests/factories/DataFactory';

const {
  getRecordFromFirestoreMock,
  resolveConflictMock,
  buildConflictAutoMergeAuditDetailsMock,
  logRepositoryConflictAutoMergedMock,
  queueSyncTaskMock,
  buildConflictIdMock,
  saveConflictVersionSnapshotsMock,
  evaluatePostMergeInvariantsMock,
} = vi.hoisted(() => ({
  getRecordFromFirestoreMock: vi.fn(),
  resolveConflictMock: vi.fn(),
  buildConflictAutoMergeAuditDetailsMock: vi.fn(),
  logRepositoryConflictAutoMergedMock: vi.fn(),
  queueSyncTaskMock: vi.fn(),
  buildConflictIdMock: vi.fn(() => 'conflict-1'),
  saveConflictVersionSnapshotsMock: vi.fn(),
  evaluatePostMergeInvariantsMock: vi.fn(),
}));

vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => ({
  getRecordFromFirestore: getRecordFromFirestoreMock,
}));

vi.mock('@/services/storage/sync', () => ({
  queueDailyRecordSyncTaskWithLocalRecord: queueSyncTaskMock,
}));

const record = DataFactory.createMockDailyRecord('2026-04-15', {
  schemaVersion: 1,
  beds: {},
  lastUpdated: '2026-04-15T12:00:00.000Z',
});

describe('dailyRecordConflictAutoMergeController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setSessionGeneration('test-automerge', 'user:test');
    clearOperationalTelemetryEvents();
    buildConflictIdMock.mockReturnValue('conflict-1');
    saveConflictVersionSnapshotsMock.mockResolvedValue({
      status: 'saved',
      snapshotIds: ['conflict-1__remote_premerge', 'conflict-1__incoming_premerge'],
      origins: ['remote_premerge', 'incoming_premerge'],
      expiresAt: '2026-04-17T12:00:00.000Z',
    });
    evaluatePostMergeInvariantsMock.mockReturnValue({
      record,
      status: 'ok',
      violations: [],
    });
    vi.spyOn(conflictResolutionMatrix, 'resolveDailyRecordConflictWithTrace').mockImplementation(
      resolveConflictMock
    );
    vi.spyOn(
      conflictResolutionAuditSummary,
      'buildConflictAutoMergeAuditDetails'
    ).mockImplementation(buildConflictAutoMergeAuditDetailsMock);
    vi.spyOn(repositoryAuditPort, 'logRepositoryConflictAutoMerged').mockImplementation(
      logRepositoryConflictAutoMergedMock
    );
    vi.spyOn(conflictSnapshotService, 'buildConflictId').mockImplementation(buildConflictIdMock);
    vi.spyOn(conflictSnapshotService, 'saveConflictVersionSnapshots').mockImplementation(
      saveConflictVersionSnapshotsMock
    );
    vi.spyOn(
      postMergeInvariantChecker,
      'evaluateDailyRecordConflictPostMergeInvariants'
    ).mockImplementation(evaluatePostMergeInvariantsMock);
  });

  afterEach(() => {
    setSessionGeneration(null);
    vi.restoreAllMocks();
  });

  it('returns not_possible when no remote record exists', async () => {
    getRecordFromFirestoreMock.mockResolvedValue(null);

    await expect(
      attemptConflictAutoMergeRecovery(
        '2026-04-15',
        record,
        ['beds.R1.patientName'],
        captureAuthoringSession()
      )
    ).resolves.toEqual({ status: 'not_possible' });
  });

  it('queues and audits the auto-merged record when recovery succeeds', async () => {
    getRecordFromFirestoreMock.mockResolvedValue(record);
    resolveConflictMock.mockReturnValue({
      record,
      trace: { policyVersion: 'v1', entries: [] },
    });
    buildConflictAutoMergeAuditDetailsMock.mockReturnValue({
      summary: 'ok',
      conflictId: 'conflict-1',
      snapshotRecovery: {
        status: 'saved',
        snapshotIds: ['conflict-1__remote_premerge', 'conflict-1__incoming_premerge'],
        origins: ['remote_premerge', 'incoming_premerge'],
        expiresAt: '2026-04-17T12:00:00.000Z',
      },
    });
    queueSyncTaskMock.mockResolvedValue({ accepted: true });

    await expect(
      attemptConflictAutoMergeRecovery(
        '2026-04-15',
        record,
        ['beds.R1.patientName'],
        captureAuthoringSession()
      )
    ).resolves.toEqual({ status: 'auto_merged' });

    expect(queueSyncTaskMock).toHaveBeenCalledWith(
      record,
      expect.objectContaining({
        origin: 'conflict_auto_merge',
        syncContract: expect.objectContaining({
          expectedVersion: '2026-04-15T12:00:00.000Z',
          changedPaths: ['beds.R1.patientName'],
          mutationId: expect.any(String),
          clientId: expect.any(String),
          tabId: expect.any(String),
        }),
      }),
      { authoringSession: captureAuthoringSession() }
    );
    const queuedContract = queueSyncTaskMock.mock.calls[0]?.[1]?.syncContract;
    expect(buildConflictAutoMergeAuditDetailsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        syncContract: queuedContract,
      })
    );
    expect(logRepositoryConflictAutoMergedMock).toHaveBeenCalledWith(
      '2026-04-15',
      expect.objectContaining({
        conflictId: 'conflict-1',
        snapshotRecovery: {
          status: 'saved',
          snapshotIds: ['conflict-1__remote_premerge', 'conflict-1__incoming_premerge'],
          origins: ['remote_premerge', 'incoming_premerge'],
          expiresAt: '2026-04-17T12:00:00.000Z',
        },
      })
    );
  });

  it('returns not_possible and does not queue or audit when post-merge invariants block recovery', async () => {
    getRecordFromFirestoreMock.mockResolvedValue(record);
    resolveConflictMock.mockReturnValue({
      record,
      trace: { policyVersion: 'v1', entries: [] },
    });
    evaluatePostMergeInvariantsMock.mockReturnValue({
      record,
      status: 'blocked',
      violations: [
        {
          type: 'movement_missing_after_merge',
          path: 'discharges.discharge-1',
          message: 'El movimiento visible desaparecio tras el merge.',
        },
      ],
    });

    await expect(
      attemptConflictAutoMergeRecovery(
        '2026-04-15',
        record,
        ['discharges'],
        captureAuthoringSession()
      )
    ).resolves.toEqual({ status: 'not_possible' });

    expect(queueSyncTaskMock).not.toHaveBeenCalled();
    expect(buildConflictAutoMergeAuditDetailsMock).not.toHaveBeenCalled();
    expect(logRepositoryConflictAutoMergedMock).not.toHaveBeenCalled();
    expect(getOperationalTelemetryEvents()).toContainEqual(
      expect.objectContaining({
        category: 'firestore',
        operation: 'conflict_auto_merge_invariants',
        context: expect.objectContaining({
          errorCode: 'firestore_conflict_auto_merge_invariants_blocked',
        }),
      })
    );
  });

  it('stays best-effort but observable: telemeters when the audit fails, still auto_merged', async () => {
    getRecordFromFirestoreMock.mockResolvedValue(record);
    resolveConflictMock.mockReturnValue({ record, trace: { policyVersion: 'v1', entries: [] } });
    buildConflictAutoMergeAuditDetailsMock.mockReturnValue({
      summary: 'ok',
      conflictId: 'conflict-1',
      snapshotRecovery: {
        status: 'saved',
        snapshotIds: ['conflict-1__remote_premerge', 'conflict-1__incoming_premerge'],
        origins: ['remote_premerge', 'incoming_premerge'],
        expiresAt: '2026-04-17T12:00:00.000Z',
      },
    });
    queueSyncTaskMock.mockResolvedValue({ accepted: true });
    logRepositoryConflictAutoMergedMock.mockRejectedValueOnce(new Error('audit down'));

    await expect(
      attemptConflictAutoMergeRecovery(
        '2026-04-15',
        record,
        ['beds.R1.patientName'],
        captureAuthoringSession()
      )
    ).resolves.toEqual({ status: 'auto_merged' });

    // The merge proceeds (system recovery), but the audit failure is no longer silent.
    expect(getOperationalTelemetryEvents()).toContainEqual(
      expect.objectContaining({
        category: 'firestore',
        operation: 'conflict_auto_merge_audit',
        context: expect.objectContaining({
          errorCode: 'firestore_conflict_auto_merge_audit_failed',
        }),
      })
    );
  });

  it('returns not_possible when queuing the merged record is rejected', async () => {
    getRecordFromFirestoreMock.mockResolvedValue(record);
    resolveConflictMock.mockReturnValue({
      record,
      trace: { policyVersion: 'v1', entries: [] },
    });
    buildConflictAutoMergeAuditDetailsMock.mockReturnValue({
      summary: 'ok',
      conflictId: 'conflict-1',
      snapshotRecovery: {
        status: 'saved',
        snapshotIds: ['conflict-1__remote_premerge', 'conflict-1__incoming_premerge'],
        origins: ['remote_premerge', 'incoming_premerge'],
        expiresAt: '2026-04-17T12:00:00.000Z',
      },
    });
    queueSyncTaskMock.mockResolvedValue({ accepted: false });

    await expect(
      attemptConflictAutoMergeRecovery(
        '2026-04-15',
        record,
        ['beds.R1.patientName'],
        captureAuthoringSession()
      )
    ).resolves.toEqual({ status: 'not_possible' });
  });
});
