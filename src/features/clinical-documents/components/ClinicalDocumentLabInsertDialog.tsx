/**
 * @module ClinicalDocumentLabInsertDialog
 * @description Dialog for selecting a lab exam to insert as summary text
 * into the clinical document.
 */

import React, { useState, useEffect } from 'react';
import { FlaskConical, Loader2 } from 'lucide-react';
import {
  getLabResults,
  buildLabSummaryText,
  searchSyslabExams,
  fetchSyslabExamDetails,
} from '@/features/laboratory';
import type { LabResultRow } from '@/types/domain/labExamTypes';
import {
  ClinicalDocumentAsyncPopoverShell,
  useActiveEscapeSession,
} from './ClinicalDocumentInsertPopover';

interface ClinicalDocumentLabInsertDialogProps {
  patientRut: string;
  onInsert: (text: string) => void;
  onClose: () => void;
}

interface ExamOption {
  id: string;
  date: string;
  time: string;
  label: string;
  findings?: LabResultRow[];
  needsFetch?: boolean;
  link?: string;
}

const parseExamDateTimeKey = (exam: Pick<ExamOption, 'date' | 'time'>): string => {
  const date = exam.date.replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1');
  return `${date}T${exam.time || '00:00:00'}`;
};

const sortExamOptionsNewestFirst = (a: ExamOption, b: ExamOption): number =>
  parseExamDateTimeKey(b).localeCompare(parseExamDateTimeKey(a));

const buildCachedExamOptions = (
  cached: Awaited<ReturnType<typeof getLabResults>>
): ExamOption[] => {
  if (!cached) return [];

  return Object.entries(cached.exams).map(([id, exam]) => ({
    id,
    date: exam.date,
    time: exam.time,
    label: `${exam.date} ${exam.time.substring(0, 5)}`,
    findings: exam.findings,
  }));
};

const mergeExamOptions = (cachedOptions: ExamOption[], liveOptions: ExamOption[]): ExamOption[] => {
  const merged = new Map<string, ExamOption>();

  for (const exam of cachedOptions) {
    merged.set(exam.id, exam);
  }

  for (const exam of liveOptions) {
    const cached = merged.get(exam.id);
    merged.set(exam.id, {
      ...cached,
      ...exam,
      findings: cached?.findings ?? exam.findings,
      needsFetch: !cached?.findings && Boolean(exam.link),
    });
  }

  return Array.from(merged.values()).sort(sortExamOptionsNewestFirst);
};

const ClinicalDocumentLabInsertSession: React.FC<ClinicalDocumentLabInsertDialogProps> = ({
  patientRut,
  onInsert,
  onClose,
}) => {
  const [exams, setExams] = useState<ExamOption[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isInserting, setIsInserting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { isActive, handleClose } = useActiveEscapeSession(onClose);

  // Load exams: first from Firestore cache, then live from Syslab
  useEffect(() => {
    let cancelled = false;
    const canUpdate = () => !cancelled && isActive.current;

    const load = async () => {
      setIsLoading(true);
      setError(null);

      let hasCachedExams = false;
      try {
        // 1. Try Firestore cache first
        let cached: Awaited<ReturnType<typeof getLabResults>> = null;
        try {
          cached = await getLabResults(patientRut);
        } catch {
          // Syslab can still answer when the cache is unavailable.
        }
        if (!canUpdate()) return;
        const cachedOpts = buildCachedExamOptions(cached);
        hasCachedExams = cachedOpts.length > 0;
        setExams(cachedOpts.sort(sortExamOptionsNewestFirst));

        // 2. Also try live Syslab (may have newer exams)
        const live = await searchSyslabExams(patientRut);
        if (canUpdate() && !live.success && !hasCachedExams) {
          setError('No se pudieron cargar los exámenes.');
        }
        if (canUpdate() && live.success && live.data.length > 0) {
          const liveOpts: ExamOption[] = live.data.map(e => ({
            id: e.id,
            date: e.date,
            time: e.time,
            label: `${e.date} ${e.time.substring(0, 5)}`,
            // Check if we already have findings from cache
            findings: cached?.exams[e.id]?.findings,
            needsFetch: !cached?.exams[e.id],
            link: e.link || undefined,
          }));

          setExams(mergeExamOptions(cachedOpts, liveOpts));
        }
      } catch {
        if (canUpdate() && !hasCachedExams) setError('No se pudieron cargar los exámenes.');
      } finally {
        if (canUpdate()) setIsLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [isActive, patientRut]);

  const handleSelect = async (exam: ExamOption) => {
    if (!isActive.current) return;
    setIsInserting(exam.id);

    try {
      let findings = exam.findings;

      // If no cached findings, fetch from Syslab
      if (!findings && exam.link) {
        const details = await fetchSyslabExamDetails([exam.link]);
        if (!isActive.current) return;
        if (details.success && details.data[0]?.findings) {
          findings = details.data[0].findings;
        }
      }

      if (!findings || findings.length === 0) {
        setError('No se encontraron resultados para este examen.');
        return;
      }

      const text = buildLabSummaryText(findings, exam.date, exam.time);
      if (text) {
        onInsert(text);
      } else {
        setError('No se pudo generar el resumen.');
      }
    } catch {
      if (isActive.current) setError('Error al obtener los resultados del examen.');
    } finally {
      if (isActive.current) setIsInserting(null);
    }
  };

  return (
    <ClinicalDocumentAsyncPopoverShell
      widthClass="w-80"
      borderClass="border-emerald-200"
      headerBorderClass="border-emerald-100"
      bodyMaxHeightClass="max-h-64"
      icon={<FlaskConical size={13} className="text-emerald-600" />}
      title="Insertar Laboratorio"
      closeLabel="Cerrar laboratorio"
      onClose={handleClose}
      isLoading={isLoading}
      loadingLabel="Cargando exámenes..."
      spinnerClass="text-emerald-500"
      error={error}
      isEmpty={exams.length === 0}
      emptyLabel="No hay exámenes disponibles para este paciente."
    >
      {exams.map(exam => (
        <button
          key={exam.id}
          type="button"
          disabled={isInserting !== null}
          onMouseDown={event => event.preventDefault()}
          onClick={() => handleSelect(exam)}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-emerald-50 disabled:opacity-50"
        >
          <div>
            <span className="text-[12px] font-semibold text-slate-700">{exam.label}</span>
            <span className="ml-2 text-[9px] text-slate-400">#{exam.id}</span>
            {exam.needsFetch && (
              <span className="ml-1 text-[8px] text-amber-500">(requiere descarga)</span>
            )}
          </div>
          {isInserting === exam.id && (
            <Loader2 size={12} className="animate-spin text-emerald-500" />
          )}
        </button>
      ))}
    </ClinicalDocumentAsyncPopoverShell>
  );
};

export const ClinicalDocumentLabInsertDialog: React.FC<
  ClinicalDocumentLabInsertDialogProps
> = props => <ClinicalDocumentLabInsertSession key={props.patientRut} {...props} />;
