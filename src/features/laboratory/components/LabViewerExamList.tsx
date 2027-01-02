import React from 'react';
import { CheckCircle2, Download, FileDown, Loader2 } from 'lucide-react';
import type { SyslabExamItem, SyslabPdfDownloadStatus } from '@/types/domain/labExamTypes';
import { useTransientFlag } from '@/hooks/useTransientFlag';
import {
  resolveAllSelectableExamsSelected,
  resolveLabExamDateRange,
  resolveSelectableLabExams,
} from '../controllers/labViewerController';
import { LabViewerExamCard } from './LabViewerExamCard';
import { LabViewerExamFilters } from './LabViewerExamFilters';

interface LabViewerPdfDownloadStatusProps {
  status: SyslabPdfDownloadStatus;
}

const formatPdfDownloadStatusText = (status: SyslabPdfDownloadStatus): string => {
  if (status.phase === 'success' && status.legacyExtension) {
    return `PDF descargado · ${status.total} informe${status.total === 1 ? '' : 's'}. Recarga la extensión Eloísa para aplicar el nombre nuevo y mostrar el total de páginas.`;
  }
  if (status.phase === 'success') {
    return `PDF creado correctamente · ${status.total} informe${status.total === 1 ? '' : 's'} · ${status.pageCount} página${status.pageCount === 1 ? '' : 's'}`;
  }
  if (status.phase === 'merging') {
    return `Combinando ${status.total} informes · ${status.pageCount} páginas`;
  }
  if (status.phase === 'downloading') return 'Guardando el PDF combinado…';
  const next = Math.min(status.completed + 1, status.total);
  return `Validando informe ${next} de ${status.total} · ${status.pageCount} páginas preparadas`;
};

const LabViewerPdfDownloadStatus: React.FC<LabViewerPdfDownloadStatusProps> = ({ status }) => {
  const success = status.phase === 'success';
  const progress = status.total > 0 ? Math.round((status.completed / status.total) * 100) : 0;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`rounded-lg border px-3 py-2 ${
        success
          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
          : 'border-sky-200 bg-sky-50 text-sky-800'
      }`}
    >
      <div className="flex items-center gap-2 text-[12px] font-semibold">
        {success ? <CheckCircle2 size={15} /> : <FileDown size={15} />}
        <span>{formatPdfDownloadStatusText(status)}</span>
      </div>
      {!success ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/80">
          <div
            className="h-full rounded-full bg-sky-500 transition-[width] duration-300"
            style={{ width: `${status.phase === 'downloading' ? 100 : progress}%` }}
          />
        </div>
      ) : null}
      {success && status.filename && !status.legacyExtension ? (
        <p
          className="mt-1 truncate text-[11px] font-medium text-emerald-700"
          title={status.filename}
        >
          {status.filename}
        </p>
      ) : null}
    </div>
  );
};

interface LabViewerExamListProps {
  exams: SyslabExamItem[];
  selectedIds: Set<string>;
  filterCategories: string[];
  activeFilter: string | null;
  onFilterChange: (category: string | null) => void;
  onToggleSelect: (id: string) => void;
  onSelectAll: () => void;
  onSelectByDays: (days: number) => void;
  onSelectByDateRange: (from: Date, to: Date) => void;
  onViewPdf: (exam: SyslabExamItem) => void;
  onCopySummary: (exam: SyslabExamItem) => Promise<boolean>;
  isDownloadingSelectedPdfs: boolean;
  pdfDownloadStatus: SyslabPdfDownloadStatus | null;
  onDownloadSelectedPdfs: () => Promise<void>;
}

export const LabViewerExamList: React.FC<LabViewerExamListProps> = ({
  exams,
  selectedIds,
  filterCategories,
  activeFilter,
  onFilterChange,
  onToggleSelect,
  onSelectAll,
  onSelectByDays,
  onSelectByDateRange,
  onViewPdf,
  onCopySummary,
  isDownloadingSelectedPdfs,
  pdfDownloadStatus,
  onDownloadSelectedPdfs,
}) => {
  const [dateFrom, setDateFrom] = React.useState('');
  const [dateTo, setDateTo] = React.useState('');
  const [copiedExamId, flashCopiedExamId] = useTransientFlag<string | null>(null, 2000);
  const [copyingExamId, setCopyingExamId] = React.useState<string | null>(null);

  const selectableExams = resolveSelectableLabExams(exams);
  const allSelected = resolveAllSelectableExamsSelected(exams, selectedIds);

  const handleDateRangeSelect = () => {
    const range = resolveLabExamDateRange(dateFrom, dateTo);
    if (!range) return;
    onSelectByDateRange(range.from, range.to);
  };

  const handleCopySummary = async (exam: SyslabExamItem) => {
    setCopyingExamId(exam.id);
    const copied = await onCopySummary(exam);
    setCopyingExamId(null);
    if (!copied) return;
    flashCopiedExamId(exam.id);
  };

  return (
    <div className="space-y-2 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void onDownloadSelectedPdfs()}
            disabled={selectedIds.size === 0 || isDownloadingSelectedPdfs}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-[11px] font-bold text-emerald-700 transition hover:border-emerald-300 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-400"
            aria-label="Descargar exámenes seleccionados en un único PDF"
          >
            {isDownloadingSelectedPdfs ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Download size={14} />
            )}
            {isDownloadingSelectedPdfs ? 'Preparando PDF…' : 'Descargar selección'}
            {selectedIds.size > 0 && (
              <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[10px]">
                {selectedIds.size}
              </span>
            )}
          </button>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-600">
            Ordenes disponibles
          </p>
          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
            {exams.length}
          </span>
        </div>
      </div>

      {pdfDownloadStatus ? <LabViewerPdfDownloadStatus status={pdfDownloadStatus} /> : null}

      <LabViewerExamFilters
        filterCategories={filterCategories}
        activeFilter={activeFilter}
        allSelected={allSelected}
        hasSelectableExams={selectableExams.length > 0}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={setDateFrom}
        onDateToChange={setDateTo}
        onFilterChange={onFilterChange}
        onSelectAll={onSelectAll}
        onSelectByDays={onSelectByDays}
        onApplyDateRange={handleDateRangeSelect}
      />

      <div className="space-y-2">
        {exams.map((exam, index) => {
          const isSelected = selectedIds.has(exam.id);
          return (
            <LabViewerExamCard
              key={`${exam.id}-${index}`}
              exam={exam}
              isSelected={isSelected}
              copiedExamId={copiedExamId}
              copyingExamId={copyingExamId}
              onToggleSelect={onToggleSelect}
              onViewPdf={onViewPdf}
              onCopySummary={handleCopySummary}
            />
          );
        })}
      </div>
    </div>
  );
};
