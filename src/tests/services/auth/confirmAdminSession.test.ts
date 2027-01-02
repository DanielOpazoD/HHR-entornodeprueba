import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { confirmAdminSession } from '@/features/admin/services/confirmAdminSession';

const mocks = vi.hoisted(() => ({ current: vi.fn(), password: vi.fn(), popup: vi.fn() }));
vi.mock('firebase/auth', () => ({
  EmailAuthProvider: { credential: (email: string, password: string) => ({ email, password }) },
  GoogleAuthProvider: class {},
  reauthenticateWithCredential: mocks.password,
  reauthenticateWithPopup: mocks.popup,
}));
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockImplementation(
    () => mocks.current() as User | null
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});
it('reconfirms a RUT session using its existing Firebase identity', async () => {
  const user = { uid: 'hhrn_synthetic', email: 'test@example.invalid' };
  mocks.current.mockReturnValue(user);
  await confirmAdminSession(user.uid, 'synthetic');
  expect(mocks.password).toHaveBeenCalledWith(user, { email: user.email, password: 'synthetic' });
  expect(mocks.popup).not.toHaveBeenCalled();
});
it('uses the Google popup for the legacy administrator', async () => {
  const user = { uid: 'google', email: 'test@example.invalid' };
  mocks.current.mockReturnValue(user);
  await confirmAdminSession(user.uid, '');
  expect(mocks.popup).toHaveBeenCalledWith(user, expect.anything());
  expect(mocks.password).not.toHaveBeenCalled();
});
it('does not reconfirm a replacement identity on a shared device', async () => {
  mocks.current.mockReturnValue({ uid: 'other', email: 'other@example.invalid' });
  await expect(confirmAdminSession('hhrn_synthetic', 'synthetic')).rejects.toThrow();
  expect(mocks.password).not.toHaveBeenCalled();
  expect(mocks.popup).not.toHaveBeenCalled();
});
