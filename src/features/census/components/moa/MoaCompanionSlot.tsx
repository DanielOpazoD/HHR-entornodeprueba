import { lazy, Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { hideMoaAndRestoreFocus, useMoaVisibility } from '@/hooks/useMoaVisibility';
import { reloadMoaHelp } from '@/components/layout/navbar/moaHelpRecovery';

const loadCompanion = () => import('./MoaCompanion');
const Companion = lazy(loadCompanion);

export const MoaCompanionSlot = () => {
  const visible = useMoaVisibility();
  if (!visible) return null;
  return (
    <ErrorBoundary
      fallbackRender={() => (
        <div
          id="census-moa"
          className="flex w-36 flex-col items-center justify-center text-center text-[10.5px] leading-tight text-slate-600 print:hidden"
        >
          <p role="alert">No se pudo mostrar Moa.</p>
          <button
            type="button"
            onClick={reloadMoaHelp}
            aria-label="Recargar aplicación"
            className="h-6 underline"
          >
            Recargar
          </button>
          <button type="button" onClick={hideMoaAndRestoreFocus} className="h-6 underline">
            Ocultar Moa
          </button>
        </div>
      )}
    >
      <Suspense
        fallback={
          <span id="census-moa" className="h-[84px] w-36 print:hidden" aria-label="Cargando Moa" />
        }
      >
        <Companion />
      </Suspense>
    </ErrorBoundary>
  );
};
