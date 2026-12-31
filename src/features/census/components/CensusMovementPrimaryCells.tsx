import React from 'react';
import type { CensusMovementRowBaseViewModel } from '@/features/census/types/censusMovementRowViewModelTypes';
import { CensusMovementPatientIdentity } from './CensusMovementPatientIdentity';

export const UNREPORTED_MOVEMENT_VALUE = (
  <span className="text-slate-500 italic">Sin informar</span>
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
