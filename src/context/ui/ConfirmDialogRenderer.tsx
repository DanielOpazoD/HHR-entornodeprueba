import React from 'react';
import { X, AlertTriangle, Info } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';
import type { DialogState } from '@/context/uiContracts';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

interface ConfirmDialogRendererProps {
  dialog: DialogState;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialogRenderer: React.FC<ConfirmDialogRendererProps> = ({
  dialog,
  onConfirm,
  onCancel,
}) => {
  const [inputValue, setInputValue] = React.useState('');
  const titleId = React.useId();
  const messageId = React.useId();
  const inputId = React.useId();
  const { modalRef } = useBaseModalLifecycle({
    isOpen: dialog.isOpen,
    onClose: () => {
      if (!dialog.isAlert) onCancel();
    },
  });

  // Reset the phrase when another request replaces an open dialog
  if (useChangedOnRender([dialog.isOpen, dialog.resolve], 'updatesOnly') && dialog.isOpen)
    setInputValue('');
  const filledButton =
    'min-h-8 rounded-lg px-3 py-1.5 text-xs font-medium text-white transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-50';
  const variantStyles = {
    danger: {
      icon: 'text-red-600',
      // The shared danger button (styles/controls.css); this layer cannot import `buttonClassName`.
      button: 'hhr-button hhr-button--danger hhr-button--sm',
    },
    warning: {
      icon: 'text-amber-600',
      button: `${filledButton} bg-amber-700 hover:bg-amber-800`,
    },
    info: {
      icon: 'text-teal-700',
      button: `${filledButton} bg-teal-700 hover:bg-teal-800`,
    },
  };

  const styles = variantStyles[dialog.variant];

  if (!dialog.isOpen || typeof document === 'undefined') return null;

  const requiresInput = !!dialog.requireInputConfirm;
  const normalize = (value: string) =>
    dialog.inputConfirmCaseSensitive ? value.trim() : value.trim().toLowerCase();
  const isInputValid =
    !requiresInput || normalize(inputValue) === normalize(dialog.requireInputConfirm ?? '');

  const isDangerConfirm = !requiresInput && !dialog.isAlert && dialog.variant === 'danger';
  const shouldAutoFocusConfirm = !requiresInput && !isDangerConfirm;

  return createPortal(
    <div
      style={{ zIndex: LAYER_Z_INDEX.confirmDialog }}
      className="fixed inset-0 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px] animate-fade-in no-print"
      onClick={e => {
        if (e.target === e.currentTarget && !dialog.isAlert) {
          onCancel();
        }
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="flex max-h-[calc(100dvh-32px)] w-full max-w-sm flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg animate-scale-in"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-100 bg-white px-4 py-3">
          {dialog.variant === 'info' ? (
            <Info className={`shrink-0 ${styles.icon}`} size={18} aria-hidden="true" />
          ) : (
            <AlertTriangle className={`shrink-0 ${styles.icon}`} size={18} aria-hidden="true" />
          )}
          <h3 id={titleId} className="min-w-0 break-words text-sm font-semibold text-slate-800">
            {dialog.title}
          </h3>
          {!dialog.isAlert && (
            <button
              type="button"
              onClick={onCancel}
              className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
              aria-label="Cerrar diálogo"
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4">
          <p
            id={messageId}
            className="whitespace-pre-line text-[13px] leading-6 text-slate-600 [overflow-wrap:anywhere]"
          >
            {dialog.message}
          </p>
          {requiresInput && (
            <div className="mt-2">
              <label htmlFor={inputId} className="mb-1 block text-xs font-medium text-slate-700">
                Escriba <strong>{dialog.requireInputConfirm}</strong> para confirmar:
              </label>
              <input
                id={inputId}
                type="text"
                value={inputValue}
                onChange={e => setInputValue(e.target.value)}
                className="hhr-field w-full font-mono text-xs"
                placeholder={dialog.requireInputConfirm}
                autoFocus
              />
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-3">
          {!dialog.isAlert && (
            <button
              type="button"
              onClick={() => {
                try {
                  dialog.onCancelAction?.();
                } finally {
                  onCancel();
                }
              }}
              className="min-h-8 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-200/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
              autoFocus={isDangerConfirm}
            >
              {dialog.cancelText}
            </button>
          )}
          <button
            type="button"
            onClick={onConfirm}
            disabled={!isInputValid}
            className={styles.button}
            autoFocus={shouldAutoFocusConfirm}
          >
            {dialog.confirmText}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
