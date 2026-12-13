import { authoredOptions } from '@/services/session/authoringSession';
vi.unmock('@/application/ports/dailyRecordPort');
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';
import { beforeEach, afterEach, afterAll, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import {
  saveDetailed as actualSave,
  updatePartialDetailed as actualWrite,
} from '@/services/repositories/dailyRecordRepositoryWriteService';
import { setDoc } from 'firebase/firestore';
import { usePatchDailyRecordMutation } from '@/hooks/usePatchDailyRecordMutation';
import { RepositoryProvider, createRepositoryContainer } from '@/context/RepositoryContext';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import { DataFactory } from '@/tests/factories/DataFactory';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { asDexieDatabase } from '@/tests/helpers/dexieTestDatabase';
import {
  getDailyRecordQueryKey,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import { resetDailyRecordFreshnessGateForTests } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import {
  clearSessionScopedClientState,
  reconcileAuthorizedSessionOwner,
} from '@/services/session/sessionScopedStorageService';
import {
  SESSION_GENERATION_KEY,
  setSessionGeneration,
} from '@/services/session/sessionStorageTransition';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import * as pending from '@/hooks/controllers/dailyRecordPendingPatchController';

vi.mock('@/services/firebase-runtime/authRuntime', () => ({
  defaultAuthRuntime: { getCurrentUser: () => ({ uid: 'C1-A' }) },
}));
vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  const { createSingleAttemptFirestoreMock } =
    await import('@/tests/services/storage/singleAttemptFirestoreTransactionMock');
  return { ...actual, ...createSingleAttemptFirestoreMock() };
});
vi.mock('@/services/storage/firestore/dailyRecordAuthorityCallableClient', async () =>
  (
    await import('@/tests/services/storage/singleAttemptFirestoreTransactionMock')
  ).createAuthorityCallableMock()
);
vi.mock('@/services/storage/firestore/firestoreShared', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/services/storage/firestore/firestoreShared')>();
  return {
    ...actual,
    getRecordDocRef: vi.fn(() => ({ id: 'synthetic-doc' })),
    sanitizeForFirestore: vi.fn(value => value),
  };
});
vi.mock('@/services/repositories/repositoryConfig', () => ({
  isFirestoreEnabled: () => false,
  getFirestoreSyncState: () => ({ mode: 'disabled', reason: 'offline' }),
}));
vi.mock('@/services/observability/operationalTelemetryRecorder', () => ({
  recordOperationalTelemetry: vi.fn(),
}));
export const date = '2026-11-11';
export const patch = { 'beds.R1.pathology': 'DIAGNOSTICO SINTETICO C1' };
export const key = pending.PENDING_DAILY_RECORD_PATCH_STORAGE_KEY;
export let base = DataFactory.createMockDailyRecord(date);
export let clients: QueryClient[] = [];
export let persistCalls = 0;

let writeGate: Promise<void> | undefined;
export const write: { release?: () => void; inFlight?: Promise<unknown> } = {};
export const pauseWrite = () => {
  writeGate = new Promise<void>(resolve => {
    write.release = resolve;
  });
};
// Use native Storage from a fresh window, rather than the setup's mocked globals.
const storageFrame = document.createElement('iframe');
document.body.append(storageFrame);
export const local = storageFrame.contentWindow!.localStorage;
const session = storageFrame.contentWindow!.sessionStorage;
afterAll(() => storageFrame.remove());
export const setupHook = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false, gcTime: 0 } },
  });
  clients.push(client);
  setDailyRecordQueryData(client, date, base);
  const repository = buildMockDailyRecordRepository();
  // El port delega sin simular al repositorio real; cuenta entradas a mutationFn.
  repository.updatePartial = async (...args) => {
    const [date, patch, options] = args;
    const authored = authoredOptions(options ?? {});
    persistCalls++;
    await writeGate;
    return actualWrite(date, patch, authored);
  };
  repository.save = (first, second, options) =>
    actualSave(first, second, authoredOptions(options ?? {}));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <RepositoryProvider value={createRepositoryContainer({ dailyRecord: repository })}>
        {children}
      </RepositoryProvider>
    </QueryClientProvider>
  );
  const hook = renderHook(() => usePatchDailyRecordMutation(date), { wrapper });
  return { ...hook, client, wrapper };
};
export const value = (client: QueryClient) =>
  client.getQueryData<{ record: typeof base }>(getDailyRecordQueryKey(date))?.record.beds.R1
    .pathology;
beforeEach(async () => {
  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true });
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  vi.mocked(setDoc).mockClear();
  local.clear();
  session.clear();
  onlineManager.setOnline(true);
  persistCalls = 0;

  writeGate = undefined;
  resetDailyRecordFreshnessGateForTests();
  pending.clearPendingDailyRecordPatchesForTests();
  setSessionGeneration('C1-generation');
  local.setItem(SESSION_OWNER_KEY, 'user:C1-A');
  local.setItem(SESSION_GENERATION_KEY, 'C1-generation');
  await hospitalDB.open();
  await hospitalDB.dailyRecords.clear();
  await hospitalDB.syncQueue.clear();
  base = DataFactory.createMockDailyRecord(date);
  base.beds.R1 = {
    ...base.beds.R1,
    clinicalEpisodeId: 'ep_synthetic_C1',
    patientName: 'PACIENTE SINTETICO C1',
    pathology: 'BASE',
  };
  base.beds = { R1: base.beds.R1 };
  await hospitalDB.dailyRecords.put(base);
});
afterEach(async () => {
  // A failed assertion must not leave a held write owning the date's mutation turn.
  write.release?.();
  await write.inFlight;
  write.release = undefined;
  write.inFlight = undefined;
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  vi.unstubAllEnvs();
  cleanup();
  clients.forEach(client => client.clear());
  clients = [];
  asDexieDatabase(hospitalDB).syncQueue.hook('creating').unsubscribe(abortHook);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  pending.clearPendingDailyRecordPatchesForTests();
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
});
function abortHook() {
  expect(local.getItem(key)).toContain('DIAGNOSTICO');
  throw new DOMException('synthetic quota abort', 'QuotaExceededError');
}
export const abortQueueWrite = () => {
  asDexieDatabase(hospitalDB).syncQueue.hook('creating', abortHook);
};
/** Starts the edit, holds it before the repository, and returns once the next session is in. */
export const holdEditAcrossSessionChange = async (nextOwner: string) => {
  pauseWrite();
  const h = setupHook();
  act(() => {
    write.inFlight = h.result.current.mutateAsync(patch).catch(error => error);
  });
  await waitFor(() => expect(local.getItem(key)).toContain('DIAGNOSTICO'));
  await clearSessionScopedClientState('manual');
  await reconcileAuthorizedSessionOwner(nextOwner);
  return h;
};
export const retainedForA = {
  ownerKey: 'user:C1-A',
  status: 'FAILED',
  projectionReleased: true,
  lastErrorCode: 'session_owner_logged_out',
  payload: { beds: { R1: { pathology: patch['beds.R1.pathology'] } } },
};
