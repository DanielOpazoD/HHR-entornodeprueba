import { lazy, Suspense, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import type { ExamRequestModalProps } from './ExamRequestModal';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

// A rejected lazy import is cached by React. A retry needs a fresh loader, not a page reload.
const createRequest = () =>
  lazy(() => import('./ExamRequestModal').then(module => ({ default: module.ExamRequestModal })));

export const LazyExamRequestModal = (props: ExamRequestModalProps) => {
  const [Request, setRequest] = useState(createRequest);
  if (!props.isOpen) return null;

  const notice = (failed: boolean) => (
    <div
      role={failed ? 'alert' : 'status'}
      // Un paso sobre la barra de selección de exámenes, que ocupa el mismo sitio.
      style={{ zIndex: LAYER_Z_INDEX.pageNotice + 1 }}
      className="fixed bottom-5 left-1/2 flex max-w-[95vw] -translate-x-1/2 items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs text-slate-700 shadow-lg print:hidden"
    >
      {failed ? 'No se pudo abrir la solicitud de laboratorio.' : 'Abriendo laboratorio…'}
      {failed && (
        <button
          type="button"
          className="rounded-lg bg-teal-700 px-3 py-2 font-semibold text-white hover:bg-teal-800"
          onClick={() => setRequest(() => createRequest())}
        >
          Reintentar
        </button>
      )}
      <button type="button" className="p-1 font-medium hover:text-teal-700" onClick={props.onClose}>
        Cerrar
      </button>
    </div>
  );

  return (
    <ErrorBoundary resetKeys={[Request]} fallbackRender={() => notice(true)}>
      <Suspense fallback={notice(false)}>
        <Request {...props} />
      </Suspense>
    </ErrorBoundary>
  );
};
