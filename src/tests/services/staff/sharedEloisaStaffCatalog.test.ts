import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getSessionGeneration,
  setSessionGeneration,
} from '@/services/session/sessionStorageTransition';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import {
  planSharedStaffCatalog,
  publishSharedStaffCatalog,
} from '@/services/staff/sharedEloisaStaffCatalog';
import { mergeEloisaStaff } from '@/services/staff/eloisaStaffDiscovery';

const sessionHarness = vi.hoisted(() => ({
  ready: Promise.resolve(),
  get: vi.fn(),
  set: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(),
  runTransaction: sessionHarness.transaction,
}));
const discover = (author: string, role = 'Enfermera', practitionerId?: string) =>
  mergeEloisaStaff(
    [],
    [
      {
        author,
        role,
        practitionerId,
        recordedAt: '2026-09-01T12:00:00',
        authorIdentity: { firstGivenName: 'Ana', firstSurname: 'Soto' },
      },
    ]
  );
describe('shared additive staff catalog', () => {
  it('preserves existing staff, canonicalizes verified aliases and separates roles', () => {
    const result = planSharedStaffCatalog(
      [],
      [...discover('Ana Soto Rojas', 'Enfermera', '1'), ...discover('Berta Perez', 'TENS', '2')],
      ['Ana Soto', 'Otra Persona'],
      ['Tens Anterior']
    );
    expect(result.nurseNames).toEqual(['Ana Soto Rojas', 'Otra Persona']);
    expect(result.tensNames).toEqual(['Tens Anterior', 'Berta Perez']);
    expect(result.entries.find(entry => entry.role === 'nurse')?.manuallyCatalogued).toBe(true);
    expect(result.entries.find(entry => entry.role === 'tens')?.manuallyCatalogued).toBe(false);
  });
  it('does not promote an automatically added name to curated evidence on the next device or retry', () => {
    const first = planSharedStaffCatalog([], discover('Ana Soto Rojas'), [], []);
    const again = planSharedStaffCatalog(
      first.entries,
      discover('Ana Soto Rojas'),
      first.nurseNames,
      first.tensNames
    );
    expect(again).toEqual(first);
    expect(again.entries[0].manuallyCatalogued).toBe(false);
  });
  it('retains a fuller incoming spelling even when the shared ID already exists', () => {
    const first = planSharedStaffCatalog([], discover('Ana Soto', 'Enfermera', '1'), [], []);
    const next = planSharedStaffCatalog(
      first.entries,
      discover('Ana Soto Rojas', 'Enfermera', '1'),
      first.nurseNames,
      []
    );
    expect(next.nurseNames).toEqual(['Ana Soto Rojas']);
    expect(next.entries).toHaveLength(1);
    expect(next.entries[0].manuallyCatalogued).toBe(false);
  });
});

describe('staff discovery from a clinical run stays in its initiating session', () => {
  const check = () => {
    if (getSessionGeneration() !== 'session-a') throw new Error('La sesión cambió.');
  };

  beforeEach(() => {
    vi.resetAllMocks();
    setSessionGeneration('session-a');
    sessionHarness.ready = Promise.resolve();
    vi.spyOn(defaultFirestoreServiceRuntime, 'ready', 'get').mockImplementation(
      () => sessionHarness.ready
    );
    sessionHarness.get.mockResolvedValue({ data: () => ({ list: [] }) });
    sessionHarness.transaction.mockImplementation(async (_db, callback) =>
      callback({ get: sessionHarness.get, set: sessionHarness.set })
    );
  });

  afterEach(() => {
    setSessionGeneration(null);
    vi.restoreAllMocks();
  });

  it('stops before publishing when runtime readiness crosses into B', async () => {
    let release!: () => void;
    sessionHarness.ready = new Promise(resolve => {
      release = resolve;
    });
    const pending = publishSharedStaffCatalog([], check);
    setSessionGeneration('session-b');
    release();
    await expect(pending).rejects.toThrow('La sesión cambió.');
    expect(sessionHarness.set).not.toHaveBeenCalled();
  });

  it('stops before publishing when the transaction reads cross into B', async () => {
    sessionHarness.get.mockImplementation(async () => {
      setSessionGeneration('session-b');
      return { data: () => ({ list: [] }) };
    });
    await expect(publishSharedStaffCatalog([], check)).rejects.toThrow('La sesión cambió.');
    expect(sessionHarness.set).not.toHaveBeenCalled();
  });

  it('stops a transaction callback retried under B', async () => {
    sessionHarness.transaction.mockImplementation(async (_db, callback) => {
      setSessionGeneration('session-b');
      return callback({ get: sessionHarness.get, set: sessionHarness.set });
    });
    await expect(publishSharedStaffCatalog([], check)).rejects.toThrow('La sesión cambió.');
    expect(sessionHarness.set).not.toHaveBeenCalled();
  });
});
