import React, { useId, useState } from 'react';
import clsx from 'clsx';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import {
  BED_BLOCK_QUICK_REASONS,
  validateBedManagerReason,
} from '@/features/census/controllers/bedManagerModalController';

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
      className={clsx('flex flex-wrap items-center gap-1.5', className)}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      {BED_BLOCK_QUICK_REASONS.map(preset => {
        // Same marking as the quick reasons in the bed manager.
        const selected = reason.trim() === preset;
        return (
          <button
            key={preset}
            type="button"
            onClick={() => {
              setReason(preset);
              setError(null);
            }}
            className={buttonClassName(
              'outline',
              'xs',
              clsx(
                'rounded-full',
                selected ? 'border-teal-600 bg-teal-50 text-teal-800' : 'text-slate-600'
              )
            )}
          >
            {preset}
          </button>
        );
      })}
      <input
        type="text"
        autoFocus
        maxLength={100}
        value={reason}
        aria-label={inputLabel}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder="Motivo de bloqueo…"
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
        className="hhr-field w-44"
      />
      <button type="button" onClick={submit} className={buttonClassName('primary', 'sm')}>
        {submitLabel}
      </button>
      <button type="button" onClick={onCancel} className={buttonClassName('ghost', 'sm')}>
        Cancelar
      </button>
      {error ? (
        <span id={errorId} role="alert" className="text-xs font-medium text-red-700">
          {error}
        </span>
      ) : null}
    </div>
  );
};
