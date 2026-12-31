import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { addCalendarDays, diffCalendarDays, isCalendarDate } from '@/utils/clinicalDateUtils';
import { projectCudyrPeriod } from './cudyrProjectionEngine';
import { loadPersistedCudyrRange } from './cudyrPersistedRangeLoader';
import { sliceCudyrReportDataset } from './cudyrMonthProjectionService';
import { getNextDay } from '@/utils/clinicalDayUtils';
import {
  probeOfficialCudyrReport,
  decodeOfficialCudyrReport,
  saveOfficialCudyrReport,
} from './cudyrOfficialReport';
import { cudyrReportCache, stripDatasetEvidenceAndApprovals } from './cudyrReportCache';
import { loadCudyrVerifiedContexts } from './cudyrVerifiedContextService';
import { loadCudyrCensusSources } from './cudyrCensusSourceService';
import { loadCudyrSupplements } from './cudyrSupplementService';
import { readCudyrExclusions } from './cudyrExclusionService';
import {
  getRecordFromFirestoreDetailed,
  getRecordsRangeFromFirestore,
} from '@/services/storage/firestore';
import {
  readCudyrHistory,
  readCudyrCaptures,
  readCudyrEpisodeCaptures,
} from './cudyrHistoryService';
import { readCudyrDischarges, readCudyrDischargeAudit } from './cudyrDischargeService';
import { readPendingCudyrEpisodes } from '@/services/storage/sync/cudyrPendingRead';
import { type CudyrReportInput } from './cudyrReportModel';
import { collectCudyrDailyFacts } from './cudyrReportFacts';
import type { CudyrHistoryCursor } from '@/types/domain/cudyrHistory';
import type { DailyRecordCudyrExportState } from '@/types/domain/dailyRecordSlices';
import { authoringSessionScope, guardAuthoringSession } from '@/services/session/authoringSession';
import { createScopedLogger } from '@/services/utils/loggerScope';

const cudyrReportLoaderLogger = createScopedLogger('CudyrReportLoader');

export const cudyrReportDates = (from: string, to: string): string[] => {
  const span = diffCalendarDays(from, to);
  if (!isCalendarDate(from) || !isCalendarDate(to) || span === null || span < 0)
    throw new Error('Seleccione un período válido.');
  if (span + 1 > 32) throw new Error('Seleccione como máximo 32 días por reporte.');
  return Array.from({ length: span + 1 }, (_, index) => addCalendarDays(from, index));
};
export interface CudyrReportLoaderPorts {
  readRecord: (
    date: string,
    options: { source: 'server' }
  ) => Promise<{
    status: 'resolved' | 'failed' | 'missing';
    record: DailyRecordCudyrExportState | null;
    error?: unknown;
  }>;
  readRecordRange?: (from: string, to: string) => Promise<DailyRecordCudyrExportState[]>;
  readHistory: typeof readCudyrHistory;
  readCaptures: typeof readCudyrCaptures;
  readEpisodeCaptures: typeof readCudyrEpisodeCaptures;
  readDischarges: typeof readCudyrDischarges;
  readAudit: typeof readCudyrDischargeAudit;
  readPending: typeof readPendingCudyrEpisodes;
  readExclusions?: typeof readCudyrExclusions;
  readSupplements?: typeof loadCudyrSupplements;
  readVerifiedContexts?: typeof loadCudyrVerifiedContexts;
  readCensusSources?: typeof loadCudyrCensusSources;
}
export const cudyrReportLoaderPorts: CudyrReportLoaderPorts = {
  readRecord: getRecordFromFirestoreDetailed,
  readRecordRange: (from, to) =>
    getRecordsRangeFromFirestore(from, to, { requireServer: true, byDocumentId: true }),
  readHistory: readCudyrHistory,
  readCaptures: readCudyrCaptures,
  readEpisodeCaptures: readCudyrEpisodeCaptures,
  readDischarges: readCudyrDischarges,
  readAudit: readCudyrDischargeAudit,
  readPending: readPendingCudyrEpisodes,
  readExclusions: readCudyrExclusions,
  readSupplements: loadCudyrSupplements,
  readCensusSources: loadCudyrCensusSources,
  readVerifiedContexts: loadCudyrVerifiedContexts,
};

