import React, { Suspense, useCallback, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { DATE_STRIP_TRAILING_ACTION_BASE_CLASS } from '@/shared/ui/dateStripQuickActionStyles';
import type { LibraryMode, LibraryPatientOption } from '../domain/libraryCatalogTypes';

const ClinicalLibraryDrawer = lazyWithRetry(() =>
  import('../public').then(module => ({ default: module.ClinicalLibraryDrawer }))
);

export const CLINICAL_LIBRARY_QUICK_ACTION_TITLE = 'Documentos y herramientas clínicas';

interface ClinicalLibraryDrawerHostProps {
  mode?: LibraryMode;
  isOpen: boolean;
  patients?: ReadonlyArray<LibraryPatientOption>;
  restoreSignal?: number;
  onClose: () => void;
  onMinimizedChange?: (minimized: boolean) => void;
}

/**
 * Shell-level drawer host so a minimized clinical form survives switching between
 * Census, CUDYR, and Handoff modules without discarding unsaved drafts.
 */
export const ClinicalLibraryDrawerHost: React.FC<ClinicalLibraryDrawerHostProps> = ({
  mode = 'documents',
  isOpen,
  patients,
  restoreSignal = 0,
  onClose,
  onMinimizedChange,
}) => {
  if (!isOpen) return null;
  return (
    <Suspense fallback={null}>
      <ClinicalLibraryDrawer
        mode={mode}
        onClose={onClose}
        patients={mode === 'icu' ? undefined : patients}
        restoreSignal={restoreSignal}
        onMinimizedChange={onMinimizedChange}
      />
    </Suspense>
  );
};

interface ClinicalLibraryQuickActionProps {
  patients?: ReadonlyArray<LibraryPatientOption>;
  /** Controlled shell mode: host mounts the drawer outside the census-only toolbar. */
  isOpen?: boolean;
  isMinimized?: boolean;
  onOpenOrRestore?: () => void;
}

/** Botón «Documentos» de la barra de fechas del censo; abre el panel y recupera el foco al cerrar. */
export const ClinicalLibraryQuickAction: React.FC<ClinicalLibraryQuickActionProps> = ({
  patients,
  isOpen: controlledOpen,
  isMinimized: controlledMinimized,
  onOpenOrRestore,
}) => {
  const isControlled = Boolean(onOpenOrRestore);
  const [localOpen, setLocalOpen] = useState(false);
  const [localMinimized, setLocalMinimized] = useState(false);
  const [restoreSignal, setRestoreSignal] = useState(0);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const isOpen = isControlled ? Boolean(controlledOpen) : localOpen;
  const isMinimized = isControlled ? Boolean(controlledMinimized) : localMinimized;

  const close = useCallback(() => {
    setLocalOpen(false);
    setLocalMinimized(false);
    buttonRef.current?.focus();
  }, []);

  const handleOpenOrRestore = useCallback(() => {
    if (onOpenOrRestore) {
      onOpenOrRestore();
      return;
    }
    if (localOpen && localMinimized) {
      setRestoreSignal(count => count + 1);
      return;
    }
    setLocalOpen(true);
  }, [localMinimized, localOpen, onOpenOrRestore]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="clinical-library-quick-action"
        aria-label="Documentos"
        aria-haspopup="dialog"
        aria-expanded={isOpen && !isMinimized}
        onClick={handleOpenOrRestore}
        className={`${DATE_STRIP_TRAILING_ACTION_BASE_CLASS} relative text-slate-600 transition-colors hover:border-medical-300 hover:bg-medical-50 hover:text-medical-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-medical-600`}
        title={
          isMinimized ? 'Volver al formulario minimizado' : CLINICAL_LIBRARY_QUICK_ACTION_TITLE
        }
      >
        <FolderOpen size={15} aria-hidden="true" />
        <span className="hidden md:inline">Documentos</span>
        {isMinimized && <span aria-hidden="true" className="size-1.5 rounded-full bg-teal-600" />}
      </button>
      {!isControlled && (
        <ClinicalLibraryDrawerHost
          isOpen={localOpen}
          patients={patients}
          restoreSignal={restoreSignal}
          onClose={close}
          onMinimizedChange={setLocalMinimized}
        />
      )}
    </>
  );
};
