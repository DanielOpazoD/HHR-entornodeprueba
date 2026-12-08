/**
 * ClinicalDocumentStatusBar
 *
 * Renders autosave status in the modal header.
 * The autosave indicator occupies a fixed slot (always rendered) so the
 * surrounding header layout never shifts when the sync phase changes.
 */

import React, { useMemo } from 'react';
import { AlertTriangle, CheckCircle2, Cloud, CloudUpload, Loader2, RotateCcw } from 'lucide-react';
import { readClinicalTimestamp } from '@/utils/dateDisplayUtils';

export type AutosaveIndicatorPhase = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export interface AutosaveIndicatorState {
  phase: AutosaveIndicatorPhase;
  /** Formatted time string for the "Guardado" state (e.g., "19:17") */
  savedAtLabel: string | null;
}

/** Resolves the autosave indicator visual state from saving status, error and last-saved timestamp. */
export const resolveAutosaveIndicatorState = (
  isSaving: boolean,
  isDirty: boolean,
  lastSavedAt: string | undefined,
  autosaveError?: string | null
): AutosaveIndicatorState => {
  if (isSaving) {
    return { phase: 'saving', savedAtLabel: null };
  }

  if (autosaveError) {
    return { phase: 'error', savedAtLabel: null };
  }

  if (isDirty) {
    return { phase: 'dirty', savedAtLabel: null };
  }

  if (lastSavedAt) {
    return { phase: 'saved', savedAtLabel: readClinicalTimestamp(lastSavedAt)?.hhmm ?? '' };
  }

  return { phase: 'idle', savedAtLabel: null };
};

interface ClinicalDocumentStatusBarProps {
  isSaving: boolean;
  lastSavedAt?: string;
  hasLocalDraftChanges: boolean;
  autosaveError?: string | null;
  onRetryAutosave?: () => void;
}

interface AutosaveBadgeVariant {
  Icon: typeof CheckCircle2;
  iconClass: string;
  containerClass: string;
  label: (savedAtLabel: string | null) => string;
  ariaLabel: (savedAtLabel: string | null) => string;
}

const AUTOSAVE_BADGE_VARIANTS: Record<AutosaveIndicatorPhase, AutosaveBadgeVariant> = {
  idle: {
    Icon: Cloud,
    iconClass: 'text-slate-400',
    containerClass: 'border-slate-200 bg-white text-slate-500',
    label: () => 'Sin cambios',
    ariaLabel: () => 'Documento sin cambios pendientes',
  },
  dirty: {
    Icon: CloudUpload,
    iconClass: 'text-amber-600',
    containerClass: 'border-amber-200 bg-amber-50 text-amber-700',
    label: () => 'Sin guardar',
    ariaLabel: () => 'Cambios locales sin guardar',
  },
  saving: {
    Icon: Loader2,
    iconClass: 'text-sky-600 animate-spin',
    containerClass: 'border-sky-200 bg-sky-50 text-sky-700',
    label: () => 'Guardando',
    ariaLabel: () => 'Guardando cambios',
  },
  saved: {
    Icon: CheckCircle2,
    iconClass: 'text-emerald-600',
    containerClass: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    label: savedAtLabel => (savedAtLabel ? `Guardado · ${savedAtLabel}` : 'Guardado'),
    ariaLabel: savedAtLabel =>
      savedAtLabel ? `Cambios guardados a las ${savedAtLabel}` : 'Cambios guardados',
  },
  error: {
    Icon: AlertTriangle,
    iconClass: 'text-rose-600',
    containerClass: 'border-rose-200 bg-rose-50 text-rose-700',
    label: () => 'Error al guardar',
    ariaLabel: () => 'No se pudieron guardar los cambios',
  },
};

export const ClinicalDocumentStatusBar: React.FC<ClinicalDocumentStatusBarProps> = ({
  isSaving,
  lastSavedAt,
  hasLocalDraftChanges,
  autosaveError,
  onRetryAutosave,
}) => {
  const autosaveState = useMemo(
    () => resolveAutosaveIndicatorState(isSaving, hasLocalDraftChanges, lastSavedAt, autosaveError),
    [autosaveError, hasLocalDraftChanges, isSaving, lastSavedAt]
  );

  const variant = AUTOSAVE_BADGE_VARIANTS[autosaveState.phase];
  const VariantIcon = variant.Icon;
  const visibleLabel = variant.label(autosaveState.savedAtLabel);
  const accessibleLabel = autosaveError
    ? `${variant.ariaLabel(autosaveState.savedAtLabel)}: ${autosaveError}`
    : variant.ariaLabel(autosaveState.savedAtLabel);

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span
        role={autosaveState.phase === 'error' ? 'alert' : 'status'}
        aria-live={autosaveState.phase === 'error' ? 'assertive' : 'polite'}
        aria-label={accessibleLabel}
        title={accessibleLabel}
        data-autosave-phase={autosaveState.phase}
        className={`inline-flex h-8 min-w-[148px] items-center justify-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors ${variant.containerClass}`}
      >
        <VariantIcon size={14} className={variant.iconClass} aria-hidden="true" />
        <span className="whitespace-nowrap">{visibleLabel}</span>
      </span>
      {autosaveState.phase === 'error' && onRetryAutosave && (
        <button
          type="button"
          onClick={onRetryAutosave}
          className="inline-flex h-8 items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-50"
        >
          <RotateCcw size={12} aria-hidden="true" />
          Reintentar
        </button>
      )}
    </div>
  );
};
