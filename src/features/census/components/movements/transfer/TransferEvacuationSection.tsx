import React, { useId, useState } from 'react';
import clsx from 'clsx';
import {
  EVACUATION_METHODS,
  EVACUATION_METHOD_AEROCARDAL,
  EVACUATION_METHOD_COMMERCIAL,
  EVACUATION_METHOD_OTHER,
  TRANSFER_ESCORT_OPTIONS,
} from '@/constants/clinicalMovementConstants';
import type { EvacuationMethodSelection } from '@/constants/clinicalMovementConstants';

interface TransferEvacuationSectionProps {
  evacuationMethod: EvacuationMethodSelection;
  evacuationMethodOther: string;
  transferEscort: string;
  isPredefinedEscort: boolean;
  evacuationMethodError?: string;
  evacuationOtherError?: string;
  escortError?: string;
  onEvacuationMethodChange: (value: string) => void;
  onEvacuationMethodOtherChange: (value: string) => void;
  onEscortSelectChange: (value: string) => void;
  onEscortValueChange: (value: string) => void;
}

export const TransferEvacuationSection: React.FC<TransferEvacuationSectionProps> = ({
  evacuationMethod,
  evacuationMethodOther,
  transferEscort,
  isPredefinedEscort,
  evacuationMethodError,
  evacuationOtherError,
  escortError,
  onEvacuationMethodChange,
  onEvacuationMethodOtherChange,
  onEscortSelectChange,
  onEscortValueChange,
}) => {
  const evacuationMethodId = useId();
  const escortSelectId = useId();
  const evacuationMethodOtherId = useId();
  const [explicitOtherEscort, setExplicitOtherEscort] = useState(false);

  const showEscortField =
    evacuationMethod !== '' && evacuationMethod !== EVACUATION_METHOD_AEROCARDAL;
  const hasCustomEscort = Boolean(transferEscort.trim()) && !isPredefinedEscort;
  const showCustomEscortInput = hasCustomEscort || (explicitOtherEscort && !isPredefinedEscort);
  const escortSelectValue = isPredefinedEscort
    ? transferEscort
    : showCustomEscortInput
      ? 'Otro'
      : '';

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <label
          htmlFor={evacuationMethodId}
          className="block text-[11px] font-medium text-slate-600"
        >
          Medio de Evacuación
        </label>
        <select
          id={evacuationMethodId}
          aria-invalid={Boolean(evacuationMethodError) || undefined}
          className={clsx(
            'h-9 w-full cursor-pointer rounded-lg border bg-white px-2.5 text-sm text-slate-800 transition-colors',
            evacuationMethodError ? 'border-red-300' : 'border-slate-200 hover:border-slate-300'
          )}
          value={evacuationMethod}
          onChange={event => {
            setExplicitOtherEscort(false);
            onEvacuationMethodChange(event.target.value);
          }}
        >
          {evacuationMethod === '' && <option value="">Sin informar — seleccione medio…</option>}
          {EVACUATION_METHODS.map(method => (
            <option key={method} value={method}>
              {method}
            </option>
          ))}
        </select>
        {evacuationMethodError && (
          <p className="mt-1 text-xs font-medium text-red-600">{evacuationMethodError}</p>
        )}
      </div>

      {showEscortField && (
        <div className="space-y-1">
          <label htmlFor={escortSelectId} className="block text-[11px] font-medium text-slate-600">
            {evacuationMethod === EVACUATION_METHOD_COMMERCIAL
              ? 'Acompañante Vuelo Comercial'
              : 'Acompañante de Traslado'}
          </label>
          <div className="space-y-2">
            <select
              id={escortSelectId}
              aria-invalid={Boolean(escortError) || undefined}
              className={clsx(
                'h-9 w-full cursor-pointer rounded-lg border bg-white px-2.5 text-sm text-slate-800 transition-colors',
                escortError ? 'border-red-300' : 'border-slate-200 hover:border-slate-300'
              )}
              value={escortSelectValue}
              onChange={event => {
                const nextValue = event.target.value;
                setExplicitOtherEscort(nextValue === 'Otro');
                onEscortSelectChange(nextValue);
              }}
            >
              {escortSelectValue === '' && (
                <option value="">Sin informar — seleccione acompañante…</option>
              )}
              {TRANSFER_ESCORT_OPTIONS.map(escort => (
                <option key={escort} value={escort}>
                  {escort}
                </option>
              ))}
              <option value="Otro">Otro / Mixto</option>
            </select>
            {showCustomEscortInput && (
              <input
                type="text"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-800 transition-colors hover:border-slate-300"
                aria-label="Especifique acompañante"
                placeholder="Especifique…"
                value={transferEscort}
                onChange={event => onEscortValueChange(event.target.value)}
                autoFocus
              />
            )}
            {escortError && <p className="mt-1 text-xs font-medium text-red-600">{escortError}</p>}
          </div>
        </div>
      )}

      {evacuationMethod === EVACUATION_METHOD_OTHER && (
        <div className="space-y-1">
          <label
            htmlFor={evacuationMethodOtherId}
            className="block text-[11px] font-medium text-slate-600"
          >
            Especifique Método
          </label>
          <input
            id={evacuationMethodOtherId}
            type="text"
            aria-invalid={Boolean(evacuationOtherError) || undefined}
            className={clsx(
              'h-9 w-full rounded-lg border bg-white px-2.5 text-sm text-slate-800 transition-colors',
              evacuationOtherError ? 'border-red-300' : 'border-slate-200 hover:border-slate-300'
            )}
            value={evacuationMethodOther}
            onChange={event => onEvacuationMethodOtherChange(event.target.value)}
            placeholder="Nombre del método…"
            autoFocus
          />
          {evacuationOtherError && (
            <p className="mt-1 text-xs font-medium text-red-600">{evacuationOtherError}</p>
          )}
        </div>
      )}
    </div>
  );
};
