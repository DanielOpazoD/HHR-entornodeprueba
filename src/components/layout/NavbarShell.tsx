import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { NavbarTabs } from './NavbarTabs';
import { UserMenu } from './UserMenu';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { getVisibleAppModules } from '@/shared/access/operationalAccessPolicy';
import { ModuleType } from '@/constants/navigationConfig';
import type { UserAvatarActions } from './UserAvatarPanel';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

interface NavbarMenuProps {
  currentModule: ModuleType;
  setModule: (mod: ModuleType) => void;
}

/**
 * Hospital Hanga Roa brand home button.
 * Returns directly to the daily census; clinical tools live under the census «⋯» menu and
 * administrative/management views live inside the unified «Administración» workspace.
 */
export const NavbarMenu: React.FC<NavbarMenuProps> = ({ currentModule, setModule }) => (
  <div className="relative shrink-0">
    <button
      type="button"
      data-testid="navbar-brand-trigger"
      onClick={() => {
        if (currentModule !== 'CENSUS') {
          React.startTransition(() => {
            setModule('CENSUS');
          });
        }
      }}
      title="Ir al Censo Diario"
      className="hhr-navbar-brand flex items-center gap-2 rounded-lg px-1.5 py-0.5 transition-colors duration-150 hover:bg-white/[0.08] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:px-2"
    >
      <div className="rounded-lg bg-white/[0.1] p-1 ring-1 ring-white/[0.08]">
        <img src="/images/logos/logo_HHR.svg" alt="HHR" className="h-6 w-6 object-contain" />
      </div>
      <span className="sr-only font-display font-semibold leading-tight tracking-tight text-white/95 xl:not-sr-only xl:text-[13px]">
        Hospital Hanga Roa
      </span>
    </button>
  </div>
);

type ViewMode = 'REGISTER' | 'ANALYTICS';

export interface NavbarShellProps {
  currentModule: ModuleType;
  setModule: (mod: ModuleType) => void;
  censusViewMode: ViewMode;
  setCensusViewMode: (mode: ViewMode) => void;
  userEmail?: string | null;
  onLogout?: () => void;
  isFirebaseConnected?: boolean;
  onPrefetchModule?: (mod: ModuleType) => void;
  runtimeIndicatorSlot?: React.ReactNode;
  helpSlot?: React.ReactNode;
  avatarUrl?: string | null;
  avatarActions?: UserAvatarActions;
  signatureUid?: string;
}

const DefaultRuntimeIndicatorPlaceholder = () => (
  <div className="hidden sm:flex items-center gap-3 invisible" aria-hidden="true">
    <div className="h-8 w-[88px] rounded-full" />
    <div className="h-8 w-[58px] rounded-full" />
  </div>
);

/**
 * Lightweight navigation bar chrome shared between pre-login bootstrap and the
 * full authenticated `Navbar`, keeping sync/avatar/Moa runtime hooks out of
 * the bootstrap startup chunk.
 */
export const NavbarShell: React.FC<NavbarShellProps> = React.memo(function NavbarShell({
  currentModule,
  setModule,
  censusViewMode,
  setCensusViewMode,
  userEmail,
  onLogout,
  isFirebaseConnected,
  onPrefetchModule,
  runtimeIndicatorSlot,
  helpSlot,
  avatarUrl = null,
  avatarActions,
  signatureUid,
}) {
  const { currentUser, role, remoteSyncStatus } = useAuth();
  const visibleModules = getVisibleAppModules(role);

  const handleModuleChange = (mod: ModuleType) => {
    // Keep the current screen mounted while a lazy module finishes resolving
    // so React 19 does not fall back to `<ViewLoader />` and hold reveal 300 ms.
    React.startTransition(() => {
      setModule(mod);
      if (mod === 'CENSUS') {
        setCensusViewMode('REGISTER');
      }
    });
  };

  return (
    <nav
      data-app-top-bar
      aria-label="Navegación principal HHR"
      className="hhr-navbar text-white sticky top-0 print:hidden flex items-center border-b border-white/10"
      style={{ transform: 'translateZ(0)', zIndex: LAYER_Z_INDEX.navbar }}
    >
      <div className="hhr-navbar-inner w-full mx-auto px-3 sm:px-5 flex flex-nowrap min-w-0 gap-2 sm:gap-4 justify-between items-center">
        {/* Brand Home Button */}
        <NavbarMenu currentModule={currentModule} setModule={handleModuleChange} />

        {/* Main Navigation Tabs */}
        <NavbarTabs
          currentModule={currentModule}
          onModuleChange={handleModuleChange}
          visibleModules={visibleModules}
          censusViewMode={censusViewMode}
          setCensusViewMode={setCensusViewMode}
          onPrefetchModule={onPrefetchModule}
        />

        {/* Status Indicators & User Menu */}
        <div className="hhr-navbar-utilities flex shrink-0 items-center gap-2 sm:gap-3 py-1 ml-auto">
          {runtimeIndicatorSlot ?? <DefaultRuntimeIndicatorPlaceholder />}
          {helpSlot}

          {userEmail && onLogout && (
            <UserMenu
              userEmail={userEmail}
              displayName={currentUser?.displayName}
              identityPending={currentUser?.uid === BOOTSTRAP_PLACEHOLDER_UID}
              isIndividualAccount={currentUser?.uid.startsWith('hhrn_')}
              role={role}
              isFirebaseConnected={isFirebaseConnected}
              remoteSyncStatus={remoteSyncStatus}
              avatarUrl={avatarUrl}
              avatarActions={avatarActions}
              signatureUid={signatureUid}
              onLogout={onLogout}
            />
          )}
        </div>
      </div>
    </nav>
  );
});
