import React from 'react';
import clsx from 'clsx';
import { BiologicalSex, LocalDemographicsState } from './types';

interface DemographicsSexFieldProps {
  localData: LocalDemographicsState;
  setLocalData: React.Dispatch<React.SetStateAction<LocalDemographicsState>>;
  isMissingRequired: boolean;
}

export const DemographicsSexField: React.FC<DemographicsSexFieldProps> = ({
  localData,
  setLocalData,
  isMissingRequired,
}) => (
  <div className="space-y-1">
    <span className="block text-xs font-semibold text-slate-600">Sexo Biológico</span>
    <div
      role="group"
      aria-label="Sexo biológico"
      aria-invalid={isMissingRequired || undefined}
      className={clsx(
        'flex gap-2 rounded-lg border p-0.5 transition-colors',
        isMissingRequired ? 'border-amber-300 bg-amber-50/60' : 'border-transparent'
      )}
    >
      {(['Masculino', 'Femenino', 'Indeterminado'] as const).map(sex => (
        <label
          key={sex}
          className={clsx(
            'cursor-pointer px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all border select-none flex-1 text-center',
            localData.biologicalSex === sex
              ? 'bg-blue-50 border-blue-200 text-blue-700 shadow-sm'
              : 'bg-white border-slate-200 text-slate-500 hover:border-slate-300 hover:bg-slate-50'
          )}
        >
          <input
            type="radio"
            id={`demographics-sex-${sex.toLowerCase()}`}
            name="biologicalSex"
            className="sr-only"
            checked={localData.biologicalSex === sex}
            onChange={() =>
              setLocalData(current => ({ ...current, biologicalSex: sex as BiologicalSex }))
            }
          />
          {sex === 'Masculino' ? 'M' : sex === 'Femenino' ? 'F' : '?'}
          <span className="hidden sm:inline font-normal opacity-80">
            {sex === 'Indeterminado' ? '' : sex.slice(1)}
          </span>
        </label>
      ))}
    </div>
  </div>
);
