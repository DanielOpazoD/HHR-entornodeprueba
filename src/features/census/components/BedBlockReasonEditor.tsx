import React, { useId, useState } from 'react';
import clsx from 'clsx';
import { BedBlockSchema } from '@/features/census/domain/inputSchemas';
import {
  failWithCode,
  ok,
  type ControllerResult,
} from '@/features/census/controllers/controllerResult';

export type BedManagerReasonValidationErrorCode = 'INVALID_REASON';

export const BED_BLOCK_QUICK_REASONS = ['Aislamiento', 'Mantención', 'Aseo terminal'] as const;

export const validateBedManagerReason = (
  reason: string
): ControllerResult<string, BedManagerReasonValidationErrorCode> => {
  const trimmed = reason.trim();
  const parsed = BedBlockSchema.safeParse({ reason: trimmed });
  if (!parsed.success) {
    return failWithCode('INVALID_REASON', parsed.error.issues[0]?.message || 'Motivo inválido');
  }

  return ok(trimmed);
};

interface BedBlockReasonEditorProps {
  /** Reason already on the bed; empty when blocking a free bed. */
  initialReason?: string;
  /** Accessible name of the reason field; it names the bed. */
  inputLabel: string;
  submitLabel: string;
  /** Receives the trimmed, validated reason. The caller closes the editor. */
  onSubmit: (reason: string) => void;
  onCancel: () => void;
  className?: string;
}

/**
 * Inline block-reason editor shared by the free-bed row and the blocked-bed row.
 * A quick reason fills the field, Enter saves, Escape cancels and the error stays inline.
 */
export const BedBlockReasonEditor: React.FC<BedBlockReasonEditorProps> = ({
  initialReason = '',
  inputLabel,
  submitLabel,
  onSubmit,
  onCancel,
  className,
}) => {
  const [reason, setReason] = useState(initialReason);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();

  const submit = () => {
    const validation = validateBedManagerReason(reason);
    if (!validation.ok) {
      setError(validation.error.message);
      return;
    }
    onSubmit(validation.value);
  };

  return (
    <div
      className={clsx('flex flex-wrap items-center gap-1', className)}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="inline-flex items-center gap-1">
        {BED_BLOCK_QUICK_REASONS.map(preset => {
          const selected = reason.trim() === preset;
          return (
            <button
              key={preset}
              type="button"
              onClick={() => {
                setReason(preset);
                setError(null);
              }}
              className={clsx(
                'inline-flex h-6 items-center rounded-md border px-2 text-[11px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700',
                selected
                  ? 'border-teal-600/70 bg-teal-50 font-semibold text-teal-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800'
              )}
            >
              {preset}
            </button>
          );
        })}
      </div>
      <span className="mx-0.5 hidden h-3.5 w-px bg-slate-200 sm:inline-block" aria-hidden="true" />
      <input
        type="text"
        autoFocus
        maxLength={100}
        value={reason}
        aria-label={inputLabel}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder="Otro motivo…"
        onChange={event => {
          setReason(event.target.value);
          if (error) setError(null);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            submit();
          }
        }}
        className={clsx(
          'h-6 w-44 rounded-md border bg-white px-2 text-xs text-slate-800 placeholder:text-slate-400 transition-colors focus:outline-none',
          error
            ? 'border-red-400 focus:border-red-500 focus:ring-1 focus:ring-red-500/25'
            : 'border-slate-200 focus:border-teal-600 focus:ring-1 focus:ring-teal-600/25'
        )}
      />
      <button
        type="button"
        onClick={submit}
        className="inline-flex h-6 items-center rounded-md bg-teal-700 px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
      >
        {submitLabel}
      </button>
      <button
        type="button"
        onClick={onCancel}
        className="inline-flex h-6 items-center rounded-md px-2 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
      >
        Cancelar
      </button>
      {error ? (
        <span id={errorId} role="alert" className="text-[11px] font-medium text-red-700">
          {error}
        </span>
      ) : null}
    </div>
  );
};
