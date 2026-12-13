/**
 * @module LabViewerPdf
 * @description Inline PDF viewer using iframe with loading overlay.
 */

import React from 'react';
import { ArrowLeft, Loader2, RefreshCw } from 'lucide-react';
import type { SyslabExamItem } from '@/types/domain/labExamTypes';
import { fetchSyslabPdfBlobUrl } from '@/features/laboratory/services/syslabService';
import {
  isSyslabExtensionLink,
  openSyslabPdfThroughExtension,
} from '@/features/laboratory/services/syslabExtensionBridge';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';

interface LabViewerPdfProps {
  exam: SyslabExamItem;
  onBack: () => void;
}

export const LabViewerPdf: React.FC<LabViewerPdfProps> = props => (
  <ReportViewer key={props.exam.link} {...props} />
);

const ReportViewer: React.FC<LabViewerPdfProps> = ({ exam, onBack }) => {
  const [isLoading, setIsLoading] = React.useState(true);
  const [pdfUrl, setPdfUrl] = React.useState<string | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reloadAttempt, setReloadAttempt] = React.useState(0);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | null = null;

    const loadPdf = async () => {
      if (!exam.link) {
        setLoadError('Este examen no tiene un informe disponible. Actualiza la lista.');
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      setLoadError(null);

      try {
        if (isSyslabExtensionLink(exam.link)) {
          await openSyslabPdfThroughExtension(exam.link);
          if (!signal.aborted) {
            setPdfUrl(null);
            setIsLoading(false);
          }
          return;
        }
        objectUrl = await fetchSyslabPdfBlobUrl(exam.link, signal);
        if (signal.aborted) {
          if (objectUrl) {
            URL.revokeObjectURL(objectUrl);
          }
          return;
        }
        setPdfUrl(`${objectUrl}#navpanes=0&scrollbar=1&zoom=110`);
      } catch (error) {
        if (!signal.aborted) {
          setPdfUrl(null);
          setIsLoading(false);
          setLoadError(
            resolveClinicalErrorMessage(error, 'No se pudo cargar el PDF desde Syslab.')
          );
        }
      }
    };

    void loadPdf();

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [exam.link, reloadAttempt]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-600 hover:text-emerald-700"
        >
          <ArrowLeft size={14} />
          Volver a la lista de exámenes
        </button>
        <div className="flex items-center gap-2">
          <span className="text-[12px] font-semibold text-slate-600">
            {exam.date} {exam.time}
          </span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
            #{exam.id}
          </span>
        </div>
      </div>

      <div className="relative min-h-[240px] rounded-xl border border-slate-200/80 bg-white overflow-hidden">
        {isLoading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 z-10">
            <Loader2 size={24} className="animate-spin text-emerald-500 mb-2" />
            <p className="text-[12px] text-slate-400">Obteniendo PDF desde Syslab…</p>
            <p className="text-[10px] text-slate-300 mt-1">Esto puede tardar unos segundos</p>
          </div>
        )}
        {loadError ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 px-4 py-8 text-center text-[12px] text-rose-600">
            <p>{loadError}</p>
            <button
              type="button"
              onClick={() => setReloadAttempt(prev => prev + 1)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-700 hover:bg-rose-100"
            >
              <RefreshCw size={13} />
              Reintentar
            </button>
          </div>
        ) : !pdfUrl && !isLoading && isSyslabExtensionLink(exam.link || '') ? (
          <div className="flex min-h-[240px] items-center justify-center px-4 py-8 text-center text-[12px] text-slate-600">
            El informe se abrió en una pestaña segura de la extensión Eloísa.
          </div>
        ) : pdfUrl ? (
          <iframe
            src={pdfUrl}
            title={`PDF Examen ${exam.id}`}
            className="w-full border-0"
            style={{ height: '80vh' }}
            onLoad={() => setIsLoading(false)}
          />
        ) : null}
      </div>
    </div>
  );
};
