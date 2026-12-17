import React from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { formatAge } from '@/utils/ageDisplayUtils';
import { calculateOperationalHospitalizedDays } from '@/utils/clinicalDayUtils';

interface ClinicalPanelHeadingProps {
  patientName: string;
  bedId: string;
  patientAge?: string;
  diagnosis?: string;
  admissionDate?: string;
  censusDate?: string;
  isWide: boolean;
  onToggleWidth?: () => void;
  onClose: () => void;
}

export const ClinicalPanelHeading: React.FC<ClinicalPanelHeadingProps> = ({
  patientName,
  bedId,
  patientAge,
  diagnosis,
  admissionDate,
  censusDate,
  isWide,
  onToggleWidth,
  onClose,
}) => {
  const formattedAge = formatAge(patientAge);
  const hospitalizedDays =
    admissionDate && censusDate
      ? calculateOperationalHospitalizedDays(admissionDate, censusDate)
      : null;
  const cleanDiagnosis = diagnosis?.trim() ?? '';

  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <h2 className="break-words text-[15px] font-semibold leading-snug text-slate-900 sm:text-base">
          {patientName}
        </h2>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium tabular-nums text-slate-600">
          <span className="rounded bg-teal-50 px-1.5 py-0.5 font-semibold text-teal-800">
            Cama {bedId}
          </span>
          {formattedAge && <span>{formattedAge}</span>}
          {hospitalizedDays !== null && (
            <span className="border-l border-slate-300 pl-2">
              {hospitalizedDays} {hospitalizedDays === 1 ? 'día' : 'días'}
            </span>
          )}
        </p>
        {cleanDiagnosis && (
          <p
            className="mt-1 line-clamp-2 break-words text-[13px] leading-snug text-slate-700"
            title={cleanDiagnosis}
          >
            {cleanDiagnosis}
          </p>
        )}
      </div>
      {onToggleWidth && (
        <button
          type="button"
          onClick={onToggleWidth}
          aria-pressed={isWide}
          aria-label={isWide ? 'Reducir panel de lectura' : 'Ampliar panel de lectura'}
          title={isWide ? 'Reducir lectura' : 'Ampliar lectura'}
          className="hidden size-8 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 sm:inline-flex focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
        >
          {isWide ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
      )}
      <button
        type="button"
        onClick={onClose}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
        title="Cerrar"
        aria-label="Cerrar panel clínico"
      >
        <X size={18} />
      </button>
    </div>
  );
};
