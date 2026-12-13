/**
 * Navbar - Main navigation bar component
 * Refactored to use smaller, specialized sub-components.
 */

import React, { useRef, useState } from 'react';
import { BellRing, CircleHelp, WifiOff } from 'lucide-react';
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
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';

import { ModuleType } from '@/constants/navigationConfig';
type ViewMode = 'REGISTER' | 'ANALYTICS';

const MoaHelpButton = React.lazy(() => import('./navbar/MoaHelpButton'));

const UserAvatarModal = lazyWithRetry(() =>
  import('./UserAvatarModal').then(module => ({
    default: module.UserAvatarModal,
  }))
);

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
  onOpenBedManager: () => void;
  onExportCSV: () => void;
  onImportJSON: (e: React.ChangeEvent<HTMLInputElement>) => void;
  userEmail?: string | null;
  onLogout?: () => void;
  isFirebaseConnected?: boolean;
  hideRuntimeIndicators?: boolean;
  onPrefetchModule?: (mod: ModuleType) => void;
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
  renderReminderBadge,
}) {
  const { currentUser, role, remoteSyncStatus } = useAuth();
  const visibleModules = getVisibleAppModules(role);
  const [isAvatarModalOpen, setIsAvatarModalOpen] = useState(false);
  const onlineStartup = useOnlineStartupReady();
  const postRemoteStartupReady = usePostRemoteStartupReady();
  const userAvatar = useUserAvatarProfile(currentUser, {
    enabled: !hideRuntimeIndicators && onlineStartup && postRemoteStartupReady,
  });
  const { success, error: notifyError } = useNotification();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const avatarUrl = userAvatar.profile?.photoURL || null;
  const runtimeIndicatorSlot = hideRuntimeIndicators ? (
    <div className="hidden sm:flex items-center gap-3 invisible" aria-hidden="true">
      <div className="h-8 w-[88px] rounded-full" />
      <div className="h-8 w-[58px] rounded-full" />
    </div>
  ) : (
    <div className="flex items-center gap-2 sm:gap-3">
      <SyncStatusIndicator />
      {renderReminderBadge && (
        <ErrorBoundary fallback={null}>
          <React.Suspense fallback={<ReminderBadgeFallback />}>
            {renderReminderBadge()}
          </React.Suspense>
        </ErrorBoundary>
      )}

      {!isFirebaseConnected && (
        <span
          role="status"
          title="Sin conexión — los cambios se guardan en este equipo"
          aria-label="Sin conexión — los cambios se guardan en este equipo"
          className="inline-flex items-center gap-1 rounded-full border border-red-300/40 bg-red-500/20 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-red-100"
        >
          <WifiOff size={12} aria-hidden="true" />
          <span className="hidden sm:inline">Sin red</span>
        </span>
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
          censusViewMode={censusViewMode}
          visibleModules={visibleModules}
          onPrefetchModule={onPrefetchModule}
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
                  aria-label="Recargar control de Moa"
                  title="Guarda tus cambios antes de recargar"
                  onClick={reloadMoaHelp}
                >
                  <CircleHelp size={16} />
                </button>
              )}
            >
              <React.Suspense
                fallback={
                  <span
                    role="status"
                    aria-label="Cargando control de Moa"
                    className="flex h-8 w-8 items-center justify-center"
                  >
                    <CircleHelp size={16} aria-hidden="true" />
                  </span>
                }
              >
                <MoaHelpButton
                  key={`${currentUser?.uid ?? 'anonymous'}:${role ?? 'unknown'}`}
                  currentModule={currentModule}
                />
              </React.Suspense>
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
              onOpenAvatarSettings={currentUser?.uid ? () => setIsAvatarModalOpen(true) : undefined}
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
      {userEmail && currentUser?.uid && isAvatarModalOpen && (
        <React.Suspense fallback={null}>
          <UserAvatarModal
            isOpen={isAvatarModalOpen}
            userEmail={userEmail}
            avatarUrl={avatarUrl}
            isSaving={userAvatar.isSaving}
            onClose={() => setIsAvatarModalOpen(false)}
            onUpload={async file => {
              try {
                await userAvatar.uploadAvatar(file);
                success(
                  'Foto de perfil actualizada',
                  'Tu foto quedó sincronizada para este usuario.'
                );
              } catch (error) {
                const message =
                  error instanceof Error ? error.message : 'No se pudo guardar la foto de perfil.';
                notifyError('No se pudo guardar la foto', message);
                throw error;
              }
            }}
            onSelectPreset={async presetId => {
              try {
                await userAvatar.selectPresetAvatar(presetId);
                success(
                  'Foto de perfil actualizada',
                  'Tu foto quedó sincronizada para este usuario.'
                );
              } catch (error) {
                const message =
                  error instanceof Error ? error.message : 'No se pudo guardar el ícono.';
                notifyError('No se pudo guardar el ícono', message);
                throw error;
              }
            }}
            onRemove={async () => {
              try {
                await userAvatar.removeAvatar();
                success('Foto de perfil eliminada', 'Se restauró la visualización por defecto.');
              } catch (error) {
                const message =
                  error instanceof Error ? error.message : 'No se pudo eliminar la foto de perfil.';
                notifyError('No se pudo eliminar la foto', message);
                throw error;
              }
            }}
          />
        </React.Suspense>
      )}
    </nav>
  );
});
