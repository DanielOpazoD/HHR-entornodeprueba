/**
 * ExamPatientInfo Component
 * Displays patient information section in the laboratory request form.
 */

import { Minus, Plus } from 'lucide-react';
import { MAX_EXAM_COPIES } from './examRequestController';
import type { PatientData } from '@/types/domain/patient';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { formatPatientDisplayName } from '@/features/census/domain/patientNameDisplayUtils';

interface ExamPatientInfoProps {
  patient: PatientData;
  recordDate?: string;
}

const copyButtonClass =
  'inline-flex size-7 items-center justify-center rounded text-slate-600 hover:bg-teal-50 hover:text-teal-800 disabled:pointer-events-none disabled:text-slate-300';

export const ExamPatientSummary = ({
  patient,
  recordDate,
  showName,
  copies,
  onChangeCopies,
}: ExamPatientInfoProps & {
  showName: boolean;
  copies: number;
  onChangeCopies: (delta: -1 | 1) => void;
}) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-slate-600">
    {showName && (
      <strong className="text-slate-800">
        {patient.bedName} {formatPatientDisplayName(patient)}
      </strong>
    )}
    <span>
      {patient.documentType || 'RUT'}{' '}
      <b className="font-semibold text-slate-800">{patient.rut || '—'}</b>
    </span>
    <span>
      Nacimiento{' '}
      <b className="font-medium text-slate-800">
        {patient.birthDate ? formatDateDDMMYYYY(patient.birthDate) : '—'}
      </b>
    </span>
    <span>
      Fecha{' '}
      <b className="font-medium text-slate-800">
        {formatDateDDMMYYYY(recordDate || getTodayISO())}
      </b>
    </span>
    <div
      role="group"
      aria-label="Copias de este paciente"
      className="inline-flex items-center gap-2"
    >
      <span className="font-medium">Copias</span>
      <div className="inline-flex items-center rounded-md border border-slate-300 bg-white">
        <button
          type="button"
          className={copyButtonClass}
          aria-label="Quitar una copia"
          disabled={copies === 1}
          onClick={() => onChangeCopies(-1)}
        >
          <Minus size={13} aria-hidden="true" />
        </button>
        <span
          aria-live="polite"
          aria-atomic="true"
          className="min-w-5 text-center font-semibold text-slate-900"
        >
          {copies}
        </span>
        <button
          type="button"
          className={copyButtonClass}
          aria-label="Agregar una copia"
          disabled={copies === MAX_EXAM_COPIES}
          onClick={() => onChangeCopies(1)}
        >
          <Plus size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
);

export const ExamPatientInfo = ({
  patient,
  recordDate,
  diagnosis = patient.pathology,
}: ExamPatientInfoProps & { diagnosis?: string }) => {
  const requestDate = recordDate || getTodayISO();

  return (
    <div className="border border-slate-400 p-1 mb-1">
      <div className="grid grid-cols-12 gap-x-2 border-b border-slate-200 pb-1 mb-1">
        <div className="col-span-10 flex gap-2">
          <span className="text-[9px] font-black text-slate-900 uppercase whitespace-nowrap">
            NOMBRES Y APELLIDOS:
          </span>
          {/* min-h lets a long name wrap inside its box instead of over the RUT row. */}
          <div className="text-[14px] font-bold text-slate-900 border-b border-slate-900 flex-1 min-h-6 px-1 uppercase leading-none break-words">
            {formatPatientDisplayName(patient)}
          </div>
        </div>
        <div className="col-span-2 flex gap-1">
          <span className="text-[9px] font-black text-slate-900 uppercase">FICHA:</span>
          <div className="border-b border-slate-900 flex-1 h-6"></div>
        </div>
      </div>
      <div className="grid grid-cols-12 gap-x-4 border-b border-slate-200 pb-1 mb-1">
        <div className="col-span-4 flex gap-2">
          <span className="text-[9px] font-black text-slate-900 uppercase">RUT:</span>
          <div className="text-[14px] font-bold text-slate-900 border-b border-slate-900 flex-1 h-6 px-1 uppercase leading-none">
            {patient.rut}
          </div>
        </div>
        <div className="col-span-5 flex gap-2">
          <span className="text-[9px] font-black text-slate-900 uppercase">
            FECHA DE NACIMIENTO:
          </span>
          <div className="text-[14px] font-bold text-slate-900 border-b border-slate-900 flex-1 h-6 px-1 uppercase leading-none">
            {patient.birthDate ? formatDateDDMMYYYY(patient.birthDate) : '-'}
          </div>
        </div>
        <div className="col-span-3 flex gap-2">
          <span className="text-[9px] font-black text-slate-900 uppercase">FECHA:</span>
          <div className="text-[14px] font-bold text-slate-900 border-b border-slate-900 flex-1 h-6 px-1 uppercase leading-none">
            {formatDateDDMMYYYY(requestDate)}
          </div>
        </div>
      </div>
      <div className="flex gap-2">
        <span className="text-[9px] font-black text-slate-900 uppercase">DIAGNOSTICO:</span>
        <div
          data-testid="exam-request-print-diagnostico"
          className="text-[14px] font-bold text-slate-900 border-b border-slate-900 flex-1 min-w-0 min-h-5 px-1 whitespace-pre-wrap [overflow-wrap:anywhere] uppercase leading-tight"
        >
          {diagnosis}
        </div>
      </div>
    </div>
  );
};
