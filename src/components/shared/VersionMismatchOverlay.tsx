import React from 'react';
import { RefreshCw, AlertTriangle, ShieldAlert } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { useVersion } from '@/context/VersionContext';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

const NOOP_CLOSE = () => undefined;

/**
 * Blocking overlay for version mismatch detection.
 * Prevents data corruption by stopping interactions when the app is outdated.
 */
export const VersionMismatchOverlay: React.FC = () => {
  const { isOutdated, appVersion, remoteVersion, forceUpdate, updateReason } = useVersion();
  const { modalRef } = useBaseModalLifecycle({
    isOpen: isOutdated,
    onClose: NOOP_CLOSE,
    closeOnEscape: false,
  });

  if (!isOutdated) return null;

  const isRuntimeContractMismatch = updateReason === 'runtime_contract_mismatch';
  const headerTitle = isRuntimeContractMismatch
    ? 'Actualización requerida'
    : 'Actualización obligatoria';
  const bodyCopy = isRuntimeContractMismatch
    ? 'Hay una nueva versión del sistema disponible. Para prevenir errores de acceso o sincronización, recarga la aplicación para continuar.'
    : 'Se ha detectado una nueva versión de la base de datos en la nube. Para prevenir la pérdida o corrupción de datos clínicos, la aplicación se ha bloqueado preventivamente.';

  return (
    <div
      style={{ zIndex: LAYER_Z_INDEX.blocker }}
      className="fixed inset-0 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-hidden"
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="version-mismatch-title"
        className="bg-white rounded-xl shadow-lg max-w-md w-full border border-slate-200 overflow-hidden animate-scale-in outline-none"
      >
        {/* Header */}
        <div className="border-b border-slate-100 bg-white px-6 py-4 flex items-center gap-3">
          <div className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-amber-200 bg-amber-50 text-amber-700">
            <ShieldAlert size={20} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 id="version-mismatch-title" className="text-base font-semibold text-slate-900">
              {headerTitle}
            </h2>
            <p className="text-xs text-slate-500">Hospital Hanga Roa · Protección de datos</p>
          </div>
        </div>

        {/* Content */}
        <div className="p-6 space-y-4">
          <div className="flex items-center gap-2">
            <div className="px-2.5 py-1 bg-slate-100 rounded-md text-xs font-mono text-slate-600 border border-slate-200">
              App: v{appVersion}
            </div>
            {remoteVersion !== null ? (
              <>
                <AlertTriangle size={14} className="text-amber-600 shrink-0" aria-hidden="true" />
                <div className="px-2.5 py-1 bg-amber-50 rounded-md text-xs font-mono text-amber-800 border border-amber-200 font-semibold">
                  Nube: v{remoteVersion}
                </div>
              </>
            ) : null}
          </div>

          <p className="text-xs leading-relaxed text-slate-600">{bodyCopy}</p>

          <div className="rounded-lg border border-teal-200/80 bg-teal-50/50 p-3 text-left">
            <p className="text-teal-900 text-xs font-medium mb-1 flex items-center gap-1.5">
              <RefreshCw size={13} aria-hidden="true" />
              ¿Cómo solucionarlo?
            </p>
            <p className="text-teal-800 text-[11px] leading-snug">
              Haz clic en el botón de abajo para recargar la aplicación y obtener la versión más
              reciente.
            </p>
          </div>

          <button
            type="button"
            onClick={forceUpdate}
            className={buttonClassName('primary', 'lg', 'w-full justify-center gap-2')}
          >
            <RefreshCw size={16} aria-hidden="true" />
            Actualizar aplicación ahora
          </button>
        </div>
      </div>
    </div>
  );
};
