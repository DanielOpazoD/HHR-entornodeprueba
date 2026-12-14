import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Download, ExternalLink, FileClock, Loader2, RefreshCw } from 'lucide-react';

import {
  loadRayenHospitalizationBridge,
  type RayenHospitalizationReportResult,
} from '@/features/rayen-import/census-status';
import { BaseModal } from '@/components/shared/BaseModal';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';
import { useHospitalizationReportDownload } from '@/features/census/components/useHospitalizationReportDownload';

interface PatientHospitalizationReportsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  patientName: string;
  patientRun: string;
  patientDocumentType?: 'RUT' | 'Pasaporte';
  currentEpisodeId?: string;
  admissionDate?: string;
  censusDate?: string;
}

const formatDate = (value?: string): string => (value ? formatClinicalDayMonthYear(value) : '');

export const PatientHospitalizationReportsDialog: React.FC<
  PatientHospitalizationReportsDialogProps
> = ({
  isOpen,
  onClose,
  patientName,
  patientRun,
  patientDocumentType,
  currentEpisodeId,
  admissionDate,
  censusDate,
}) => {
  const { download, downloadingKey } = useHospitalizationReportDownload();
  const [attempt, setAttempt] = useState(0);
  const context = useMemo(
    () => ({
      patientName,
      patientRun,
      ...(patientDocumentType ? { patientDocumentType } : {}),
      clinicalEpisodeId: currentEpisodeId,
      admissionDate,
      censusDate,
    }),
    [admissionDate, censusDate, currentEpisodeId, patientDocumentType, patientName, patientRun]
  );

  const [response, setResponse] = useState<{
    context: typeof context;
    result: RayenHospitalizationReportResult;
  }>();
  const list = response?.context === context ? response.result : undefined;
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const load = async () => {
      try {
        const bridge = await loadRayenHospitalizationBridge();
        if (!active) return;
        const result = await bridge.requestRayenHospitalizationEpisodes(context);
        if (active) setResponse({ context, result });
      } catch {
        if (active) setResponse({ context, result: { ok: false } });
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [context, isOpen, attempt]);

  const isLoading = !list;
  const error =
    list && !list.ok && (list.error || 'Eloísa no entregó la lista de hospitalizaciones.');
  const episodes = list?.episodes ?? [];

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Informes de hospitalización"
      icon={<FileClock size={18} />}
      size="lg"
      dataTestId="patient-hospitalization-reports-dialog"
      backdropZIndex={LAYER_Z_INDEX.modal}
      bodyClassName="p-0"
    >
      <div className="border-b border-slate-100 px-5 py-3">
        <p className="truncate text-sm font-semibold text-slate-800">{patientName}</p>
        <p className="mt-0.5 text-xs text-slate-500">
          Selecciona una hospitalización y el documento que necesitas.
        </p>
      </div>

      <div className="min-h-40 space-y-2 p-4" aria-busy={isLoading}>
        {isLoading ? (
          <div role="status" className="space-y-2" data-testid="reports-loading-content">
            <span className="sr-only">Buscando hospitalizaciones en Eloísa…</span>
            {[0, 1].map(index => (
              <div
                key={index}
                aria-hidden="true"
                className="min-h-[60px] rounded-lg border border-slate-200 bg-white px-4 py-3"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-2">
                    <div className="h-3 w-40 rounded bg-slate-100" />
                    <div className="h-2 w-24 rounded bg-slate-50" />
                  </div>
                  <div className="flex gap-2">
                    <span className="h-8 w-20 rounded-md bg-slate-100" />
                    <span className="h-8 w-24 rounded-md bg-slate-100" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-4 text-sm text-amber-900">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => {
                setResponse(undefined);
                setAttempt(value => value + 1);
              }}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-amber-100"
            >
              <RefreshCw size={13} /> Reintentar
            </button>
          </div>
        ) : episodes.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
            No se encontraron hospitalizaciones para este paciente.
          </div>
        ) : (
          episodes.map(episode => {
            const isCurrent = episode.encId === currentEpisodeId;
            const episodeAdmissionDate =
              episode.startDate || (isCurrent ? admissionDate : undefined);
            const dateLabel = episode.endDate
              ? `${formatDate(episodeAdmissionDate)} – ${formatDate(episode.endDate)}`
              : episode.active === true
                ? `${formatDate(episodeAdmissionDate)} – hospitalización vigente`
                : episodeAdmissionDate
                  ? `${formatDate(episodeAdmissionDate)} – estado no verificado`
                  : 'Fecha de ingreso no disponible';
            return (
              <article
                key={episode.encId}
                className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <CalendarDays size={15} className="shrink-0 text-teal-600" />
                      <p className="text-sm font-semibold tabular-nums text-slate-800">
                        {dateLabel}
                      </p>
                    </div>
                    <div className="mt-1 flex gap-1.5 pl-6">
                      {isCurrent && (
                        <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-700 ring-1 ring-teal-200">
                          Episodio del censo
                        </span>
                      )}
                      {episode.active && !isCurrent && (
                        <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-700 ring-1 ring-sky-200">
                          Vigente
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {(['epicrisis', 'nursing-epicrisis'] as const).map(documentType => (
                      <button
                        key={documentType}
                        type="button"
                        onClick={() => void download(context, episode, documentType)}
                        disabled={downloadingKey !== null}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800 disabled:cursor-progress disabled:opacity-60"
                      >
                        {downloadingKey === `${episode.encId}:${documentType}` ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Download size={14} />
                        )}
                        {documentType === 'epicrisis' ? 'Epicrisis médica' : 'Epicrisis enfermería'}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => void download(context, episode, 'history')}
                      disabled={downloadingKey !== null || !episodeAdmissionDate}
                      title={
                        episodeAdmissionDate
                          ? undefined
                          : 'La ficha completa requiere la fecha de ingreso del episodio.'
                      }
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-700 px-3 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-progress disabled:opacity-60"
                    >
                      {downloadingKey === `${episode.encId}:history` ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <ExternalLink size={14} />
                      )}
                      Ficha completa
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>

      <p className="border-t border-slate-100 px-5 py-3 text-[11px] text-slate-400">
        La ficha completa se abre en la vista oficial de Eloísa para imprimirla o guardarla en PDF.
      </p>
    </BaseModal>
  );
};
