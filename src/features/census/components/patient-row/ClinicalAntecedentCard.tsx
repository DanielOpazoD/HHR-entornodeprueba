import { useEffect, useRef, useState } from 'react';
import { Paperclip, RefreshCw } from 'lucide-react';
import {
  requestClinicalAction,
  type ClinicalActionResult,
  type ClinicalAntecedentEntry,
} from '@/features/rayen-import/clinical-panel';
import { formatClinicalAntecedentDate } from './clinicalAntecedentDate';
import { ClinicalAntecedentContent } from './ClinicalAntecedentContent';
import { ClinicalAntecedentDau } from './ClinicalAntecedentDau';
import { buttonClassName } from '@/components/ui/base/buttonStyles';

const MAX_CONCURRENT_AUTO_DETAIL_REQUESTS = 3;
let activeAutoDetailRequests = 0;
const pendingAutoDetailWaiters: Array<() => void> = [];

const runWithAutoDetailLimit = async <T,>(
  signal: AbortSignal,
  task: () => Promise<T>
): Promise<T | null> => {
  if (signal.aborted) return null;
  if (activeAutoDetailRequests >= MAX_CONCURRENT_AUTO_DETAIL_REQUESTS) {
    const acquired = await new Promise<boolean>(resolve => {
      const wake = () => {
        signal.removeEventListener('abort', onAbort);
        resolve(true);
      };
      const onAbort = () => {
        const idx = pendingAutoDetailWaiters.indexOf(wake);
        if (idx >= 0) pendingAutoDetailWaiters.splice(idx, 1);
        resolve(false);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      pendingAutoDetailWaiters.push(wake);
    });
    if (!acquired || signal.aborted) return null;
  }
  activeAutoDetailRequests += 1;
  try {
    return await task();
  } finally {
    activeAutoDetailRequests -= 1;
    pendingAutoDetailWaiters.shift()?.();
  }
};

export const ClinicalAntecedentCard = ({
  entry,
  episode,
  autoLoadDetail = true,
  eagerAutoLoad = true,
}: {
  entry: ClinicalAntecedentEntry;
  episode: string;
  autoLoadDetail?: boolean;
  eagerAutoLoad?: boolean;
}) => {
  const supportsViewportObserver = typeof IntersectionObserver === 'function';
  const [result, setResult] = useState<ClinicalActionResult | null>(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [detailRequested, setDetailRequested] = useState(false);
  const [attachmentError, setAttachmentError] = useState('');
  const cardRef = useRef<HTMLElement>(null);
  const canLoadDetail = entry.source === 'Primaria' || entry.source === 'Secundaria';
  const isDetailActive =
    detailRequested || (autoLoadDetail && (eagerAutoLoad || !supportsViewportObserver));
  useEffect(() => {
    if (!canLoadDetail || !autoLoadDetail || isDetailActive || !supportsViewportObserver) return;
    const element = cardRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(item => item.isIntersecting)) {
          setDetailRequested(true);
          observer.disconnect();
        }
      },
      { rootMargin: '240px 0px' }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [autoLoadDetail, canLoadDetail, isDetailActive, supportsViewportObserver]);
  useEffect(() => {
    if (!canLoadDetail || !isDetailActive) return;
    const controller = new AbortController();
    const id = `${entry.source}:${entry.id}`;
    const historicalWindowEnd = autoLoadDetail ? undefined : entry.windowEnd;
    const fetchDetail = () =>
      historicalWindowEnd
        ? requestClinicalAction(episode, 'detail', id, controller.signal, historicalWindowEnd)
        : requestClinicalAction(episode, 'detail', id, controller.signal);
    const request =
      autoLoadDetail && detailAttempt === 0
        ? runWithAutoDetailLimit(controller.signal, fetchDetail)
        : fetchDetail();
    void request.then(value => {
      if (value && !controller.signal.aborted) setResult(value);
    });
    return () => controller.abort();
  }, [
    episode,
    entry.source,
    entry.id,
    entry.windowEnd,
    autoLoadDetail,
    detailAttempt,
    isDetailActive,
    canLoadDetail,
  ]);

  const openAttachment = async (attachmentId: string): Promise<void> => {
    setAttachmentError('');
    const id = `${entry.source}:${entry.id}:${attachmentId}`;
    const historicalWindowEnd = autoLoadDetail ? undefined : entry.windowEnd;
    const value = historicalWindowEnd
      ? await requestClinicalAction(episode, 'attachment', id, undefined, historicalWindowEnd)
      : await requestClinicalAction(episode, 'attachment', id);
    if (!value.opened) setAttachmentError(value.error || 'No se pudo abrir el adjunto.');
  };

  return (
    <article ref={cardRef} className="rounded-lg border border-slate-200 bg-white p-2 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
        <time className="font-semibold tabular-nums text-slate-700">
          {formatClinicalAntecedentDate(entry.date)}
        </time>
        <span
          className={`rounded px-1.5 py-0.5 font-medium ${result?.detail?.careType === 'emergency' ? 'bg-orange-50 text-orange-800' : 'bg-teal-50 text-teal-800'}`}
        >
          {result?.detail?.careType === 'emergency'
            ? 'Urgencia (UEA)'
            : result?.detail?.careType === 'hospitalization'
              ? 'Hospitalización'
              : result?.detail?.careType === 'outpatient'
                ? 'Atención ambulatoria (APS)'
                : entry.type || entry.source}
        </span>
      </div>
      {entry.facility && <p className="mt-1 text-xs text-slate-500">{entry.facility}</p>}
      {!result?.detail?.diagnoses?.length && (
        <h4 className="mt-0.5 text-xs font-semibold text-slate-800">
          {entry.diagnosis || 'Atención sin diagnóstico informado'}
        </h4>
      )}
      {canLoadDetail && !isDetailActive && (
        <button
          type="button"
          onClick={() => setDetailRequested(true)}
          className={buttonClassName('ghost', 'xs', '-ml-2 mt-2')}
        >
          Ver detalle de la atención
        </button>
      )}
      {canLoadDetail && isDetailActive && (
        <div className="mt-1.5 whitespace-pre-wrap border-t border-slate-100 pt-1.5 text-xs leading-[1.4] text-slate-600">
          {!result ? (
            <p>Cargando atención…</p>
          ) : result.error ? (
            <div className="flex items-center justify-between gap-2" role="alert">
              <span>{result.error}</span>
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  setDetailAttempt(value => value + 1);
                }}
                className={buttonClassName('ghost', 'xs', 'shrink-0')}
              >
                <RefreshCw size={14} aria-hidden="true" />
                Reintentar
              </button>
            </div>
          ) : result.detail ? (
            <>
              <ClinicalAntecedentContent detail={result.detail} entry={entry} />
              {entry.source === 'Primaria' && result.detail.careType === 'emergency' && (
                <ClinicalAntecedentDau
                  key={`${episode}:${entry.source}:${entry.id}`}
                  request={signal =>
                    requestClinicalAction(episode, 'dau', `${entry.source}:${entry.id}`, signal)
                  }
                />
              )}
              {!!result.detail.attachments.length && (
                <div className="mt-2 border-t border-slate-100 pt-2">
                  <p className="font-semibold text-slate-700">Archivos adjuntos</p>
                  {result.detail.attachments.map(attachment => (
                    <div key={attachment.id} className="mt-2">
                      <p className="text-slate-600">{attachment.label}</p>
                      <button
                        type="button"
                        onClick={() => void openAttachment(attachment.id)}
                        className={buttonClassName('ghost', 'xs', '-ml-2 mt-1')}
                      >
                        <Paperclip size={12} /> Descargar adjunto
                      </button>
                    </div>
                  ))}
                  {attachmentError && (
                    <p role="alert" className="mt-2 text-amber-800">
                      {attachmentError}
                    </p>
                  )}
                </div>
              )}
            </>
          ) : (
            <p>Sin detalle disponible.</p>
          )}
        </div>
      )}
    </article>
  );
};
