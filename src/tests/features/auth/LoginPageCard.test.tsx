// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LoginPageCard } from '@/features/auth/components/LoginPageCard';
import { AUTH_UI_COPY } from '@/services/auth/authUiCopy';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { callAccount, establishNursingSession } from '@/services/auth/nursingAccountService';
import { markRecentInactivityLogout } from '@/services/auth/authLogoutState';
import { createTestUIValue, createUIRender } from '@/tests/support/uiTestContext';

const mockConfirm = vi.fn();
vi.mock('@/services/auth/nursingAccountService', () => ({
  callAccount: vi.fn().mockResolvedValue(null),
  establishNursingSession: vi.fn(),
  accountErrorMessage: () => 'No se pudo ingresar.',
}));

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const render = createUIRender(createTestUIValue({ confirm: mockConfirm }));

describe('LoginPageCard', () => {
  const identityProps = {
    isDayGradient: true,
    isAnyLoading: false,
    isGoogleLoading: false,
    error: null,
    errorCode: null,
    onGoogleSignIn: vi.fn(),
  };

  it('lets Moa explain automatic logout once, without raising an access error', () => {
    markRecentInactivityLogout();
    const { unmount } = render(
      <LoginPageCard {...identityProps} onIndividualLoginSuccess={vi.fn()} />
    );
    const notice = screen.getByRole('status', { name: 'Mensaje de Moa' });
    expect(notice).toHaveTextContent('60 minutos sin actividad');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ingresar' })).toBeEnabled();
    fireEvent.click(screen.getByTestId('login-google-button'));
    expect(notice).not.toBeInTheDocument();
    unmount();
    render(<LoginPageCard {...identityProps} />);
    expect(screen.queryByRole('status', { name: 'Mensaje de Moa' })).toBeNull();
  });

  it('replaces Moa with the form feedback when a RUT login fails', async () => {
    markRecentInactivityLogout();
    render(<LoginPageCard {...identityProps} onIndividualLoginSuccess={vi.fn()} />);
    const notice = screen.getByRole('status', { name: 'Mensaje de Moa' });
    vi.mocked(establishNursingSession).mockRejectedValueOnce(new Error('Denied'));
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: '111111111' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'Synthetic example 1' },
    });
    fireEvent.submit(screen.getByRole('form'));
    expect(await screen.findByText('No se pudo ingresar.')).toBeVisible();
    expect(notice).not.toBeInTheDocument();
  });

  it('keeps real sign-in errors distinct from the inactivity message', () => {
    markRecentInactivityLogout();
    render(
      <LoginPageCard {...identityProps} error="Acceso denegado" errorCode="auth/access-denied" />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Acceso denegado');
    expect(screen.queryByRole('status', { name: 'Mensaje de Moa' })).toBeNull();
  });

  it('shows username, password and recovery immediately while Google stays a separate action', async () => {
    vi.stubEnv('VITE_GOOGLE_SIGN_IN_CLIENT_ID', '');
    const signIn = vi.fn();
    const { rerender } = render(
      <LoginPageCard
        {...identityProps}
        onGoogleSignIn={signIn}
        onIndividualLoginSuccess={vi.fn()}
      />
    );
    expect(screen.getByRole('form')).toBeVisible();
    expect(screen.getByLabelText('Usuario')).toHaveAttribute('autocomplete', 'off');
    expect(screen.getByRole('form')).toHaveAttribute('autocomplete', 'off');
    expect(screen.getByLabelText('Contraseña')).toHaveAttribute('autocomplete', 'off');
    expect(screen.getByLabelText('Contraseña')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: /^Ingresar$/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Olvidé mi contraseña' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Primer ingreso' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /activar cuenta/ })).not.toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar contraseña' }));
    expect(screen.getByLabelText('Contraseña')).toHaveAttribute('type', 'text');
    rerender(
      <LoginPageCard
        {...identityProps}
        isAnyLoading
        isGoogleLoading
        onIndividualLoginSuccess={vi.fn()}
      />
    );
    expect(screen.getByLabelText('Usuario')).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Ingresar$/ })).toBeDisabled();
  });

  it('explains first entry without asking for a code', () => {
    vi.stubEnv('VITE_GOOGLE_SIGN_IN_CLIENT_ID', '');
    render(<LoginPageCard {...identityProps} onIndividualLoginSuccess={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Primer ingreso' }));
    expect(screen.getByText(/RUT sin dígito verificador como contraseña/)).toBeVisible();
    expect(screen.getByText(/avisa en persona/)).toBeVisible();
    expect(screen.queryByText(/código de activación/i)).toBeNull();
  });

  it('renders a single lazy Google button without injecting GSI scripts even when OAuth client ID is configured', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_GOOGLE_SIGN_IN_CLIENT_ID', 'test-client');
    const signIn = vi.fn();
    render(<LoginPageCard {...identityProps} onGoogleSignIn={signIn} />);

    expect(screen.getAllByTestId('login-google-button')).toHaveLength(1);
    expect(screen.queryByTestId('google-identity-sign-in')).not.toBeInTheDocument();
    expect(document.getElementById('google-identity-services')).toBeNull();
    expect(signIn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('login-google-button'));
    expect(signIn).toHaveBeenCalledOnce();
  });

  it('retains a single working Google button when OAuth is not configured', () => {
    vi.stubEnv('VITE_GOOGLE_SIGN_IN_CLIENT_ID', '');
    render(<LoginPageCard {...identityProps} />);
    expect(screen.getAllByTestId('login-google-button')).toHaveLength(1);
    expect(screen.queryByTestId('google-identity-sign-in')).not.toBeInTheDocument();
  });
  it('reloads the application after confirmation without invoking local maintenance', async () => {
    mockConfirm.mockResolvedValueOnce(true);
    const reload = vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
    window.localStorage.setItem('hhr_unconfirmed_work', 'keep');
    window.sessionStorage.setItem('hhr_session_note', 'keep');
    render(<LoginPageCard {...identityProps} />);

    fireEvent.click(screen.getByText('Ayuda de acceso'));
    fireEvent.click(screen.getByTestId('login-reload-button'));

    expect(mockConfirm).toHaveBeenCalledWith({
      title: AUTH_UI_COPY.reloadApplicationAction,
      message: AUTH_UI_COPY.reloadApplicationConfirm,
      confirmText: AUTH_UI_COPY.reloadApplicationAction,
      cancelText: 'Volver',
      variant: 'info',
    });
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(window.localStorage.getItem('hhr_unconfirmed_work')).toBe('keep');
    expect(window.sessionStorage.getItem('hhr_session_note')).toBe('keep');
  });

  it('blocks RUT and Google while confirming reload and preserves inputs and errors on cancellation', async () => {
    vi.stubEnv('VITE_GOOGLE_SIGN_IN_CLIENT_ID', '');
    const confirmation = Promise.withResolvers<boolean>();
    mockConfirm.mockReturnValueOnce(confirmation.promise);
    const reload = vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
    const signIn = vi.fn();
    render(
      <LoginPageCard
        {...identityProps}
        onIndividualLoginSuccess={vi.fn()}
        onGoogleSignIn={signIn}
        error="Existing access issue"
        errorCode="auth/role-validation-unavailable"
        canRetryGoogleSignIn
      />
    );
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: '111111111' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'Synthetic example 1' },
    });
    fireEvent.click(screen.getByText('Ayuda de acceso'));
    fireEvent.click(screen.getByTestId('login-reload-button'));
    expect(screen.getByLabelText('Usuario')).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Ingresar$/ })).toBeDisabled();
    expect(screen.getByTestId('login-google-button')).toBeDisabled();
    expect(screen.getByTestId('login-retry-button')).toBeDisabled();
    fireEvent.submit(screen.getByRole('form'));
    fireEvent.click(screen.getByTestId('login-google-button'));
    fireEvent.click(screen.getByTestId('login-retry-button'));
    expect(callAccount).toHaveBeenCalledExactlyOnceWith('signInWithRut', { warmup: true });
    expect(establishNursingSession).not.toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
    confirmation.resolve(false);
    await waitFor(() => expect(screen.getByLabelText('Usuario')).toBeEnabled());
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Usuario')).toHaveValue('111111111');
    expect(screen.getByLabelText('Contraseña')).toHaveValue('Synthetic example 1');
    expect(screen.getByTestId('login-error-alert')).toHaveTextContent('Existing access issue');
  });

  it('shows a safe reload error and unlocks entry if navigation cannot start', async () => {
    vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementationOnce(() => {
      throw new Error('private navigation detail');
    });
    mockConfirm.mockResolvedValueOnce(true);
    render(<LoginPageCard {...identityProps} onIndividualLoginSuccess={vi.fn()} />);
    fireEvent.click(screen.getByText('Ayuda de acceso'));
    fireEvent.click(screen.getByTestId('login-reload-button'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo recargar');
    expect(screen.queryByText('private navigation detail')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Usuario')).toBeEnabled();
    expect(screen.getByRole('button', { name: /^Ingresar$/ })).toBeEnabled();
  });

  it('does not offer reload while an authentication request is already running', () => {
    render(<LoginPageCard {...identityProps} isAnyLoading />);
    fireEvent.click(screen.getByText('Ayuda de acceso'));
    expect(screen.getByTestId('login-reload-button')).toBeDisabled();
  });

  it('shows an explicit pending state while Google popup login is in progress', () => {
    render(
      <LoginPageCard
        isDayGradient
        isAnyLoading
        isGoogleLoading
        error={null}
        errorCode={null}
        canRetryGoogleSignIn={false}
        onGoogleSignIn={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Conectando con Google...' })).toBeDisabled();
    expect(screen.getAllByText(AUTH_UI_COPY.popupPendingTitle)).toHaveLength(1);
    expect(screen.getByTestId('login-google-pending')).toHaveTextContent(
      AUTH_UI_COPY.popupPendingHint
    );
  });

  it('offers a retry action when access validation fails temporarily', () => {
    const onGoogleSignIn = vi.fn();

    render(
      <LoginPageCard
        isDayGradient
        isAnyLoading={false}
        isGoogleLoading={false}
        error="No se pudo validar tu acceso en este momento. Intenta nuevamente en unos segundos."
        errorCode="auth/role-validation-unavailable"
        canRetryGoogleSignIn
        onGoogleSignIn={onGoogleSignIn}
      />
    );

    fireEvent.click(screen.getByTestId('login-retry-button'));

    expect(screen.getByText(AUTH_UI_COPY.roleValidationRetryHint)).toBeInTheDocument();
    expect(onGoogleSignIn).toHaveBeenCalledTimes(1);
  });
});
