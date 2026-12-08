// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UIProvider } from '@/context/UIContext';
import { BookmarkEditorModal } from '@/features/bookmarks/components/BookmarkEditorModal';

describe('BookmarkEditorModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows non-blocking error toast when save fails', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('save failed'));

    render(
      <UIProvider>
        <BookmarkEditorModal isOpen={true} onClose={vi.fn()} onSave={onSave} />
      </UIProvider>
    );

    fireEvent.change(screen.getByPlaceholderText('Ej: Fonasa'), { target: { value: 'Sistema' } });
    fireEvent.change(screen.getByPlaceholderText('ejemplo.cl'), { target: { value: 'test.cl' } });

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }));

    await waitFor(() => {
      expect(
        screen.getByText('No se pudo guardar el marcador. Intente nuevamente.')
      ).toBeInTheDocument();
    });
  });
});
