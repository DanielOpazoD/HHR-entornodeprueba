import React from 'react';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { formatCensusPatientName } from '@/features/census/domain/patientNameDisplayUtils';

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
