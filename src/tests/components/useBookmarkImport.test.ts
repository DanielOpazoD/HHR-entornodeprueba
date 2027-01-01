// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';
import type { ChangeEvent } from 'react';

const { mockImportBookmarksFromJson, mockSuccess, mockError } = vi.hoisted(() => ({
  mockImportBookmarksFromJson: vi.fn(),
  mockSuccess: vi.fn(),
  mockError: vi.fn(),
}));

vi.mock('@/features/bookmarks/services/bookmarkService', () => ({
  importBookmarksFromJson: (...args: unknown[]) => mockImportBookmarksFromJson(...args),
}));

const renderHook = createUIRenderHook(
  createTestUIValue({ success: mockSuccess, error: mockError })
);

import { useBookmarkImport } from '@/features/bookmarks/hooks/useBookmarkImport';
import { createTestUIValue, createUIRenderHook } from '@/tests/support/uiTestContext';

describe('useBookmarkImport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('imports file and shows non-blocking success toast', async () => {
    mockImportBookmarksFromJson.mockResolvedValue(undefined);

    const { result } = renderHook(() => useBookmarkImport());
    const file = { text: vi.fn().mockResolvedValue('[{"name":"X"}]') } as unknown as File;
    const event = { target: { files: [file] } } as unknown as ChangeEvent<HTMLInputElement>;

    await act(async () => {
      await result.current.handleFileChange(event);
    });

    expect(mockImportBookmarksFromJson).toHaveBeenCalledWith('[{"name":"X"}]');
    expect(mockSuccess).toHaveBeenCalledWith('Marcadores importados con éxito');
    expect(result.current.isImporting).toBe(false);
  });

  it('shows non-blocking error toast when import fails', async () => {
    mockImportBookmarksFromJson.mockRejectedValue(new Error('boom'));

    const { result } = renderHook(() => useBookmarkImport());
    const file = { text: vi.fn().mockResolvedValue('invalid') } as unknown as File;
    const event = { target: { files: [file] } } as unknown as ChangeEvent<HTMLInputElement>;

    await act(async () => {
      await result.current.handleFileChange(event);
    });

    expect(mockError).toHaveBeenCalledWith('Error al importar marcadores');
    expect(result.current.isImporting).toBe(false);
  });
});
