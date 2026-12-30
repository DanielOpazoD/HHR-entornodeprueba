/**
 * UserMenu - User profile dropdown component
 * Extracted from Navbar.tsx for better maintainability.
 */

import React, { lazy, Suspense, useRef, useState } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
// «Mi cuenta» is its own chunk: the menu (and logout) never waits for photo, signature or password code.
const MyAccountModal = lazyWithRetry(() => import('./MyAccountModal'));
import { GlobalErrorBoundary } from '@/components/shared/GlobalErrorBoundary';
import { getMinimizedFormCount } from '@/components/shared/MinimizedFormDock';
import { useOptionalUI } from '@/context/UIContext';
// UserMenuPanel intentionally stays on raw lazy() behind GlobalErrorBoundary fallbackComponent={logoutFallback}
// so nurses on shared workstations can always sign out even if the menu chunk fails.
const UserMenuPanel = lazy(() => import('./UserMenuPanel'));
import type { UserRole } from '@/types/authRoleTypes';
import type { AuthContextType } from '@/context/AuthContext';
import { getRoleDisplayLabel } from '@/shared/access/operationalAccessPolicy';
import { useDropdownMenu } from '@/hooks/useDropdownMenu';
import type { UserAvatarActions } from './UserAvatarPanel';

interface UserMenuProps {
  userEmail: string;
  displayName?: string | null;
  /** The loading chrome has no confirmed account yet: show nobody rather than a placeholder. */
  identityPending?: boolean;
  isIndividualAccount?: boolean;
  role: UserRole;
  isFirebaseConnected?: boolean;
  remoteSyncStatus?: AuthContextType['remoteSyncStatus'];
  avatarUrl?: string | null;
  /** With them «Mi cuenta» lets the person change their photo. */
  avatarActions?: UserAvatarActions;
  /** The signed-in person's uid; with it «Mi cuenta» offers their own signature. */
  signatureUid?: string;
  onLogout: () => void | Promise<void>;
}

export const UserMenu: React.FC<UserMenuProps> = ({
  userEmail,
  displayName,
  identityPending = false,
  isIndividualAccount = false,
  role,
  isFirebaseConnected = false,
  remoteSyncStatus,
  avatarUrl,
  avatarActions,
  signatureUid,
  onLogout,
}) => {
  const ui = useOptionalUI();
  const [accountOpen, setAccountOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const logoutInFlightRef = useRef(false);
  const hasAccountSettings = Boolean(avatarActions || signatureUid || isIndividualAccount);
  const { isOpen, menuRef, toggle, close } = useDropdownMenu();
  const roleLabel = getRoleDisplayLabel(role);
  const connectionLabel =
    remoteSyncStatus === 'local_only'
      ? 'Local'
      : remoteSyncStatus === 'bootstrapping'
        ? 'Conectando'
        : isFirebaseConnected
          ? 'En línea'
          : 'Sin conexión';
  const connectionTone: 'ready' | 'pending' | 'offline' =
    remoteSyncStatus === 'local_only' || remoteSyncStatus === 'bootstrapping'
      ? 'pending'
      : remoteSyncStatus
        ? remoteSyncStatus === 'ready'
          ? 'ready'
          : 'offline'
        : isFirebaseConnected
          ? 'ready'
          : 'offline';
  const userLabel = isIndividualAccount ? displayName || 'Enfermería' : userEmail;
  const userInitial = identityPending ? '' : userLabel.charAt(0);
  const requestLogout = async () => {
    if (loggingOut || logoutInFlightRef.current) return;
    logoutInFlightRef.current = true;
    try {
      const minimizedCount = getMinimizedFormCount();
      if (minimizedCount > 0 && ui?.confirm) {
        close();
        const confirmed = await ui.confirm({
          title:
            minimizedCount === 1
              ? 'Hay 1 formulario minimizado'
              : `Hay ${minimizedCount} formularios minimizados`,
          message:
            minimizedCount === 1
              ? 'Tienes un formulario minimizado en pantalla. Si cierras sesión ahora podrías perder los cambios pendientes.'
              : `Tienes ${minimizedCount} formularios minimizados en pantalla. Si cierras sesión ahora podrías perder los cambios pendientes.`,
          confirmText: 'Cerrar sesión',
          cancelText: 'Volver al censo',
          variant: 'danger',
        });
        if (!confirmed) {
          return;
        }
      }
      setLoggingOut(true);
      const pending = onLogout();
      if (pending) await pending;
      close();
    } finally {
      logoutInFlightRef.current = false;
      setLoggingOut(false);
    }
  };

  const logoutFallback = (
    <button
      className="absolute right-0 top-full mt-2 rounded-lg bg-white px-4 py-3 text-sm text-red-600 shadow-lg"
      disabled={loggingOut}
      onClick={() => void requestLogout()}
    >
      {loggingOut ? 'Guardando…' : 'Cerrar sesión'}
    </button>
  );

  return (
    <div className="relative flex items-center gap-2" ref={menuRef}>
      {accountOpen && hasAccountSettings && (
        <Suspense fallback={null}>
          <MyAccountModal
            key={signatureUid ?? 'account'}
            userLabel={userLabel}
            avatarUrl={avatarUrl}
            avatarActions={avatarActions}
            signatureUid={signatureUid}
            isIndividualAccount={isIndividualAccount}
            onClose={() => setAccountOpen(false)}
          />
        </Suspense>
      )}
      {!identityPending && (
        <span
          className="hidden max-w-[10rem] truncate text-xs font-medium text-white lg:block"
          data-testid="active-account-name"
        >
          {userLabel}
        </span>
      )}
      <button
        onClick={toggle}
        aria-expanded={isOpen}
        className="relative w-8 h-8 overflow-hidden rounded-full bg-white/[0.16] border border-white/[0.12] flex items-center justify-center text-white/90 font-semibold text-sm uppercase"
        title={userLabel}
        aria-label={`Usuario ${userLabel}. Rol ${roleLabel}. Firebase ${connectionLabel}`}
        data-testid="authenticated-user-menu-button"
      >
        <span
          className="flex h-full w-full items-center justify-center"
          data-testid="user-avatar-initial-fallback"
        >
          {userInitial}
        </span>
        {avatarUrl && (
          <img
            src={avatarUrl}
            alt={`Foto de perfil de ${userLabel}`}
            className="absolute inset-0 h-full w-full rounded-full object-cover"
            loading="eager"
            decoding="async"
            draggable={false}
          />
        )}
      </button>

      {isOpen && (
        <GlobalErrorBoundary fallbackComponent={logoutFallback}>
          <Suspense fallback={null}>
            <UserMenuPanel
              userLabel={userLabel}
              userInitial={userInitial}
              roleLabel={roleLabel}
              connectionLabel={connectionLabel}
              connectionTone={connectionTone}
              avatarUrl={avatarUrl}
              onOpenAccount={hasAccountSettings ? () => setAccountOpen(true) : undefined}
              onLogout={() => void requestLogout()}
              loggingOut={loggingOut}
              close={close}
            />
          </Suspense>
        </GlobalErrorBoundary>
      )}
    </div>
  );
};
