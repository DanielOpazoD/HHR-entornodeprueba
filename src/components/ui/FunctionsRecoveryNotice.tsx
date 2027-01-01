import { useEffect, useState, useSyncExternalStore } from 'react';
import { useFunctionsRecoveryWarmup } from '@/hooks/useFunctionsRecoveryWarmup';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import {
  getModuleReloadReason,
  subscribeModuleRecovery,
} from '@/services/runtime/moduleReloadRecovery';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

export default function FunctionsRecoveryNotice() {
  const needsReload = useSyncExternalStore(subscribeModuleRecovery, getModuleReloadReason);
  const warmFunctions = useFunctionsRecoveryWarmup();
  return (
    <aside
      role="status"
      aria-live="polite"
      aria-atomic="true"
      // Pide recargar para no perder trabajo: debe verse y poder pulsarse sobre paneles y modales.
      style={{ zIndex: LAYER_Z_INDEX.toast }}
      className="fixed inset-x-0 bottom-0"
    >
      {needsReload ? <FunctionsRecoveryBanner warmFunctions={warmFunctions} /> : null}
    </aside>
  );
}

function FunctionsRecoveryBanner({ warmFunctions }: { warmFunctions: () => Promise<void> }) {
  const reason = useSyncExternalStore(subscribeModuleRecovery, getModuleReloadReason);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let active = true;
    let isConnected = false;
    const updateConnected = (next: boolean) => {
      isConnected = next;
      if (active) setConnected(next);
    };
    const confirmConnection = async () => {
      if (isConnected) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!navigator.onLine) {
        updateConnected(false);
        return;
      }
      try {
        const response = await fetch(`/version.json?functions-recovery=${Date.now()}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(4000),
        });
        if (!response.ok) {
          updateConnected(false);
          return;
        }
        await warmFunctions().catch(() => {});
        updateConnected(getModuleReloadReason() !== null);
      } catch {
        updateConnected(false);
      }
    };
    void confirmConnection();
    const timer = window.setInterval(() => {
      void confirmConnection();
    }, 5000);
    const onOnline = () => {
      void confirmConnection();
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void confirmConnection();
      }
    };
    const offline = () => updateConnected(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', offline);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', offline);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [warmFunctions]);
  if (!connected) return null;
  return (
    <div className="border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
      {reason === 'save'
        ? 'La aplicación no terminó de cargar lo necesario para guardar. Lo editado desde entonces no quedó guardado. Recarga la aplicación.'
        : reason === 'audit'
          ? 'Una parte de la aplicación no se cargó. Lo editado sí quedó guardado. Recarga la aplicación para que todo vuelva a quedar registrado.'
          : 'Se restableció la conexión. Recarga para reanudar el acceso y la sincronización; los cambios pendientes se conservan.'}{' '}
      <button
        type="button"
        className="underline"
        onClick={() => defaultBrowserWindowRuntime.reload()}
      >
        Recargar aplicación
      </button>
    </div>
  );
}
