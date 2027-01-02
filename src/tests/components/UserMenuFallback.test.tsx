// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserMenu } from '@/components/layout/UserMenu';
import { MinimizedFormDock } from '@/components/shared/MinimizedFormDock';
import { UIProvider } from '@/context/UIContext';
import { errorService } from '@/services/utils/errorService';

vi.mock('@/components/layout/UserMenuPanel', () => {
  throw new Error('Synthetic unavailable menu resource');
});

describe('logout remains available if the menu resource fails', () => {
  beforeEach(() => {
    vi.spyOn(errorService, 'logError').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());
  it('keeps the avatar and invokes the canonical logout callback without loading the menu', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logout = vi.fn();
    render(<UserMenu userEmail="synthetic@hospital.test" role="admin" onLogout={logout} />);
    fireEvent.click(screen.getByTestId('authenticated-user-menu-button'));
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(screen.getByTestId('authenticated-user-menu-button')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    expect(logout).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Cerrar sesión' })).not.toBeInTheDocument();
  });

  it('also warns in fallback logout when a clinical form is minimized', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logout = vi.fn();
    render(
      <UIProvider>
        <UserMenu userEmail="synthetic@hospital.test" role="admin" onLogout={logout} />
        <MinimizedFormDock title="Documentos clínicos" onRestore={vi.fn()} onClose={vi.fn()} />
      </UIProvider>
    );
    fireEvent.click(screen.getByTestId('authenticated-user-menu-button'));
    await waitFor(() => expect(error).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Hay 1 formulario minimizado');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver al censo' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(logout).not.toHaveBeenCalled();
  });
});
