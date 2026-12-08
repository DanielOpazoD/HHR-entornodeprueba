// @vitest-environment jsdom
import { SESSION_TIMEOUT_MS } from '@/constants/security';
import { ClinicalAttachmentRow } from '@/features/clinical-documents/components/ClinicalAttachmentRow';
import type { ClinicalAttachmentRecord } from '@/features/clinical-documents/contracts/clinicalAttachmentContracts';
import { ClinicalAttachmentRepository } from '@/features/clinical-documents/services/ClinicalAttachmentRepository';
import {
  getDailyRecordFreshnessStatus,
  getDailyRecordLastRemoteConfirmedAt,
  markDailyRecordRemoteConfirmed,
  markDailyRecordTabHidden,
  markDailyRecordTabVisible,
  resetDailyRecordFreshnessGateForTests,
  subscribeDailyRecordFreshness,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import { ensureFreshDailyRecordQuery } from '@/hooks/controllers/dailyRecordMutationFreshnessController';
import { useInactivityLogout } from '@/hooks/useAuthStateSessionSupport';
import { useAuthenticatedStorageUrl } from '@/hooks/useAuthenticatedStorageUrl';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { useDailyRecordFreshnessRecovery } from '@/hooks/useDailyRecordFreshnessRecovery';
import { useDeferredAppCheckActivation } from '@/hooks/useDeferredAppCheckActivation';
import { useCensusStartupReady, useIdleReady } from '@/hooks/useDeferredStartupReady';
import {
  clearOperationalTelemetryEvents,
  getOperationalTelemetryEvents,
} from '@/services/observability/operationalTelemetryRecorder';
import { createDailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { DataFactory } from '@/tests/factories/DataFactory';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import type { AuthUser } from '@/types/authRoleTypes';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('useAuthenticatedStorageUrl', () => {
  describe('useAuthenticatedStorageUrl & ClinicalAttachmentRow authenticated reads', () => {
    let createObjectUrlSpy: ReturnType<typeof vi.spyOn>;
    let revokeObjectUrlSpy: ReturnType<typeof vi.spyOn>;
    let counter = 0;

    beforeEach(() => {
      counter = 0;
      createObjectUrlSpy = vi
        .spyOn(URL, 'createObjectURL')
        .mockImplementation(() => `blob:https://hhr.test/obj-${++counter}`);
      revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    });

    afterEach(() => {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
      vi.restoreAllMocks();
    });

    it('loads a blob via storagePath, revokes the ObjectURL on change/unmount, and never falls back on error', async () => {
      const loadBlob = vi
        .fn<(path: string) => Promise<Blob>>()
        .mockResolvedValueOnce(new Blob(['one'], { type: 'image/webp' }))
        .mockRejectedValueOnce(
          Object.assign(new Error('denied'), { code: 'storage/unauthorized' })
        );

      const { result, rerender, unmount } = renderHook(
        ({ path, fallback }: { path?: string; fallback?: string }) =>
          useAuthenticatedStorageUrl({ storagePath: path, fallbackUrl: fallback, loadBlob }),
        {
          initialProps: {
            path: 'wound-care/hhr/p1.webp',
            fallback: 'https://stale-bearer-token.invalid/p1.webp',
          },
        }
      );

      await waitFor(() => expect(result.current.url).toBe('blob:https://hhr.test/obj-1'));
      expect(loadBlob).toHaveBeenCalledWith('wound-care/hhr/p1.webp');

      rerender({
        path: 'wound-care/hhr/revoked.webp',
        fallback: 'https://stale-bearer-token.invalid/revoked.webp',
      });

      await waitFor(() => expect(result.current.error).not.toBeNull());
      expect(result.current.url).toBeNull();
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:https://hhr.test/obj-1');

      unmount();
    });

    it('uses fallbackUrl only when storagePath is absent', () => {
      const loadBlob = vi.fn();
      const { result } = renderHook(() =>
        useAuthenticatedStorageUrl({
          storagePath: '',
          fallbackUrl: 'https://legacy.invalid/file.webp',
          loadBlob,
        })
      );

      expect(result.current.url).toBe('https://legacy.invalid/file.webp');
      expect(loadBlob).not.toHaveBeenCalled();
    });

    it('opens a clinical attachment without persisted downloadUrl through authenticated getBlob', async () => {
      const loadBlobSpy = vi
        .spyOn(ClinicalAttachmentRepository, 'loadBlob')
        .mockResolvedValueOnce(new Blob(['%PDF'], { type: 'application/pdf' }));
      const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

      const attachment: ClinicalAttachmentRecord = {
        id: 'att_private',
        hospitalId: 'hhr',
        patientRut: '10.000.117-9',
        patientRutKey: '10000117-9',
        episodeKey: 'ep-1',
        storagePath: 'clinical-attachments/hhr/10000117-9/ep-1/att_private/informe.pdf',
        downloadUrl: undefined,
        originalFileName: 'informe.pdf',
        displayName: 'Informe privado.pdf',
        contentType: 'application/pdf',
        fileKind: 'pdf',
        sizeBytes: 1024,
        status: 'active',
        createdAt: '2026-06-01T10:00:00.000Z',
        updatedAt: '2026-06-01T10:00:00.000Z',
        createdBy: { uid: 'u1', email: 'doc@hhr.cl', displayName: 'Doc', role: 'doctor_urgency' },
        updatedBy: { uid: 'u1', email: 'doc@hhr.cl', displayName: 'Doc', role: 'doctor_urgency' },
      };

      render(
        <ul>
          <ClinicalAttachmentRow
            attachment={attachment}
            canEdit={true}
            onDeleteAttachment={vi.fn()}
            onRenameAttachment={vi.fn()}
            onRegenerateAttachmentAccess={vi.fn()}
            onSuggestAttachmentName={vi.fn(async () => null)}
          />
        </ul>
      );

      expect(screen.queryByText('Archivo no disponible')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^Informe privado\.pdf/i }));

      await waitFor(() =>
        expect(loadBlobSpy).toHaveBeenCalledWith(
          'clinical-attachments/hhr/10000117-9/ep-1/att_private/informe.pdf'
        )
      );
      expect(openSpy).toHaveBeenCalledWith(
        'blob:https://hhr.test/obj-1',
        '_blank',
        'noopener,noreferrer'
      );
    });
  });
});

