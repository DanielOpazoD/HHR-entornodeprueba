import { useEffect, useState } from 'react';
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

const AUTO_DETAIL_LIMIT_BY_SOURCE: Record<string, number> = {
  Primaria: 3,
  Secundaria: 2,
};
type AutoDetailPool = { active: number; waiters: Array<() => void> };
const autoDetailPools = new Map<string, AutoDetailPool>();
const poolForSource = (source: string): { limit: number; pool: AutoDetailPool } => {
  const key = source === 'Secundaria' ? 'Secundaria' : 'Primaria';
  let pool = autoDetailPools.get(key);
  if (!pool) {
    pool = { active: 0, waiters: [] };
    autoDetailPools.set(key, pool);
  }
  return { limit: AUTO_DETAIL_LIMIT_BY_SOURCE[key] ?? 3, pool };
};

const runWithAutoDetailLimit = async <T,>(
  source: string,
  signal: AbortSignal,
  task: () => Promise<T>
): Promise<T | null> => {
  if (signal.aborted) return null;
  const { limit, pool } = poolForSource(source);
  if (pool.active >= limit) {
    const acquired = await new Promise<boolean>(resolve => {
      const wake = () => {
        signal.removeEventListener('abort', onAbort);
        resolve(true);
      };
      const onAbort = () => {
        const idx = pool.waiters.indexOf(wake);
        if (idx >= 0) pool.waiters.splice(idx, 1);
        resolve(false);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      pool.waiters.push(wake);
    });
    if (!acquired || signal.aborted) return null;
  }
  pool.active += 1;
  try {
    return await task();
  } finally {
    pool.active -= 1;
    pool.waiters.shift()?.();
  }
};

export const ClinicalAntecedentCard = ({
  entry,
  episode,
  autoLoadDetail = true,
}: {
  entry: ClinicalAntecedentEntry;
  episode: string;
  autoLoadDetail?: boolean;
}) => {
  const [result, setResult] = useState<ClinicalActionResult | null>(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [detailRequested, setDetailRequested] = useState(autoLoadDetail);
  const [attachmentError, setAttachmentError] = useState('');
  const canLoadDetail = entry.source === 'Primaria' || entry.source === 'Secundaria';
  useEffect(() => {
    if (!canLoadDetail || !detailRequested) return;
    const controller = new AbortController();
    const id = `${entry.source}:${entry.id}`;
    const historicalWindowEnd = autoLoadDetail ? undefined : entry.windowEnd;
    const fetchDetail = () =>
      historicalWindowEnd
        ? requestClinicalAction(episode, 'detail', id, controller.signal, historicalWindowEnd)
        : requestClinicalAction(episode, 'detail', id, controller.signal);
    const request =
      autoLoadDetail && detailAttempt === 0
        ? runWithAutoDetailLimit(entry.source, controller.signal, fetchDetail)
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
    detailRequested,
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
    <article className="rounded-lg border border-slate-200 bg-white p-2 shadow-sm">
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
      {canLoadDetail && !detailRequested && (
        <button
          type="button"
          onClick={() => setDetailRequested(true)}
          className={buttonClassName('ghost', 'xs', '-ml-2 mt-2')}
        >
          Ver detalle de la atención
        </button>
      )}
      {canLoadDetail && detailRequested && (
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
