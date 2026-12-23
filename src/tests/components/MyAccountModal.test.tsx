// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MyAccountModal from '@/components/layout/MyAccountModal';
import { establishNursingSession } from '@/services/auth/nursingAccountService';
import { userSignatureService } from '@/services/user-profile/userSignatureService';

vi.mock('@/hooks/useScrollLock', () => ({ useScrollLock: () => {}, default: () => {} }));
vi.mock('@/services/auth/nursingAccountService', () => ({
  establishNursingSession: vi.fn(),
  accountErrorMessage: () => 'No se pudo completar el cambio.',
}));
vi.mock('@/services/user-profile/userSignatureService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/user-profile/userSignatureService')>()),
  userSignatureService: { load: vi.fn().mockResolvedValue(null), save: vi.fn(), remove: vi.fn() },
}));

const avatarActions = {
  onUpload: vi.fn(async () => undefined),
  onSelectPreset: vi.fn(async () => undefined),
  onRemove: vi.fn(async () => undefined),
};

const fillPasswordChange = () => {
  fireEvent.change(screen.getByLabelText('Clave actual'), {
    target: { value: 'Synthetic old phrase 1' },
  });
  fireEvent.change(screen.getByLabelText('Nueva clave'), {
    target: { value: 'Synthetic new phrase 2' },
  });
  fireEvent.change(screen.getByLabelText('Repite la nueva clave'), {
    target: { value: 'Synthetic new phrase 2' },
  });
};