describe('useChangedOnRender', () => {
  const Draft = ({ patientId, painted }: { patientId: string; painted: string[] }) => {
    const [draft, setDraft] = useState('');
    if (useChangedOnRender([patientId])) setDraft(`borrador ${patientId}`);
    useEffect(() => {
      painted.push(draft);
    });
    return (
      <>
        <p>{draft}</p>
        <button onClick={() => setDraft('editado')}>editar</button>
      </>
    );
  };

  describe('useChangedOnRender', () => {
    it('sets state on mount and for a new patient before any stale draft is committed', () => {
      const painted: string[] = [];
      const { rerender } = render(<Draft patientId="A" painted={painted} />);
      fireEvent.click(screen.getByText('editar'));
      rerender(<Draft patientId="A" painted={painted} />);
      expect(screen.getByText('editado')).toBeInTheDocument();

      rerender(<Draft patientId="B" painted={painted} />);

      expect(screen.getByText('borrador B')).toBeInTheDocument();
      expect(painted).toEqual(['borrador A', 'editado', 'editado', 'borrador B']);
    });
  });
});

describe('useDailyRecordFreshnessRecovery', () => {
  const date = '2026-05-16';
  const record = DataFactory.createMockDailyRecord(date);
  const unavailableRead = () =>
    createDailyRecordReadResult(date, record, 'indexeddb', {
      serverConfirmed: false,
      consistencyState: 'unavailable',
    });
  const confirmedRead = () =>
    createDailyRecordReadResult(date, record, 'firestore', {
      serverConfirmed: true,
      sourceOfTruth: 'remote',
      consistencyState: 'remote_authoritative',
    });

  describe('freshness check that could not confirm', () => {
    let visibility: DocumentVisibilityState;
    let queryClient: QueryClient;
    const reads = vi.fn();
    const dailyRecord = { ...buildMockDailyRecordRepository(), getForDateWithMeta: reads };

    const blockAfterReturningToTheTab = async () => {
      reads.mockResolvedValueOnce(unavailableRead());
      markDailyRecordTabHidden(0);
      markDailyRecordTabVisible(6 * 60 * 1000);
      await ensureFreshDailyRecordQuery(date, { dailyRecord, queryClient }, 'resume').catch(
        () => {}
      );
      expect(getDailyRecordFreshnessStatus(date)).toBe('blocked_until_remote_check');
      reads.mockClear();
    };
    const recover = () =>
      renderHook(() => useDailyRecordFreshnessRecovery(date, true, dailyRecord, queryClient));

    beforeEach(() => {
      localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-diagnostics');
      setSessionGeneration('synthetic-diagnostics', 'user:synthetic-diagnostics');
      vi.useFakeTimers();
      visibility = 'visible';
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
      queryClient = new QueryClient();
      resetDailyRecordFreshnessGateForTests();
      clearOperationalTelemetryEvents();
      reads.mockReset();
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      queryClient.clear();
      resetDailyRecordFreshnessGateForTests();
      clearOperationalTelemetryEvents();
    });

    it('reopens editing by itself once the server answers', async () => {
      await blockAfterReturningToTheTab();
      reads.mockResolvedValue(confirmedRead());

      const { unmount } = recover();
      await vi.advanceTimersByTimeAsync(3_000);

      expect(reads).toHaveBeenCalledTimes(1);
      expect(getDailyRecordFreshnessStatus(date)).toBe('fresh_remote_confirmed');
      expect(getOperationalTelemetryEvents()).toContainEqual(
        expect.objectContaining({
          operation: 'daily_record_clinical_inputs_block_completed',
          status: 'success',
        })
      );

      await vi.advanceTimersByTimeAsync(120_000);
      expect(reads).toHaveBeenCalledTimes(1);
      unmount();
    });

    it('keeps trying, spacing the attempts out, while the server does not answer', async () => {
      await blockAfterReturningToTheTab();
      reads.mockResolvedValue(unavailableRead());

      const { unmount } = recover();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(reads).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(reads).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reads).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(30_000 + 60_000 + 60_000);
      expect(reads).toHaveBeenCalledTimes(5);
      expect(getDailyRecordFreshnessStatus(date)).toBe('blocked_until_remote_check');
      unmount();
    });

    it('does not read while the tab is hidden and resumes when it is visible again', async () => {
      await blockAfterReturningToTheTab();
      reads.mockResolvedValue(confirmedRead());
      visibility = 'hidden';

      const { unmount } = recover();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(reads).not.toHaveBeenCalled();

      visibility = 'visible';
      await vi.advanceTimersByTimeAsync(3_000);
      expect(getDailyRecordFreshnessStatus(date)).toBe('fresh_remote_confirmed');
      unmount();
    });

    it('stops trying when the census is closed', async () => {
      await blockAfterReturningToTheTab();
      reads.mockResolvedValue(unavailableRead());

      const { unmount } = recover();
      unmount();
      await vi.advanceTimersByTimeAsync(120_000);

      expect(reads).not.toHaveBeenCalled();
    });
  });
});

