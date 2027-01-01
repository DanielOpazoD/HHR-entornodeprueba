import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Loader2, X } from 'lucide-react';

/**
 * Tracks mount/close liveness for async inline popovers and closes on Escape
 * before any late async callback can mutate state or insert stale patient data.
 */
export const useActiveEscapeSession = (onClose: () => void) => {
  const isActive = useRef(true);

  useLayoutEffect(() => {
    isActive.current = true;
    return () => {
      isActive.current = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        isActive.current = false;
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleClose = () => {
    isActive.current = false;
    onClose();
  };

  return { isActive, handleClose };
};

interface ClinicalDocumentAsyncPopoverShellProps {
  widthClass: string;
  borderClass: string;
  headerBorderClass: string;
  bodyMaxHeightClass: string;
  icon: React.ReactNode;
  title: string;
  closeLabel: string;
  onClose: () => void;
  isLoading: boolean;
  loadingLabel: string;
  spinnerClass: string;
  error: string | null;
  isEmpty: boolean;
  emptyLabel: string;
  children: React.ReactNode;
}

export const ClinicalDocumentAsyncPopoverShell: React.FC<
  ClinicalDocumentAsyncPopoverShellProps
> = ({
  widthClass,
  borderClass,
  headerBorderClass,
  bodyMaxHeightClass,
  icon,
  title,
  closeLabel,
  onClose,
  isLoading,
  loadingLabel,
  spinnerClass,
  error,
  isEmpty,
  emptyLabel,
  children,
}) => (
  <div
    className={`absolute right-0 top-10 z-50 ${widthClass} rounded-xl border ${borderClass} bg-white shadow-xl`}
  >
    <div className={`flex items-center justify-between border-b ${headerBorderClass} px-3 py-2`}>
      <div className="flex items-center gap-1.5">
        {icon}
        <span className="text-[11px] font-bold text-slate-700">{title}</span>
      </div>
      <button
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
        className="text-slate-400 hover:text-slate-600"
      >
        <X size={14} />
      </button>
    </div>

    <div className={`${bodyMaxHeightClass} overflow-y-auto p-2`}>
      {isLoading && (
        <div className="flex items-center justify-center py-6">
          <Loader2 size={16} className={`animate-spin ${spinnerClass}`} />
          <span className="ml-2 text-[11px] text-slate-400">{loadingLabel}</span>
        </div>
      )}

      {error && <p className="px-2 py-3 text-center text-[11px] text-red-600">{error}</p>}

      {!isLoading && isEmpty && !error && (
        <p className="px-2 py-6 text-center text-[11px] text-slate-400">{emptyLabel}</p>
      )}

      {children}
    </div>
  </div>
);

export const ClinicalDocumentPopoverActions: React.FC<{
  onInsert: () => void;
  onClose: () => void;
  insertDisabled?: boolean;
}> = ({ onInsert, onClose, insertDisabled = false }) => (
  <div className="flex items-center gap-2">
    <button
      type="button"
      onClick={onInsert}
      disabled={insertDisabled}
      className="flex-1 rounded-md bg-primary px-3 py-1 text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50 transition-colors"
    >
      Insertar
    </button>
    <button
      type="button"
      onClick={onClose}
      className="flex-1 rounded-md border border-slate-200 px-3 py-1 text-xs text-slate-600 hover:bg-slate-50 transition-colors"
    >
      Cancelar
    </button>
  </div>
);
