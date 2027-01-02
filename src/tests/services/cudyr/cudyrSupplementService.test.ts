import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Functions } from 'firebase/functions';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import {
  importCudyrSupplement,
  loadCudyrSupplements,
} from '@/services/cudyr/cudyrSupplementService';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
const { request, runtime } = vi.hoisted(() => ({ request: vi.fn(), runtime: vi.fn() }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => request }));
beforeEach(() => {
  request.mockReset();
  runtime.mockReset().mockResolvedValue({});
  vi.spyOn(defaultFunctionsRuntime, 'getRegionalFunctions').mockImplementation(
    () => runtime() as Promise<Functions>
  );
});
afterEach(() => {
  clearSyntheticSession();
  vi.restoreAllMocks();
});
describe('complete persisted supplement pagination', () => {
  it('keeps the month readable beyond fifty immutable versions', async () => {
    for (let page = 0; page < 3; page++)
      request.mockResolvedValueOnce({
        data: {
          reports: Array.from({ length: page === 2 ? 1 : 25 }, (_, i) => ({
            id: String(page * 25 + i),
          })),
          nextCursor: page === 2 ? null : `cursor-${page}`,
        },
      });
    const reports = await loadCudyrSupplements(
      '2026-10-01',
      '2026-10-07',
      new AbortController().signal
    );
    expect(reports).toHaveLength(51);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls.at(-1)?.[0]).toEqual({
      kind: 'monthly-supplements',
      cursor: 'cursor-1',
      month: '2026-10',
    });
  });
  it('reads adjacent months concurrently while preserving month order', async () => {
    let releaseFirst!: () => void;
    request
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            releaseFirst = () =>
              resolve({ data: { reports: [{ id: 'sep-1' }], nextCursor: null } });
          })
      )
      .mockResolvedValueOnce({ data: { reports: [{ id: 'oct-1' }], nextCursor: null } });
    const pending = loadCudyrSupplements('2026-09-30', '2026-10-02', new AbortController().signal);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    releaseFirst();
    const reports = await pending;
    expect(reports.map(item => item.id)).toEqual(['sep-1', 'oct-1']);
  });
  it('rejects a repeated cursor without looping forever or returning a partial success', async () => {
    request.mockResolvedValue({ data: { reports: [], nextCursor: 'same-cursor' } });
    await expect(
      loadCudyrSupplements('2026-10-01', '2026-10-07', new AbortController().signal)
    ).rejects.toThrow(/no avanzó/);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('stops after an in-flight page if the user changes the requested period', async () => {
    const controller = new AbortController();
    request.mockImplementationOnce(async () => {
      controller.abort();
      return { data: { reports: [], nextCursor: 'next' } };
    });
    await expect(
      loadCudyrSupplements('2026-10-01', '2026-10-07', controller.signal)
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('checks the capture session after the Functions runtime finishes loading', async () => {
    let release: (() => void) | undefined;
    runtime.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = () => resolve({});
        })
    );
    admitSyntheticSession('user:synthetic-a', 'generation-a');
    const pending = importCudyrSupplement(
      {
        operationId: 'synthetic',
        file: { name: 'synthetic.xls', base64: 'AA==' },
        report: {
          schemaVersion: 1,
          source: 'eloisa_monthly_report',
          month: '2026-10',
          establishment: 'Hospital Hanga Roa',
          generatedLabel: '',
          sheet: 'Synthetic',
          patients: [],
        },
      },
      guardAuthoringSession()
    );
    admitSyntheticSession('user:synthetic-b', 'generation-b');
    if (!release) throw new Error('Runtime must be waiting');
    release();
    await expect(pending).rejects.toThrow('La sesión cambió.');
    expect(request).not.toHaveBeenCalled();
  });
});
