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
      className="grid grid-cols-3 gap-0.5 rounded-lg border border-slate-200 bg-slate-50/70 p-0.5"
    >
      {(['Masculino', 'Femenino', 'Indeterminado'] as const).map(sex => (
        <label
          key={sex}
          className={clsx(
            'cursor-pointer rounded-md px-2 py-1.5 text-center text-xs transition-colors select-none',
            localData.biologicalSex === sex
              ? 'bg-white font-semibold text-teal-800 shadow-2xs ring-1 ring-slate-200/80'
              : 'font-medium text-slate-500 hover:text-slate-800'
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
          <span className="hidden sm:inline font-normal opacity-85">
            {sex === 'Indeterminado' ? '' : sex.slice(1)}
          </span>
        </label>
      ))}
    </div>
  </div>
);
