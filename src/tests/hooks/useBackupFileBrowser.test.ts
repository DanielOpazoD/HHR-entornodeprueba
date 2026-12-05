// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { BaseStoredFile } from '@/types/backupArtifacts';
import { readBackupDownloadUrl } from '@/services/backup/backupStorageRuntimeSupport';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

// Mock dependencies before importing the hook
vi.mock('@/context/UIContext', () => ({
  useNotification: () => ({
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  }),
  useConfirmDialog: () => ({
    confirm: vi.fn().mockResolvedValue(false),
  }),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    role: 'admin',
  }),
}));

vi.mock('@/features/backup/hooks/useBackupFilesQuery', () => ({
  useBackupFilesQuery: vi.fn().mockReturnValue({
    data: [],
    storageReport: {
      skippedNotFound: 0,
      skippedRestricted: 0,
      skippedUnknown: 0,
      skippedUnparsed: 0,
      timedOut: false,
    },
    isLoading: false,
    isRefetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/services/backup/pdfStorageService', () => ({
  deletePdf: vi.fn(),
}));

vi.mock('@/services/backup/censusStorageService', () => ({
  deleteCensusFile: vi.fn(),
}));

vi.mock('@/services/backup/cudyrStorageService', () => ({
  deleteCudyrFile: vi.fn(),
}));

vi.mock('@/services/backup/backupStorageRuntimeSupport', () => ({
  readBackupDownloadUrl: vi.fn(),
}));

import { useBackupFileBrowser } from '@/features/backup/hooks/useBackupFileBrowser';

describe('useBackupFileBrowser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should initialize with default values', () => {
    const { result } = renderHook(() => useBackupFileBrowser());

    expect(result.current.selectedBackupType).toBe('handoff');
    expect(result.current.path.length).toBe(2);
    expect(result.current.viewMode).toBe('grid');
    expect(result.current.searchQuery).toBe('');
    expect(result.current.canDelete).toBe(true);
  });

  it('should initialize with custom backup type', () => {
    const { result } = renderHook(() => useBackupFileBrowser('census'));

    expect(result.current.selectedBackupType).toBe('census');
  });

  it('should change view mode', () => {
    const { result } = renderHook(() => useBackupFileBrowser());

    act(() => {
      result.current.setViewMode('list');
    });

    expect(result.current.viewMode).toBe('list');
  });

  it('should update search query', () => {
    const { result } = renderHook(() => useBackupFileBrowser());

    act(() => {
      result.current.setSearchQuery('test');
    });

    expect(result.current.searchQuery).toBe('test');
  });

  it('should change backup type and keep current path', () => {
    const { result } = renderHook(() => useBackupFileBrowser());

    act(() => {
      result.current.handlers.changeBackupType('cudyr');
    });

    expect(result.current.selectedBackupType).toBe('cudyr');
    expect(result.current.path.length).toBe(2);
  });

  it('should preserve selected month when changing backup type', () => {
    const { result } = renderHook(() => useBackupFileBrowser());

    act(() => {
      result.current.handlers.handleFolderClick({ name: '2023', type: 'year' });
    });

    act(() => {
      result.current.handlers.handleFolderClick({ name: 'Enero', type: 'month' });
    });

    expect(result.current.path).toEqual(['2023', 'Enero']);

    act(() => {
      result.current.handlers.changeBackupType('census');
    });

    expect(result.current.selectedBackupType).toBe('census');
    expect(result.current.path).toEqual(['2023', 'Enero']);
  });

  it('should handle breadcrumb navigation', () => {
    const { result } = renderHook(() => useBackupFileBrowser());

    act(() => {
      result.current.handlers.handleBreadcrumbNavigate(0);
    });

    expect(result.current.path.length).toBe(1);
  });

  it('should handle folder click for year', () => {
    const { result } = renderHook(() => useBackupFileBrowser());

    act(() => {
      result.current.handlers.handleFolderClick({ name: '2023', type: 'year' });
    });

    expect(result.current.path).toEqual(['2023']);
  });

  it('opens the download tab on the click and navigates when the selected link arrives', async () => {
    const file: BaseStoredFile = {
      name: 'Censo de prueba.xlsx',
      fullPath: 'censo/2026/11/2026-11-29.xlsx',
      date: '2026-11-29',
      createdAt: '2026-11-29T12:00:00.000Z',
      size: 4096,
    };
    const url = 'https://example.test/backup.xlsx';
    let resolveLink!: (value: string) => void;
    vi.mocked(readBackupDownloadUrl).mockReturnValueOnce(
      new Promise(resolve => (resolveLink = resolve))
    );
    const tab = {
      location: { replace: vi.fn() },
      document: { title: '' },
      closed: false,
      opener: window,
    };
    const open = vi
      .spyOn(defaultBrowserWindowRuntime, 'open')
      .mockReturnValue(tab as unknown as Window);
    try {
      const { result } = renderHook(() => useBackupFileBrowser('census'));
      const pending = result.current.handlers.handleDownload(file);
      expect(open).toHaveBeenCalledExactlyOnceWith('about:blank', '_blank');
      expect(tab.opener).toBeNull();
      expect(tab.location.replace).not.toHaveBeenCalled();
      expect(readBackupDownloadUrl).toHaveBeenCalledExactlyOnceWith(
        file.fullPath,
        expect.any(Function)
      );

      resolveLink(url);
      await pending;
      expect(tab.location.replace).toHaveBeenCalledExactlyOnceWith(url);
    } finally {
      open.mockRestore();
    }
  });
});
