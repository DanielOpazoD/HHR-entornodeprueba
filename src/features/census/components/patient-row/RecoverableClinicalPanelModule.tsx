import { type ReactNode } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { createComponentLoader } from '@/components/ui/createComponentLoader';

interface PanelProps<T> {
  render: (component: T) => ReactNode;
  fallback: (retry?: () => void) => ReactNode;
}

// Mount only while open. Resetting the boundary remounts the loader, so a
// failed download can be retried without resetting the surrounding census.
export function createRecoverablePanel<T>(resolve: () => Promise<T>) {
  const { load, useLoaded } = createComponentLoader(resolve);
  const Content = ({ render, fallback }: PanelProps<T>) => {
    const component = useLoaded();
    if (component === null) throw new Error('No se pudo cargar el módulo del panel');
    return component === undefined ? fallback() : render(component);
  };
  function RecoverablePanel(props: PanelProps<T>) {
    return (
      <ErrorBoundary
        fallbackRender={({ resetErrorBoundary }) => props.fallback(resetErrorBoundary)}
      >
        <Content {...props} />
      </ErrorBoundary>
    );
  }
  RecoverablePanel.preload = load;
  return RecoverablePanel;
}

export const PanelModuleRetry = ({ onRetry }: { onRetry: () => void }) => (
  <div role="alert" className="space-y-3 text-xs text-slate-600">
    <p>No se pudo abrir este panel. Puedes volver a intentarlo.</p>
    <p>Si el problema continúa, guarda tus cambios antes de recargar la página.</p>
    <button
      type="button"
      onClick={onRetry}
      className="rounded-md border border-slate-300 bg-white px-3 py-2 font-medium hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
    >
      Reintentar
    </button>
  </div>
);
