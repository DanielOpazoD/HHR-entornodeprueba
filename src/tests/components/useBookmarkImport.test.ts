// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ChangeEvent } from 'react';

const { mockImportBookmarksFromJson, mockAlert } = vi.hoisted(() => ({
  mockImportBookmarksFromJson: vi.fn(),
  mockAlert: vi.fn(),
}));

vi.mock('@/features/bookmarks/services/bookmarkService', () => ({
  importBookmarksFromJson: (...args: unknown[]) => mockImportBookmarksFromJson(...args),
}));

vi.mock('@/shared/runtime/browserWindowRuntimeCore', async () => {
  const { createMockBrowserWindowRuntime } = await import('@/tests/utils/browserWindowRuntimeMock');

  return {
    defaultBrowserWindowRuntime: createMockBrowserWindowRuntime({
      alert: mockAlert,
    }),
  };
});

import { useBookmarkImport } from '@/features/bookmarks/hooks/useBookmarkImport';

describe('useBookmarkImport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('imports file and shows success alert', async () => {
    mockImportBookmarksFromJson.mockResolvedValue(undefined);

    const { result } = renderHook(() => useBookmarkImport());
    const file = { text: vi.fn().mockResolvedValue('[{"name":"X"}]') } as unknown as File;
    const event = { target: { files: [file] } } as unknown as ChangeEvent<HTMLInputElement>;

    await act(async () => {
      await result.current.handleFileChange(event);
    });

    expect(mockImportBookmarksFromJson).toHaveBeenCalledWith('[{"name":"X"}]');
    expect(mockAlert).toHaveBeenCalledWith('Marcadores importados con éxito');
    expect(result.current.isImporting).toBe(false);
  });

  it('shows error alert when import fails', async () => {
    mockImportBookmarksFromJson.mockRejectedValue(new Error('boom'));

    const { result } = renderHook(() => useBookmarkImport());
    const file = { text: vi.fn().mockResolvedValue('invalid') } as unknown as File;
    const event = { target: { files: [file] } } as unknown as ChangeEvent<HTMLInputElement>;

    await act(async () => {
      await result.current.handleFileChange(event);
    });

    expect(mockAlert).toHaveBeenCalledWith('Error al importar marcadores');
    expect(result.current.isImporting).toBe(false);
  });
});
