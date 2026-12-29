import React, { useId } from 'react';
import clsx from 'clsx';
import {
  EVACUATION_METHODS,
  EVACUATION_METHOD_COMMERCIAL,
  EVACUATION_METHOD_OTHER,
  TRANSFER_ESCORT_OPTIONS,
} from '@/constants/clinicalMovementConstants';
import type { EvacuationMethod } from '@/constants/clinicalMovementConstants';

interface TransferEvacuationSectionProps {
  evacuationMethod: EvacuationMethod;
  evacuationMethodOther: string;
  transferEscort: string;
  isPredefinedEscort: boolean;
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
          className="h-9 w-full cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-800 transition-colors hover:border-slate-300"
          value={evacuationMethod}
          onChange={event => onEvacuationMethodChange(event.target.value)}
        >
          {EVACUATION_METHODS.map(method => (
            <option key={method} value={method}>
              {method}
            </option>
          ))}
        </select>
      </div>

      {evacuationMethod === EVACUATION_METHOD_COMMERCIAL && (
        <div className="space-y-1">
          <label htmlFor={escortSelectId} className="block text-[11px] font-medium text-slate-600">
            Acompañante Vuelo Comercial
          </label>
          <div className="space-y-2">
            <select
              id={escortSelectId}
              className="h-9 w-full cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-800 transition-colors hover:border-slate-300"
              value={isPredefinedEscort ? transferEscort : 'Otro'}
              onChange={event => onEscortSelectChange(event.target.value)}
            >
              {TRANSFER_ESCORT_OPTIONS.map(escort => (
                <option key={escort} value={escort}>
                  {escort}
                </option>
              ))}
              <option value="Otro">Otro / Mixto</option>
            </select>
            {!isPredefinedEscort && (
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
