import React from 'react';
import clsx from 'clsx';
import { DISCHARGE_TYPES, DISCHARGE_TYPE_OTHER } from '@/constants/clinicalMovementConstants';
import type { DischargeType } from '@/types/domain/movements';

interface DischargeTypeSelectorProps {
  selectedType: DischargeType;
  otherDetails: string;
  otherError?: string;
  onTypeChange: (type: DischargeType) => void;
  onOtherDetailsChange: (value: string) => void;
}

export const DischargeTypeSelector: React.FC<DischargeTypeSelectorProps> = ({
  selectedType,
  otherDetails,
  otherError,
  onTypeChange,
  onOtherDetailsChange,
}) => (
  <fieldset className="space-y-1.5">
    <legend className="block text-[11px] font-medium text-slate-600">Tipo de alta</legend>
    <div className="space-y-1">
      {DISCHARGE_TYPES.map(item => {
        const selected = selectedType === item;
        return (
          <label
            key={item}
            className={clsx(
              'flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 transition-colors',
              selected
                ? 'border-teal-600/30 bg-teal-50/50 text-slate-900'
                : 'border-slate-200/80 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-800'
            )}
          >
            <input
              type="radio"
              name="dischargeType"
              checked={selected}
              onChange={() => onTypeChange(item)}
              className="size-3.5 accent-teal-700"
            />
            <span className={clsx('text-[13px]', selected ? 'font-medium' : 'font-normal')}>
              {item === 'Domicilio (Habitual)' ? 'Alta a domicilio (Habitual)' : item}
            </span>
          </label>
        );
      })}
    </div>

    {selectedType === DISCHARGE_TYPE_OTHER && (
      <div className="pt-1">
        <input
          type="text"
          placeholder="Especifique motivo…"
          value={otherDetails}
          onChange={event => onOtherDetailsChange(event.target.value)}
          aria-invalid={Boolean(otherError) || undefined}
          className={clsx(
            'h-9 w-full rounded-lg border bg-white px-2.5 text-sm text-slate-800 transition-colors',
            otherError ? 'border-red-300' : 'border-slate-200 hover:border-slate-300'
          )}
          autoFocus
        />
        {otherError && <p className="mt-1 text-xs font-medium text-red-600">{otherError}</p>}
      </div>
    )}
  </fieldset>
);
