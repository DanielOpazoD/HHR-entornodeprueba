import { rayenSyncCoverageIssueKey } from '../workflow/rayenSyncHistory';
import { RayenSyncCaseDetail } from './RayenSyncCaseDetail';
import React from 'react';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import {
  isNewbornBedHistoryIssue,
  presentRayenCoverage,
  presentRayenCoverageIssue,
  presentRayenLegacyCoverageGap,
} from './rayenSyncPresentation';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';

const RayenSyncTechnicalMetricsPanel = lazyWithRetry(() =>
  import('./RayenSyncTechnicalMetricsPanel').then(module => ({
    default: module.RayenSyncTechnicalMetricsPanel,
  }))
);
import { RayenSyncStructuralReviewDetail } from './RayenSyncStructuralReviewDetail';
import { RayenSyncIssueActions } from './RayenSyncIssueActions';
import { rayenClinicalIssueTarget, rayenSyncTechnicalCode } from './rayenSyncIssueSupport';
import { SYNC_TONE, SYNC_TONE_INFO_VARIANT } from './syncTone';

const sourceLabel = (event: RayenSyncEvent): string | null => {
  const source = event.source;
  if (!source) return null;
  const version = source.extensionVersion ? `Ext. v${source.extensionVersion}` : 'Extensión';
  const ficha = source.fichaMedico === 'ready' ? 'Ficha ✓' : 'Ficha —';
  const camas = source.gestionCamas === 'ready' ? 'Camas ✓' : 'Camas —';
  return `${version} · Conexiones al iniciar: ${ficha} · ${camas}`;
};

const TechnicalMetadata: React.FC<{ event: RayenSyncEvent }> = ({ event }) => {
  const source = sourceLabel(event);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-xs">
      {source && <span className="font-medium text-slate-400">{source}</span>}
      {event.policy && (
        <span className="font-medium text-slate-400">
          Política {event.policy.mode === 'auto' ? 'automática' : 'con revisión'} · rev.{' '}
          {event.policy.revision} · lote {event.policy.clinicalBatchMode ?? 'legacy'}
        </span>
      )}
      {event.reviewRequirement === 'day_bootstrap' && (
        <span className="font-medium text-slate-500">Revisión exigida por inicio del día</span>
      )}
      {event.coverage?.incremental && (
        <span
          className="font-medium tabular-nums text-slate-500"
          title="Resumen agregado; no contiene nombres, RUT ni valores clínicos"
        >
          Incremental: {event.coverage.incremental.newFacts} nuevos ·{' '}
          {event.coverage.incremental.duplicates} ya conocidos ·{' '}
          {event.coverage.incremental.corrections} corregidos ·{' '}
          {event.coverage.incremental.patientWrites} escrituras
        </span>
      )}
      {event.coverage?.incremental?.batch && (
        <span
          className="font-medium tabular-nums text-slate-500"
          title="Comparación agregada del lote transaccional; no contiene datos clínicos"
        >
          Lote {event.coverage.incremental.batch.mode}:{' '}
          {event.coverage.incremental.batch.parity === 'matched'
            ? 'paridad confirmada'
            : event.coverage.incremental.batch.parity === 'mismatch'
              ? 'paridad no coincide'
              : 'sin evidencia'}{' '}
          · {event.coverage.incremental.batch.clinicalTargets} clínicos ·{' '}
          {event.coverage.incremental.batch.checkpointOnlyTargets} sólo checkpoint
        </span>
      )}
    </div>
  );
};

export const RayenSyncClinicalSection: React.FC<{
  event: RayenSyncEvent;
  targetDate?: string | null;
  summary: string | null;
  children?: React.ReactNode;
}> = ({ event, targetDate, summary, children }) => {
  const [technicalOpen, setTechnicalOpen] = React.useState(false);
  const censusDate = event.sourceDate ?? targetDate;
  const coverage = presentRayenCoverage(
    event.coverage,
    event.status !== 'failed',
    event.status === 'applied'
  );
  return (
    <section
      aria-label="Datos clínicos"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]"
    >
      <span className="text-xs font-medium text-slate-800">{summary}</span>
      {event.status !== 'failed' && (
        <span
          className={
            coverage.tone === 'success'
              ? SYNC_TONE_INFO_VARIANT.ok.text
              : coverage.tone === 'warning'
                ? `font-semibold ${SYNC_TONE.review.text}`
                : 'text-slate-500'
          }
        >
          {event.coverage?.total
            ? `Cobertura ${event.coverage.completed}/${event.coverage.total}`
            : coverage.label}
        </span>
      )}
      {children}
      <RayenSyncStructuralReviewDetail review={event.structuralReview} censusDate={censusDate} />
      {event.coverage &&
        (event.coverage.errors > 0 ||
          event.coverage.sourceErrors > 0 ||
          Boolean(event.coverage.issues?.length)) && (
          <details
            className={`w-full rounded-md border px-2.5 py-1.5 text-xs leading-relaxed ${SYNC_TONE.review.surface}`}
          >
            <summary className="cursor-pointer font-semibold">
              Qué quedó pendiente en la información clínica
            </summary>
            {event.coverage.issues?.length ? (
              <ul className="mt-1 space-y-1">
                {event.coverage.issues.map(issue => {
                  const target = rayenClinicalIssueTarget(issue, censusDate);
                  return (
                    <li
                      key={rayenSyncCoverageIssueKey(issue, issue.diagnostic?.clinicalEpisodeId)}
                      className="py-1"
                    >
                      <RayenSyncCaseDetail diagnostic={issue.diagnostic} bedId={issue.bedId} />
                      <p>{presentRayenCoverageIssue(issue)}</p>
                      {!isNewbornBedHistoryIssue(issue) && (
                        <RayenSyncIssueActions
                          code={rayenSyncTechnicalCode(issue.source, issue.reason)}
                          date={target?.date}
                          bedId={target?.bedId}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-1">{presentRayenLegacyCoverageGap(event.coverage)}</p>
            )}
          </details>
        )}

      <details
        data-testid="rayen-sync-technical-report"
        className="ml-auto text-slate-500 open:w-full"
        onToggle={event => setTechnicalOpen(event.currentTarget.open)}
      >
        <summary className="ml-auto w-fit cursor-pointer font-medium hover:text-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600">
          Reporte técnico
        </summary>
        <TechnicalMetadata event={event} />
        {(event.status === 'failed' ||
          (event.status === 'partial' &&
            !event.coverage?.issues?.length &&
            !event.structuralReview?.issues?.length)) && (
          <RayenSyncIssueActions
            code={rayenSyncTechnicalCode(
              'run',
              event.status === 'failed' ? (event.failureReason ?? 'unspecified') : 'partial'
            )}
          />
        )}
        {event.structuralReview?.issues?.some(
          issue => issue.reason === 'structural-write-rejected'
        ) && (
          <RayenSyncIssueActions
            code={rayenSyncTechnicalCode('census', 'structural-write-rejected')}
          />
        )}
        {event.coverage?.issues?.some(isNewbornBedHistoryIssue) && (
          <RayenSyncIssueActions
            code={rayenSyncTechnicalCode('bed_history', 'source_unavailable')}
          />
        )}
        {technicalOpen && event.performance && (
          <React.Suspense fallback={<p role="status">Cargando detalle técnico…</p>}>
            <RayenSyncTechnicalMetricsPanel performance={event.performance} embedded />
          </React.Suspense>
        )}
        {!event.performance && (
          <p className="mt-2 text-slate-500">
            Esta ejecución no conserva tiempos ni contadores técnicos detallados.
          </p>
        )}
      </details>
    </section>
  );
};
