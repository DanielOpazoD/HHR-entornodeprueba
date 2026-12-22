import React, { useId } from 'react';
import clsx from 'clsx';
import { Lock } from 'lucide-react';
import { BED_BLOCK_QUICK_REASONS } from '@/features/census/controllers/bedManagerModalController';

interface BedReasonDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  headerIconColor: string;
  reason: string;
  error: string | null;
  onReasonChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  confirmClassName: string;
  onDangerAction?: () => void;
  dangerActionLabel?: string;
}

/**
 * Inline reason panel rendered inside BedManagerModal (no stacked modal-over-modal).
 * Keeps quick-pick editable chips and keyboard support (Enter to confirm, Escape to cancel).
 */
export const BedReasonDialog: React.FC<BedReasonDialogProps> = ({
  isOpen,
  onClose,
  title,
  headerIconColor,
  reason,
  error,
  onReasonChange,
  onCancel,
  onConfirm,
  confirmLabel,
  confirmClassName,
  onDangerAction,
  dangerActionLabel,
}) => {
  const reasonInputId = useId();

  if (!isOpen) {
    return null;
  }

  return (
    <section
      aria-label={title}
      className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3 animate-fade-in"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <Lock size={15} className={clsx('shrink-0', headerIconColor)} aria-hidden="true" />
        <h4 className="text-sm font-semibold text-slate-800">{title}</h4>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Motivos frecuentes">
        {BED_BLOCK_QUICK_REASONS.map(preset => {
          const isSelected = reason.trim() === preset;
          return (
            <button
              key={preset}
              type="button"
              onClick={() => onReasonChange(preset)}
              className={clsx(
                'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                isSelected
                  ? 'border-teal-600 bg-teal-50 text-teal-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-100'
              )}
            >
              {preset}
            </button>
          );
        })}
      </div>

      <div>
        <label
          htmlFor={reasonInputId}
          className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-slate-500"
        >
          Motivo del Bloqueo
        </label>
        <input
          id={reasonInputId}
          autoFocus
          type="text"
          maxLength={100}
          className={clsx(
            'w-full rounded-lg border bg-white p-2 text-sm text-slate-700 shadow-sm transition-all focus:outline-none focus:ring-2',
            error
              ? 'border-red-300 focus:ring-red-100'
              : 'border-slate-200 focus:border-medical-500 focus:ring-medical-500'
          )}
          placeholder="Ej: Mantención, Aislamiento…"
          value={reason}
          onChange={event => onReasonChange(event.target.value)}
          onKeyDown={event => event.key === 'Enter' && onConfirm()}
        />
        {error && (
          <p className="mt-1 animate-fade-in pl-1 text-[11px] font-medium text-red-600">{error}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {onDangerAction && dangerActionLabel ? (
          <button
            type="button"
            onClick={onDangerAction}
            className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 transition-colors hover:bg-red-50"
          >
            {dangerActionLabel}
          </button>
        ) : null}

        <div className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={clsx(
              'rounded-lg px-3.5 py-1.5 text-xs font-bold text-white transition-all active:scale-95',
              confirmClassName
            )}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </section>
  );
};
