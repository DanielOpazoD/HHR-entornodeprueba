import clsx from 'clsx';
import { RadiologyExamViewers } from './RadiologyExamViewers';
import { Calendar, Check, ClipboardCopy, FileText, Loader2, Printer, Search } from 'lucide-react';
import { XRayIcon } from '@/components/ui/XRayIcon';
import {
  describeMMRADRegisteredPatient,
  type MMRADExam,
  type MMRADSearchResult,
} from '../services/mmradService';
import { buildMMRADExamKey } from '../controllers/radiologyViewerModalController';
import {
  buildRadiologyResultsEmptyMessage,
  countMMRADExamsForModality,
  hasMMRADStructuredReport,
  shouldHideMMRADStatusBadge,
} from '../controllers/radiologyViewerContentController';

interface RadiologyPatient {
  bedId: string;
  label: string;
  patientName: string;
  rut: string;
  diagnosis?: string;
}

interface RadiologyViewerControlsProps {
  uniquePatients: RadiologyPatient[];
  selectedRut: string;
  isLoading: boolean;
  dateFrom: string;
  dateTo: string;
  onPatientChange: (rut: string) => void;
  onSearch: () => void;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
  onSetDatePreset: (preset: 'last-month' | 'last-year' | 'last-5-years') => void;
  onClearDates: () => void;
}

