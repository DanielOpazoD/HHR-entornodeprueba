// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusManager } from '@tanstack/react-query';
import './labAnalyticsController.testSupport';

const mocks = vi.hoisted(() => ({ search: vi.fn(), details: vi.fn(), access: vi.fn() }));

vi.mock('@/features/laboratory/services/syslabService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/laboratory/services/syslabService')>();
  return {
    ...actual,
    searchSyslabExams: (...args: unknown[]) => mocks.search(...args),
    fetchSyslabExamDetails: (...args: unknown[]) => mocks.details(...args),
  };
});
vi.mock('@/features/laboratory/hooks/useSyslabAccess', () => ({
  useSyslabAccess: () => mocks.access(),
}));

import { settleLabRead } from '@/features/census/components/clinical-explorer/clinicalExplorerLabDownloadModel';
import { useSyslabHospitalizationReports } from '@/features/laboratory/hospitalization-reports';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { createQueryClientTestWrapper } from '@/tests/utils/queryClientTestUtils';
import { buildDetail, buildExam, buildFinding } from './labAnalyticsController.testSupport';

const connectedAccess = {
  state: 'connected' as const,
  message: 'Sesión de Syslab activa.',
  isOpening: false,
  isAwaitingLogin: false,
  refresh: vi.fn(),
  openLogin: vi.fn(),
};

const accessWith = (
  state: 'checking' | 'connected' | 'login-required' | 'unavailable',
  message = ''
) => ({
  ...connectedAccess,
  state,
  message,
});

const defaultParams = {
  rut: '12.345.678-5',
  episodeId: 'ep-1',
  admissionDate: '2026-11-01',
  enabled: true,
};

const initialBatch = '00000000-0000-4000-8000-000000000001';
const renewedBatch = '00000000-0000-4000-8000-000000000002';
const reportLink = (id: string, batch = initialBatch) =>
  `hhr-syslab-extension://batch/${batch}/exam/${id}`;
const older = buildExam({
  id: '1',
  link: reportLink('1'),
  date: '03/11/2026',
  time: '07:40:00',
  validationSignature: 'Creatinina (V)',
});
const newer = buildExam({
  id: '2',
  link: reportLink('2'),
  date: '06/11/2026',
  time: '09:00:00',
  validationSignature: 'Creatinina (V)',
});
const detailsFor = (links: string[]) => ({
  success: true,
  data: links.map(url =>
    buildDetail({
      url,
      findings: [buildFinding({ section: 'BIOQUIMICA', analysis: 'Creatinina', result: '1,1' })],
    })
  ),
});

