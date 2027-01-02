import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import * as authorityClient from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { DataFactory } from '@/tests/factories/DataFactory';
import { updateRecordPartial } from '@/services/storage/firestore/firestoreRecordWrites';
import { createFirestoreSyncTransport } from '@/services/storage/sync/firestoreSyncTransport';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

const mocks = vi.hoisted(() => ({ reads: [] as string[] }));
// Every read names its document, so the Rayen policy (settings/rayenImportPolicy) can be counted.
vi.mock('firebase/firestore', async original => {
  const actual = await original<typeof import('firebase/firestore')>();
  const join = (...parts: unknown[]) =>
    parts
      .map(part => (typeof part === 'string' ? part : (part as { path?: string })?.path))
      .filter(Boolean)
      .join('/');
  const readDoc = async (ref: { path: string }) => {
    mocks.reads.push(ref.path);
    return ref.path.endsWith('rayenImportPolicy')
      ? { exists: () => true, data: () => ({ schemaVersion: 2 }) }
      : { exists: () => false, data: () => undefined };
  };
  return {
    ...actual,
    doc: (...parts: unknown[]) => ({ path: join(...parts) }),
    collection: (...parts: unknown[]) => ({ path: join(...parts) }),
    getDoc: readDoc,
    getDocFromServer: readDoc,
  };
});

const date = '2026-11-20';
const SAVES = 5;
const policyReads = () => mocks.reads.filter(path => path.endsWith('rayenImportPolicy')).length;
const day = () =>
  DataFactory.createMockDailyRecord(date, {
    beds: { R1: DataFactory.createMockPatient('R1', { age: '40' }) },
    lastUpdated: `${date}T10:00:00.000Z`,
  });

let patchSpy: ReturnType<typeof vi.spyOn>;
let saveSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mocks.reads.length = 0;
  vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockReturnValue({
    uid: 'synthetic-nurse',
    isAnonymous: false,
  } as unknown as User);
  patchSpy = vi
    .spyOn(authorityClient, 'patchDailyRecordWithClinicalAuthorityCallable')
    .mockResolvedValue({ success: true } as never);
  saveSpy = vi
    .spyOn(authorityClient, 'saveDailyRecordWithClinicalAuthorityCallable')
    .mockImplementation(async ({ record }) => ({
      success: true,
      date: record.date,
      mode: 'enforced',
      authorityStatus: 'ok',
      violations: [],
      recordState: { record, lastUpdated: record.lastUpdated, meta: {} },
    }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('saves a bed field without reading the Rayen policy, however many times', async () => {
  for (let index = 0; index < SAVES; index += 1) {
    await updateRecordPartial(date, { 'beds.R1.age': `${41 + index}` }, `${date}T10:00:00.000Z`);
  }
  expect(patchSpy).toHaveBeenCalledTimes(SAVES);
  expect(policyReads()).toBe(0);
});

it('resends queued days without reading the Rayen policy', async () => {
  const transport = createFirestoreSyncTransport({
    getDb: () => ({}) as Firestore,
    ready: Promise.resolve(),
  });
  for (let index = 0; index < SAVES; index += 1) {
    const task: SyncTask = {
      opId: `synthetic-op-${index}`,
      type: 'UPDATE_DAILY_RECORD',
      payload: day(),
      timestamp: index,
      retryCount: 0,
      status: 'PENDING',
      syncContract: { changedPaths: ['beds.R1.age'], mutationId: `synthetic-mutation-${index}` },
    };
    await transport.run(task);
  }
  expect(saveSpy).toHaveBeenCalledTimes(SAVES);
  expect(policyReads()).toBe(0);
});
