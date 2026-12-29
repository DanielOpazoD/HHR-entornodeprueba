import React, { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import {
  combineProgressiveAntecedentResults,
  requestClinicalAction,
  subscribeToRayenExtensionHealthPush,
  supportsProgressiveClinicalAntecedents,
  type ClinicalActionResult,
  type ClinicalAntecedentEntry,
  type ClinicalAntecedentSource,
} from '@/features/rayen-import/clinical-panel';
import { ClinicalPanelUnavailable } from './ClinicalPanelUnavailable';
import { ClinicalAntecedentCard } from './ClinicalAntecedentCard';
import { formatClinicalAntecedentDate } from './clinicalAntecedentDate';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';
import { buttonClassName } from '@/components/ui/base/buttonStyles';

const clinicalAntecedentEntryKey = (
  entry: Pick<ClinicalAntecedentEntry, 'source' | 'id'>
): string => JSON.stringify([entry.source, entry.id]);

/** Keep the first source/id occurrence, including its original object and position. */
export const uniqueClinicalAntecedentEntries = (
  entries: readonly ClinicalAntecedentEntry[]
): ClinicalAntecedentEntry[] => {
  const seen = new Set<string>();
  return entries.filter(entry => {
    const key = clinicalAntecedentEntryKey(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const REFRESH_MS = 5 * 60_000;
const AUTO_RECOVERY_COOLDOWN_MS = 2_000;
const MAX_CONSECUTIVE_AUTO_RECOVERIES = 3;
type OlderPage = { requestedEnd: string; data: ClinicalActionResult };

const mergePartialResult = (
  current: ClinicalActionResult | null,
  value: ClinicalActionResult
): ClinicalActionResult =>
  value.ok && value.unavailableSources?.length && current?.ok
    ? {
        ...value,
        entries: [
          ...new Map(
            [
              ...(current.entries ?? []).filter(entry =>
                value.unavailableSources?.includes(entry.source as 'Primaria' | 'Secundaria')
              ),
              ...(value.entries ?? []),
            ].map(entry => [clinicalAntecedentEntryKey(entry), entry])
          ).values(),
        ],
      }
    : value;

const mergeSingleSourceProgress = (
  current: ClinicalActionResult | null,
  part: ClinicalActionResult,
  arrivedSource: ClinicalAntecedentSource
): ClinicalActionResult => {
  if (!part.ok || !current?.ok) return part;
  const otherSource: ClinicalAntecedentSource =
    arrivedSource === 'Primaria' ? 'Secundaria' : 'Primaria';
  const keptOther = (current.entries ?? []).filter(entry => entry.source === otherSource);
  const ordered =
    arrivedSource === 'Primaria'
      ? [...(part.entries ?? []), ...keptOther]
      : [...keptOther, ...(part.entries ?? [])];
  return {
    ...part,
    entries: uniqueClinicalAntecedentEntries(ordered),
  };
};

const requestAntecedentList = async (
  episodeId: string,
  signal: AbortSignal,
  beforeDate?: string,
  callbacks?: {
    onPendingSource?: (source: ClinicalAntecedentSource | null) => void;
    onPartial?: (part: ClinicalActionResult, source: ClinicalAntecedentSource) => void;
  }
): Promise<ClinicalActionResult> => {
  const canSplit =
    typeof supportsProgressiveClinicalAntecedents === 'function' &&
    supportsProgressiveClinicalAntecedents();
  if (!canSplit) {
    return beforeDate
      ? requestClinicalAction(episodeId, 'list', undefined, signal, beforeDate)
      : requestClinicalAction(episodeId, 'list', undefined, signal);
  }
  let primaryResult: ClinicalActionResult | null = null;
  let secondaryResult: ClinicalActionResult | null = null;
  const onHalf = (source: ClinicalAntecedentSource, value: ClinicalActionResult): void => {
    if (source === 'Primaria') primaryResult = value;
    else secondaryResult = value;
    if (signal.aborted) return;
    const otherDone = source === 'Primaria' ? secondaryResult !== null : primaryResult !== null;
    if (!otherDone && value.ok) {
      callbacks?.onPendingSource?.(source === 'Primaria' ? 'Secundaria' : 'Primaria');
      callbacks?.onPartial?.(value, source);
    }
  };
  await Promise.all([
    requestClinicalAction(episodeId, 'list', undefined, signal, beforeDate, 'Primaria').then(v =>
      onHalf('Primaria', v)
    ),
    requestClinicalAction(episodeId, 'list', undefined, signal, beforeDate, 'Secundaria').then(v =>
      onHalf('Secundaria', v)
    ),
  ]);
  if (!signal.aborted) callbacks?.onPendingSource?.(null);
  return combineProgressiveAntecedentResults(primaryResult, secondaryResult);
};

type AntecedentsProps = { clinicalEpisodeId: string; isActive?: boolean };

const ClinicalPanelAntecedentsForEpisode: React.FC<AntecedentsProps> = ({
  clinicalEpisodeId,
  isActive = true,
}) => {
  const active = useRef(isActive);
  const updateRefreshSchedule = useRef<() => void>(() => undefined);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ClinicalActionResult | null>(null);
  const [pendingSource, setPendingSource] = useState<ClinicalAntecedentSource | null>(null);
  const [olderPages, setOlderPages] = useState<OlderPage[]>([]);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const hasSuccessfulResult = useRef(false);
  const inFlightController = useRef<AbortController | null>(null);
  const autoRecovery = useRef({ count: 0, lastAt: 0 });
  const olderRequest = useRef<AbortController | null>(null);
  const retryManually = (): void => {
    autoRecovery.current = { count: 0, lastAt: 0 };
    setAttempt(value => value + 1);
  };
  useEffect(() => () => olderRequest.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    let refreshing = false;
    let timer: number | undefined;
    let nextRefreshAt = 0;
    // Only a visible, idle panel needs a timer. Keep the original deadline across tab changes.
    const schedule = (): void => {
      window.clearTimeout(timer);
      if (
        controller.signal.aborted ||
        refreshing ||
        !active.current ||
        document.visibilityState === 'hidden'
      )
        return;
      const remaining = nextRefreshAt - Date.now();
      if (remaining > 0) {
        timer = window.setTimeout(schedule, remaining);
        return;
      }
      nextRefreshAt = Date.now() + REFRESH_MS;
      refreshing = true;
      inFlightController.current = controller;
      void requestAntecedentList(clinicalEpisodeId, controller.signal, undefined, {
        onPendingSource: setPendingSource,
        onPartial: (part, arrivedSource) => {
          hasSuccessfulResult.current = true;
          autoRecovery.current = { count: 0, lastAt: 0 };
          setRefreshError('');
          setResult(current => {
            const next = mergeSingleSourceProgress(current, part, arrivedSource);
            return arePatchValuesDeepEqual(current, next) ? current : next;
          });
        },
      })
        .then(value => {
          if (controller.signal.aborted) return;
          setPendingSource(null);
          if (!value.ok && hasSuccessfulResult.current) {
            setRefreshError(value.error || 'No se pudieron actualizar los antecedentes.');
            return;
          }
          if (value.ok) {
            hasSuccessfulResult.current = true;
            autoRecovery.current = { count: 0, lastAt: 0 };
            setRefreshError('');
          }
          setResult(current => {
            const next = mergePartialResult(current, value);
            return arePatchValuesDeepEqual(current, next) ? current : next;
          });
        })
        .finally(() => {
          refreshing = false;
          if (!controller.signal.aborted) setPendingSource(null);
          if (inFlightController.current === controller) inFlightController.current = null;
          schedule();
        });
    };
    updateRefreshSchedule.current = schedule;
    document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      controller.abort();
      if (inFlightController.current === controller) inFlightController.current = null;
      updateRefreshSchedule.current = () => undefined;
    };
  }, [clinicalEpisodeId, attempt]);
  useEffect(() => {
    active.current = isActive;
    updateRefreshSchedule.current();
  }, [isActive]);
  const inAntecedentError = isActive && ((result !== null && !result.ok) || Boolean(refreshError));
  useEffect(() => {
    if (!inAntecedentError) return undefined;
    const tryRecover = (): void => {
      if (document.visibilityState === 'hidden' || inFlightController.current !== null) return;
      const now = Date.now();
      if (
        autoRecovery.current.count >= MAX_CONSECUTIVE_AUTO_RECOVERIES ||
        now - autoRecovery.current.lastAt < AUTO_RECOVERY_COOLDOWN_MS
      ) {
        return;
      }
      autoRecovery.current = { count: autoRecovery.current.count + 1, lastAt: now };
      setAttempt(value => value + 1);
    };
    const unsubscribeHealth =
      typeof subscribeToRayenExtensionHealthPush === 'function'
        ? subscribeToRayenExtensionHealthPush(report => {
            if (report.fichaMedico.status === 'ready') tryRecover();
          })
        : () => {};
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') tryRecover();
    };
    window.addEventListener('online', tryRecover);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      unsubscribeHealth();
      window.removeEventListener('online', tryRecover);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [inAntecedentError]);
  const lastOlderPage = olderPages.at(-1);
  const nextBeforeDate = lastOlderPage
    ? lastOlderPage.data.warnings?.length
      ? lastOlderPage.requestedEnd
      : lastOlderPage.data.nextBeforeDate
    : result?.nextBeforeDate;
  const loadOlder = async (): Promise<void> => {
    if (!nextBeforeDate || olderLoading) return;
    const controller = new AbortController();
    olderRequest.current = controller;
    setOlderLoading(true);
    setOlderError('');
    try {
      const value = await requestAntecedentList(
        clinicalEpisodeId,
        controller.signal,
        nextBeforeDate,
        {
          onPartial: (part, arrivedSource) => {
            setOlderPages(pages => {
              const existing = pages.findIndex(page => page.requestedEnd === nextBeforeDate);
              const existingPage = existing < 0 ? undefined : pages[existing];
              const next = {
                requestedEnd: nextBeforeDate,
                data: mergeSingleSourceProgress(existingPage?.data ?? null, part, arrivedSource),
              };
              return existing < 0
                ? [...pages, next]
                : pages.map((page, index) => (index === existing ? next : page));
            });
          },
        }
      );
      if (controller.signal.aborted) return;
      if (!value.ok) {
        setOlderError(value.error || 'No se pudo consultar el período anterior.');
        return;
      }
      setOlderPages(pages => {
        const existing = pages.findIndex(page => page.requestedEnd === nextBeforeDate);
        const existingPage = existing < 0 ? undefined : pages[existing];
        const next = {
          requestedEnd: nextBeforeDate,
          data: mergePartialResult(existingPage?.data ?? null, value),
        };
        return existing < 0
          ? [...pages, next]
          : pages.map((page, index) => (index === existing ? next : page));
      });
    } finally {
      if (!controller.signal.aborted) setOlderLoading(false);
    }
  };
  const cards = React.useMemo(() => {
    const current = result?.entries ?? [];
    const currentEntries = new Set(current);
    const entries = uniqueClinicalAntecedentEntries([
      ...current,
      ...olderPages.flatMap(page => page.data.entries ?? []),
    ]);
    return entries.map(entry => (
      <ClinicalAntecedentCard
        key={clinicalAntecedentEntryKey(entry)}
        entry={entry}
        episode={clinicalEpisodeId}
        autoLoadDetail={currentEntries.has(entry)}
      />
    ));
  }, [result?.entries, olderPages, clinicalEpisodeId]);
  return (
    <div className="space-y-2">
      <div className="px-1 py-1.5">
        <p className="text-xs font-semibold text-slate-600">Antecedentes de Eloísa</p>
      </div>
      {!result ? (
        <p className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500">
          <Loader2 size={16} className="animate-spin" />
          Consultando antecedentes…
        </p>
      ) : !result.ok ? (
        <ClinicalPanelUnavailable
          message={result.error || 'No se pudieron consultar los antecedentes.'}
          onRetry={retryManually}
        />
      ) : (
        <>
          {refreshError && (
            <p role="status" className="rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
              {refreshError} Se conserva la última información cargada.
            </p>
          )}
          {!!result.warnings?.length && (
            <aside className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-600">
              <p role="status" className="font-medium">
                Historial parcial · Los antecedentes cargados siguen disponibles.
              </p>
              <details className="mt-1">
                <summary className="cursor-pointer text-slate-500">
                  Ver estado de las fuentes
                </summary>
                {result.warnings.map(warning => (
                  <p key={warning} className="mt-1">
                    {warning}
                  </p>
                ))}
              </details>
            </aside>
          )}
          {(refreshError || !!result.warnings?.length) && (
            <button
              type="button"
              onClick={retryManually}
              className={buttonClassName('ghost', 'xs')}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Reintentar antecedentes
            </button>
          )}
          {olderPages.flatMap(page =>
            (page.data.warnings ?? []).map(warning => (
              <p
                key={`${page.requestedEnd}:${warning}`}
                role="status"
                className="rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-800"
              >
                Período hasta {formatClinicalAntecedentDate(page.requestedEnd)}: {warning}
              </p>
            ))
          )}
          {!cards.length && !result.warnings?.length && !pendingSource && (
            <p className="py-8 text-center text-xs text-slate-500">
              No se encontraron atenciones en los períodos consultados.
            </p>
          )}
          {cards}
          {pendingSource && (
            <p
              role="status"
              className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-600"
            >
              <Loader2 size={13} className="shrink-0 animate-spin" aria-hidden="true" />
              {pendingSource === 'Secundaria'
                ? 'Consultando atención secundaria (hospitalizaciones y especialidades)…'
                : 'Consultando atención primaria y urgencia…'}
            </p>
          )}
          {olderError && (
            <p role="alert" className="text-xs text-amber-800">
              {olderError}
            </p>
          )}
          {nextBeforeDate && (
            <button
              type="button"
              disabled={olderLoading}
              onClick={() => void loadOlder()}
              className={buttonClassName('outline', 'sm')}
            >
              {olderLoading
                ? 'Consultando período anterior…'
                : lastOlderPage?.data.warnings?.length
                  ? 'Reintentar período anterior'
                  : 'Cargar período anterior'}
            </button>
          )}
        </>
      )}
    </div>
  );
};

export const ClinicalPanelAntecedents: React.FC<AntecedentsProps> = ({
  clinicalEpisodeId,
  isActive = true,
}) => (
  <ClinicalPanelAntecedentsForEpisode
    key={clinicalEpisodeId}
    clinicalEpisodeId={clinicalEpisodeId}
    isActive={isActive}
  />
);
