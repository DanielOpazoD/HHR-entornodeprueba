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
      <div className="space-y-1.5">
        <label htmlFor={evacuationMethodId}>Medio de Evacuación</label>
        <select
          id={evacuationMethodId}
          className="w-full p-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none transition-all cursor-pointer"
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
        <div className="space-y-1.5">
          <label htmlFor={escortSelectId}>Acompañante Vuelo Comercial</label>
          <div className="space-y-2">
            <select
              id={escortSelectId}
              className="w-full p-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500/20 focus:outline-none transition-all cursor-pointer"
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
                className="w-full p-2 bg-white border border-slate-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500/20 focus:outline-none transition-all shadow-sm h-9"
                aria-label="Especifique acompañante"
                placeholder="Especifique…"
                value={transferEscort}
                onChange={event => onEscortValueChange(event.target.value)}
                autoFocus
              />
            )}
            {escortError && (
              <p className="text-xs text-red-700 font-medium mt-1 pl-1">{escortError}</p>
            )}
          </div>
        </div>
      )}

      {evacuationMethod === EVACUATION_METHOD_OTHER && (
        <div className="space-y-1.5">
          <label htmlFor={evacuationMethodOtherId}>Especifique Método</label>
          <input
            id={evacuationMethodOtherId}
            type="text"
            className={clsx(
              'w-full p-2 bg-white border rounded-lg text-sm focus:ring-2 focus:outline-none transition-all',
              evacuationOtherError
                ? 'border-red-300 focus:ring-red-100'
                : 'border-slate-200 focus:ring-blue-500/20 focus:border-blue-500'
            )}
            value={evacuationMethodOther}
            onChange={event => onEvacuationMethodOtherChange(event.target.value)}
            placeholder="Nombre del método…"
            autoFocus
          />
          {evacuationOtherError && (
            <p className="text-xs text-red-700 font-medium mt-1 pl-1">{evacuationOtherError}</p>
          )}
        </div>
      )}
    </div>
  );
};
