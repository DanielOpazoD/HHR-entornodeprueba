// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBackupArchiveStatus } from '@/hooks/useBackupArchiveStatus';
import {
  clearAvailableBuildUpdate,
  getAvailableBuildUpdate,
} from '@/shared/runtime/appBuildUpdateSignal';

const controls = vi.hoisted(() => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => {
      resolve = done;
    });
    return { promise, resolve };
  };
  return {
    deferred,
    storageReady: deferred(),
    storageStarted: deferred(),
    presenterReady: deferred(),
    presenterStarted: deferred(),
    lookup: vi.fn(),
    present: vi.fn(),
    record: vi.fn(),
  };
});

vi.mock('@/services/observability/operationalTelemetryOutcomeRecorder', () => ({
  recordOperationalOutcome: controls.record,
}));

const outcome = {
  status: 'success',
  data: { exists: true, lookup: { exists: true, status: 'found' } },
  issues: [],
};
const warning = vi.fn();
const error = vi.fn();
const props: Parameters<typeof useBackupArchiveStatus>[0] = {
  currentDateString: '2026-10-03',
  currentModule: 'CENSUS',
  selectedShift: 'day',
  canVerifyArchiveStatus: true,
  warning,
  error,
};
let idleCallback: IdleRequestCallback;
const cancelIdleCallback = vi.fn();
const startLookup = () => {
  act(() => idleCallback({ didTimeout: false, timeRemaining: () => 50 }));
};

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  clearAvailableBuildUpdate();
  controls.storageReady = controls.deferred();
  controls.storageStarted = controls.deferred();
  controls.presenterReady = controls.deferred();
  controls.presenterStarted = controls.deferred();
  vi.doMock('@/application/backup-export/backupExportStorageUseCases', async () => {
    controls.storageStarted.resolve();
    await controls.storageReady.promise;
    return { executeLookupBackupArchiveStatus: controls.lookup };
  });
  vi.doMock('@/hooks/controllers/backupStorageOutcomeController', async () => {
    controls.presenterStarted.resolve();
    await controls.presenterReady.promise;
    return { presentBackupLookupOutcome: controls.present };
  });
  controls.lookup.mockReset().mockResolvedValue(outcome);
  controls.present.mockReset().mockReturnValue({ channel: null });
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idleCallback = callback;
    return 1;
  });
  vi.stubGlobal('cancelIdleCallback', cancelIdleCallback);
});

