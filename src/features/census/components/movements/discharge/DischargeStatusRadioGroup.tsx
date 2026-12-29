import React from 'react';
import clsx from 'clsx';
import type { DischargeStatus } from '@/constants/clinicalMovementConstants';

interface DischargeStatusRadioGroupProps {
  inputName: string;
  label: string;
  status: DischargeStatus | undefined;
  onChange: (status: DischargeStatus) => void;
}

export const DischargeStatusRadioGroup: React.FC<DischargeStatusRadioGroupProps> = ({
  inputName,
  label,
  status,
  onChange,
}) => (
  <fieldset className="space-y-1.5">
    <legend className="block text-[11px] font-medium text-slate-600">{label}</legend>
    <div className="grid max-w-[240px] grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-50/70 p-0.5">
      <label
        className={clsx(
          'flex h-8 cursor-pointer items-center justify-center rounded-md text-xs font-medium transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-teal-700',
          status === 'Vivo'
            ? 'bg-white font-semibold text-teal-800 shadow-xs ring-1 ring-teal-600/20'
            : 'text-slate-600 hover:text-slate-800'
        )}
      >
        <input
          type="radio"
          name={inputName}
          value="Vivo"
          checked={status === 'Vivo'}
          onChange={() => onChange('Vivo')}
          className="sr-only"
        />
        <span>Vivo</span>
      </label>
      <label
        className={clsx(
          'flex h-8 cursor-pointer items-center justify-center rounded-md text-xs font-medium transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-teal-700',
          status === 'Fallecido'
            ? 'bg-white font-semibold text-rose-700 shadow-xs ring-1 ring-rose-500/25'
            : 'text-slate-600 hover:text-slate-800'
        )}
      >
        <input
          type="radio"
          name={inputName}
          value="Fallecido"
          checked={status === 'Fallecido'}
          onChange={() => onChange('Fallecido')}
          className="sr-only"
        />
        <span>Fallecido</span>
      </label>
    </div>
  </fieldset>
);