describe('useSyslabHospitalizationReports', () => {
  beforeEach(() => {
    mocks.search.mockReset();
    mocks.details.mockReset();
    mocks.access.mockReset();
    mocks.access.mockReturnValue(connectedAccess);
    mocks.details.mockImplementation((links: string[]) => Promise.resolve(detailsFor(links)));
  });
  afterEach(() => act(() => setSessionGeneration(null)));

  it('says while a cached read is renewed, so a download does not take the old reports', async () => {
    mocks.search.mockResolvedValueOnce({ success: true, data: [older] });
    let renew: (value: unknown) => void = () => undefined;
    mocks.search.mockReturnValueOnce(new Promise(resolve => (renew = resolve)));
    const { wrapper, queryClient } = createQueryClientTestWrapper();
    const { result } = renderHook(() => useSyslabHospitalizationReports(defaultParams), {
      wrapper,
    });
    await waitFor(() => expect(result.current.phase).toBe('ready'));
    expect(result.current.refreshing).toBe(false);

    // The list ages past its reuse window and is asked again.
    await act(async () => {
      void queryClient.invalidateQueries({ queryKey: ['laboratory', 'hospitalization'] });
    });
    await waitFor(() => expect(result.current.refreshing).toBe(true));
    expect(result.current.phase).toBe('ready');
    expect(result.current.exams.map(exam => exam.id)).toEqual(['1']);
    expect(settleLabRead(result.current)).toBeNull();

    await act(async () => renew({ success: true, data: [older, newer] }));
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(result.current.phase).toBe('ready');
    expect(result.current.exams.map(exam => exam.id)).toEqual(['1', '2']);
  });

  it('reuses 19 reports after list renewal and analyzes only the new report', async () => {
    const initial = Array.from({ length: 19 }, (_, index) =>
      buildExam({
        id: String(index + 1),
        link: reportLink(String(index + 1)),
        date: `${String(index + 1).padStart(2, '0')}/11/2026`,
        time: '08:00:00',
        validationSignature: 'Creatinina (V)',
      })
    );
    const renewed = initial.map(exam => ({ ...exam, link: reportLink(exam.id, renewedBatch) }));
    const added = buildExam({
      id: '20',
      link: reportLink('20', renewedBatch),
      date: '20/11/2026',
      time: '08:00:00',
    });
    mocks.search
      .mockResolvedValueOnce({ success: true, data: initial })
      .mockResolvedValueOnce({ success: true, data: [...renewed, added] });
    const { wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(() => useSyslabHospitalizationReports(defaultParams), {
      wrapper,
    });

    await waitFor(() => expect(result.current.analysis?.examDates).toHaveLength(19));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.analysis?.examDates).toHaveLength(20));

    expect(result.current.exams).toHaveLength(20);
    expect(mocks.details.mock.calls.map(([links]) => links)).toEqual([
      initial.map(exam => exam.link),
      [added.link],
    ]);
  });

  it('retries only a pending report with its renewed link', async () => {
    const renewed = [
      { ...older, link: reportLink('1', renewedBatch) },
      { ...newer, link: reportLink('2', renewedBatch) },
    ];
    mocks.search
      .mockResolvedValueOnce({ success: true, data: [older, newer] })
      .mockResolvedValueOnce({ success: true, data: renewed });
    mocks.details.mockResolvedValueOnce({
      ...detailsFor([older.link!]),
      omittedUrls: [newer.link],
    });
    const { wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(() => useSyslabHospitalizationReports(defaultParams), {
      wrapper,
    });

    await waitFor(() => expect(result.current.pending).toBe(1));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.pending).toBe(0));

    expect(result.current.analysis?.examDates).toHaveLength(2);
    expect(mocks.details.mock.calls.map(([links]) => links)).toEqual([
      [older.link, newer.link],
      [renewed[1].link],
    ]);
  });

  it('stops reading a previous patient and ignores late reports after a switch', async () => {
    const delayed = Promise.withResolvers<ReturnType<typeof detailsFor>>();
    mocks.search
      .mockResolvedValueOnce({ success: true, data: [older] })
      .mockResolvedValueOnce({ success: true, data: [newer] });
    mocks.details.mockReturnValueOnce(delayed.promise);
    const { wrapper } = createQueryClientTestWrapper();
    const { result, rerender } = renderHook(useSyslabHospitalizationReports, {
      wrapper,
      initialProps: defaultParams,
    });
    await waitFor(() => expect(mocks.details).toHaveBeenCalledOnce());
    const [, { isCurrent, signal }] = mocks.details.mock.calls[0];
    expect(isCurrent()).toBe(true);
    rerender({ ...defaultParams, rut: '11.111.111-1', episodeId: 'ep-2' });
    await waitFor(() => expect(result.current.phase).toBe('ready'));
    expect(isCurrent()).toBe(false);
    expect(signal.aborted).toBe(true);
    const next = result.current.analysis;
    await act(async () => delayed.resolve(detailsFor([reportLink('1')])));
    expect(result.current.analysis).toBe(next);
    expect(result.current.exams.map(exam => exam.id)).toEqual(['2']);
  });

  it('reads a report again for another episode of the same patient', async () => {
    mocks.search.mockResolvedValue({ success: true, data: [older] });
    const { wrapper } = createQueryClientTestWrapper();
    const { result, rerender } = renderHook(useSyslabHospitalizationReports, {
      initialProps: defaultParams,
      wrapper,
    });
    await waitFor(() => expect(result.current.phase).toBe('ready'));

    rerender({ ...defaultParams, episodeId: 'ep-2' });
    await waitFor(() => expect(result.current.phase).toBe('ready'));

    expect(mocks.details.mock.calls.map(([links]) => links)).toEqual([[older.link], [older.link]]);
  });

  it('reads the same order again when Syslab validates more tests', async () => {
    const pending = { ...older, validationSignature: 'Creatinina (V)|Urea (P)' };
    const validated = {
      ...older,
      link: reportLink('1', renewedBatch),
      validationSignature: 'Creatinina (V)|Urea (V)',
    };
    mocks.search
      .mockResolvedValueOnce({ success: true, data: [pending] })
      .mockResolvedValueOnce({ success: true, data: [validated] });
    const { wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(() => useSyslabHospitalizationReports(defaultParams), {
      wrapper,
    });
    await waitFor(() => expect(result.current.phase).toBe('ready'));

    act(() => result.current.retry());
    await waitFor(() =>
      expect(mocks.details.mock.calls.map(([links]) => links)).toEqual([
        [pending.link],
        [validated.link],
      ])
    );
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(result.current.phase).toBe('ready');
  });

  it('renews an expired list on return, not while the tab is hidden', async () => {
    mocks.search.mockResolvedValue({ success: true, data: [older] });
    const { wrapper, queryClient } = createQueryClientTestWrapper();
    const view = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    try {
      await waitFor(() => expect(view.result.current.phase).toBe('ready'));
      await act(async () => {
        focusManager.setFocused(false);
        await queryClient.invalidateQueries({
          predicate: query => query.queryKey.includes('exams'),
          refetchType: 'none',
        });
      });
      await waitFor(() => expect(view.result.current.refreshing).toBe(true));
      expect(settleLabRead(view.result.current)).toBeNull();
      expect(mocks.search).toHaveBeenCalledOnce();
      act(() => focusManager.setFocused(true));
      await waitFor(() => expect(view.result.current.refreshing).toBe(false));
      expect(mocks.search).toHaveBeenCalledTimes(2);
      expect(mocks.details).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
      focusManager.setFocused(undefined);
    }
  });

  it('renews only the unversioned report when the selection stays the same', async () => {
    const legacy = { ...older, validationSignature: undefined };
    const renewed = { ...legacy, link: reportLink('1', renewedBatch) };
    mocks.search
      .mockResolvedValueOnce({ success: true, data: [legacy, newer] })
      .mockResolvedValueOnce({
        success: true,
        data: [renewed, { ...newer, link: reportLink('2', renewedBatch) }],
      });
    const { wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(() => useSyslabHospitalizationReports(defaultParams), {
      wrapper,
    });
    await waitFor(() => expect(result.current.phase).toBe('ready'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.exams[0].link).toBe(renewed.link));
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(mocks.details.mock.calls.map(([links]) => links)).toEqual([
      [legacy.link, newer.link],
      [renewed.link],
    ]);
  });

  it('does not carry unversioned results from an older transport into a renewed selection', async () => {
    const legacy = { ...older, validationSignature: undefined };
    const renewed = { ...legacy, link: reportLink('1', renewedBatch) };
    mocks.search
      .mockResolvedValueOnce({ success: true, data: [legacy] })
      .mockResolvedValueOnce({ success: true, data: [renewed, newer] });
    const { wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(() => useSyslabHospitalizationReports(defaultParams), {
      wrapper,
    });
    await waitFor(() => expect(result.current.phase).toBe('ready'));

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.analysis?.examDates).toHaveLength(2));
    expect(mocks.details.mock.calls.map(([links]) => links)).toEqual([
      [legacy.link],
      [renewed.link, newer.link],
    ]);
  });

  it('shows cached reports while Syslab access is checking, yet holds downloads with refreshing=true', async () => {
    mocks.search.mockResolvedValueOnce({ success: true, data: [older] });
    const { wrapper } = createQueryClientTestWrapper();
    const first = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    await waitFor(() => expect(first.result.current.phase).toBe('ready'));
    first.unmount();

    mocks.access.mockReturnValue(accessWith('checking', 'Comprobando la sesión de Syslab…'));
    const remount = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    expect(remount.result.current.phase).toBe('ready');
    expect(remount.result.current.exams.map(exam => exam.id)).toEqual(['1']);
    expect(remount.result.current.analysis).not.toBeNull();
    expect(remount.result.current.refreshing).toBe(true);
    expect(settleLabRead(remount.result.current)).toBeNull();

    mocks.access.mockReturnValue(connectedAccess);
    remount.rerender();
    expect(remount.result.current.phase).toBe('ready');
    expect(remount.result.current.refreshing).toBe(false);
    expect(settleLabRead(remount.result.current)).toMatchObject({ kind: 'ready' });
  });

  it('holds a download across checking -> connected while a stale cached list is renewed', async () => {
    mocks.search.mockResolvedValueOnce({ success: true, data: [older] });
    let renew: (value: unknown) => void = () => undefined;
    mocks.search.mockReturnValueOnce(new Promise(resolve => (renew = resolve)));
    const { wrapper, queryClient } = createQueryClientTestWrapper();
    const first = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    await waitFor(() => expect(first.result.current.phase).toBe('ready'));
    first.unmount();

    // The list ages past its reuse window while nobody is observing it.
    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: query => query.queryKey.includes('exams'),
        refetchType: 'none',
      });
    });

    mocks.access.mockReturnValue(accessWith('checking', 'Comprobando la sesión de Syslab…'));
    const remount = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    expect(remount.result.current.phase).toBe('ready');
    expect(remount.result.current.refreshing).toBe(true);
    expect(settleLabRead(remount.result.current)).toBeNull();
    expect(mocks.search).toHaveBeenCalledTimes(1);

    mocks.access.mockReturnValue(connectedAccess);
    remount.rerender();
    expect(remount.result.current.refreshing).toBe(true);
    expect(settleLabRead(remount.result.current)).toBeNull();
    await waitFor(() => expect(mocks.search).toHaveBeenCalledTimes(2));

    await act(async () => renew({ success: true, data: [older, newer] }));
    await waitFor(() =>
      expect(settleLabRead(remount.result.current)).toMatchObject({ kind: 'ready' })
    );
    expect(remount.result.current.exams.map(exam => exam.id)).toEqual(['1', '2']);
  });

  it('keeps checking phase when no cached answer exists yet', () => {
    mocks.access.mockReturnValue(accessWith('checking', 'Comprobando la sesión de Syslab…'));
    const { wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(() => useSyslabHospitalizationReports(defaultParams), {
      wrapper,
    });
    expect(result.current.phase).toBe('checking');
    expect(result.current.refreshing).toBe(false);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.details).not.toHaveBeenCalled();
  });

  it('does not fetch details prematurely while access is checking when only the list is cached', async () => {
    mocks.search.mockResolvedValueOnce({ success: true, data: [older] });
    mocks.details.mockReturnValueOnce(new Promise(() => undefined));
    const { wrapper } = createQueryClientTestWrapper();
    const first = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    await waitFor(() => expect(first.result.current.phase).toBe('reading'));
    first.unmount();

    mocks.details.mockClear();
    mocks.access.mockReturnValue(accessWith('checking', 'Comprobando la sesión de Syslab…'));
    const remount = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    expect(remount.result.current.phase).toBe('checking');
    expect(remount.result.current.refreshing).toBe(false);
    expect(mocks.details).not.toHaveBeenCalled();
  });

  it('hides cached reports if Syslab access resolves to login-required or unavailable', async () => {
    mocks.search.mockResolvedValueOnce({ success: true, data: [older] });
    const { wrapper } = createQueryClientTestWrapper();
    const first = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    await waitFor(() => expect(first.result.current.phase).toBe('ready'));
    first.unmount();

    mocks.access.mockReturnValue(accessWith('checking', 'Comprobando…'));
    const remount = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    expect(remount.result.current.phase).toBe('ready');

    mocks.access.mockReturnValue(accessWith('login-required', 'Syslab requiere iniciar sesión.'));
    remount.rerender();
    expect(remount.result.current.phase).toBe('login-required');
    expect(remount.result.current.refreshing).toBe(false);

    mocks.access.mockReturnValue(accessWith('unavailable', 'Syslab no disponible.'));
    remount.rerender();
    expect(remount.result.current.phase).toBe('unavailable');
    expect(remount.result.current.refreshing).toBe(false);
  });

  it('shows cached empty stay while checking access and holds downloads until verified', async () => {
    mocks.search.mockResolvedValueOnce({ success: true, data: [] });
    const { wrapper } = createQueryClientTestWrapper();
    const first = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    await waitFor(() => expect(first.result.current.phase).toBe('empty'));
    first.unmount();

    mocks.access.mockReturnValue(accessWith('checking', 'Comprobando…'));
    const remount = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    expect(remount.result.current.phase).toBe('empty');
    expect(remount.result.current.refreshing).toBe(true);
    expect(settleLabRead(remount.result.current)).toBeNull();

    mocks.access.mockReturnValue(connectedAccess);
    remount.rerender();
    expect(remount.result.current.phase).toBe('empty');
    expect(remount.result.current.refreshing).toBe(false);
    expect(settleLabRead(remount.result.current)).toEqual({ kind: 'empty' });
  });

  it('never serves a previous Eloísa session cache after session epoch changes', async () => {
    act(() => setSessionGeneration('session-a'));
    mocks.search.mockResolvedValueOnce({ success: true, data: [older] });
    const { wrapper } = createQueryClientTestWrapper();
    const first = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    await waitFor(() => expect(first.result.current.phase).toBe('ready'));
    first.unmount();

    act(() => setSessionGeneration('session-b'));
    mocks.access.mockReturnValue(accessWith('checking', 'Comprobando…'));
    const remount = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    expect(remount.result.current.phase).toBe('checking');
    expect(remount.result.current.refreshing).toBe(false);
  });

  it('stays in checking when disabled even if cached data exists', async () => {
    mocks.search.mockResolvedValueOnce({ success: true, data: [older] });
    const { wrapper } = createQueryClientTestWrapper();
    const first = renderHook(() => useSyslabHospitalizationReports(defaultParams), { wrapper });
    await waitFor(() => expect(first.result.current.phase).toBe('ready'));
    first.unmount();

    mocks.access.mockReturnValue(accessWith('checking', 'Comprobando…'));
    const disabled = renderHook(
      () => useSyslabHospitalizationReports({ ...defaultParams, enabled: false }),
      { wrapper }
    );
    expect(disabled.result.current.phase).toBe('checking');
    expect(disabled.result.current.refreshing).toBe(false);
  });
});
