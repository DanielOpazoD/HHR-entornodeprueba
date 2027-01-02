// @vitest-environment jsdom
import React from 'react';
import { act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTableConfig } from '@/context/TableConfigContext';
import { TableConfigProvider } from '@/context/TableConfigProvider';
import * as tableConfigService from '@/services/storage/tableConfigService';
import {
  DEFAULT_COLUMN_WIDTHS,
  cacheTableConfigLocally,
  getDefaultConfig,
} from '@/services/storage/tableConfigService';
import {
  createAuthRender,
  createAuthRenderHook,
  createTestAuthValue,
} from '@/tests/support/authTestContext';

vi.unmock('@/context/AuthContext');
let auth = createTestAuthValue();
const render = createAuthRender(() => auth);
const renderHook = createAuthRenderHook(() => auth);

describe('TableConfigProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it('uses the last-known table config during auth bootstrapping to avoid first-paint width shifts', () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'bootstrapping' });
    cacheTableConfigLocally({
      ...getDefaultConfig(),
      columns: {
        ...DEFAULT_COLUMN_WIDTHS,
        name: 94,
        diagnosis: 116,
      },
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );

    const { result } = renderHook(() => useTableConfig(), { wrapper });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.config.columns.name).toBe(94);
    expect(result.current.config.columns.diagnosis).toBe(116);
  });

  it('does not wait for a remote table-config snapshot in E2E bootstrap runtime', () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
    window.localStorage.setItem(
      'hhr_e2e_bootstrap_user',
      JSON.stringify({ uid: 'preview', role: 'admin' })
    );
    cacheTableConfigLocally({
      ...getDefaultConfig(),
      columns: {
        ...DEFAULT_COLUMN_WIDTHS,
        name: 96,
      },
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );

    const { result } = renderHook(() => useTableConfig(), { wrapper });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.config.columns.name).toBe(96);
  });

  it.each(['ready', 'local_only'] as const)(
    'does not broadcast a new context object on parent re-renders when remoteSyncStatus is %s',
    remoteSyncStatus => {
      auth = createTestAuthValue({ remoteSyncStatus });
      let consumerRenders = 0;
      const Consumer = React.memo(function TableConfigConsumer() {
        consumerRenders += 1;
        useTableConfig();
        return null;
      });
      const stableChild = <Consumer />;
      const { rerender, unmount } = render(
        <TableConfigProvider>{stableChild}</TableConfigProvider>
      );

      expect(consumerRenders).toBe(1);
      rerender(<TableConfigProvider>{stableChild}</TableConfigProvider>);
      rerender(<TableConfigProvider>{stableChild}</TableConfigProvider>);
      expect(consumerRenders).toBe(1);
      unmount();
    }
  );

  it('uses a single-shot loadTableConfig read until edit mode opens a live subscription', async () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
    const loadSpy = vi
      .spyOn(tableConfigService, 'loadTableConfig')
      .mockResolvedValueOnce(getDefaultConfig());
    const unsubscribe = vi.fn();
    const subscribeSpy = vi
      .spyOn(tableConfigService, 'subscribeToTableConfig')
      .mockReturnValueOnce(unsubscribe);

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );
    const { result, unmount } = renderHook(() => useTableConfig(), { wrapper });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(loadSpy).toHaveBeenCalledOnce();
    expect(subscribeSpy).not.toHaveBeenCalled();

    act(() => {
      result.current.setEditMode(true);
    });
    expect(subscribeSpy).toHaveBeenCalledOnce();

    act(() => {
      result.current.setEditMode(false);
    });
    expect(unsubscribe).toHaveBeenCalledOnce();

    unmount();
    loadSpy.mockRestore();
    subscribeSpy.mockRestore();
  });

  it('saves the last table choice once, even if reset follows a resize immediately', async () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
    const load = vi
      .spyOn(tableConfigService, 'loadTableConfig')
      .mockResolvedValue(getDefaultConfig());
    const save = vi.spyOn(tableConfigService, 'saveTableConfig').mockResolvedValue(undefined);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );
    const { result, unmount } = renderHook(() => useTableConfig(), { wrapper });
    try {
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      vi.useFakeTimers();
      act(() => {
        result.current.updateColumnWidth('name', 172);
        result.current.updatePageMargin(29);
      });
      expect(save).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][0]).toMatchObject({ columns: { name: 172 }, pageMargin: 29 });
      act(() => result.current.updateColumnWidth('name', 155));
      act(() => result.current.resetToDefaults());
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(save).toHaveBeenCalledTimes(2);
      expect(save.mock.calls[1][0]).toEqual(result.current.config);
      expect(result.current.config.columns.name).toBe(DEFAULT_COLUMN_WIDTHS.name);
    } finally {
      unmount();
      vi.useRealTimers();
      load.mockRestore();
      save.mockRestore();
    }
  });

  it('preserves nursingScalesVisible on resetToDefaults and when importing a layout without that field', async () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
    const initialHidden: ReturnType<typeof getDefaultConfig> = {
      ...getDefaultConfig(),
      columns: { ...DEFAULT_COLUMN_WIDTHS, name: 180 },
      pageMargin: 24,
      nursingScalesVisible: false,
    };
    const load = vi.spyOn(tableConfigService, 'loadTableConfig').mockResolvedValue(initialHidden);
    const save = vi.spyOn(tableConfigService, 'saveTableConfig').mockResolvedValue(undefined);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );
    const { result, unmount } = renderHook(() => useTableConfig(), { wrapper });
    try {
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.config.nursingScalesVisible).toBe(false);

      act(() => result.current.resetToDefaults());
      expect(result.current.config.columns.name).toBe(DEFAULT_COLUMN_WIDTHS.name);
      expect(result.current.config.nursingScalesVisible).toBe(false);
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({ nursingScalesVisible: false })
      );

      const layoutFile = new File(
        [
          JSON.stringify({
            columns: { ...DEFAULT_COLUMN_WIDTHS, name: 165 },
            pageMargin: 16,
            version: 7,
          }),
        ],
        'layout.json',
        { type: 'application/json' }
      );
      await act(async () => {
        await result.current.importConfig(layoutFile);
      });
      expect(result.current.config.pageMargin).toBe(16);
      expect(result.current.config.nursingScalesVisible).toBe(false);
    } finally {
      unmount();
      load.mockRestore();
      save.mockRestore();
    }
  });

  it('updates nursingScalesVisible immediately without edit mode and rolls back on save error', async () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
    const load = vi
      .spyOn(tableConfigService, 'loadTableConfig')
      .mockResolvedValue(getDefaultConfig());
    const save = vi
      .spyOn(tableConfigService, 'saveTableConfig')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('offline'));
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );
    const { result, unmount } = renderHook(() => useTableConfig(), { wrapper });
    try {
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.isEditMode).toBe(false);

      await act(async () => {
        await result.current.setCensusSetting?.('nursingScalesVisible', false);
      });
      expect(result.current.config.nursingScalesVisible).toBe(false);
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ nursingScalesVisible: false }));

      await expect(
        act(async () => {
          await result.current.setCensusSetting?.('nursingScalesVisible', true);
        })
      ).rejects.toThrow('offline');
      expect(result.current.config.nursingScalesVisible).toBe(false);
    } finally {
      unmount();
      load.mockRestore();
      save.mockRestore();
    }
  });

  it('keeps both global switches when columns are reset and rolls back only the one that failed', async () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
    const load = vi
      .spyOn(tableConfigService, 'loadTableConfig')
      .mockResolvedValue({ ...getDefaultConfig(), nursingScalesVisible: false });
    const save = vi.spyOn(tableConfigService, 'saveTableConfig').mockResolvedValue(undefined);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );
    const { result, unmount } = renderHook(() => useTableConfig(), { wrapper });
    try {
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await act(async () => {
        await result.current.setCensusSetting?.('vitalColorsVisible', false);
      });
      await act(async () => {
        await result.current.setCensusSetting?.('vitalsDayHours', { day: 7, night: 19 });
      });
      act(() => result.current.resetToDefaults());
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          nursingScalesVisible: false,
          vitalColorsVisible: false,
          vitalsDayHours: { day: 7, night: 19 },
        })
      );

      save.mockRejectedValueOnce(new Error('offline'));
      await expect(
        act(async () => {
          await result.current.setCensusSetting?.('vitalColorsVisible', true);
        })
      ).rejects.toThrow('offline');
      expect(result.current.config).toMatchObject({
        nursingScalesVisible: false,
        vitalColorsVisible: false,
      });
    } finally {
      unmount();
      load.mockRestore();
      save.mockRestore();
    }
  });

  it('applies reloaded remote settings after saving scales outside edit mode and reconnecting', async () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
    const initial = { ...getDefaultConfig(), nursingScalesVisible: true };
    const reconnected = {
      ...getDefaultConfig(),
      columns: { ...DEFAULT_COLUMN_WIDTHS, name: 175 },
      nursingScalesVisible: true,
    };
    const load = vi
      .spyOn(tableConfigService, 'loadTableConfig')
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(reconnected);
    const save = vi.spyOn(tableConfigService, 'saveTableConfig').mockResolvedValue(undefined);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );
    const { result, rerender, unmount } = renderHook(() => useTableConfig(), { wrapper });
    try {
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        await result.current.setCensusSetting?.('nursingScalesVisible', false);
      });
      expect(result.current.config.nursingScalesVisible).toBe(false);

      // Connection drops and returns while edit mode remains off.
      auth = createTestAuthValue({ remoteSyncStatus: 'local_only' });
      rerender();
      auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
      rerender();

      await waitFor(() => expect(result.current.config.columns.name).toBe(175));
      expect(result.current.config.nursingScalesVisible).toBe(true);
    } finally {
      unmount();
      load.mockRestore();
      save.mockRestore();
    }
  });

  it('rolls back to the last confirmed nursingScalesVisible when two rapid overlapping saves both fail', async () => {
    auth = createTestAuthValue({ remoteSyncStatus: 'ready' });
    const load = vi
      .spyOn(tableConfigService, 'loadTableConfig')
      .mockResolvedValue({ ...getDefaultConfig(), nursingScalesVisible: true });
    let rejectFirst!: (reason: Error) => void;
    let rejectSecond!: (reason: Error) => void;
    const save = vi
      .spyOn(tableConfigService, 'saveTableConfig')
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectFirst = reject;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectSecond = reject;
          })
      );
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <TableConfigProvider>{children}</TableConfigProvider>
    );
    const { result, unmount } = renderHook(() => useTableConfig(), { wrapper });
    try {
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.config.nursingScalesVisible).toBe(true);

      let firstPromise!: Promise<void>;
      let secondPromise!: Promise<void>;
      act(() => {
        firstPromise = result.current.setCensusSetting!('nursingScalesVisible', false);
      });
      act(() => {
        secondPromise = result.current.setCensusSetting!('nursingScalesVisible', true);
      });

      const firstAssertion = expect(firstPromise).rejects.toThrow('first-failed');
      const secondAssertion = expect(secondPromise).rejects.toThrow('second-failed');

      await act(async () => {
        rejectFirst(new Error('first-failed'));
        await firstAssertion;
      });
      await act(async () => {
        rejectSecond(new Error('second-failed'));
        await secondAssertion;
      });

      // Must roll back to the confirmed `true`, never the first failed click's unsaved `false`.
      expect(result.current.config.nursingScalesVisible).toBe(true);
    } finally {
      unmount();
      load.mockRestore();
      save.mockRestore();
    }
  });
});
