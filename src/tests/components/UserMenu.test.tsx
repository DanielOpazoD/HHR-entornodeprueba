// @vitest-environment jsdom
/**
 * UserMenu Component Tests
 * Tests for the extracted user menu dropdown component.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { UserMenu } from '@/components/layout/UserMenu';
import {
  getMinimizedFormCount,
  hasMinimizedForms,
  MinimizedFormDock,
} from '@/components/shared/MinimizedFormDock';
import { UIProvider } from '@/context/UIContext';

vi.mock('@/services/user-profile/userSignatureService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/user-profile/userSignatureService')>()),
  userSignatureService: { load: vi.fn().mockResolvedValue(null), save: vi.fn(), remove: vi.fn() },
}));

describe('UserMenu', () => {
  const avatarActions = {
    onUpload: vi.fn(async () => undefined),
    onSelectPreset: vi.fn(async () => undefined),
    onRemove: vi.fn(async () => undefined),
  };
  const defaultProps = {
    userEmail: 'doctor@hospital.cl',
    role: 'editor' as const,
    isFirebaseConnected: true,
    onLogout: vi.fn(),
    avatarActions,
  };
  const openAccount = async () => {
    fireEvent.click(screen.getByTestId('authenticated-user-menu-button'));
    await screen.findByTestId('user-profile-menu-panel');
    fireEvent.click(screen.getByRole('button', { name: 'Mi cuenta' }));
    return screen.findByTestId('my-account-modal');
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders user initial button', async () => {
    render(<UserMenu {...defaultProps} />);

    const button = screen.getByRole('button');
    expect(button.textContent).toBe('d');
  });

  it('keeps the active account name on screen without opening the menu', () => {
    render(
      <UserMenu
        {...defaultProps}
        userEmail="opaque@accounts.hhr.invalid"
        displayName="Enfermera Sintética"
        isIndividualAccount
      />
    );

    expect(screen.getByTestId('active-account-name')).toHaveTextContent('Enfermera Sintética');
  });

  it('shows nobody while the loading chrome has no confirmed account', () => {
    render(<UserMenu {...defaultProps} userEmail="bootstrap@hospital.cl" identityPending />);

    expect(screen.queryByTestId('active-account-name')).not.toBeInTheDocument();
    expect(screen.getByTestId('user-avatar-initial-fallback').textContent).toBe('');
  });

  it('shows the complete menu on the first click without an intermediate logout-only panel', async () => {
    render(<UserMenu {...defaultProps} />);

    fireEvent.click(screen.getByRole('button'));

    expect(screen.queryByRole('button', { name: 'Cerrar sesión' })).not.toBeInTheDocument();
    await screen.findByTestId('user-profile-menu-panel');
    expect(screen.getByTestId('user-profile-menu-panel')).toBeVisible();
    expect(
      within(screen.getByTestId('user-profile-menu-panel')).getByText('doctor@hospital.cl')
    ).toBeInTheDocument();
    expect(screen.getByText('Invitado')).toBeInTheDocument();
    expect(screen.getByText('En línea')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mi cuenta' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
  });

  it('offers just two actions: Mi cuenta and Cerrar sesión', async () => {
    render(<UserMenu {...defaultProps} signatureUid="uid-firma" isIndividualAccount />);

    fireEvent.click(screen.getByRole('button'));
    const panel = await screen.findByTestId('user-profile-menu-panel');

    expect(
      within(panel)
        .getAllByRole('button')
        .map(button => button.textContent)
    ).toEqual(['Mi cuenta', 'Cerrar sesión']);
  });

  it('leaves Mi cuenta out when the account has nothing of its own to change', async () => {
    render(<UserMenu {...defaultProps} avatarActions={undefined} />);

    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');

    expect(screen.queryByRole('button', { name: 'Mi cuenta' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
  });

  it('displays role correctly', async () => {
    render(<UserMenu {...defaultProps} role="admin" />);

    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');

    expect(screen.getByText('Administrador')).toBeInTheDocument();
  });

  it('calls onLogout when logout button is clicked', async () => {
    render(<UserMenu {...defaultProps} />);

    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');
    fireEvent.click(screen.getByText('Cerrar sesión'));

    expect(defaultProps.onLogout).toHaveBeenCalled();
  });

  it('closes dropdown after logout', async () => {
    render(<UserMenu {...defaultProps} />);

    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');
    fireEvent.click(screen.getByText('Cerrar sesión'));

    // Dropdown should be closed
    expect(screen.queryByTestId('user-profile-menu-panel')).not.toBeInTheDocument();
  });

  it('keeps the logout button visible as Guardando while the nursing handoff is being sent', async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => {
      finish = resolve;
    });
    render(<UserMenu {...defaultProps} onLogout={() => pending} />);
    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');
    fireEvent.click(screen.getByText('Cerrar sesión'));
    expect(screen.getByText('Guardando…')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Mi cuenta' })).toBeDisabled();
    expect(
      within(screen.getByTestId('user-profile-menu-panel')).getByText('doctor@hospital.cl')
    ).toBeVisible();
    await act(async () => finish());
    await waitFor(() =>
      expect(screen.queryByTestId('user-profile-menu-panel')).not.toBeInTheDocument()
    );
  });

  it('has correct title attribute with email', async () => {
    render(<UserMenu {...defaultProps} />);

    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('title', 'doctor@hospital.cl');
  });

  it('exposes user, role and sync state through the authenticated menu button name', async () => {
    render(<UserMenu {...defaultProps} role="admin" />);

    expect(
      screen.getByRole('button', {
        name: 'Usuario doctor@hospital.cl. Rol Administrador. Firebase En línea',
      })
    ).toBeInTheDocument();
  });

  it('leaves sync state to the button name and SyncStatusIndicator, not a dot over the avatar', () => {
    const { rerender } = render(<UserMenu {...defaultProps} />);
    const button = screen.getByTestId('authenticated-user-menu-button');
    expect(button.querySelector('.bg-emerald-400, .bg-rose-400')).toBeNull();
    expect(button.className).not.toMatch(/shadow-glass|active:scale|backdrop-blur/);

    rerender(<UserMenu {...defaultProps} isFirebaseConnected={false} />);
    expect(button.querySelector('.bg-emerald-400, .bg-rose-400')).toBeNull();
    expect(button).toHaveAccessibleName(
      'Usuario doctor@hospital.cl. Rol Invitado. Firebase Sin conexión'
    );
  });

  it('shows first letter uppercase', async () => {
    render(<UserMenu {...defaultProps} userEmail="Admin@hospital.cl" />);

    const button = screen.getByRole('button');
    expect(button.textContent).toBe('A');
  });

  it('keeps a stable user mark under the saved avatar while the image loads', async () => {
    render(<UserMenu {...defaultProps} avatarUrl="https://storage.test/avatar.png" />);

    expect(screen.getByAltText('Foto de perfil de doctor@hospital.cl')).toHaveAttribute(
      'src',
      'https://storage.test/avatar.png'
    );
    expect(screen.getByTestId('user-avatar-initial-fallback')).toHaveTextContent('d');
  });

  it('renders the expanded profile menu from the avatar with preview, status and actions', async () => {
    render(<UserMenu {...defaultProps} avatarUrl="https://storage.test/avatar.png" />);

    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');

    expect(screen.getByTestId('user-profile-menu-panel')).toHaveClass('origin-top-right');
    expect(screen.getByTestId('user-profile-menu-preview')).toHaveClass('size-11');
    expect(
      screen.getByTestId('user-profile-menu-preview').querySelector('.absolute.right-1.top-1')
    ).toBeNull();
    expect(screen.getAllByAltText('Foto de perfil de doctor@hospital.cl')).toHaveLength(2);
    expect(
      within(screen.getByTestId('user-profile-menu-panel')).getByText('doctor@hospital.cl')
    ).toBeInTheDocument();
    expect(screen.getByText('Invitado')).toBeInTheDocument();
    expect(screen.getByText('En línea')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mi cuenta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeInTheDocument();
  });

  it('opens the photo in Mi cuenta and closes the dropdown', async () => {
    render(<UserMenu {...defaultProps} />);

    const modal = await openAccount();

    expect(screen.queryByTestId('user-profile-menu-panel')).not.toBeInTheDocument();
    // A single section needs no tab bar.
    expect(within(modal).queryByRole('tablist')).not.toBeInTheDocument();
    expect(within(modal).getByTestId('user-avatar-panel')).toBeVisible();
    fireEvent.click(within(modal).getByRole('button', { name: 'Corazón' }));
    fireEvent.click(within(modal).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(avatarActions.onSelectPreset).toHaveBeenCalledWith('corazon'));
    await waitFor(() => expect(screen.queryByTestId('my-account-modal')).not.toBeInTheDocument());
  });

  it('offers the signed-in person their own signature, and nothing without a uid', async () => {
    const { unmount } = render(<UserMenu {...defaultProps} />);
    await openAccount();
    expect(screen.queryByRole('tab', { name: 'Firma y timbre' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('user-signature-panel')).not.toBeInTheDocument();
    unmount();

    render(<UserMenu {...defaultProps} signatureUid="uid-firma" />);
    const modal = await openAccount();
    fireEvent.click(within(modal).getByRole('tab', { name: 'Firma y timbre' }));

    expect(within(modal).getByTestId('user-signature-panel')).toBeVisible();
    expect(screen.queryByTestId('user-signature-dialog')).not.toBeInTheDocument();
  });

  it('shows offline state in dropdown when not connected', async () => {
    render(<UserMenu {...defaultProps} isFirebaseConnected={false} />);

    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');

    expect(screen.getByText('Sin conexión')).toBeInTheDocument();
  });

  it('surfaces local-only sync state with amber tone instead of red error dot', async () => {
    render(<UserMenu {...defaultProps} remoteSyncStatus="local_only" />);

    expect(
      screen.getByRole('button', {
        name: 'Usuario doctor@hospital.cl. Rol Invitado. Firebase Local',
      })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button'));
    const panel = await screen.findByTestId('user-profile-menu-panel');
    expect(within(panel).getByText('Local')).toBeInTheDocument();
    expect(panel.querySelector('.bg-amber-400')).not.toBeNull();
    expect(panel.querySelector('.bg-rose-500')).toBeNull();
  });

  it('closes dropdown when clicking outside', async () => {
    render(<UserMenu {...defaultProps} />);

    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');
    expect(
      within(screen.getByTestId('user-profile-menu-panel')).getByText('doctor@hospital.cl')
    ).toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('user-profile-menu-panel')).not.toBeInTheDocument();
  });
  it('shows the individual name and password section without disclosing the internal login alias', async () => {
    render(
      <UserMenu
        {...defaultProps}
        userEmail="opaque@accounts.hhr.invalid"
        displayName="Enfermera Sintética"
        isIndividualAccount
        signatureUid="hhrn_sintetica"
      />
    );
    fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('user-profile-menu-panel');
    expect(
      within(screen.getByTestId('user-profile-menu-panel')).getByText('Enfermera Sintética')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mi cuenta' }));
    const modal = await screen.findByTestId('my-account-modal');

    expect(
      within(modal)
        .getAllByRole('tab')
        .map(tab => tab.textContent)
    ).toEqual(['Perfil y foto', 'Firma y timbre', 'Clave']);
    expect(within(modal).getByText('Enfermera Sintética')).toBeVisible();
    fireEvent.click(within(modal).getByRole('tab', { name: 'Clave' }));
    expect(within(modal).getByLabelText('Clave actual')).toHaveFocus();
    expect(screen.queryByText('opaque@accounts.hhr.invalid')).not.toBeInTheDocument();
  });

  it('opens the menu below the account, not over the browser bar', async () => {
    render(<UserMenu {...defaultProps} />);

    fireEvent.click(screen.getByTestId('authenticated-user-menu-button'));

    expect(await screen.findByTestId('user-profile-menu-panel')).toHaveClass('top-full');
  });

  it('warns before manual logout when minimized clinical forms exist and focuses cancel safely', async () => {
    const onLogout = vi.fn();
    const { rerender } = render(
      <UIProvider>
        <UserMenu {...defaultProps} onLogout={onLogout} />
        <MinimizedFormDock title="MEDIF" dirty onRestore={vi.fn()} onClose={vi.fn()} />
        <MinimizedFormDock title="Notificar fuga" onRestore={vi.fn()} onClose={vi.fn()} />
      </UIProvider>
    );

    expect(hasMinimizedForms()).toBe(true);
    expect(getMinimizedFormCount()).toBe(2);

    fireEvent.click(screen.getByTestId('authenticated-user-menu-button'));
    await screen.findByTestId('user-profile-menu-panel');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Hay 2 formularios minimizados');
    const cancelBtn = within(dialog).getByRole('button', { name: 'Volver al censo' });
    expect(cancelBtn).toHaveFocus();

    // Cancelling keeps the session active.
    fireEvent.click(cancelBtn);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onLogout).not.toHaveBeenCalled();

    // Confirming proceeds with logout.
    fireEvent.click(screen.getByTestId('authenticated-user-menu-button'));
    await screen.findByTestId('user-profile-menu-panel');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    const confirmDialog = await screen.findByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Cerrar sesión' }));
    await waitFor(() => expect(onLogout).toHaveBeenCalledOnce());

    // Once all minimized docks close, logout runs immediately without prompting.
    onLogout.mockClear();
    rerender(
      <UIProvider>
        <UserMenu {...defaultProps} onLogout={onLogout} />
      </UIProvider>
    );
    expect(hasMinimizedForms()).toBe(false);
    expect(getMinimizedFormCount()).toBe(0);

    fireEvent.click(screen.getByTestId('authenticated-user-menu-button'));
    await screen.findByTestId('user-profile-menu-panel');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    expect(onLogout).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
