import React, { Suspense } from 'react';
import { createPortal } from 'react-dom';
import { ErrorBoundary } from 'react-error-boundary';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import type { HospitalizeNewbornModalProps } from './HospitalizeNewbornModal';

const DeferredHospitalizeNewbornModal = lazyWithRetry(() =>
  import('./HospitalizeNewbornModal').then(module => ({
    default: module.HospitalizeNewbornModal,
  }))
);

/**
 * Lazy, offline-precached wrapper for `HospitalizeNewbornModal` with a portaled local
 * error boundary so download failures never escape into the patient table boundary or
 * mount non-row elements inside `<tbody>`.
 */
export const LazyHospitalizeNewbornModal: React.FC<HospitalizeNewbornModalProps> = props => {
  const { onClose } = props;
  return (
    <ErrorBoundary
      fallbackRender={({ resetErrorBoundary }) => {
        const dialog = (
          <div
            role="alertdialog"
            aria-modal="true"
            style={{ zIndex: LAYER_Z_INDEX.modal }}
            className="fixed inset-0 flex items-center justify-center bg-slate-900/40 p-4"
          >
            <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-4 shadow-lg space-y-3">
              <p className="text-sm font-medium text-slate-900">
                No se pudo abrir el formulario de hospitalización del recién nacido.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    resetErrorBoundary();
                    onClose();
                  }}
                  className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cerrar
                </button>
                <button
                  type="button"
                  onClick={() => resetErrorBoundary()}
                  className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
                >
                  Reintentar
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
      }}
    >
      <Suspense fallback={null}>
        <DeferredHospitalizeNewbornModal {...props} />
      </Suspense>
    </ErrorBoundary>
  );
};