export interface CudyrReportSources {
  supplements: Awaited<ReturnType<typeof loadCudyrSupplements>>;
  censusSources: Awaited<ReturnType<typeof loadCudyrCensusSources>>;
}

/** Only HHR persisted data is read. No extension, Eloísa request or write is available to this loader. */
export const loadCudyrReport = async (
  from: string,
  to: string,
  signal?: AbortSignal,
  ports = cudyrReportLoaderPorts,
  onSources?: (sources: CudyrReportSources) => void,
  detail: 'control' | 'full' = 'control'
) => {
  const dates = cudyrReportDates(from, to);
  const guard = guardAuthoringSession({
    signal,
    message: 'La sesión cambió; vuelva a abrir el reporte.',
  });
  const { check } = guard;
  const native = ports === cudyrReportLoaderPorts;
  const scope = authoringSessionScope(guard.session);
  const month = from.slice(0, 7);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0))
    .toISOString()
    .slice(0, 10);

  // Single-call Policy v3 daily-persisted projection path (with transparent Policy v2 fallback).
  // R3-10: Enumerate ALL calendar months spanned by `dates` (up to 3 calendar months).
  const rangeMonths = [...new Set(dates.map(d => d.slice(0, 7)))].sort();
  if (native && !onSources && rangeMonths.length <= 3) {
    const persisted = await loadPersistedCudyrRange({
      from,
      to,
      rangeMonths,
      detail,
      scope,
      cacheOwner: loadCudyrReport,
      guard,
      readPending: ports.readPending,
    });
    if (persisted) return persisted;
  }

  // A closed official month is served as one saved projection. No Eloísa request is made.
  let sourceVersion = '';
  if (
    native &&
    from === month + '-01' &&
    to <= last &&
    resolveCudyrPendingStatus(last).phase === 'overdue'
  ) {
    const legacyCache = cudyrReportCache(loadCudyrReport, scope, Boolean(scope));
    const legacyStartedAtSeq = legacyCache.currentSeq();
    const cached = scope ? legacyCache.get(from, last) : undefined;
    let reply;
    try {
      reply = await probeOfficialCudyrReport(month, guard, cached);
    } catch (error) {
      check();
      // The hook retains the last good copy and reports failed remote verification.
      if (cached?.officialSnapshot) throw error;
      // An unavailable optional archive must not block ordinary Firebase reads.
    }
    check();
    sourceVersion = reply?.sourceVersion || '';
    if (reply && reply.state !== 'missing') {
      let saved;
      try {
        saved = await decodeOfficialCudyrReport(reply, cached);
      } catch (error) {
        if (reply.state !== 'unchanged') throw error;
        const authoritative = await probeOfficialCudyrReport(month, guard);
        check();
        if (authoritative.state === 'missing')
          throw new Error('El informe cambió; vuelva a cargar el mes.');
        saved = await decodeOfficialCudyrReport(authoritative);
      }
      check();
      if (saved) {
        const putRes = legacyCache.put(saved, { startedAtSeq: legacyStartedAtSeq });
        if (putRes.accepted) return legacyCache.get(from, to)!;
        // R24-07: Never return a rejected/stale full-month legacy official as verified!
        if (
          !putRes.invalidatedIncomplete &&
          putRes.newerCached &&
          putRes.newerCached.from <= from &&
          putRes.newerCached.to >= to &&
          putRes.newerCached.from.slice(0, 7) === month &&
          putRes.newerCached.to.slice(0, 7) === month &&
          !(
            putRes.newerCached.policyVersion === 3 &&
            (Boolean(
              (putRes.newerCached as { cacheVerificationRequired?: boolean })
                .cacheVerificationRequired
            ) ||
              legacyCache.needsFullRevalidation(month))
          )
        ) {
          return sliceCudyrReportDataset(putRes.newerCached, from, to);
        }
        if (putRes.supersededByWatermark || putRes.newerCached) {
          const retrySeq = legacyCache.currentSeq();
          const authoritative = await probeOfficialCudyrReport(month, guard);
          check();
          if (authoritative.state === 'ready') {
            const refreshed = await decodeOfficialCudyrReport(authoritative);
            check();
            if (refreshed) {
              const retryPut = legacyCache.put(refreshed, { startedAtSeq: retrySeq });
              if (retryPut.accepted) return legacyCache.get(from, to)!;
            }
          }
        }
        return sliceCudyrReportDataset(
          stripDatasetEvidenceAndApprovals(
            saved,
            month,
            'El cierre oficial del mes cambió durante la consulta; vuelva a consultar.'
          ),
          from,
          to
        );
      }
    }
  }
  const records: DailyRecordCudyrExportState[] = [];
  const input: CudyrReportInput = {
    from,
    to,
    generatedAt: new Date().toISOString(),
    records,
    sourcePolicy: 'eloisa_only',
    observations: [],
    captures: [],
    corrections: [],
    dischargeAudit: [],
    coverage: [],
    issues: [],
    pending: [],
  };
  const pages = async <T, Cursor>(
    read: (cursor?: Cursor) => Promise<{ rows: T[]; next: Cursor | null }>
  ): Promise<T[]> => {
    const result: T[] = [];
    const cursors = new Set<string>();
    let cursor: Cursor | undefined;
    do {
      check();
      const page = await read(cursor);
      check();
      result.push(...page.rows);
      if (!page.next) return result;
      const key = JSON.stringify(page.next);
      if (cursors.has(key) || cursors.size >= 1000)
        throw new Error('La paginación del archivo no pudo completarse.');
      cursors.add(key);
      cursor = page.next;
    } while (cursor !== undefined);
    return result;
  };
  const collect = async (label: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch {
      check();
      input.issues.push(label + ': lectura incompleta. Vuelva a cargar el período.');
    }
  };
  const addCoverage = (
    date: string,
    record: DailyRecordCudyrExportState | null,
    failed = false
  ) => {
    if (record) records.push(record);
    input.coverage.push({
      date,
      state: failed ? 'error' : record ? 'disponible' : 'sin_censo',
      lastSyncedAt: record?.rayenSync?.at || '',
      runId: record?.rayenSync?.runId || '',
      recordVersion: record
        ? `present:${record.lastUpdated || ''}:${record.rayenSync?.at || ''}:${record.cudyrUpdatedAt || ''}`
        : 'missing',
    });
  };
  let supplements: Awaited<ReturnType<typeof loadCudyrSupplements>> = [];
  let censusSources: Awaited<ReturnType<typeof loadCudyrCensusSources>> = [];
  let reviews: Awaited<ReturnType<typeof loadCudyrVerifiedContexts>> = [];
  let nextDayObservations: CudyrReportInput['observations'] = [];
  const exclusionMonths = [...new Set(dates.map(date => date.slice(0, 7)))];
  const nextDay = getNextDay(to);
  const canIncludeNextDayInHistory = (diffCalendarDays(from, nextDay) ?? 99) <= 31;
  await Promise.all([
    (async () => {
      check();
      let range: DailyRecordCudyrExportState[] | undefined;
      if (dates.length > 1 && ports.readRecordRange) {
        try {
          range = await ports.readRecordRange(from, to);
        } catch {
          // Individual reads still distinguish a failed day from a confirmed absence.
          check();
        }
      }
      if (range) {
        check();
        const byDate = new Map(range.map(record => [record.date, record]));
        for (const date of dates) addCoverage(date, byDate.get(date) ?? null);
        return;
      }
      for (let index = 0; index < dates.length; index += 3) {
        check();
        const results = await Promise.all(
          dates.slice(index, index + 3).map(async date => ({
            date,
            result: await ports.readRecord(date, { source: 'server' }),
          }))
        );
        check();
        for (const { date, result } of results) {
          addCoverage(date, result.record, result.status === 'failed');
        }
      }
    })(),
    collect('Historial CUDYR', async () => {
      const readRange = (rangeFrom: string, rangeTo: string) =>
        pages(async (cursor?: CudyrHistoryCursor) => {
          const page = await ports.readHistory({
            from: rangeFrom,
            to: rangeTo,
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          return { rows: page.observations, next: page.nextCursor };
        });
      if (canIncludeNextDayInHistory) {
        const fetched = await readRange(from, nextDay);
        // Keep input.observations strictly scoped to [from, to] for v2 fingerprint parity,
        // while retaining next-day observations transiently to block annulled-evening spill.
        input.observations = fetched.filter(item => item.censusDate <= to);
        nextDayObservations = fetched.filter(item => item.censusDate === nextDay);
      } else {
        const [inRange, following] = await Promise.all([
          readRange(from, to),
          readRange(nextDay, nextDay),
        ]);
        input.observations = inRange;
        nextDayObservations = following;
      }
    }),
    collect('Capturas del período', async () => {
      input.captures = await pages(async (cursor?: CudyrHistoryCursor) => {
        const page = await ports.readCaptures({
          kind: 'captures',
          from,
          to,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        return { rows: page.captures, next: page.nextCursor };
      });
    }),
    collect('Pendientes de este dispositivo', async () => {
      check();
      input.pending = await ports.readPending();
    }),
    collect('Exclusiones diarias', async () => {
      check();
      if (!ports.readExclusions) return;
      const settled = await Promise.allSettled(
        exclusionMonths.map(month => ports.readExclusions!(month, signal))
      );
      input.exclusions = [];
      let firstError: unknown;
      for (const outcome of settled) {
        if (outcome.status === 'fulfilled') input.exclusions.push(...outcome.value);
        else if (firstError === undefined) firstError = outcome.reason;
      }
      if (firstError !== undefined) throw firstError;
    }),
    collect('Informes mensuales Eloísa', async () => {
      check();
      if (ports.readSupplements)
        supplements = await ports.readSupplements(
          from,
          nextDay,
          signal || new AbortController().signal
        );
    }),
    collect('Censo histórico Eloísa', async () => {
      check();
      if (ports.readCensusSources)
        censusSources = await ports.readCensusSources(
          from,
          nextDay,
          signal || new AbortController().signal
        );
    }),
    collect('Conciliaciones documentales', async () => {
      check();
      if (ports.readVerifiedContexts)
        reviews = await ports.readVerifiedContexts(
          from,
          to,
          signal || new AbortController().signal
        );
    }),
  ]);
  const episodes = [
    ...new Set(
      [
        ...records.flatMap(collectCudyrDailyFacts).map(fact => fact.patient.clinicalEpisodeId),
        ...input.observations.map(item => item.evaluation.clinicalEpisodeId),
        ...input.captures.map(item => item.capture.clinicalEpisodeId),
        ...reviews.flatMap(review => (review.entries || []).map(entry => entry.clinicalEpisodeId)),
      ].filter((id): id is string => Boolean(id))
    ),
  ];
  const episodeBatches: string[][] = [];
  for (let index = 0; index < episodes.length; index += 30) {
    episodeBatches.push(episodes.slice(index, index + 30));
  }
  const EPISODE_BATCH_CONCURRENCY = 3;
  const batchCaptures: Array<typeof input.captures> = new Array(episodeBatches.length);
  const batchCorrections: Array<typeof input.corrections> = new Array(episodeBatches.length);
  let nextBatchIndex = 0;
  const runEpisodeBatchWorker = async (): Promise<void> => {
    while (nextBatchIndex < episodeBatches.length) {
      const batchIndex = nextBatchIndex++;
      const clinicalEpisodeIds = episodeBatches[batchIndex];
      if (!clinicalEpisodeIds) continue;
      await Promise.all([
        collect('Contexto histórico de camas', async () => {
          batchCaptures[batchIndex] = await pages(async (cursor?: CudyrHistoryCursor) => {
            const page = await ports.readEpisodeCaptures({
              kind: 'episode-captures',
              clinicalEpisodeIds,
              limit: 100,
              ...(cursor ? { cursor } : {}),
            });
            return { rows: page.captures, next: page.nextCursor };
          });
        }),
        collect('Altas reales verificadas', async () => {
          check();
          const page = await ports.readDischarges({
            kind: 'discharge-corrections',
            clinicalEpisodeIds,
          });
          check();
          batchCorrections[batchIndex] = page.corrections;
        }),
      ]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(EPISODE_BATCH_CONCURRENCY, episodeBatches.length) }, () =>
      runEpisodeBatchWorker()
    )
  );
  const captureMap = new Map(input.captures.map(item => [item.id, item]));
  for (const receipts of batchCaptures) {
    if (!receipts?.length) continue;
    for (const receipt of receipts) captureMap.set(receipt.id, receipt);
  }
  input.captures = [...captureMap.values()];
  for (const corrections of batchCorrections) {
    if (corrections?.length) input.corrections.push(...corrections);
  }
  // Audit is fetched only for episodes that have a correction, including withdrawn dates.
  // Run with bounded concurrency (4) while preserving deterministic correction order.
  const DISCHARGE_AUDIT_CONCURRENCY = 4;
  const auditChunks: Array<typeof input.dischargeAudit> = new Array(input.corrections.length);
  let nextCorrectionIndex = 0;
  const runAuditWorker = async (): Promise<void> => {
    while (nextCorrectionIndex < input.corrections.length) {
      const index = nextCorrectionIndex++;
      const correction = input.corrections[index];
      if (!correction) continue;
      await collect('Auditoría de altas', async () => {
        auditChunks[index] = await pages(async (cursor?: string) => {
          const page = await ports.readAudit({
            kind: 'discharge-audit',
            clinicalEpisodeId: correction.clinicalEpisodeId,
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          return { rows: page.entries, next: page.nextCursor };
        });
      });
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(DISCHARGE_AUDIT_CONCURRENCY, input.corrections.length) }, () =>
      runAuditWorker()
    )
  );
  for (const entries of auditChunks) {
    if (entries?.length) input.dischargeAudit.push(...entries);
  }
  check();
  input.generatedAt = new Date().toISOString();
  const { dataset: approved } = await projectCudyrPeriod({
    input,
    supplements,
    reviews,
    censusSources,
    nextDayObservations,
  });
  const readIncomplete = input.issues.length > 0;
  check();
  // Recovery can use the exact archive read for this projection, without caching the source files.
  if (!readIncomplete) onSources?.({ supplements, censusSources });
  if (native && sourceVersion) {
    try {
      const saved = await saveOfficialCudyrReport(approved, sourceVersion, guard);
      check();
      return { ...saved, readIncomplete };
    } catch (error) {
      check();
      if (
        error &&
        typeof error === 'object' &&
        (('code' in error && String(error.code).endsWith('aborted')) ||
          ('name' in error && error.name === 'AbortError'))
      )
        throw error;
      // Clinical reads remain usable if this account cannot publish a derived report.
      cudyrReportLoaderLogger.warn(
        'CUDYR: no se pudo guardar la copia mensual oficial.',
        error instanceof Error ? error.name : 'error'
      );
    }
  }
  return { ...approved, readIncomplete };
};

/** Full-evidence loader retained for Explorer audit exports until PR 4 retires the Explorer. */
export const loadCudyrFullReport = (from: string, to: string, signal?: AbortSignal) =>
  loadCudyrReport(from, to, signal, cudyrReportLoaderPorts, undefined, 'full');
