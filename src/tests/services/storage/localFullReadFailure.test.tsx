// @vitest-environment jsdom
import * as downloadBlobModule from '@/utils/downloadBlob';
import 'fake-indexeddb/auto';
import { act, render as renderBare, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import * as core from '@/services/storage/indexeddb/indexedDbCore';
import { getAllRecords } from '@/services/storage/indexeddb/indexedDbRecordService';
import { exportDataJSONWithResult } from '@/services/exporters/exportService';
import { useFileOperations } from '@/hooks/useFileOperations';
import { PatientHistoryModal } from '@/features/census/components/PatientHistoryModal';
import { RecoverCensusStaffButton } from '@/features/census/components/staff-catalog/RecoverCensusStaffButton';
import {
  createTestUIValue,
  createUIRenderHook,
  createUIWrapper,
} from '@/tests/support/uiTestContext';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync on for this file through the real runtime switch, not a module double.
setFirestoreEnabled(true);

const mocks = vi.hoisted(() => ({
  download: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  save: vi.fn(),
}));
vi.mock('firebase/firestore', async importOriginal => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocsFromServer: vi.fn().mockResolvedValue({ docs: [], size: 0 }),
  collection: vi.fn(),
  query: vi.fn(),
}));
let downloadBlobSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  downloadBlobSpy = vi
    .spyOn(downloadBlobModule, 'downloadBlob')
    .mockImplementation(mocks.download as typeof downloadBlobModule.downloadBlob);
});
afterEach(() => {
  downloadBlobSpy?.mockRestore();
});

const ui = createTestUIValue({ success: mocks.success, error: mocks.error });
const renderHook = createUIRenderHook(ui);
const render = (element: ReactElement) => renderBare(element, { wrapper: createUIWrapper(ui) });
vi.mock('@/services/storage/firestore', () => ({
  getRecordPagesFromFirestore: async function* () {
    yield* [];
    throw new Error('synthetic remote failure');
  },
}));
vi.mock('@/services/storage/firestore/firestoreServiceRuntime', () => ({
  defaultFirestoreServiceRuntime: { ready: Promise.resolve(), getDb: vi.fn() },
}));
vi.mock('@/services/staff/eloisaStaffRegistry', () => ({ saveDiscoveredStaff: mocks.save }));

const failRead = () => {
  vi.spyOn(core.hospitalDB.dailyRecords, 'toCollection').mockImplementation(() => {
    throw new Error('synthetic local failure');
  });
  vi.spyOn(core.hospitalDB.dailyRecords, 'toArray').mockRejectedValue(
    new Error('synthetic local failure')
  );
};

describe('full local read consumers', () => {
  beforeEach(async () => {
    await core.ensureDbReady();
    await core.hospitalDB.dailyRecords.clear();
    vi.clearAllMocks();
  });
  afterEach(() => vi.restoreAllMocks());
  it('preserves a valid empty store and its backup', async () => {
    expect(await getAllRecords()).toEqual({});
    expect((await exportDataJSONWithResult()).status).toBe('success');
    mocks.download.mockClear();
    const { result } = renderHook(() => useFileOperations(null, vi.fn()));
    act(() => result.current.handleExportJSON());
    await waitFor(() => expect(mocks.success).toHaveBeenCalled(), { timeout: 10000 });
    expect(mocks.download).toHaveBeenCalledTimes(1);
  });
  it('scans a year offline without loading all days into an array', async () => {
    const dates = Array.from({ length: 365 }, (_, i) =>
      new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10)
    );
    await core.hospitalDB.dailyRecords.bulkPut(
      dates.map(
        date =>
          ({
            date,
            beds:
              date === dates[45]
                ? { R1: { rut: '11111111-1', patientName: 'Paciente sintético' } }
                : {},
          }) as DailyRecord
      )
    );
    const all = vi.spyOn(core.hospitalDB.dailyRecords, 'toArray');
    const { loadPatientHistoryRecords } =
      await import('@/features/census/services/patientHistoryRecordLoader');
    const result = await loadPatientHistoryRecords('11111111-1', {
      forceFullRemoteHydration: true,
    });
    expect(result.source).toBe('local');
    expect(result.records.map(day => day.date)).toEqual([dates[45]]);
    expect(all).not.toHaveBeenCalled();
  });
  it('reports export failure without a download or success notification', async () => {
    failRead();
    const { result } = renderHook(() => useFileOperations(null, vi.fn()));
    act(() => result.current.handleExportJSON());
    await waitFor(() => expect(mocks.error).toHaveBeenCalled(), { timeout: 10000 });
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });
  it('shows history failure instead of claiming no movements', async () => {
    failRead();
    render(<PatientHistoryModal isOpen onClose={vi.fn()} patientRut="11111111-1" />);
    expect(await screen.findByText('Error al cargar el historial.')).toBeInTheDocument();
    expect(screen.queryByText(/No hay movimientos disponibles localmente/)).not.toBeInTheDocument();
  });
  it('rejects staff recovery before publishing an incomplete catalog', async () => {
    failRead();
    const { recoverCensusStaff } = await import('@/features/census/services/recoverCensusStaff');
    await expect(recoverCensusStaff(vi.fn())).rejects.toThrow('synthetic local failure');
    render(<RecoverCensusStaffButton />);
    fireEvent.click(screen.getByRole('button', { name: /Buscar profesionales/ }));
    expect(await screen.findByText(/No se pudo completar la búsqueda/)).toBeInTheDocument();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