export const RadiologyViewerControls = ({
  uniquePatients,
  selectedRut,
  isLoading,
  dateFrom,
  dateTo,
  onPatientChange,
  onSearch,
  onDateFromChange,
  onDateToChange,
  onSetDatePreset,
  onClearDates,
}: RadiologyViewerControlsProps) => (
  <div className="mb-4 space-y-2">
    <div className="flex items-center gap-2">
      <label className="flex min-w-0 flex-1 items-center gap-2">
        <span className="sr-only shrink-0 text-xs font-medium text-slate-600 sm:not-sr-only">
          Paciente
        </span>
        <select
          value={selectedRut}
          onChange={e => onPatientChange(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-700 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10"
        >
          {uniquePatients.map(patient => (
            <option key={patient.bedId} value={patient.rut}>
              {patient.label} ({patient.rut})
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        onClick={onSearch}
        disabled={!selectedRut || isLoading}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-2 text-[13px] font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
      >
        {isLoading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
        Buscar
      </button>
    </div>

    <div className="flex flex-wrap items-center gap-2">
      <Calendar size={13} className="shrink-0 text-slate-500" aria-hidden="true" />
      <input
        type="date"
        value={dateFrom}
        onChange={e => onDateFromChange(e.target.value)}
        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[12px] text-slate-600 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/10"
        aria-label="Fecha desde"
        title="Fecha desde"
      />
      <span className="text-[10px] text-slate-400">—</span>
      <input
        type="date"
        value={dateTo}
        onChange={e => onDateToChange(e.target.value)}
        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[12px] text-slate-600 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/10"
        aria-label="Fecha hasta"
        title="Fecha hasta"
      />
      <button
        type="button"
        onClick={() => onSetDatePreset('last-month')}
        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-medium text-slate-500 transition-colors hover:bg-slate-100"
      >
        Último mes
      </button>
      <button
        type="button"
        onClick={() => onSetDatePreset('last-year')}
        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-medium text-slate-500 transition-colors hover:bg-slate-100"
      >
        Último año
      </button>
      <button
        type="button"
        onClick={() => onSetDatePreset('last-5-years')}
        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-medium text-slate-500 transition-colors hover:bg-slate-100"
      >
        Últimos 5 años
      </button>
      {(dateFrom || dateTo) && (
        <button
          type="button"
          onClick={onClearDates}
          className="text-[10px] text-slate-400 transition-colors hover:text-slate-600"
        >
          Limpiar
        </button>
      )}
    </div>
  </div>
);

export const RadiologyViewerProgress = ({
  progress,
}: {
  progress: { pct: number; text: string } | null;
}) =>
  progress ? (
    <div className="mb-4">
      <div className="h-[3px] w-full overflow-hidden rounded-full bg-slate-200/80">
        <div
          className="h-full rounded-full bg-gradient-to-r from-violet-500 to-violet-400 transition-[width] duration-500 ease-out"
          style={{ width: `${progress.pct}%` }}
        />
      </div>
      <p className="mt-1.5 text-center text-[11px] text-slate-400">{progress.text}</p>
    </div>
  ) : null;

const RadiologyViewerResultsHeader = ({
  result,
  modalities,
  activeModTab,
  filteredCount,
  onTabChange,
}: {
  result: MMRADSearchResult;
  modalities: string[];
  activeModTab: string | null;
  filteredCount: number;
  onTabChange: (modality: string | null) => void;
}) => (
  <>
    {modalities.length > 1 && (
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => onTabChange(null)}
          aria-pressed={activeModTab === null}
          className={clsx(
            'rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-all',
            activeModTab === null
              ? 'bg-violet-100 text-violet-800'
              : 'bg-slate-50 text-slate-500 hover:bg-slate-100'
          )}
        >
          Todos ({result.examenes.length})
        </button>
        {modalities.map(modality => {
          const count = countMMRADExamsForModality(result, modality);
          return (
            <button
              key={modality}
              type="button"
              onClick={() => onTabChange(modality)}
              aria-pressed={activeModTab === modality}
              className={clsx(
                'rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-all',
                activeModTab === modality
                  ? 'bg-violet-100 text-violet-800'
                  : 'bg-slate-50 text-slate-500 hover:bg-slate-100'
              )}
            >
              {modality} ({count})
            </button>
          );
        })}
      </div>
    )}

    {modalities.length <= 1 && (
      <p className="text-xs text-slate-600">
        {filteredCount} {filteredCount === 1 ? 'examen' : 'exámenes'}
      </p>
    )}
  </>
);

const examActionClass =
  'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-violet-600';
const neutralExamActionClass = 'text-slate-700 hover:bg-slate-100';

const RadiologyExamCard = ({
  exam,
  onOpenPdf,
  onOpenPortalReceipt,
  onOpenDicom,
  onCopyReport,
  isCopyConfirmed,
}: {
  exam: MMRADExam;
  onOpenPdf: (exam: MMRADExam) => void;
  onOpenPortalReceipt: (exam: MMRADExam) => void;
  onOpenDicom?: (exam: MMRADExam) => void;
  onCopyReport: (exam: MMRADExam) => void;
  isCopyConfirmed: boolean;
}) => {
  const hideStatusBadge = shouldHideMMRADStatusBadge(exam);
  const hasStructuredReport = hasMMRADStructuredReport(exam);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h4 className="break-words text-sm font-semibold text-slate-900">
            {exam.nombre_examen || 'Examen sin nombre'}
          </h4>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            {exam.fecha_examen && <span>{exam.fecha_examen}</span>}
            {exam.mod && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                {exam.mod}
              </span>
            )}
          </div>
        </div>
        {!hideStatusBadge && exam.estado && (
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              exam.estado.toLowerCase() === 'validado'
                ? 'border border-emerald-200/80 bg-emerald-50 text-emerald-700'
                : 'border border-amber-200/80 bg-amber-50 text-amber-700'
            }`}
          >
            {exam.estado}
          </span>
        )}
      </div>
      {exam.registered_patient_id && (
        <p
          role="note"
          className="my-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          {describeMMRADRegisteredPatient(exam.registered_patient_id, exam.registered_patient_name)}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-start gap-1.5">
        {exam.dicom_url && (
          <RadiologyExamViewers
            viewerUrl={exam.dicom_url}
            onOpenLocal={onOpenDicom ? () => onOpenDicom(exam) : undefined}
          />
        )}
        {exam.pdf_url && (
          <button
            type="button"
            onClick={() => onOpenPdf(exam)}
            className={clsx(examActionClass, neutralExamActionClass)}
          >
            <FileText size={14} aria-hidden="true" />
            Informe PDF
          </button>
        )}
        {exam.portal_web_receipt_url && (
          <button
            type="button"
            onClick={() => onOpenPortalReceipt(exam)}
            className={clsx(examActionClass, neutralExamActionClass)}
          >
            <Printer size={14} aria-hidden="true" />
            Comprobante portal
          </button>
        )}
        {hasStructuredReport && (
          <button
            type="button"
            onClick={() => onCopyReport(exam)}
            className={clsx(
              examActionClass,
              isCopyConfirmed ? 'bg-emerald-50 text-emerald-800' : neutralExamActionClass
            )}
          >
            {isCopyConfirmed ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <ClipboardCopy size={14} aria-hidden="true" />
            )}
            {isCopyConfirmed ? 'Copiado' : 'Copiar informe'}
          </button>
        )}
        {!exam.pdf_url &&
          !exam.portal_web_receipt_url &&
          !exam.dicom_url &&
          !hasStructuredReport && (
            <span className="text-[11px] italic text-slate-400">Sin acciones disponibles</span>
          )}
      </div>
    </div>
  );
};

export const RadiologyViewerResults = ({
  result,
  isLoading,
  modalities,
  activeModTab,
  filteredExams,
  onTabChange,
  onOpenPdf,
  onOpenPortalReceipt,
  onOpenDicom,
  onCopyReport,
  copiedReportExamKey,
}: {
  result: MMRADSearchResult | null;
  isLoading: boolean;
  modalities: string[];
  activeModTab: string | null;
  filteredExams: MMRADExam[];
  onTabChange: (modality: string | null) => void;
  onOpenPdf: (exam: MMRADExam) => void;
  onOpenPortalReceipt: (exam: MMRADExam) => void;
  onOpenDicom?: (exam: MMRADExam) => void;
  onCopyReport: (exam: MMRADExam) => void;
  copiedReportExamKey: string | null;
}) => {
  if (!result || isLoading) return null;

  return (
    <div className="space-y-3">
      <RadiologyViewerResultsHeader
        result={result}
        modalities={modalities}
        activeModTab={activeModTab}
        filteredCount={filteredExams.length}
        onTabChange={onTabChange}
      />

      {result.check_digit_search === 'partial' && (
        <p role="note" className="text-[11px] text-amber-700">
          No se pudo revisar si MMRAD tiene exámenes de este paciente con otro dígito verificador.
          Vuelve a buscar para completarlo.
        </p>
      )}

      {filteredExams.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <XRayIcon size={28} className="mb-2 text-slate-200" />
          <p className="text-[13px] text-slate-400">
            {buildRadiologyResultsEmptyMessage(activeModTab)}
          </p>
        </div>
      ) : (
        filteredExams.map((exam, index) => (
          <RadiologyExamCard
            key={`${buildMMRADExamKey(exam)}:${index}`}
            exam={exam}
            onOpenPdf={onOpenPdf}
            onOpenPortalReceipt={onOpenPortalReceipt}
            onOpenDicom={onOpenDicom}
            onCopyReport={onCopyReport}
            isCopyConfirmed={copiedReportExamKey === buildMMRADExamKey(exam)}
          />
        ))
      )}
    </div>
  );
};

export const RadiologyViewerEmptyState = () => (
  <div className="flex flex-col items-center justify-center py-12 text-center">
    <span className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-300">
      <XRayIcon size={26} />
    </span>
    <p className="text-[13px] font-medium text-slate-400">Selecciona un paciente y busca</p>
    <p className="mt-0.5 text-[11px] text-slate-300">
      Los exámenes del RIS MMRAD se mostrarán aquí
    </p>
  </div>
);
