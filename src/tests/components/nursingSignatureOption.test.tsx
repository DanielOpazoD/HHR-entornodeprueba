// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Navbar } from '@/components/layout/Navbar';
import { UIProvider } from '@/context/UIContext';
import { useCurrentSignatureUid } from '@/hooks/useUserSignatureImage';
import { canUsePersonalSignature } from '@/shared/access/operationalAccessPolicy';
import type { UserRole } from '@/types/authRoleTypes';
import {
  createAuthRender,
  createAuthRenderHook,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';

const userMenu = vi.hoisted(() => vi.fn<(props: { signatureUid?: string }) => null>(() => null));

vi.unmock('@/context/AuthContext');

vi.mock('@/components/layout/NavbarMenu', () => ({ NavbarMenu: () => null }));
vi.mock('@/components/layout/NavbarTabs', () => ({ NavbarTabs: () => null }));
vi.mock('@/components/layout/UserMenu', () => ({ UserMenu: userMenu }));
vi.mock('@/components/layout/navbar/MoaHelpButton', () => ({ MoaHelpButton: () => null }));
vi.mock('@/hooks/useDeferredStartupReady', () => ({ useOnlineStartupReady: () => true }));
vi.mock('@/hooks/useDatabaseFallbackStatus', () => ({ useDatabaseFallbackStatus: () => false }));
vi.mock('@/hooks/useUserAvatarProfile', () => ({
  useUserAvatarProfile: () => ({ avatarUrl: null, avatarActions: undefined }),
}));
vi.mock('@/hooks/useSyncQueueAlertCounts', () => ({
  useSyncQueueAlertCounts: () => ({ failed: 0, conflict: 0 }),
}));
vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordStatus: () => ({ syncStatus: 'saved', lastSyncTime: new Date() }),
}));

const authFor = (role: UserRole, uid: string) =>
  createTestAuthValue({
    role,
    currentUser: createTestAuthUser({ uid, displayName: 'Sintética' }),
  });

const renderNavbarAs = (role: UserRole, uid: string) => {
  const render = createAuthRender(authFor(role, uid), UIProvider);
  render(
    <Navbar
      currentModule="CENSUS"
      setModule={vi.fn()}
      censusViewMode="REGISTER"
      setCensusViewMode={vi.fn()}
      userEmail="sintetica@accounts.hhr.invalid"
      onLogout={vi.fn()}
      isFirebaseConnected
    />
  );
  return userMenu.mock.lastCall?.[0].signatureUid;
};

const signingUidAs = (role: UserRole, uid: string) => {
  const renderHook = createAuthRenderHook(authFor(role, uid));
  return renderHook(() => useCurrentSignatureUid()).result.current;
};

describe('Firma y timbre según perfil', () => {
  beforeEach(() => {
    userMenu.mockClear();
  });

  it('solo los perfiles de enfermería quedan sin firma y timbre personal', () => {
    expect(canUsePersonalSignature('nurse_hospital')).toBe(false);
    for (const role of ['admin', 'doctor_urgency', 'doctor_specialist', 'editor', 'viewer']) {
      expect(canUsePersonalSignature(role)).toBe(true);
    }
    expect(canUsePersonalSignature(undefined)).toBe(true);
  });

  it('no ofrece «Firma y timbre» en Mi cuenta a enfermería', () => {
    expect(renderNavbarAs('nurse_hospital', 'hhrn_sintetica')).toBeUndefined();
  });

  it('mantiene «Firma y timbre» en Mi cuenta para quienes firman solicitudes', () => {
    expect(renderNavbarAs('doctor_urgency', 'uid-medico')).toBe('uid-medico');
    expect(renderNavbarAs('admin', 'uid-admin')).toBe('uid-admin');
  });

  it('no asocia firma ni timbre guardados a los documentos que abre enfermería', () => {
    expect(signingUidAs('nurse_hospital', 'hhrn_sintetica')).toBeNull();
    expect(signingUidAs('doctor_specialist', 'uid-medico')).toBe('uid-medico');
  });
});
