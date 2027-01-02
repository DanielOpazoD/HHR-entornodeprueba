// @vitest-environment jsdom
import React from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Navbar } from '@/components/layout/Navbar';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { UIProvider } from '@/context/UIContext';
import { useCurrentSignatureUid } from '@/hooks/useUserSignatureImage';
import { canUsePersonalSignature } from '@/shared/access/operationalAccessPolicy';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import type { UserRole } from '@/types/authRoleTypes';
import {
  createAuthRender,
  createAuthRenderHook,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';

vi.unmock('@/context/AuthContext');

const moa = vi.hoisted(() => vi.fn<() => null>(() => null));
const userMenu = vi.hoisted(() => vi.fn<(props: { signatureUid?: string }) => null>(() => null));

vi.mock('@/components/layout/UserMenu', () => ({ UserMenu: userMenu }));
vi.mock('@/components/layout/navbar/MoaHelpButton', () => ({ MoaHelpButton: moa }));

const savedDailyRecord = createCensusTestDailyRecordValue({
  overrides: { syncStatus: 'saved', lastSyncTime: new Date() },
});

const NavbarProviders = ({ children }: { children: React.ReactNode }) => (
  <UIProvider>
    <DailyRecordProvider value={savedDailyRecord}>{children}</DailyRecordProvider>
  </UIProvider>
);

const baseProps = {
  currentModule: 'CENSUS',
  setModule: vi.fn(),
  censusViewMode: 'REGISTER',
  setCensusViewMode: vi.fn(),
} as const;

const authFor = (role: UserRole, uid: string) =>
  createTestAuthValue({
    role,
    currentUser: createTestAuthUser({ uid, displayName: 'Sintética' }),
  });

const renderNavbarAs = (role: UserRole, uid: string) => {
  const render = createAuthRender(authFor(role, uid), NavbarProviders);
  render(
    <Navbar
      {...baseProps}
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

afterEach(() => {
  vi.restoreAllMocks();
  moa.mockReset();
});

describe('Navbar sync status and Moa recovery', () => {
  const renderAdmin = createAuthRender(createTestAuthValue({ role: 'admin' }), NavbarProviders);

  it('muestra Sin red una sola vez y recupera Guardado en el mismo espacio al reconectar', () => {
    const { rerender } = renderAdmin(<Navbar {...baseProps} isFirebaseConnected={false} />);
    expect(screen.getAllByText('Sin red')).toHaveLength(1);
    expect(screen.queryByText('Guardado')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Sin red/ }));
    expect(screen.getByRole('region')).toBeVisible();
    rerender(<Navbar {...baseProps} isFirebaseConnected />);
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByText('Guardado')).toBeVisible();
    expect(screen.queryByText('Sin red')).toBeNull();
  });

  it('recarga una vez desde la recuperación explícita de Moa sin confirmación nativa', () => {
    moa.mockImplementation(() => {
      throw new Error('Fallo sintético');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reload = vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
    const confirm = vi.spyOn(defaultBrowserWindowRuntime, 'confirm').mockReturnValue(false);
    renderAdmin(<Navbar {...baseProps} isFirebaseConnected />);
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Recargar aplicación para recuperar Moa/ }));
    expect(reload).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
  });
});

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
