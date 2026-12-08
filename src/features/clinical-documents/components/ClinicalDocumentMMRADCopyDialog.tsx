import React, { useEffect, useState } from 'react';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import { Check, ClipboardCopy } from 'lucide-react';
import { XRayIcon } from '@/components/ui/XRayIcon';

import { searchMMRADExams, type MMRADExam } from '@/features/radiology/public';
import { buildMMRADReportClipboardText } from '@/domain/radiology/mmradReportSupport';
import { writeClipboardText } from '@/shared/runtime/browserClipboardRuntime';
import { useTransientFlag } from '@/hooks/useTransientFlag';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';
import {
  ClinicalDocumentAsyncPopoverShell,
  useActiveEscapeSession,
} from './ClinicalDocumentInsertPopover';

interface ClinicalDocumentMMRADCopyDialogProps {
  patientRut: string;
  onClose: () => void;
}

const buildLastThirtyDaysRange = (): { dateFrom: string; dateTo: string } => {
  const dateTo = getTodayISO();
  return { dateFrom: addCalendarDays(dateTo, -30), dateTo };
};

const toExamTimestamp = (raw: string): number => {
  const match = raw.match(/(\d{2})[/.-](\d{2})[/.-](\d{4})(?:\s+(\d{2}):(\d{2}))?/);
  if (!match) return 0;
  const [, dd, mm, yyyy, hh = '00', min = '00'] = match;
  return new Date(`${yyyy}-${mm}-${dd}T${hh}:${min}:00`).getTime() || 0;
};

const buildExamKey = (exam: MMRADExam): string =>
  exam.informe_html_url || exam.pdf_url || `${exam.nombre_examen}-${exam.fecha_examen}`;

const ClinicalDocumentMMRADCopySession: React.FC<ClinicalDocumentMMRADCopyDialogProps> = ({
  patientRut,
  onClose,
}) => {
  const [exams, setExams] = useState<MMRADExam[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [copiedExamKey, flashCopiedExamKey] = useTransientFlag<string | null>(null, 1800);
  const [error, setError] = useState<string | null>(null);
  const { isActive, handleClose } = useActiveEscapeSession(onClose);

  useEffect(() => {
    let cancelled = false;
    const canUpdate = () => !cancelled && isActive.current;

    const load = async () => {
      setIsLoading(true);
      setError(null);

      try {
        const { dateFrom, dateTo } = buildLastThirtyDaysRange();
        const result = await searchMMRADExams({ rut: patientRut, dateFrom, dateTo });
        if (!canUpdate()) return;

        const relevantExams = result.examenes
          .filter(exam => (exam.mod || '').trim().toUpperCase() === 'CT' && exam.report)
          .sort(
            (a, b) => toExamTimestamp(b.fecha_examen || '') - toExamTimestamp(a.fecha_examen || '')
          );

        setExams(relevantExams);
      } catch (loadError) {
        if (canUpdate()) {
          setError(resolveClinicalErrorMessage(loadError, 'No se pudo cargar MMRAD.'));
        }
      } finally {
        if (canUpdate()) {
          setIsLoading(false);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [isActive, patientRut]);

  const handleCopy = async (exam: MMRADExam) => {
    if (!isActive.current || !exam.report) return;

    const text = buildMMRADReportClipboardText({
      examName: exam.nombre_examen,
      examDate: exam.fecha_examen,
      title: exam.report.title,
      findings: exam.report.findings,
      impression: exam.report.impression,
    });

    if (!text) return;

    try {
      await writeClipboardText(text);
      if (isActive.current) flashCopiedExamKey(buildExamKey(exam));
    } catch {
      if (isActive.current) setError('No se pudo copiar el informe.');
    }
  };

  return (
    <ClinicalDocumentAsyncPopoverShell
      widthClass="w-[360px]"
      borderClass="border-violet-200"
      headerBorderClass="border-violet-100"
      bodyMaxHeightClass="max-h-72"
      icon={<XRayIcon size={13} className="text-violet-600" />}
      title="Copiar informe MMRAD"
      closeLabel="Cerrar MMRAD"
      onClose={handleClose}
      isLoading={isLoading}
      loadingLabel="Cargando TAC de últimos 30 días..."
      spinnerClass="text-violet-500"
      error={error}
      isEmpty={exams.length === 0}
      emptyLabel="No hay TAC con informe estructurado disponibles en los últimos 30 días."
    >
      {exams.map(exam => {
        const examKey = buildExamKey(exam);
        const isCopied = copiedExamKey === examKey;
        return (
          <div
            key={examKey}
            className="mb-2 rounded-lg border border-slate-200 px-2.5 py-2 last:mb-0"
          >
            <div className="mb-2">
              <p className="text-[12px] font-semibold text-slate-700">{exam.nombre_examen}</p>
              <p className="text-[10px] text-slate-400">{exam.fecha_examen}</p>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy(exam)}
              className={`inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-all ${
                isCopied
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100'
              }`}
            >
              {isCopied ? <Check size={12} /> : <ClipboardCopy size={12} />}
              {isCopied ? 'Copiado' : 'Copiar informe'}
            </button>
          </div>
        );
      })}
    </ClinicalDocumentAsyncPopoverShell>
  );
};

export const ClinicalDocumentMMRADCopyDialog: React.FC<
  ClinicalDocumentMMRADCopyDialogProps
> = props => <ClinicalDocumentMMRADCopySession key={props.patientRut} {...props} />;
