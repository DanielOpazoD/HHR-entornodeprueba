import React from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Minimize2, X } from 'lucide-react';
import { formatRut } from '@/utils/rutUtils';
import { formatAge } from '@/utils/ageDisplayUtils';
import { calculateOperationalHospitalizedDays } from '@/utils/clinicalDayUtils';

interface ClinicalPanelHeadingProps {
  patientName: string;
  bedId: string;
  patientAge?: string;
  patientRun?: string;
  patientDocumentType?: 'RUT' | 'Pasaporte';
  admissionDate?: string;
  censusDate?: string;
  isWide: boolean;
  onNavigatePrevious?: () => void;
  onNavigateNext?: () => void;
  onToggleWidth?: () => void;
  onClose: () => void;
}

export const ClinicalPanelHeading: React.FC<ClinicalPanelHeadingProps> = ({
  patientName,
  bedId,
  patientAge,
  patientRun,
  patientDocumentType = 'RUT',
  admissionDate,
  censusDate,
  isWide,
  onNavigatePrevious,
  onNavigateNext,
  onToggleWidth,
  onClose,
}) => {
  const formattedAge = formatAge(patientAge);
  const hospitalizedDays =
    admissionDate && censusDate
      ? calculateOperationalHospitalizedDays(admissionDate, censusDate)
      : null;
  const identifier = patientRun?.trim();

  return (
    <>
      <div className="flex w-full items-center gap-1">
        <h2 className="min-w-0 flex-1 break-words text-[15px] font-semibold leading-tight text-slate-900">
          {patientName}
        </h2>
        {(onNavigatePrevious || onNavigateNext) && (
          <div className="flex shrink-0 items-center border-r border-slate-200 pr-1">
            <button
              type="button"
              onClick={onNavigatePrevious}
              disabled={!onNavigatePrevious}
              className="inline-flex size-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:text-slate-300"
              title="Paciente anterior (Alt + ←)"
              aria-label="Ir al paciente anterior"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              onClick={onNavigateNext}
              disabled={!onNavigateNext}
              className="inline-flex size-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:text-slate-300"
              title="Paciente siguiente (Alt + →)"
              aria-label="Ir al paciente siguiente"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        )}
        {onToggleWidth && (
          <button
            type="button"
            onClick={onToggleWidth}
            aria-pressed={isWide}
            aria-label={isWide ? 'Reducir panel de lectura' : 'Ampliar panel de lectura'}
            title={isWide ? 'Reducir lectura' : 'Ampliar lectura'}
            className="hidden size-6 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 sm:inline-flex focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            {isWide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
          title="Cerrar"
          aria-label="Cerrar panel clínico"
        >
          <X size={16} />
        </button>
      </div>
      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium tabular-nums text-slate-600">
        <span className="rounded bg-teal-50 px-1.5 py-0.5 font-semibold text-teal-800">
          Cama {bedId}
        </span>
        {identifier && identifier !== '-' && (
          <span className="break-all text-slate-800">
            {patientDocumentType}{' '}
            {patientDocumentType === 'RUT' && /^[\d.]+-?[\dkK]$/.test(identifier)
              ? formatRut(identifier)
              : identifier}
          </span>
        )}
        {formattedAge && <span className="border-l border-slate-200 pl-1.5">{formattedAge}</span>}
        {hospitalizedDays !== null && (
          <span className="whitespace-nowrap">
            {hospitalizedDays} {hospitalizedDays === 1 ? 'día' : 'días'}
          </span>
        )}
      </p>
    </>
  );
};
