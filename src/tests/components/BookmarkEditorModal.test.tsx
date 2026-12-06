// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const { mockAlert } = vi.hoisted(() => ({
  mockAlert: vi.fn(),
}));

vi.mock('@/shared/runtime/browserWindowRuntimeCore', async () => {
  const { createMockBrowserWindowRuntime } = await import('@/tests/utils/browserWindowRuntimeMock');

  return {
    defaultBrowserWindowRuntime: createMockBrowserWindowRuntime({
      alert: mockAlert,
    }),
  };
});

import { BookmarkEditorModal } from '@/features/bookmarks/components/BookmarkEditorModal';

describe('BookmarkEditorModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows runtime alert when save fails', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('save failed'));

    render(<BookmarkEditorModal isOpen={true} onClose={vi.fn()} onSave={onSave} />);

    fireEvent.change(screen.getByPlaceholderText('Ej: Fonasa'), { target: { value: 'Sistema' } });
    fireEvent.change(screen.getByPlaceholderText('ejemplo.cl'), { target: { value: 'test.cl' } });

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }));

    await waitFor(() => {
      expect(mockAlert).toHaveBeenCalledWith('No se pudo guardar el marcador. Intente nuevamente.');
    });
  });
});
