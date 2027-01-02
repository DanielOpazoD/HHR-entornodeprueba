// @vitest-environment jsdom
import * as auditUtilsModule from '@/services/admin/utils/auditUtils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { importRecordsFromBackup } from '@/features/admin/services/dataMaintenanceService';
import {
  setFirestoreEnabled,
  setFirestoreSyncState,
} from '@/services/repositories/repositoryConfig';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  DATE,
  NEW_LAYOUT,
  monthBackup,
  splitDay,
} from '@/tests/services/exporters/clinicalDerivedBackupRestore.test-support';
import { resetParityWorld } from './dailyRecordWriteResultParity.test-support';
import { server, type ServerAnswer } from './dailyRecordWriteResultParityServer.test-support';

vi.mock('@/services/storage/firestore/firestoreRecordWrites', async importOriginal =>
  (await import('./dailyRecordWriteResultParityServer.test-support')).scriptedFirestoreRecordWrites(
    importOriginal
  )
);
vi.mock('@/services/storage/firestore/firestoreRecordQueries', async importOriginal =>
  (
    await import('./dailyRecordWriteResultParityServer.test-support')
  ).scriptedFirestoreRecordQueries(importOriginal)
);
// The server's read of the restored day: it holds the copy this computer stored after the save,
// recreated with a new layout and the embedded per-episode values (a kept restore).
vi.mock('@/services/repositories/dailyRecordClinicalDerivedReadService', async importOriginal => ({
  ...(await importOriginal<
    typeof import('@/services/repositories/dailyRecordClinicalDerivedReadService')
  >()),
  readClinicalDerivedDaySnapshot: async (date: string) => {
    const stored = await hospitalDB.dailyRecords.get(date);
    return stored
      ? { status: 'resolved', day: { ...stored, clinicalDerivedLayout: NEW_LAYOUT }, docs: [] }
      : { status: 'missing' };
  },
}));
let auditEmailSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  auditEmailSpy = vi
    .spyOn(auditUtilsModule, 'getCurrentUserEmail')
    .mockImplementation(
      (() => 'admin@example.invalid') as typeof auditUtilsModule.getCurrentUserEmail
    );
});
afterEach(() => {
  auditEmailSpy?.mockRestore();
});

/**
 * W14-D1-1 — the backup restore's own «reached the server» rule (dataMaintenanceService.ts:318),
 * observed through the administrator's import report. Under online-first persistence, a confirmed
 * restore writes to server + Dexie cleanly, while an explicit local-only (`manual_override`)
 * restore keeps the day locally without server confirmation and lists it as incomplete.
 */
describe('write-result parity: restoring a split day from a monthly backup', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-05T15:00:00.000Z') });
    vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockReturnValue({
      uid: 'synthetic-parity-A',
    } as unknown as User);
    await resetParityWorld();
    // No server copy of the backed-up day yet: nothing to compare the restore against.
    server.remoteDay = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    setFirestoreEnabled(true);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each<[string, { answer?: ServerAnswer; arrange?: () => void }, Record<string, unknown>]>([
    [
      'the server confirms the restored day: the report is clean',
      { answer: { kind: 'accepts_with_receipt' } },
      { success: 1, failed: 0, repaired: 0, outcome: 'clean' },
    ],
    [
      'the restored day is stored only locally (manual_override): the report lists it as incomplete',
      { arrange: () => setFirestoreSyncState({ mode: 'local_only', reason: 'manual_override' }) },
      {
        success: 1,
        failed: 0,
        repaired: 0,
        outcome: 'partial',
        clinicalDerivedIncompleteDates: [DATE],
      },
    ],
  ])('%s', async (_label, setup, report) => {
    if (setup.answer) server.answer = setup.answer;
    setup.arrange?.();
    const backup = monthBackup([splitDay()]) as Parameters<typeof importRecordsFromBackup>[0];

    const result = await importRecordsFromBackup(backup);

    expect(result).toEqual(report);
    expect((await hospitalDB.dailyRecords.get(DATE)) as DailyRecord | undefined).toBeDefined();
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });
});
