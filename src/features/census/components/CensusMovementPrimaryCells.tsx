import React from 'react';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { formatCensusPatientName } from '@/features/census/domain/patientNameDisplayUtils';
import type { CensusMovementRowBaseViewModel } from '@/features/census/types/censusMovementRowViewModelTypes';

export const UNREPORTED_MOVEMENT_VALUE = (
  <span className="text-slate-500 italic">Sin informar</span>
);

interface CensusMovementPatientIdentityProps {
  name: string;
  identifier: string;
  admissionDate?: string;
}

/** The same two-line identity hierarchy as the occupied-bed census row. */
export const CensusMovementPatientIdentity: React.FC<CensusMovementPatientIdentityProps> = ({
  name,
  identifier,
  admissionDate,
}) => (
  <td className="min-w-48 py-1.5 px-2.5 align-middle">
    <div className="break-words text-[12.5px] font-semibold leading-4 text-slate-800">
      {formatCensusPatientName(name) || '—'}
    </div>
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] leading-tight text-slate-400">
      <span className="whitespace-nowrap tabular-nums">{identifier || '—'}</span>
      {admissionDate ? (
        <span className="whitespace-nowrap">FI: {formatDateDDMMYYYY(admissionDate)}</span>
      ) : null}
    </div>
  </td>
);

interface CensusMovementPrimaryCellsProps {
  viewModel: Pick<
    CensusMovementRowBaseViewModel,
    'bedName' | 'bedType' | 'patientName' | 'rut' | 'admissionDate' | 'diagnosis'
  >;
  showBedType?: boolean;
  onEditDiagnosis?: () => void;
  editDiagnosisLabel?: string;
}

export const CensusMovementPrimaryCells: React.FC<CensusMovementPrimaryCellsProps> = ({
  viewModel,
  showBedType = true,
  onEditDiagnosis,
  editDiagnosisLabel = 'Editar diagnóstico',
}) => {
  const diagnosisContent = viewModel.diagnosis.trim()
    ? viewModel.diagnosis
    : UNREPORTED_MOVEMENT_VALUE;

  return (
    <>
      <td className="py-1.5 px-2.5 text-xs font-medium text-slate-700 whitespace-nowrap">
        {viewModel.bedName}
        {showBedType ? (
          <span className="text-[10px] text-slate-400"> ({viewModel.bedType})</span>
        ) : null}
      </td>
      <CensusMovementPatientIdentity
        name={viewModel.patientName}
        identifier={viewModel.rut}
        admissionDate={viewModel.admissionDate}
      />
      <td className="py-1.5 px-2.5 text-xs text-slate-600">
        {onEditDiagnosis ? (
          <button
            type="button"
            onClick={onEditDiagnosis}
            aria-label={editDiagnosisLabel}
            className="rounded text-left underline decoration-slate-300 decoration-dotted underline-offset-4 transition-colors hover:text-teal-700 hover:decoration-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600/40 print:no-underline"
          >
            {diagnosisContent}
          </button>
        ) : (
          diagnosisContent
        )}
      </td>
    </>
  );
};