describe('useDeferredAppCheckActivation', () => {
  type IdleCallbackWindow = Omit<Window, 'requestIdleCallback' | 'cancelIdleCallback'> & {
    requestIdleCallback?: (cb: IdleRequestCallback, options?: IdleRequestOptions) => number;
    cancelIdleCallback?: (handle: number) => void;
  };

  describe('useDeferredAppCheckActivation', () => {
    const originalRequestIdleCallback = (window as IdleCallbackWindow).requestIdleCallback;
    const originalCancelIdleCallback = (window as IdleCallbackWindow).cancelIdleCallback;

    beforeEach(() => {
      vi.useFakeTimers();
      resetDailyRecordFreshnessGateForTests();
    });

    afterEach(() => {
      vi.useRealTimers();
      (window as IdleCallbackWindow).requestIdleCallback = originalRequestIdleCallback;
      (window as IdleCallbackWindow).cancelIdleCallback = originalCancelIdleCallback;
    });

    it('waits until ready and browser idle before activating once', () => {
      const idleCallbacks: IdleRequestCallback[] = [];
      (window as IdleCallbackWindow).requestIdleCallback = cb => {
        idleCallbacks.push(cb);
        return idleCallbacks.length;
      };
      (window as IdleCallbackWindow).cancelIdleCallback = vi.fn();

      const activate = vi.fn().mockResolvedValue(null);
      const { rerender } = renderHook(
        ({ enabled, ready }) =>
          useDeferredAppCheckActivation({
            enabled,
            ready,
            idleTimeoutMs: 1_500,
            activate,
          }),
        { initialProps: { enabled: true, ready: false } }
      );

      expect(activate).not.toHaveBeenCalled();
      expect(idleCallbacks).toHaveLength(0);

      rerender({ enabled: true, ready: true });
      expect(activate).not.toHaveBeenCalled();
      expect(idleCallbacks).toHaveLength(1);

      act(() => {
        idleCallbacks[0]({ didTimeout: false, timeRemaining: () => 20 } as IdleDeadline);
      });
      expect(activate).toHaveBeenCalledTimes(1);

      rerender({ enabled: true, ready: true });
      expect(activate).toHaveBeenCalledTimes(1);
    });

    it('activates via bounded fallbackMs when remote confirmation never arrives', () => {
      (window as IdleCallbackWindow).requestIdleCallback = undefined;
      (window as IdleCallbackWindow).cancelIdleCallback = undefined;

      const activate = vi.fn().mockResolvedValue(null);
      renderHook(() =>
        useDeferredAppCheckActivation({
          enabled: true,
          ready: false,
          fallbackMs: 4_000,
          activate,
        })
      );

      act(() => {
        vi.advanceTimersByTime(3_999);
      });
      expect(activate).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(activate).toHaveBeenCalledTimes(1);
    });

    it('activates immediately on standalone routes without waiting for idle', () => {
      const requestIdleCallback = vi.fn();
      (window as IdleCallbackWindow).requestIdleCallback = requestIdleCallback;

      const activate = vi.fn().mockResolvedValue(null);
      renderHook(() =>
        useDeferredAppCheckActivation({
          enabled: true,
          ready: true,
          immediate: true,
          activate,
        })
      );

      expect(activate).toHaveBeenCalledTimes(1);
      expect(requestIdleCallback).not.toHaveBeenCalled();
    });

    it('notifies freshness subscribers on the first remote confirmation of a date', () => {
      const date = '2026-12-03';
      const listener = vi.fn();
      const unsubscribe = subscribeDailyRecordFreshness(listener);

      expect(getDailyRecordLastRemoteConfirmedAt(date)).toBeUndefined();

      markDailyRecordRemoteConfirmed(date, {
        source: 'subscription',
        confirmedAt: 1_700_000_000_000,
      });

      expect(getDailyRecordLastRemoteConfirmedAt(date)).toBe(1_700_000_000_000);
      expect(listener).toHaveBeenCalledTimes(1);

      unsubscribe();
    });
  });
});

