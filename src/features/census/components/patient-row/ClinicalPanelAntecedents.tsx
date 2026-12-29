import React, { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import {
  requestClinicalAction,
  subscribeToRayenExtensionHealthPush,
  type ClinicalActionResult,
  type ClinicalAntecedentEntry,
  type ClinicalAntecedentSource,
} from '@/features/rayen-import/clinical-panel';
import { ClinicalPanelUnavailable } from './ClinicalPanelUnavailable';
import { ClinicalAntecedentCard } from './ClinicalAntecedentCard';
import {
  clinicalAntecedentDateSortKey,
  formatClinicalAntecedentDate,
} from './clinicalAntecedentDate';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';
import { buttonClassName } from '@/components/ui/base/buttonStyles';

const ANTECEDENT_SOURCES: readonly ClinicalAntecedentSource[] = ['Primaria', 'Secundaria'];
const EAGER_AUTO_DETAIL_COUNT = 6;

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

const sortClinicalAntecedentEntries = (
  entries: readonly ClinicalAntecedentEntry[]
): ClinicalAntecedentEntry[] =>
  entries
    .map((entry, index) => ({
      entry,
      index,
      sortKey: clinicalAntecedentDateSortKey(entry.date),
    }))
    .sort((left, right) => {
      if (left.sortKey !== null && right.sortKey !== null && left.sortKey !== right.sortKey) {
        return right.sortKey - left.sortKey;
      }
      if (left.sortKey !== null && right.sortKey === null) return -1;
      if (left.sortKey === null && right.sortKey !== null) return 1;
      return left.index - right.index;
    })
    .map(item => item.entry);

const REFRESH_MS = 5 * 60_000;
const AUTO_RECOVERY_COOLDOWN_MS = 2_000;
const MAX_CONSECUTIVE_AUTO_RECOVERIES = 3;
type OlderPage = { requestedEnd: string; data: ClinicalActionResult };
type SourceParts = Partial<Record<ClinicalAntecedentSource, ClinicalActionResult>>;

const fallbackSourceWarning = (source: ClinicalAntecedentSource): string =>
  source === 'Primaria'
    ? 'No se pudo consultar la fuente ambulatoria.'
    : 'No se pudo consultar la fuente secundaria.';

const combineProgressiveParts = (
  parts: SourceParts,
  pendingSources: readonly ClinicalAntecedentSource[]
): ClinicalActionResult | null => {
  const okParts = ANTECEDENT_SOURCES.map(source => parts[source]).filter(
    (part): part is ClinicalActionResult => Boolean(part?.ok)
  );
  const [firstOk] = okParts;
  if (!firstOk) {
    if (pendingSources.length > 0) return null;
    return parts.Primaria ?? parts.Secundaria ?? { ok: false };
  }
  const entries = sortClinicalAntecedentEntries(
    uniqueClinicalAntecedentEntries(okParts.flatMap(part => part.entries ?? []))
  );
  const warnings = new Set<string>();
  const unavailableSources = new Set<ClinicalAntecedentSource>();
  for (const source of ANTECEDENT_SOURCES) {
    const part = parts[source];
    if (!part) continue;
    if (part.ok) {
      for (const warning of part.warnings ?? []) warnings.add(warning);
      for (const unavailable of part.unavailableSources ?? []) unavailableSources.add(unavailable);
    } else {
      warnings.add(part.error || fallbackSourceWarning(source));
      unavailableSources.add(source);
    }
  }
  const withWindow = okParts.find(part => part.nextBeforeDate !== undefined) ?? firstOk;
  return {
    ok: true,
    entries,
    warnings: [...warnings],
    unavailableSources: [...unavailableSources],
    windowStart: withWindow.windowStart,
    windowEnd: withWindow.windowEnd,
    nextBeforeDate: withWindow.nextBeforeDate,
  };
};

const mergePartialResult = (
  current: ClinicalActionResult | null,
  value: ClinicalActionResult,
  pendingSources: readonly ClinicalAntecedentSource[] = []
): ClinicalActionResult => {
  if (!value.ok || !current?.ok) return value;
  const retainedSources = new Set<ClinicalAntecedentSource>([
    ...pendingSources,
    ...(value.unavailableSources ?? []),
  ]);
  if (!retainedSources.size) return value;
  const retained = (current.entries ?? []).filter(entry =>
    retainedSources.has(entry.source as ClinicalAntecedentSource)
  );
  return {
    ...value,
    entries: sortClinicalAntecedentEntries(
      uniqueClinicalAntecedentEntries([...(value.entries ?? []), ...retained])
    ),
  };
};

const requestProgressiveAntecedents = async (
  episode: string,
  signal: AbortSignal,
  beforeDate: string | undefined,
  onProgress: (
    combined: ClinicalActionResult | null,
    pendingSources: ClinicalAntecedentSource[],
    settled: boolean
  ) => void
): Promise<ClinicalActionResult | null> => {
  const parts: SourceParts = {};
  const pending = new Set<ClinicalAntecedentSource>(ANTECEDENT_SOURCES);
  let latestCombined: ClinicalActionResult | null = null;
  await Promise.all(
    ANTECEDENT_SOURCES.map(async source => {
      const value = await requestClinicalAction(
        episode,
        'list',
        undefined,
        signal,
        beforeDate,
        source
      );
      if (signal.aborted) return;
      parts[source] = value;
      pending.delete(source);
      const pendingList = ANTECEDENT_SOURCES.filter(item => pending.has(item));
      latestCombined = combineProgressiveParts(parts, pendingList);
      onProgress(latestCombined, pendingList, pendingList.length === 0);
    })
  );
  return latestCombined;
};

const pendingSourceLabel = (pendingSources: readonly ClinicalAntecedentSource[]): string =>
  pendingSources.includes('Secundaria') && !pendingSources.includes('Primaria')
    ? 'Consultando red secundaria…'
    : pendingSources.includes('Primaria') && !pendingSources.includes('Secundaria')
      ? 'Consultando atención ambulatoria…'
      : 'Consultando antecedentes…';

type AntecedentsProps = { clinicalEpisodeId: string; isActive?: boolean };

const ClinicalPanelAntecedentsForEpisode: React.FC<AntecedentsProps> = ({
  clinicalEpisodeId,
  isActive = true,
}) => {
  const active = useRef(isActive);
  const updateRefreshSchedule = useRef<() => void>(() => undefined);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ClinicalActionResult | null>(null);
  const [pendingSources, setPendingSources] = useState<ClinicalAntecedentSource[]>([
    ...ANTECEDENT_SOURCES,
  ]);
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
      setPendingSources([...ANTECEDENT_SOURCES]);
      void requestProgressiveAntecedents(
        clinicalEpisodeId,
        controller.signal,
        undefined,
        (value, remainingSources, settled) => {
          if (controller.signal.aborted) return;
          setPendingSources(remainingSources);
          if (!value) return;
          if (!value.ok && hasSuccessfulResult.current) {
            if (settled) {
              setRefreshError(value.error || 'No se pudieron actualizar los antecedentes.');
            }
            return;
          }
          if (value.ok) {
            hasSuccessfulResult.current = true;
            autoRecovery.current = { count: 0, lastAt: 0 };
            setRefreshError('');
          }
          setResult(current => {
            const next = mergePartialResult(current, value, remainingSources);
            return arePatchValuesDeepEqual(current, next) ? current : next;
          });
        }
      ).finally(() => {
        refreshing = false;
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
    const requestedEnd = nextBeforeDate;
    const controller = new AbortController();
    olderRequest.current = controller;
    setOlderLoading(true);
    setOlderError('');
    try {
      await requestProgressiveAntecedents(
        clinicalEpisodeId,
        controller.signal,
        requestedEnd,
        (value, remainingSources, settled) => {
          if (controller.signal.aborted || !value) return;
          if (!value.ok) {
            if (settled) {
              setOlderError(value.error || 'No se pudo consultar el período anterior.');
            }
            return;
          }
          setOlderPages(pages => {
            const existing = pages.findIndex(page => page.requestedEnd === requestedEnd);
            const existingPage = existing < 0 ? undefined : pages[existing];
            const next = {
              requestedEnd,
              data: mergePartialResult(existingPage?.data ?? null, value, remainingSources),
            };
            return existing < 0
              ? [...pages, next]
              : pages.map((page, index) => (index === existing ? next : page));
          });
        }
      );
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
    return entries.map((entry, index) => (
      <ClinicalAntecedentCard
        key={clinicalAntecedentEntryKey(entry)}
        entry={entry}
        episode={clinicalEpisodeId}
        autoLoadDetail={currentEntries.has(entry)}
        eagerAutoLoad={index < EAGER_AUTO_DETAIL_COUNT}
      />
    ));
  }, [result?.entries, olderPages, clinicalEpisodeId]);
  const hasPendingSources = pendingSources.length > 0;
  const showInlinePending = Boolean(result?.ok && cards.length > 0 && hasPendingSources);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-1 py-1.5">
        <p className="text-xs font-semibold text-slate-600">Antecedentes de Eloísa</p>
        {showInlinePending && (
          <span role="status" className="inline-flex items-center gap-1.5 text-xs text-slate-500">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            {pendingSourceLabel(pendingSources)}
          </span>
        )}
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
          {!cards.length && hasPendingSources && (
            <p
              role="status"
              className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500"
            >
              <Loader2 size={16} className="animate-spin" />
              {pendingSourceLabel(pendingSources)}
            </p>
          )}
          {!cards.length && !hasPendingSources && !result.warnings?.length && (
            <p className="py-8 text-center text-xs text-slate-500">
              No se encontraron atenciones en los períodos consultados.
            </p>
          )}
          {cards}
          {olderError && (
            <p role="alert" className="text-xs text-amber-800">
              {olderError}
            </p>
          )}
          {nextBeforeDate && !hasPendingSources && (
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
