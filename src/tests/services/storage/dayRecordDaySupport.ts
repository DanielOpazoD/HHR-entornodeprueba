/**
 * Synthetic-only online-first helpers for daily-record storage tests.
 */
import { vi } from 'vitest';
import type { User } from 'firebase/auth';
import * as sdk from 'firebase/firestore';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import * as authority from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { applyPatches } from '@/utils/patchUtils';

export const T0 = '2026-10-24T10:00:00.000Z';
export const DATE = '2026-10-24';
/** Another session's write timestamp, later than T0. */
export const B_AT = '2026-10-24T10:15:00.000Z';

export interface OnlineDayHarnessState {
  remote: DailyRecord | null;
  offline: boolean;
}

const state: OnlineDayHarnessState = {
  remote: null,
  offline: false,
};

export const harnessState = (): OnlineDayHarnessState => state;

export const clone = <T>(value: T): T => structuredClone(value);

export const A = (bedId = 'R4', extra: Partial<PatientData> = {}): PatientData =>
  DataFactory.createMockPatient(bedId, {
    patientName: 'Paciente A Sintético',
    rut: '99.999.999-9',
    documentType: 'RUT',
    clinicalEpisodeId: 'ep-A',
    admissionDate: '2026-10-20',
    pathology: '',
    medicalHandoffNote: '',
    ...extra,
  });

export const B = (bedId = 'R4', extra: Partial<PatientData> = {}): PatientData =>
  DataFactory.createMockPatient(bedId, {
    patientName: 'Paciente B Sintético',
    rut: '88.888.888-8',
    documentType: 'RUT',
    clinicalEpisodeId: 'ep-B',
    admissionDate: '2026-10-22',
    pathology: '',
    medicalHandoffNote: '',
    ...extra,
  });

export const E = (bedId = 'R6', extra: Partial<PatientData> = {}): PatientData =>
  DataFactory.createMockPatient(bedId, {
    patientName: 'Paciente E Sintético',
    rut: '77.777.777-7',
    documentType: 'RUT',
    clinicalEpisodeId: 'ep-E',
    admissionDate: '2026-10-21',
    pathology: '',
    medicalHandoffNote: '',
    ...extra,
  });

export const day = (
  date: string,
  beds: Record<string, PatientData>,
  lastUpdated = T0
): DailyRecord => DataFactory.createMockDailyRecord(date, { beds, lastUpdated });

export const local = async () => (await hospitalDB.dailyRecords.get(DATE)) as DailyRecord;
export const remote = () => asStoredDailyRecordShape(state.remote);
export const queue = () => hospitalDB.syncQueue.toArray();

/** Runs with the device clock at `iso`. */
export const at = async <T>(iso: string, run: () => Promise<T>): Promise<T> => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
};

const readRemoteSnapshot = async () => {
  if (state.offline) {
    throw Object.assign(new Error('Synthetic offline read'), { code: 'unavailable' });
  }
  const current = state.remote;
  return {
    id: current?.date ?? DATE,
    exists: () => Boolean(current),
    data: () => (current ? clone(current) : undefined),
    metadata: { fromCache: false, hasPendingWrites: false },
  };
};

/** Wires Firestore point reads and clinical-authority writes against `harnessState().remote`. */
export const installOnlineDayHarness = (): void => {
  setFirestoreEnabled(true);
  vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockReturnValue({
    uid: 'synthetic-nurse',
    isAnonymous: false,
  } as unknown as User);
  vi.mocked(sdk.getDoc).mockImplementation(readRemoteSnapshot as never);
  vi.mocked(sdk.getDocFromServer).mockImplementation(readRemoteSnapshot as never);

  vi.spyOn(authority, 'saveDailyRecordWithClinicalAuthorityCallable').mockImplementation(
    async ({ record, expectedLastUpdated }) => {
      if (state.offline) {
        throw Object.assign(new Error('Sin conexión sintética'), { code: 'unavailable' });
      }
      if (state.remote && expectedLastUpdated !== undefined) {
        if (!expectedLastUpdated || state.remote.lastUpdated !== expectedLastUpdated) {
          throw new ConcurrencyError('Synthetic version mismatch', 'version_mismatch');
        }
      }
      const nextRevision =
        (((state.remote as { meta?: { revision?: number } } | null)?.meta?.revision ??
          0) as number) + 1;
      const committed = clone(record) as DailyRecord & { meta?: { revision: number } };
      committed.meta = { ...(committed.meta || {}), revision: nextRevision };
      state.remote = clone(committed);
      return {
        success: true,
        date: committed.date,
        mode: 'enforced',
        authorityStatus: 'ok',
        violations: [],
        recordState: {
          record: clone(committed),
          lastUpdated: committed.lastUpdated,
          meta: committed.meta,
        },
      };
    }
  );

  vi.spyOn(authority, 'patchDailyRecordWithClinicalAuthorityCallable').mockImplementation(
    async ({ date, patch, expectedLastUpdated }) => {
      if (state.offline) {
        throw Object.assign(new Error('Sin conexión sintética'), { code: 'unavailable' });
      }
      if (!state.remote) {
        throw new Error(`Missing synthetic remote day ${date}`);
      }
      if (expectedLastUpdated && state.remote.lastUpdated !== expectedLastUpdated) {
        throw new ConcurrencyError('Synthetic version mismatch', 'version_mismatch');
      }
      const next = applyPatches(clone(state.remote), patch as never) as DailyRecord & {
        meta?: { revision: number };
      };
      const prevRevision = ((state.remote as { meta?: { revision?: number } }).meta?.revision ??
        0) as number;
      next.lastUpdated = new Date(
        Math.max(Date.now(), Date.parse(state.remote.lastUpdated || T0) + 1000)
      ).toISOString();
      next.meta = { ...(next.meta || {}), revision: prevRevision + 1 };
      state.remote = clone(next);
      return {
        success: true,
        date,
        mode: 'enforced',
        authorityStatus: 'ok',
        violations: [],
        recordState: {
          record: clone(next),
          lastUpdated: next.lastUpdated,
          meta: next.meta,
        },
      };
    }
  );
};

export const resetDay = async (owner: string): Promise<void> => {
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(SESSION_OWNER_KEY, owner);
  setSessionGeneration(owner, owner);
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  state.remote = null;
  state.offline = false;
  installOnlineDayHarness();
};

const withMeta = (record: DailyRecord, meta?: Record<string, unknown>) =>
  (meta ? { ...record, meta } : record) as DailyRecord;

/** Firestore holds `beds`, and this device read them. */
export const readStored = async (
  beds: Record<string, PatientData>,
  lastUpdated = T0,
  meta?: Record<string, unknown>
) => {
  state.remote = withMeta(day(DATE, beds, lastUpdated), meta);
  const read = docToRecord(clone(state.remote) as never, DATE);
  await hospitalDB.dailyRecords.put(read);
  return read;
};

/** Another session writes the day; this device has not read it. */
export const remoteWrite = (
  beds: Record<string, PatientData>,
  lastUpdated: string,
  meta?: Record<string, unknown>
) => {
  state.remote = withMeta(day(DATE, beds, lastUpdated), meta);
};
