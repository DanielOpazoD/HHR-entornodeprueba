/**
 * Navbar - Main navigation bar component
 * Refactored to use smaller, specialized sub-components.
 */

import React, { useRef } from 'react';
import { BellRing, CircleHelp } from 'lucide-react';
import { ErrorBoundary } from 'react-error-boundary';
import { reloadMoaHelp } from './navbar/moaHelpRecovery';
import { useAuth } from '@/context/AuthContext';
import { NavbarMenu } from './NavbarMenu';
import { NavbarTabs } from './NavbarTabs';
import { UserMenu } from './UserMenu';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { SyncStatusIndicator } from './SyncStatusIndicator';
import { getVisibleAppModules } from '@/shared/access/operationalAccessPolicy';
import { useUserAvatarProfile } from '@/hooks/useUserAvatarProfile';
import { useOnlineStartupReady } from '@/hooks/useDeferredStartupReady';
import { usePostRemoteStartupReady } from '@/context/PostRemoteStartupContext';
import { useNotification } from '@/context/UIContext';

import { ModuleType } from '@/constants/navigationConfig';
import { MoaHelpButton } from './navbar/MoaHelpButton';
import type { UserAvatarActions } from './UserAvatarPanel';

type ViewMode = 'REGISTER' | 'ANALYTICS';

export const ReminderBadgeFallback = () => (
  <div
    className="relative flex h-8 w-[58px] items-center justify-center gap-1.5 rounded-full border border-white/10 bg-white/10 px-0 py-0 text-white/70"
    aria-label="Avisos cargando"
    aria-busy="true"
    role="status"
  >
    <BellRing size={14} aria-hidden="true" />
    <span className="w-5 rounded-full bg-white/10 px-0 py-0.5 text-center text-[10px] leading-none">
      ...
    </span>
  </div>
);

export interface NavbarProps {
  currentModule: ModuleType;
  setModule: (mod: ModuleType) => void;
  censusViewMode: ViewMode;
  setCensusViewMode: (mode: ViewMode) => void;
  onExportCSV: () => void;
  onImportJSON: (e: React.ChangeEvent<HTMLInputElement>) => void;
  userEmail?: string | null;
  onLogout?: () => void;
  isFirebaseConnected?: boolean;
  hideRuntimeIndicators?: boolean;
  onPrefetchModule?: (mod: ModuleType) => void;
  onOpenIcu?: () => void;
  renderReminderBadge?: () => React.ReactNode;
}

export const Navbar: React.FC<NavbarProps> = React.memo(function Navbar({
  currentModule,
  setModule,
  censusViewMode,
  setCensusViewMode,
  onImportJSON,
  userEmail,
  onLogout,
  isFirebaseConnected,
  hideRuntimeIndicators = false,
  onPrefetchModule,
  onOpenIcu,
  renderReminderBadge,
}) {
  const { currentUser, role, remoteSyncStatus } = useAuth();
  const visibleModules = getVisibleAppModules(role);
  const onlineStartup = useOnlineStartupReady();
  const postRemoteStartupReady = usePostRemoteStartupReady();
  const userAvatar = useUserAvatarProfile(currentUser, {
    enabled: !hideRuntimeIndicators && onlineStartup && postRemoteStartupReady,
  });
  const { success, error: notifyError } = useNotification();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const avatarUrl = userAvatar.profile?.photoURL || null;
  // «Mi cuenta» acts on this one profile, so the photo is never read twice.
  const notifyAvatarChange = async (
    change: () => Promise<unknown>,
    done: [title: string, message: string],
    failed: [title: string, fallback: string]
  ) => {
    try {
      await change();
      success(...done);
    } catch (error) {
      notifyError(failed[0], error instanceof Error ? error.message : failed[1]);
      throw error;
    }
  };
  const photoSaved: [string, string] = [
    'Foto de perfil actualizada',
    'Tu foto quedó sincronizada para este usuario.',
  ];
  const avatarActions: UserAvatarActions | undefined = currentUser?.uid
    ? {
        isSaving: userAvatar.isSaving,
        onUpload: file =>
          notifyAvatarChange(() => userAvatar.uploadAvatar(file), photoSaved, [
            'No se pudo guardar la foto',
            'No se pudo guardar la foto de perfil.',
          ]),
        onSelectPreset: presetId =>
          notifyAvatarChange(() => userAvatar.selectPresetAvatar(presetId), photoSaved, [
            'No se pudo guardar el ícono',
            'No se pudo guardar el ícono.',
          ]),
        onRemove: () =>
          notifyAvatarChange(
            userAvatar.removeAvatar,
            ['Foto de perfil eliminada', 'Se restauró la visualización por defecto.'],
            ['No se pudo eliminar la foto', 'No se pudo eliminar la foto de perfil.']
          ),
      }
    : undefined;
  const runtimeIndicatorSlot = hideRuntimeIndicators ? (
    <div className="hidden sm:flex items-center gap-3 invisible" aria-hidden="true">
      <div className="h-8 w-[88px] rounded-full" />
      <div className="h-8 w-[58px] rounded-full" />
    </div>
  ) : (
    <div className="flex items-center gap-2 sm:gap-3">
      <SyncStatusIndicator isFirebaseConnected={isFirebaseConnected} />
      {renderReminderBadge && (
        <ErrorBoundary fallback={null}>
          <React.Suspense fallback={<ReminderBadgeFallback />}>
            {renderReminderBadge()}
          </React.Suspense>
        </ErrorBoundary>
      )}
    </div>
  );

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
      className="hhr-navbar text-white sticky top-0 z-[60] print:hidden flex items-center border-b border-white/10"
      style={{ transform: 'translateZ(0)' }}
    >
      <div className="hhr-navbar-inner w-full mx-auto px-3 sm:px-5 flex flex-nowrap min-w-0 gap-2 sm:gap-4 justify-between items-center">
        {/* Brand with Dropdown Menu */}
        <NavbarMenu
          currentModule={currentModule}
          setModule={setModule}
          visibleModules={visibleModules}
          onPrefetchModule={onPrefetchModule}
          onOpenIcu={onOpenIcu}
        />
        <input
          id="navbar-import-json-input"
          name="importJsonFile"
          aria-label="Importar respaldo JSON o CSV"
          type="file"
          ref={fileInputRef}
          className="hidden"
          accept=".json,.csv"
          onChange={onImportJSON}
        />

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
          {runtimeIndicatorSlot}
          {!hideRuntimeIndicators && onlineStartup && (
            <ErrorBoundary
              fallbackRender={() => (
                <button
                  type="button"
                  className="h-8 w-8"
                  aria-label="Recargar aplicación para recuperar Moa"
                  title="Guarda tus cambios antes de recargar"
                  onClick={reloadMoaHelp}
                >
                  <CircleHelp size={16} />
                </button>
              )}
            >
              <MoaHelpButton
                key={`${currentUser?.uid ?? 'anonymous'}:${role ?? 'unknown'}`}
                currentModule={currentModule}
              />
            </ErrorBoundary>
          )}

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
              signatureUid={
                currentUser?.uid && currentUser.uid !== BOOTSTRAP_PLACEHOLDER_UID
                  ? currentUser.uid
                  : undefined
              }
              onLogout={onLogout}
            />
          )}
        </div>
      </div>
    </nav>
  );
});