describe('useDeferredStartupReady', () => {
  type IdleWindow = Window & {
    requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
    cancelIdleCallback?: (handle: number) => void;
  };

  describe('useDeferredStartupReady', () => {
    const originalRequestIdleCallback = (window as IdleWindow).requestIdleCallback;
    const originalCancelIdleCallback = (window as IdleWindow).cancelIdleCallback;

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
      if (originalRequestIdleCallback) {
        (window as IdleWindow).requestIdleCallback = originalRequestIdleCallback;
      } else {
        Reflect.deleteProperty(window, 'requestIdleCallback');
      }
      if (originalCancelIdleCallback) {
        (window as IdleWindow).cancelIdleCallback = originalCancelIdleCallback;
      } else {
        Reflect.deleteProperty(window, 'cancelIdleCallback');
      }
    });

    it('holds secondary startup until census settles and stays unlocked thereafter', () => {
      const { result, rerender } = renderHook(
        ({ settled }: { settled: boolean }) => useCensusStartupReady(settled, 1_500),
        { initialProps: { settled: false } }
      );

      expect(result.current).toBe(false);
      rerender({ settled: true });
      expect(result.current).toBe(true);
      // Navigating to another loading day must never re-suspend already loaded providers.
      rerender({ settled: false });
      expect(result.current).toBe(true);
    });

    it('unlocks secondary startup after the fallback ceiling when census takes longer', () => {
      const { result } = renderHook(() => useCensusStartupReady(false, 1_500));

      expect(result.current).toBe(false);
      act(() => {
        vi.advanceTimersByTime(1_499);
      });
      expect(result.current).toBe(false);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(result.current).toBe(true);
    });

    it('defers work until requestIdleCallback fires when supported', () => {
      let idleCallback: IdleRequestCallback | null = null;
      const cancelSpy = vi.fn();
      (window as IdleWindow).requestIdleCallback = vi.fn(cb => {
        idleCallback = cb;
        return 42;
      });
      (window as IdleWindow).cancelIdleCallback = cancelSpy;

      const { result, unmount } = renderHook(() => useIdleReady(true, 500));
      expect(result.current).toBe(false);
      expect((window as IdleWindow).requestIdleCallback).toHaveBeenCalledWith(
        expect.any(Function),
        {
          timeout: 500,
        }
      );

      act(() => {
        idleCallback?.({ didTimeout: false, timeRemaining: () => 50 });
      });
      expect(result.current).toBe(true);

      unmount();
      expect(cancelSpy).toHaveBeenCalledWith(42);
    });
  });
});

