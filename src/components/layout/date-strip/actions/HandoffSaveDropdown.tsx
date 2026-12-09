import React from 'react';
import { FileDown, Loader2, Printer, Save, CheckCircle, ChevronDown } from 'lucide-react';
import clsx from 'clsx';
import { useDropdownMenu } from '@/hooks/useDropdownMenu';
import { resolveSaveButtonUiState } from './dateStripActionStateController';
import { DateStripDropdownPanel } from './DateStripDropdownPanel';
import { DateStripActionItem } from './DateStripActionItem';
import type { HandoffSaveDropdownProps } from './types';

export const HandoffSaveDropdown: React.FC<HandoffSaveDropdownProps> = ({
  onExportPDF,
  onPrintWithBrowserOptions,
  onBackupPDF,
  isArchived = false,
  isBackingUp,
}) => {
  const { isOpen, menuRef, toggle, close } = useDropdownMenu({
    closeOnOutsideClick: false,
    closeOnEscape: false,
  });
  const panelId = React.useId();

  const handleAction = async (action: 'pdf' | 'print-options') => {
    close();

    if (action === 'pdf') {
      await onExportPDF?.();
      await onBackupPDF?.(true);
      return;
    }

    await onPrintWithBrowserOptions?.();
  };

  if (!onExportPDF && !onPrintWithBrowserOptions && !onBackupPDF) {
    return null;
  }

  const uiState = resolveSaveButtonUiState({
    isArchived,
    isBackingUp,
    variant: 'handoff',
  });

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={toggle}
        disabled={isBackingUp}
        className={clsx(
          'hhr-toolbar-control btn !px-2.5 !py-0 flex items-center justify-center gap-1 text-[10px] transition-all',
          uiState.buttonClassName
        )}
        title="PDF y respaldo de entrega de turno"
        aria-label={uiState.label}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        data-save-status={isBackingUp ? 'loading' : isArchived ? 'archived' : 'idle'}
      >
        {uiState.iconKind === 'loading' && (
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        )}
        {uiState.iconKind === 'archived' && <CheckCircle size={13} aria-hidden="true" />}
        {uiState.iconKind === 'default' && <Save size={13} aria-hidden="true" />}
        <span>PDF</span>
        <ChevronDown
          size={12}
          aria-hidden="true"
          className={clsx('transition-transform', isOpen && 'rotate-180')}
        />
      </button>

      {isOpen && (
        <DateStripDropdownPanel
          id={panelId}
          anchorRef={menuRef}
          onClose={close}
          title="PDF y respaldo"
          widthClassName="w-64"
        >
          {(onExportPDF || onBackupPDF) && (
            <DateStripActionItem
              onClick={() => void handleAction('pdf')}
              icon={FileDown}
              title="Descargar y respaldar PDF"
              subtitle="Descarga local y archivo en nube"
              colorClassName="bg-emerald-50 text-emerald-600"
              iconHoverColorClassName="group-hover:bg-emerald-100"
            />
          )}

          {onPrintWithBrowserOptions && (
            <DateStripActionItem
              onClick={() => void handleAction('print-options')}
              icon={Printer}
              title="Imprimir con opciones…"
              subtitle="Escala, márgenes y papel en Chrome"
              colorClassName="bg-sky-50 text-sky-600"
              iconHoverColorClassName="group-hover:bg-sky-100"
            />
          )}
        </DateStripDropdownPanel>
      )}
    </div>
  );
};