describe('MyAccountModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows only the sections this account has, in a stable order', () => {
    render(
      <MyAccountModal
        userLabel="Enfermera Sintética"
        avatarActions={avatarActions}
        signatureUid="hhrn_sintetica"
        isIndividualAccount
        onClose={vi.fn()}
      />
    );

    const modal = screen.getByTestId('my-account-modal');
    expect(within(modal).getByText('Mi cuenta')).toBeInTheDocument();
    expect(
      within(modal)
        .getAllByRole('tab')
        .map(tab => tab.textContent)
    ).toEqual(['Perfil y foto', 'Firma y timbre', 'Clave']);
    expect(screen.getByRole('tab', { name: 'Perfil y foto' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Perfil y foto');
  });

  it('hides the tab bar when a single section remains', () => {
    render(<MyAccountModal userLabel="Médico" signatureUid="uid-medico" onClose={vi.fn()} />);

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByTestId('user-signature-panel')).toBeVisible();
    expect(screen.queryByLabelText('Clave actual')).not.toBeInTheDocument();
  });

  it('opens on the requested section and ignores one the account does not have', () => {
    const { unmount } = render(
      <MyAccountModal
        userLabel="Enfermera"
        avatarActions={avatarActions}
        isIndividualAccount
        initialTab="password"
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('tab', { name: 'Clave' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Clave actual')).toHaveFocus();
    unmount();

    render(
      <MyAccountModal
        userLabel="Médico"
        avatarActions={avatarActions}
        initialTab="password"
        onClose={vi.fn()}
      />
    );
    expect(screen.getByTestId('user-avatar-panel')).toBeVisible();
  });

  it('reads the signature only when its section is opened', async () => {
    render(
      <MyAccountModal
        userLabel="Médico"
        avatarActions={avatarActions}
        signatureUid="uid-medico"
        onClose={vi.fn()}
      />
    );
    expect(userSignatureService.load).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: 'Firma y timbre' }));

    expect(await screen.findByText('Aún no tiene una firma guardada.')).toBeVisible();
    expect(userSignatureService.load).toHaveBeenCalledWith('uid-medico', 'signature');
    expect(userSignatureService.load).toHaveBeenCalledWith('uid-medico', 'stamp');
  });

  it('keeps what was typed when the person visits another section and comes back', () => {
    render(
      <MyAccountModal
        userLabel="Enfermera"
        avatarActions={avatarActions}
        isIndividualAccount
        initialTab="password"
        onClose={vi.fn()}
      />
    );
    fireEvent.change(screen.getByLabelText('Clave actual'), {
      target: { value: 'Synthetic typed phrase' },
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Perfil y foto' }));
    expect(screen.getByTestId('user-avatar-panel')).toBeVisible();
    expect(screen.getByLabelText('Clave actual')).not.toBeVisible();

    fireEvent.click(screen.getByRole('tab', { name: 'Clave' }));
    expect(screen.getByLabelText('Clave actual')).toHaveValue('Synthetic typed phrase');
  });

  it('moves between sections with the arrow keys', () => {
    render(
      <MyAccountModal
        userLabel="Médico"
        avatarActions={avatarActions}
        signatureUid="uid-medico"
        onClose={vi.fn()}
      />
    );
    const profile = screen.getByRole('tab', { name: 'Perfil y foto' });

    fireEvent.keyDown(profile, { key: 'ArrowRight' });

    expect(screen.getByRole('tab', { name: 'Firma y timbre' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tab', { name: 'Firma y timbre' })).toHaveFocus();
    expect(profile).toHaveAttribute('tabindex', '-1');
  });

  it('changes the password through the native form and closes from its footer', async () => {
    vi.mocked(establishNursingSession).mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<MyAccountModal userLabel="Enfermera" isIndividualAccount onClose={onClose} />);

    fillPasswordChange();
    fireEvent.submit(screen.getByRole('button', { name: 'Cambiar clave' }).closest('form')!);

    expect(await screen.findByText(/Clave cambiada/)).toBeVisible();
    expect(establishNursingSession).toHaveBeenCalledWith(
      'changeNursingPassword',
      { currentPassword: 'Synthetic old phrase 1', password: 'Synthetic new phrase 2' },
      expect.any(Function)
    );
    expect(screen.getByLabelText('Clave actual')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('cannot be closed or left half-done while the password change is in flight', async () => {
    let finish!: () => void;
    vi.mocked(establishNursingSession).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    const onClose = vi.fn();
    render(
      <MyAccountModal
        userLabel="Enfermera"
        avatarActions={avatarActions}
        isIndividualAccount
        initialTab="password"
        onClose={onClose}
      />
    );
    fillPasswordChange();
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar clave' }));

    expect(screen.getByRole('button', { name: 'Cambiando…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar modal' }));
    expect(onClose).not.toHaveBeenCalled();

    // Another section is still reachable and the change keeps running behind it.
    fireEvent.click(screen.getByRole('tab', { name: 'Perfil y foto' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Clave' }));
    expect(screen.getByRole('button', { name: 'Cambiando…' })).toBeDisabled();

    await act(async () => finish());
    expect(await screen.findByText(/Clave cambiada/)).toBeVisible();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not let a background photo save close the modal while changing password on another tab', async () => {
    let finishPhoto!: () => void;
    let finishPassword!: () => void;
    const onSelectPreset = vi.fn(
      () =>
        new Promise<void>(resolve => {
          finishPhoto = resolve;
        })
    );
    vi.mocked(establishNursingSession).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finishPassword = resolve;
        })
    );
    const onClose = vi.fn();

    render(
      <MyAccountModal
        userLabel="Enfermera"
        avatarActions={{ ...avatarActions, onSelectPreset }}
        isIndividualAccount
        onClose={onClose}
      />
    );

    const presetButtons = within(
      screen.getByRole('group', { name: 'Íconos disponibles' })
    ).getAllByRole('button');
    fireEvent.click(presetButtons[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onSelectPreset).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('tab', { name: 'Clave' }));
    fillPasswordChange();
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar clave' }));
    expect(screen.getByRole('button', { name: 'Cambiando…' })).toBeDisabled();

    // Photo finishes while password change is still running: modal must remain open.
    await act(async () => finishPhoto());
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => finishPassword());
    expect(await screen.findByText(/Clave cambiada/)).toBeVisible();
  });

  it('opens over the whole page, outside the navbar that would cut it off', () => {
    render(
      <nav style={{ transform: 'translateZ(0)' }} data-testid="navbar">
        <MyAccountModal userLabel="Enfermera" isIndividualAccount onClose={vi.fn()} />
      </nav>
    );

    const dialog = screen.getByRole('dialog');
    expect(document.body).toContainElement(dialog);
    expect(screen.getByTestId('navbar')).not.toContainElement(dialog);
  });
});
