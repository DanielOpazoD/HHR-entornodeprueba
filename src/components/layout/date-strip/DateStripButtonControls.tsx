import { useState } from 'react';
import clsx from 'clsx';
import { ChevronDown, Loader2, Save, CheckCircle, Send, Printer } from 'lucide-react';
import {
  resolveSaveButtonUiState,
  resolveEmailButtonUiState,
} from './actions/dateStripActionStateController';
import type { EmailStatus } from './actions/types';

export const SaveButton = ({
  onClick,
  variant = 'census',
  disabled,
  isBackingUp = false,
  isArchived = false,
}: {
  onClick?: () => void;
  variant?: 'census' | 'handoff';
  disabled?: boolean;
  isBackingUp?: boolean;
  isArchived?: boolean;
}) => {
  const uiState = resolveSaveButtonUiState({ isArchived, isBackingUp, variant });
  const handoff = variant === 'handoff';
  const DefaultIcon = handoff ? Printer : Save;
  const title = handoff ? 'Imprimir y respaldar PDF' : 'Descargar Excel';
  const label = isBackingUp || (isArchived && !handoff) ? uiState.label : title;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || isBackingUp}
      className={clsx(
        'hhr-toolbar-control flex items-center justify-center font-medium transition-colors',
        handoff ? 'gap-1 px-2.5' : 'hhr-toolbar-save px-0',
        uiState.buttonClassName,
        uiState.widthClassName
      )}
      data-toolbar-solid={handoff && !isBackingUp ? '' : undefined}
      title={title}
      aria-busy={isBackingUp || undefined}
      aria-label={label}
      data-save-status={isBackingUp ? 'loading' : isArchived ? 'archived' : 'idle'}
    >
      {uiState.iconKind === 'loading' && (
        <Loader2 size={13} className="animate-spin" aria-hidden="true" />
      )}
      {uiState.iconKind === 'archived' && <CheckCircle size={13} aria-hidden="true" />}
      {uiState.iconKind === 'default' && <DefaultIcon size={13} aria-hidden="true" />}
      {handoff && <span>PDF</span>}
    </button>
  );
};

export const HandoffPdfButton = ({
  onBackupPDF,
  isArchived,
  isBackingUp,
}: {
  onBackupPDF: (mode?: 'print-and-backup') => Promise<void>;
  isArchived?: boolean;
  isBackingUp: boolean;
}) => {
  const [pending, setPending] = useState(false);
  const printAndBackup = async () => {
    setPending(true);
    try {
      await onBackupPDF('print-and-backup');
    } finally {
      setPending(false);
    }
  };

  return (
    <SaveButton
      variant="handoff"
      onClick={printAndBackup}
      isArchived={isArchived}
      isBackingUp={pending || isBackingUp}
    />
  );
};

export const EmailButton = ({
  onClick,
  disabled,
  emailStatus = 'idle',
  emailErrorMessage,
  isOpen = false,
  controlsId,
}: {
  onClick?: () => void;
  disabled?: boolean;
  emailStatus?: EmailStatus;
  emailErrorMessage?: string | null;
  isOpen?: boolean;
  controlsId?: string;
}) => {
  const uiState = resolveEmailButtonUiState({
    status: emailStatus,
    errorMessage: emailErrorMessage,
  });
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || emailStatus === 'loading'}
      className={clsx(
        'hhr-toolbar-control flex items-center justify-center gap-1 px-2 font-medium transition-colors',
        uiState.buttonClassName,
        uiState.widthClassName
      )}
      title={uiState.title}
      aria-live="polite"
      aria-expanded={isOpen}
      aria-controls={isOpen ? controlsId : undefined}
      data-email-status={emailStatus}
    >
      <Send size={13} aria-hidden="true" />
      {uiState.label}
      <ChevronDown
        size={13}
        aria-hidden="true"
        className={clsx('transition-transform', isOpen && 'rotate-180')}
      />
    </button>
  );
};
export const BookmarkButton = ({
  onToggleBookmarks,
  showBookmarks,
  disabled,
}: {
  onToggleBookmarks?: () => void;
  showBookmarks?: boolean;
  disabled?: boolean;
}) => (
  <button
    disabled={disabled}
    onClick={onToggleBookmarks}
    className={clsx(
      'p-1.5 rounded-lg transition-all shrink-0',
      showBookmarks
        ? 'text-medical-600 bg-medical-50'
        : 'text-slate-400 hover:text-slate-600 hover:bg-slate-50'
    )}
    title={showBookmarks ? 'Ocultar Marcadores' : 'Mostrar Marcadores'}
  >
    <ChevronDown
      size={16}
      className={clsx(
        'transition-transform duration-300',
        showBookmarks ? 'rotate-180 text-medical-600' : 'text-slate-400'
      )}
    />
  </button>
);
export const PdfButton = ({
  onExportPDF,
  disabled,
}: {
  onExportPDF?: () => void;
  disabled?: boolean;
}) => (
  <div className="flex items-center gap-1">
    <button
      type="button"
      disabled={disabled}
      onClick={onExportPDF}
      data-toolbar-solid=""
      className="hhr-toolbar-control flex items-center justify-center gap-1.5 bg-teal-600 px-2.5 font-medium text-white transition-colors hover:bg-teal-700"
      title="Descargar PDF (rápido)"
    >
      <Printer size={13} />
      PDF
    </button>
  </div>
);
