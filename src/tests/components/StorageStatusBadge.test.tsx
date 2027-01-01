// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UIProvider } from '@/context/UIContext';
import StorageStatusBadge from '@/components/layout/StorageStatusBadge';
import { clearIndexedDatabases } from '@/services/storage/indexeddb/indexedDbDeleteController';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

vi.mock('@/services/storage/indexeddb/indexedDbDeleteController', () => ({
  clearIndexedDatabases: vi.fn(),
}));

describe('StorageStatusBadge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it.each(['Cancelar', 'Reiniciar'])(
    'requiere una decisión explícita antes de borrar (%s)',
    async decision => {
      const reload = vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
      const onClose = vi.fn();
      render(<StorageStatusBadge onClose={onClose} />, { wrapper: UIProvider });
      expect(screen.getByText('Guardado local limitado')).toBeVisible();
      expect(reload).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Reiniciar guardado local' }));
      expect(onClose).toHaveBeenCalledOnce();
      expect(await screen.findByRole('dialog')).toHaveTextContent('esos cambios se pierden');
      expect(screen.getByRole('button', { name: 'Cancelar' })).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Reiniciar' })).toHaveClass('hhr-button--danger');
      expect(clearIndexedDatabases).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: decision }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const times = decision === 'Reiniciar' ? 1 : 0;
      expect(clearIndexedDatabases).toHaveBeenCalledTimes(times);
      expect(reload).toHaveBeenCalledTimes(times);
    }
  );
});
