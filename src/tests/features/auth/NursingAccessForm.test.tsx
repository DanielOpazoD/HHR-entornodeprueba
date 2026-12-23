// @vitest-environment jsdom
import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import NursingAccessForm from '@/features/auth/components/NursingAccessForm';
import MyAccountModal from '@/components/layout/MyAccountModal';
import { establishNursingSession, callAccount } from '@/services/auth/nursingAccountService';
vi.mock('@/services/auth/nursingAccountService', () => ({
  establishNursingSession: vi.fn(),
  callAccount: vi.fn().mockResolvedValue(null),
  accountErrorMessage: () => 'No se pudo completar el acceso.',
}));
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});
describe('private individual access forms', () => {
  it('skips preparation offline and leaves the form available', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      render(<NursingAccessForm onSuccess={vi.fn()} />);
      expect(callAccount).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Usuario')).toBeEnabled();
    } finally {
      online.mockRestore();
    }
  });

  it('prepares the endpoint once without credentials and never waits for it to sign in', async () => {
    const pending = Promise.withResolvers<null>();
    vi.mocked(callAccount).mockReturnValueOnce(pending.promise);
    vi.mocked(establishNursingSession).mockResolvedValueOnce(undefined);
    const onSuccess = vi.fn();
    render(
      <StrictMode>
        <NursingAccessForm onSuccess={onSuccess} />
      </StrictMode>
    );
    expect(callAccount).toHaveBeenCalledExactlyOnceWith('signInWithRut', { warmup: true });
    expect(establishNursingSession).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: '111111111' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'Synthetic example 1' },
    });
    fireEvent.submit(screen.getByRole('form'));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
    pending.reject(new Error('Offline'));
    await Promise.resolve();
    expect(callAccount).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('requires matching passwords and clears secrets without opening a session', async () => {
    vi.mocked(establishNursingSession)
      .mockResolvedValueOnce({ requiresSetup: true, activationToken: 'internal-only' })
      .mockResolvedValueOnce({ awaitingApproval: true });
    const onSuccess = vi.fn();
    render(<NursingAccessForm onSuccess={onSuccess} />);
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: '11.111.111-1' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: '11111111' } });
    fireEvent.submit(screen.getByRole('form'));
    await screen.findByText('Primer ingreso: cambia tu clave');
    fireEvent.change(screen.getByLabelText('Elige tu clave personal'), {
      target: { value: 'Personal private phrase 1' },
    });
    fireEvent.change(screen.getByLabelText('Repite tu nueva clave'), {
      target: { value: 'different private phrase' },
    });
    fireEvent.submit(screen.getByRole('form'));
    expect(establishNursingSession).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText('Repite tu nueva clave'), {
      target: { value: 'Personal private phrase 1' },
    });
    fireEvent.change(screen.getByLabelText('Correo de recuperación'), {
      target: { value: 'nurse@example.invalid' },
    });
    fireEvent.submit(screen.getByRole('form'));
    await screen.findByText(/Registro guardado/);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(establishNursingSession).toHaveBeenCalledWith(
      'activateNursingAccount',
      {
        rut: '111111111',
        activationToken: 'internal-only',
        recoveryEmail: 'nurse@example.invalid',
        password: 'Personal private phrase 1',
      },
      expect.any(Function)
    );
    expect(screen.queryByLabelText('Elige tu clave personal')).toBeNull();
    expect(document.body.textContent).not.toContain('internal-only');
    fireEvent.click(screen.getByRole('button', { name: 'Volver al ingreso' }));
    expect(screen.getByLabelText('Usuario')).toHaveValue('');
    expect(screen.getByLabelText('Contraseña')).toHaveValue('');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
  it('does not duplicate an in-flight sign-in when submit is repeated', async () => {
    let finish!: () => void;
    vi.mocked(establishNursingSession).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    const onSuccess = vi.fn();
    render(<NursingAccessForm onSuccess={onSuccess} />);
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: '111111111' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'Synthetic example 1' },
    });
    const hint =
      'link[rel="preconnect"][href="https://identitytoolkit.googleapis.com"][crossorigin="anonymous"]';
    expect(document.head.querySelector(hint)).toBeNull();
    fireEvent.submit(screen.getByRole('form'));
    fireEvent.submit(screen.getByRole('form'));
    expect(document.head.querySelectorAll(hint)).toHaveLength(1);
    expect(establishNursingSession).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('Usuario')).toBeDisabled();
    expect(screen.getByRole('form')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Validando tu acceso');
    expect(onSuccess).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
    expect(document.head.querySelector(hint)).toBeNull();
    expect(screen.getByLabelText('Contraseña')).toHaveValue('');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows generic errors without granting a session or switching to Google automatically', async () => {
    vi.mocked(establishNursingSession).mockRejectedValue(new Error('private provider detail'));
    const onSuccess = vi.fn();
    render(<NursingAccessForm onSuccess={onSuccess} />);
    fireEvent.change(screen.getByLabelText('Usuario'), {
      target: { value: '11.111.111-1' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'bad-private-password' },
    });
    fireEvent.submit(screen.getByRole('form'));
    await screen.findByRole('alert');
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByRole('form')).toHaveAttribute('aria-busy', 'false');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Ingresar$/ })).toBeEnabled();
    expect(screen.getByLabelText('Contraseña')).toHaveValue('bad-private-password');
    expect(screen.queryByText(/private provider detail/)).not.toBeInTheDocument();
  });
  it('requires the previous password for a private change and clears all password fields afterwards', async () => {
    vi.mocked(establishNursingSession).mockResolvedValue(undefined);
    render(<MyAccountModal userLabel="Enfermera" isIndividualAccount onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Clave actual'), {
      target: { value: 'old private phrase' },
    });
    fireEvent.change(screen.getByLabelText('Nueva clave'), {
      target: { value: 'New private phrase 1' },
    });
    fireEvent.change(screen.getByLabelText('Repite la nueva clave'), {
      target: { value: 'New private phrase 1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar clave' }));
    await screen.findByText(/Clave cambiada/);
    expect(establishNursingSession).toHaveBeenCalledWith(
      'changeNursingPassword',
      {
        currentPassword: 'old private phrase',
        password: 'New private phrase 1',
      },
      expect.any(Function)
    );
    expect(screen.getByLabelText('Clave actual')).toHaveValue('');
    expect(screen.getByLabelText('Nueva clave')).toHaveValue('');
  });
  it('shows setup without granting a session and requires email and a personal password', async () => {
    vi.mocked(establishNursingSession).mockResolvedValueOnce({
      requiresSetup: true,
      activationToken: 'abcd1234-rest.secret',
    });
    const onSuccess = vi.fn();
    render(<NursingAccessForm onSuccess={onSuccess} />);
    fireEvent.change(screen.getByLabelText('Usuario'), {
      target: { value: '17.752.753-K' },
    });
    expect(screen.getByLabelText('Usuario')).toHaveValue('17752753k');
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: '17752753' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar contraseña' }));
    expect(screen.getByLabelText('Contraseña')).toHaveAttribute('type', 'text');
    fireEvent.submit(screen.getByRole('form'));
    await screen.findByText('Primer ingreso: cambia tu clave');
    expect(screen.queryByText('ABCD1234')).toBeNull();
    expect(document.body.textContent).not.toContain('rest.secret');
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Elige tu clave personal')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Elige tu clave personal')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Elige tu clave personal'), {
      target: { value: 'Clave1' },
    });
    fireEvent.change(screen.getByLabelText('Repite tu nueva clave'), {
      target: { value: 'Clave1' },
    });
    fireEvent.change(screen.getByLabelText('Correo de recuperación'), {
      target: { value: 'nurse@example.invalid' },
    });
    vi.mocked(establishNursingSession).mockResolvedValueOnce({ awaitingApproval: true });
    fireEvent.submit(screen.getByRole('form'));
    await screen.findByText(/Tu solicitud no vence/);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(establishNursingSession).toHaveBeenLastCalledWith(
      'activateNursingAccount',
      {
        rut: '17752753k',
        password: 'Clave1',
        activationToken: 'abcd1234-rest.secret',
        recoveryEmail: 'nurse@example.invalid',
      },
      expect.any(Function)
    );
  });
  it('requests a code without disclosing a mailbox and resets only with the server challenge', async () => {
    vi.mocked(callAccount).mockResolvedValue({ challengeId: 'opaque-challenge' });
    vi.mocked(establishNursingSession).mockResolvedValue(undefined);
    const onSuccess = vi.fn();
    render(<NursingAccessForm onSuccess={onSuccess} />);
    fireEvent.click(screen.getByRole('button', { name: 'Olvidé mi contraseña' }));
    fireEvent.change(screen.getByLabelText('Usuario'), {
      target: { value: '111111111' },
    });
    fireEvent.submit(screen.getByRole('form'));
    await screen.findByLabelText('Código de recuperación');
    expect(onSuccess).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Código de recuperación'), {
      target: { value: '12345678' },
    });
    fireEvent.change(screen.getByLabelText('Elige tu clave personal'), {
      target: { value: 'Nueva1' },
    });
    fireEvent.change(screen.getByLabelText('Repite tu nueva clave'), {
      target: { value: 'Nueva1' },
    });
    fireEvent.submit(screen.getByRole('form'));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
    expect(establishNursingSession).toHaveBeenLastCalledWith(
      'resetNursingPassword',
      {
        rut: '111111111',
        password: 'Nueva1',
        code: '12345678',
        challengeId: 'opaque-challenge',
      },
      expect.any(Function)
    );
  });
});
