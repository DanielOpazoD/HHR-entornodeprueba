// @vitest-environment jsdom
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HandoffExtensionConnection } from '@/app-shell/runtime/HandoffExtensionConnection';
import { useAppState } from '@/hooks/useAppState';
import type { AuthContextType } from '@/context/AuthContext';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';

const register = vi.hoisted(() => vi.fn());
vi.mock('@/app-shell/runtime/nursingHandoffConnectionService', () => ({
  connectNursingHandoff: vi.fn(),
  registerNursingHandoffDevice: register,
}));

const requestId = '11111111-1111-4111-a111-111111111111';
const deviceId = '22222222-2222-4222-8222-222222222222';
const challenge = 'a'.repeat(64);
const path = '/conectar-entrega-turno';
const fragment = new URLSearchParams({ requestId, deviceId, challenge, registerDevice: '1' });
const auth = {
  isAuthorizedSession: true,
  role: 'admin',
  authorizedUser: { uid: 'demo', displayName: 'Prueba' },
} as AuthContextType;

beforeEach(() => {
  vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockReturnValue({ uid: 'demo' } as never);
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  register.mockClear();
});

afterEach(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  vi.restoreAllMocks();
  history.replaceState({}, '', '/');
});

it('keeps the registration after sign-in while the census loads ahead of the lazy dialog', async () => {
  history.replaceState({}, '', path + '#' + fragment);
  const notify = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  const app = renderHook(({ date }) => useAppState({ date }), {
    initialProps: { date: '2026-12-12' },
  });
  app.rerender({ date: '2026-12-13' });
  expect(location.pathname).toBe(path);
  expect(location.hash).toBe('#' + fragment);
  render(<HandoffExtensionConnection auth={auth} />);
  expect(register).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Registrar equipo' }));
  await waitFor(() => expect(register).toHaveBeenCalledWith(deviceId, challenge));
  expect(notify).toHaveBeenCalledWith(
    { type: 'HHR_NURSING_HANDOFF_LINK_RESULT', requestId, registered: true },
    location.origin
  );
  expect(location.hash).toBe('');
  app.rerender({ date: '2026-12-14' });
  expect(location.pathname).toBe('/census');
});

it('does not block normal navigation for an invalid link', () => {
  history.replaceState({}, '', path + '#requestId=invalid');
  renderHook(() => useAppState());
  expect(location.pathname).toBe('/census');
});

it('clears the pending request on cancellation without granting access', () => {
  history.replaceState({}, '', path + '#' + fragment);
  const notify = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  render(<HandoffExtensionConnection auth={{ ...auth, isAuthorizedSession: false }} />);
  expect(screen.queryByRole('button', { name: 'Registrar equipo' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(register).not.toHaveBeenCalled();
  expect(location.hash).toBe('');
  expect(notify).toHaveBeenCalledWith(
    { type: 'HHR_NURSING_HANDOFF_LINK_RESULT', requestId },
    location.origin
  );
});
