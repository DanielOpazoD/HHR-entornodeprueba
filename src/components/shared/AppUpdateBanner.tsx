import React from 'react';
import { RefreshCw, X } from 'lucide-react';
import { useVersion } from '@/context/VersionContext';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

/**
 * Compact, non-blocking update pill rendered when a newer deploy is detected while the
 * tab is in use (or when a dynamic chunk fails to load on an outdated tab).
 */
export const AppUpdateBanner: React.FC = () => {
  const {
    isOutdated,
    availableBuildUpdate,
    isApplyingBuildUpdate,
    applyBuildUpdate,
    dismissBuildUpdate,
  } = useVersion();

  if (isOutdated || !availableBuildUpdate) {
    return null;
  }

  const isChunkRecovery = availableBuildUpdate.reason === 'chunk-load-error';
  const copy = isChunkRecovery
    ? 'Actualiza para cargar la nueva versión'
    : 'Nueva versión disponible';

  return (
    <aside
      role="status"
      aria-live="polite"
      data-app-update-banner
      style={{ zIndex: LAYER_Z_INDEX.pageNotice }}
      className="pointer-events-none fixed inset-x-3 bottom-3 flex justify-start print:hidden sm:inset-x-auto sm:bottom-4 sm:left-4"
    >
      <div
        className={`pointer-events-auto flex items-center gap-2.5 rounded-xl border bg-white/95 px-3 py-2 text-slate-700 shadow-lg shadow-slate-900/10 backdrop-blur-sm ${
          isChunkRecovery ? 'border-amber-200/90' : 'border-teal-200/90'
        }`}
      >
        <span
          className={`inline-flex h-2 w-2 shrink-0 rounded-full ${
            isChunkRecovery ? 'bg-amber-500' : 'bg-teal-500'
          }`}
          aria-hidden="true"
        />
        <span className="text-xs font-medium text-slate-800 whitespace-nowrap">{copy}</span>
        <button
          type="button"
          onClick={() => void applyBuildUpdate?.()}
          disabled={Boolean(isApplyingBuildUpdate)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-primary-hover disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
        >
          <RefreshCw
            size={12}
            className={isApplyingBuildUpdate ? 'animate-spin' : undefined}
            aria-hidden="true"
          />
          {isApplyingBuildUpdate ? 'Actualizando…' : 'Actualizar'}
        </button>
        {!isApplyingBuildUpdate ? (
          <button
            type="button"
            onClick={() => dismissBuildUpdate?.()}
            aria-label="Ocultar aviso de actualización"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-400"
          >
            <X size={13} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </aside>
  );
};
