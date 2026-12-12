import React, { useState } from 'react';
import clsx from 'clsx';
import { ArrowLeft, History, X } from 'lucide-react';
import { UPC_UCI_CRITERIA, UPC_UTI_CRITERIA } from '@/domain/upc/upcCriteria';
import { resolveUpcClassificationLabel } from '@/domain/upc/upcClassification';
import { resolveUpcBadgeColor } from './upcClassificationTone';
import type { UpcClassification } from '@/domain/upc/upcClassification';

/** Width of the evaluation panel, shared by the day window that embeds it. */
export const UPC_CHECKLIST_PANEL_WIDTH = 520;

interface UpcChecklistPanelProps {
  draftUci: ReadonlySet<string>;
  draftUti: ReadonlySet<string>;
  draftClassification: UpcClassification;
  hasDraftCriteria: boolean;
  /** Whether UCI criteria can be selected (false for Neo1/Neo2 per protocol §3). */
  uciAllowed: boolean;
  onToggleUci: (id: string) => void;
  onToggleUti: (id: string) => void;
  /** Required for the floating card; the embedded pane has no close of its own. */
  onClose?: () => void;
  saving?: boolean;
  bedId?: string;
  evaluationControls?: React.ReactNode;
  historyContent?: React.ReactNode;
  readOnly?: boolean;
  /** Inside the UPC classification window: a flat pane, not a floating card with its own close. */
  embedded?: boolean;
}

const CriterionCheckbox: React.FC<{
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: (id: string) => void;
  accent?: 'red' | 'amber';
}> = ({ id, label, checked, disabled = false, onToggle, accent = 'amber' }) => (
  <label
    className={clsx(
      'flex min-h-8 items-start gap-2 rounded-md px-2 py-1.5 text-xs leading-[1.125rem] tracking-[-0.01em] transition-colors',
      disabled
        ? 'cursor-not-allowed text-slate-400'
        : checked
          ? accent === 'red'
            ? 'bg-red-50 text-red-800 cursor-pointer'
            : 'bg-amber-50 text-amber-800 cursor-pointer'
          : 'cursor-pointer text-slate-700 hover:bg-slate-50'
    )}
  >
    <input
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={() => onToggle(id)}
      className={clsx(
        'mt-0.5 size-3.5 shrink-0 cursor-[inherit]',
        accent === 'red' ? 'accent-red-700' : 'accent-amber-700'
      )}
      aria-label={label}
    />
    <span className="text-pretty">{label}</span>
  </label>
);

export const UpcChecklistPanel: React.FC<UpcChecklistPanelProps> = ({
  draftUci,
  draftUti,
  draftClassification,
  hasDraftCriteria,
  uciAllowed,
  onToggleUci,
  onToggleUti,
  onClose,
  embedded = false,
  saving = false,
  bedId,
  evaluationControls,
  historyContent,
  readOnly = false,
}) => {
  const [historyOpen, setHistoryOpen] = useState(false);
  const showHistory = readOnly || historyOpen;
  const count = draftUci.size + draftUti.size;
  const badgeColors = resolveUpcBadgeColor(draftClassification);
  const classLabel = resolveUpcClassificationLabel(draftClassification);

  return (
    <div
      className={clsx(
        'flex flex-col bg-white',
        embedded
          ? 'w-full'
          : 'max-w-[calc(100vw-16px)] rounded-xl border border-slate-200 shadow-xl'
      )}
      style={embedded ? undefined : { width: UPC_CHECKLIST_PANEL_WIDTH }}
      role={embedded ? 'region' : 'dialog'}
      aria-label="Checklist de clasificación UPC"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-slate-100 bg-white px-4 py-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="font-semibold text-slate-800">
            {showHistory ? 'Historial' : embedded ? 'Criterios' : 'Clasificación UPC'}
            {bedId && <span className="ml-1 text-teal-800">· {bedId}</span>}
          </span>
          {!showHistory && hasDraftCriteria && (
            <span className="text-[11px] text-slate-500">
              {!embedded && 'Selección: '}
              {count} {count === 1 ? 'criterio' : 'criterios'}
            </span>
          )}
          {!showHistory && !embedded && (
            <span
              aria-live="polite"
              className={clsx(
                'rounded px-1.5 py-0.5 text-[11px] font-bold',
                draftClassification ? [badgeColors.text, badgeColors.bg] : 'text-slate-500'
              )}
            >
              {classLabel || 'No UPC'}
            </span>
          )}
        </div>
        {historyContent && !readOnly && (
          <button
            type="button"
            disabled={saving}
            onClick={() => setHistoryOpen(open => !open)}
            className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-teal-800 hover:bg-teal-50 focus-visible:outline-teal-600 disabled:opacity-50"
          >
            {showHistory ? (
              <ArrowLeft size={14} aria-hidden="true" />
            ) : (
              <History size={14} aria-hidden="true" />
            )}
            {showHistory ? 'Volver a criterios' : 'Historial'}
          </button>
        )}
        {!embedded && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar checklist UPC"
            className="rounded p-1 text-slate-500 hover:bg-slate-100"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {showHistory ? (
        historyContent
      ) : (
        <div className="divide-y divide-slate-100 px-2">
          {(
            [
              {
                title: 'UCI — Soporte vital avanzado',
                options: UPC_UCI_CRITERIA,
                selected: draftUci,
                onToggle: onToggleUci,
                allowed: uciAllowed,
                accent: 'red',
              },
              {
                title: 'UTI — Monitorización y soporte no invasivo',
                options: UPC_UTI_CRITERIA,
                selected: draftUti,
                onToggle: onToggleUti,
                allowed: true,
                accent: 'amber',
              },
            ] as const
          ).map(({ title, options, selected, onToggle, allowed, accent }) => (
            <fieldset key={title} className="min-w-0 py-2">
              <legend
                className={clsx(
                  'float-left mb-1 flex w-full items-center gap-2 px-2 text-xs font-semibold',
                  !allowed ? 'text-slate-500' : accent === 'red' ? 'text-red-700' : 'text-amber-800'
                )}
              >
                <span
                  className={clsx(
                    'size-1.5 shrink-0 rounded-full',
                    !allowed ? 'bg-slate-300' : accent === 'red' ? 'bg-red-500' : 'bg-amber-500'
                  )}
                />
                {title}
                {!allowed && (
                  <span className="text-[11px] font-normal">(no disponible en Neo)</span>
                )}
              </legend>
              <div className="clear-both">
                {options.map(({ id, label }) => (
                  <CriterionCheckbox
                    key={id}
                    id={id}
                    label={label}
                    checked={selected.has(id)}
                    disabled={!allowed || saving}
                    onToggle={onToggle}
                    accent={accent}
                  />
                ))}
              </div>
            </fieldset>
          ))}
          {evaluationControls && <div className="px-2 py-2">{evaluationControls}</div>}
        </div>
      )}
    </div>
  );
};