afterEach(async () => {
  cleanup();
  controls.storageReady.resolve();
  controls.presenterReady.resolve();
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useBackupArchiveStatus lifecycle', () => {
  it('keeps a single daily census lookup through shift changes before and after confirmation', async () => {
    const { result, rerender } = renderHook(useBackupArchiveStatus, { initialProps: props });
    startLookup();
    await controls.storageStarted.promise;
    rerender({ ...props, selectedShift: 'night' });
    controls.storageReady.resolve();
    await act(async () => vi.dynamicImportSettled());
    expect(result.current.isArchived).toBe(true);
    rerender(props);
    expect(result.current.isArchived).toBe(true);
    expect(controls.lookup).toHaveBeenCalledOnce();
    expect(cancelIdleCallback).not.toHaveBeenCalled();
  });

  it('checks the new shift separately for nursing handoff', async () => {
    controls.storageReady.resolve();
    const handoff = { ...props, currentModule: 'NURSING_HANDOFF' };
    const { result, rerender } = renderHook(useBackupArchiveStatus, { initialProps: handoff });
    startLookup();
    await act(async () => vi.dynamicImportSettled());
    expect(result.current.isArchived).toBe(true);
    rerender({ ...handoff, selectedShift: 'night' });
    expect(result.current.isArchived).toBe(false);
    startLookup();
    await act(async () => vi.dynamicImportSettled());
    expect(controls.lookup.mock.calls.map(([input]) => input.shift)).toEqual(['day', 'night']);
  });

  it('waits for a visible tab and checks only the current date once', async () => {
    controls.storageReady.resolve();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { rerender } = renderHook(useBackupArchiveStatus, { initialProps: props });
    startLookup();
    rerender({ ...props, currentDateString: '2026-10-04' });
    startLookup();
    await act(async () => vi.dynamicImportSettled());
    expect(controls.lookup).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => vi.dynamicImportSettled());
    expect(controls.lookup).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ date: '2026-10-04' })
    );
  });

  it('cancels the queued idle lookup when the view closes', async () => {
    const { unmount } = renderHook(() => useBackupArchiveStatus(props));
    unmount();
    expect(cancelIdleCallback).toHaveBeenCalledWith(1);
    controls.storageReady.resolve();
    controls.presenterReady.resolve();
    await vi.dynamicImportSettled();
    expect(controls.lookup).not.toHaveBeenCalled();
  });

  it('does not start a remote lookup after its lazy module loads for a closed view', async () => {
    const { unmount } = renderHook(() => useBackupArchiveStatus(props));
    startLookup();
    await controls.storageStarted.promise;
    unmount();
    controls.storageReady.resolve();
    controls.presenterReady.resolve();
    await vi.dynamicImportSettled();
    expect(controls.lookup).not.toHaveBeenCalled();
  });

  it('keeps a confirmed backup when an earlier lookup finishes late', async () => {
    const read = controls.deferred();
    controls.lookup.mockImplementation(async () => {
      await read.promise;
      return {
        status: 'success',
        data: { exists: false, lookup: { exists: false, status: 'missing' } },
        issues: [],
      };
    });
    controls.storageReady.resolve();
    controls.presenterReady.resolve();
    const { result } = renderHook(() => useBackupArchiveStatus(props));
    startLookup();
    await vi.dynamicImportSettled();
    expect(controls.lookup).toHaveBeenCalledOnce();
    act(() => result.current.setIsArchived(true));
    await act(async () => {
      read.resolve();
      await vi.dynamicImportSettled();
    });
    expect(result.current.isArchived).toBe(true);
    expect(controls.present).not.toHaveBeenCalled();
  });

  it('discards a pending lookup result after changing day', async () => {
    const read = controls.deferred();
    controls.lookup.mockImplementation(async () => {
      await read.promise;
      return outcome;
    });
    controls.storageReady.resolve();
    controls.presenterReady.resolve();
    const { result, rerender } = renderHook(useBackupArchiveStatus, { initialProps: props });
    startLookup();
    await vi.dynamicImportSettled();
    expect(controls.lookup).toHaveBeenCalledOnce();
    rerender({ ...props, currentDateString: '2026-10-04', canVerifyArchiveStatus: false });
    await act(async () => read.resolve());
    expect(result.current.isArchived).toBe(false);
    expect(controls.record).not.toHaveBeenCalled();
    expect(controls.present).not.toHaveBeenCalled();
  });

  it('does not load the notice presenter for a normal lookup', async () => {
    controls.storageReady.resolve();
    const { result } = renderHook(() => useBackupArchiveStatus(props));
    startLookup();
    await act(async () => vi.dynamicImportSettled());
    expect(result.current.isArchived).toBe(true);
    expect(controls.record).toHaveBeenCalledOnce();
    expect(controls.present).not.toHaveBeenCalled();
  });

  it.each(['warning', 'error'])(
    'discards an obsolete %s notice after its presenter loads',
    async channel => {
      controls.storageReady.resolve();
      controls.lookup.mockResolvedValue({ ...outcome, status: 'degraded' });
      controls.present.mockReturnValue({
        channel,
        title: 'Respaldo',
        message: 'Aviso de otra fecha',
      });
      const { result, rerender } = renderHook(useBackupArchiveStatus, { initialProps: props });
      startLookup();
      await act(async () => controls.presenterStarted.promise);
      expect(result.current.isArchived).toBe(true);
      rerender({ ...props, currentDateString: '2026-10-04', canVerifyArchiveStatus: false });
      controls.presenterReady.resolve();
      await vi.dynamicImportSettled();
      expect(result.current.isArchived).toBe(false);
      expect(warning).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    }
  );

  it('preserves the current lookup, archived state, telemetry and notice', async () => {
    controls.storageReady.resolve();
    controls.presenterReady.resolve();
    controls.lookup.mockResolvedValue({ ...outcome, status: 'degraded' });
    controls.present.mockReturnValue({
      channel: 'warning',
      title: 'Respaldo',
      message: 'Aviso actual',
    });
    const { result } = renderHook(() => useBackupArchiveStatus(props));
    startLookup();
    await act(async () => vi.dynamicImportSettled());
    expect(controls.lookup).toHaveBeenCalledWith({
      backupType: 'census',
      date: '2026-10-03',
      shift: undefined,
    });
    expect(result.current.isArchived).toBe(true);
    expect(controls.record).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledWith('Respaldo', 'Aviso actual');
    expect(error).not.toHaveBeenCalled();
  });

  it('signals a build update instead of showing a backup error toast when a stale chunk fails to load', async () => {
    controls.storageReady.resolve();
    controls.lookup.mockRejectedValue(
      new TypeError(
        'Failed to fetch dynamically imported module: https://hhr-hospitalizados.app/assets/backupExportStorageUseCases-abc.js'
      )
    );
    renderHook(() => useBackupArchiveStatus(props));
    startLookup();
    await act(async () => vi.dynamicImportSettled());

    expect(error).not.toHaveBeenCalled();
    expect(getAvailableBuildUpdate()).toMatchObject({ reason: 'chunk-load-error' });
  });
});
