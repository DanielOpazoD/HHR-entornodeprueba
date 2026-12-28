import React from 'react';
import clsx from 'clsx';
import { Bed, UserPlus } from 'lucide-react';
import { LocalDemographicsState } from './types';

interface DemographicsHeaderProps {
  bedId: string;
  displayName: string;
  displayRut: string;
  age?: string;
  isClinicalCribPatient: boolean;
  localData: LocalDemographicsState;
  setLocalData: React.Dispatch<React.SetStateAction<LocalDemographicsState>>;
}

export const DemographicsHeader: React.FC<DemographicsHeaderProps> = ({
  bedId,
  displayName,
  displayRut,
  age,
  isClinicalCribPatient,
  localData,
  setLocalData,
}) => {
  const fillDemoPatient = () => {
    setLocalData(prev => ({
      ...prev,
      firstName: 'Degaro',
      lastName: 'Opisu',
      secondLastName: 'Doliceg',
      provisionalName: '',
      identityStatus: 'official',
      documentType: 'RUT',
      rut: '17.752.753-K',
      birthDate: '1990-11-15',
    }));
  };

  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-700">
            <Bed size={12} className="text-teal-700" aria-hidden="true" />
            Cama {bedId}
          </span>
          <p className="truncate text-sm font-semibold text-slate-900">{displayName}</p>
          <span className="text-slate-300" aria-hidden="true">
            ·
          </span>
          <p className="text-xs font-medium tabular-nums text-slate-500">{displayRut}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {age && (
            <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-600">
              {age}
            </span>
          )}
          <button
            type="button"
            aria-label="Rellenar paciente ficticio"
            title="Rellenar paciente ficticio"
            onClick={fillDemoPatient}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            <UserPlus size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {isClinicalCribPatient && (
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-50/70 p-0.5">
          <button
            type="button"
            className={clsx(
              'px-2 py-1 rounded-md text-xs font-semibold transition-colors',
              localData.identityStatus === 'provisional'
                ? 'bg-white text-teal-800 shadow-2xs ring-1 ring-slate-200/80'
                : 'text-slate-500 hover:text-slate-800'
            )}
            onClick={() =>
              setLocalData(prev => ({
                ...prev,
                identityStatus: 'provisional',
                documentType: 'RUT',
                rut: '',
              }))
            }
          >
            RN provisional
          </button>
          <button
            type="button"
            className={clsx(
              'px-2 py-1 rounded-md text-xs font-semibold transition-colors',
              localData.identityStatus === 'official'
                ? 'bg-white text-teal-800 shadow-2xs ring-1 ring-slate-200/80'
                : 'text-slate-500 hover:text-slate-800'
            )}
            onClick={() =>
              setLocalData(prev => ({
                ...prev,
                identityStatus: 'official',
              }))
            }
          >
            Identidad oficial
          </button>
        </div>
      )}
    </>
  );
};