describe('useInactivityLogout', () => {
  const user: AuthUser = { uid: 'activity-test', email: null, displayName: 'Test', role: 'admin' };
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('rechecks shared activity before an idle tab logs out', () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    const hook = renderHook(() => useInactivityLogout(user, logout));
    act(() => vi.advanceTimersByTime(SESSION_TIMEOUT_MS - 1000));
    // Another tab writes activity; its storage event may be queued while this tab sleeps.
    localStorage.setItem('hhr_auth_activity:activity-test', String(Date.now()));
    act(() => vi.advanceTimersByTime(1000));
    expect(logout).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(SESSION_TIMEOUT_MS - 1000));
    act(() => vi.advanceTimersByTime(1000));
    expect(logout).toHaveBeenCalledExactlyOnceWith('automatic');
    hook.unmount();
  });

  it('does not restart inactivity when the user object or logout callback changes', () => {
    const firstLogout = vi.fn();
    const latestLogout = vi.fn();
    const hook = renderHook(({ current, logout }) => useInactivityLogout(current, logout), {
      initialProps: { current: user, logout: firstLogout },
    });
    act(() => vi.advanceTimersByTime(SESSION_TIMEOUT_MS - 1000));
    hook.rerender({ current: { ...user }, logout: latestLogout });
    act(() => vi.advanceTimersByTime(1000));
    act(() => vi.advanceTimersByTime(1000));
    expect(firstLogout).not.toHaveBeenCalled();
    expect(latestLogout).toHaveBeenCalledExactlyOnceWith('automatic');
    hook.unmount();
  });
});
