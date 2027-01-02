import React from 'react';
import { RayenRecurringIssues } from './RayenRecurringIssues';
import { syncIncidenceCounts } from '../domain/rayenRecoveryCases';
import { buildRayenSyncDiagnosticReport } from '../domain/rayenSyncDiagnosticReport';
import { CheckCircle2, Clock3, Copy, History } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { writeClipboardText } from '@/shared/runtime/browserClipboardRuntime';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import {
  presentRayenSyncOutcome,
  formatRayenSyncDuration,
  formatRayenSyncIslandTime,
  formatRayenSyncTargetDate,
} from './rayenSyncPresentation';
import { RayenSyncClinicalSection } from './RayenSyncHistorySections';
import { SYNC_TONE, SYNC_TONE_ICON, SYNC_TONE_INFO_VARIANT } from './syncTone';

export const RayenSyncSessionReportButton: React.FC<{ history: RayenSyncEvent[] }> = ({
  history,
}) => {
  const [state, setState] = React.useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await writeClipboardText(JSON.stringify(buildRayenSyncDiagnosticReport(history), null, 2));
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-slate-200 bg-white py-2 text-[11px] text-slate-500">
      <button
        type="button"
        onClick={() => void copy()}
        aria-label="Copiar informe de sincronización"
        title="Incluye pacientes, documentos y detalle de las incidencias"
        className="order-last inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600"
      >
        <Copy size={13} aria-hidden="true" /> Copiar resumen
      </button>
      <span role="status">
        {state === 'copied'
          ? 'Resumen copiado'
          : state === 'failed'
            ? 'El resumen todavía no se copió. Vuelve a intentarlo.'
            : 'Incluye datos de pacientes'}
      </span>
    </div>
  );
};

interface RayenSyncHistoryModalProps {
  onOpenDecisions?: () => void;
  isAdmin?: boolean;
  isOpen: boolean;
  onClose: () => void;
  history: RayenSyncEvent[];
  targetDate?: string | null;
}

// A partial or failed Eloísa run loses no edit: both are something to review, not a breakdown.
const statusStyles = {
  success: { Icon: CheckCircle2, className: SYNC_TONE_INFO_VARIANT.ok.text },
  warning: { Icon: SYNC_TONE_ICON.review, className: SYNC_TONE.review.text },
  danger: { Icon: SYNC_TONE_ICON.review, className: SYNC_TONE.review.text },
  info: { Icon: Clock3, className: 'text-slate-500' },
};

const changesLabel = (event: RayenSyncEvent): string => {
  if (!event.changes) return 'Sin resumen de cambios';
  const { admissions, updates, moves, discharges } = event.changes;
  return (
    [
      admissions && `${admissions} ${admissions === 1 ? 'ingreso' : 'ingresos'}`,
      updates && `${updates} ${updates === 1 ? 'actualización' : 'actualizaciones'}`,
      moves && `${moves} ${moves === 1 ? 'movimiento' : 'movimientos'}`,
      discharges && `${discharges} ${discharges === 1 ? 'egreso' : 'egresos'}`,
    ]
      .filter(Boolean)
      .join(' · ') || 'Sin cambios'
  );
};

const isQuietSuccessfulRun = (event: RayenSyncEvent): boolean => {
  const changes = event.changes;
  if (!changes || event.status !== 'complete' || !event.coverage || event.performance) return false;
  const outcome = presentRayenSyncOutcome(event);
  const hasChanges = changes.admissions + changes.updates + changes.moves + changes.discharges > 0;
  const hasCoverageIssues =
    event.coverage.completed !== event.coverage.total ||
    Boolean(event.coverage?.errors) ||
    Boolean(event.coverage?.sourceErrors) ||
    Boolean(event.coverage?.issues?.length);
  return (
    !outcome.unresolved &&
    !outcome.detail &&
    !hasChanges &&
    !hasCoverageIssues &&
    !event.structuralReview?.deferredHistoricalAdmissionBedIds?.length &&
    !event.staffingObservation
  );
};

const quietRunSignature = (event: RayenSyncEvent): string =>
  [
    event.by,
    event.coverage?.total ?? '',
    event.coverage?.completed ?? '',
    event.source?.extensionVersion ?? '',
    event.source?.fichaMedico ?? '',
    event.source?.gestionCamas ?? '',
    event.coverage?.incremental?.patientWrites ?? '',
    event.coverage?.incremental?.duplicates ?? '',
  ].join('|');

type HistoryGroup = [RayenSyncEvent, ...RayenSyncEvent[]];

const groupHistory = (history: RayenSyncEvent[]): HistoryGroup[] => {
  const groups: HistoryGroup[] = [];
  let previousSignature: string | null = null;
  for (const event of history) {
    const signature = isQuietSuccessfulRun(event) ? quietRunSignature(event) : null;
    const previous = groups.at(-1);
    if (previous && signature && signature === previousSignature) previous.push(event);
    else groups.push([event]);
    previousSignature = signature;
  }
  return groups;
};

const HistoryEvent: React.FC<{
  isAdmin: boolean;
  events: HistoryGroup;
  targetDate?: string | null;
}> = ({ events, targetDate, isAdmin }) => {
  const event = events[0];
  const oldest = events.at(-1) ?? event;
  const grouped = events.length > 1;
  const outcome = presentRayenSyncOutcome(event);
  const partial = !isAdmin && event.status === 'partial';
  const { Icon, className } = statusStyles[partial ? 'info' : outcome.tone];
  const duration = !grouped && formatRayenSyncDuration(event.startedAt, event.completedAt);
  const summary = grouped
    ? `${events.length} comprobaciones sin cambios`
    : event.status === 'failed'
      ? outcome.detail
      : changesLabel(event);
  return (
    <li className="space-y-1 py-3 text-xs text-slate-600">
      <div className="flex items-center gap-2">
        <strong className="shrink-0 text-[13px] tabular-nums text-slate-900">
          {grouped && `${formatRayenSyncIslandTime(oldest.startedAt)}–`}
          {formatRayenSyncIslandTime(event.startedAt)}
        </strong>
        <span className="min-w-0 truncate" title={event.by}>
          {event.by}
        </span>
        {duration && (
          <span className="shrink-0 text-[11px] tabular-nums text-slate-500" title="Duración">
            <span aria-hidden="true">· </span>
            <span className="sr-only">Duración </span>
            {duration}
          </span>
        )}
        <span
          className={`ml-auto inline-flex shrink-0 items-center gap-1 font-semibold ${className}`}
        >
          <Icon size={14} aria-hidden="true" />
          {partial ? 'Lectura parcial' : outcome.label}
        </span>
      </div>
      {!isAdmin ? (
        <p>{summary}</p>
      ) : (
        <RayenSyncClinicalSection event={event} targetDate={targetDate} summary={summary}>
          {(event.status === 'partial' || (event.status === 'applied' && event.coverage)) &&
            outcome.detail && (
              <p className={`w-full text-xs font-medium ${SYNC_TONE.review.text}`}>
                {outcome.detail}
              </p>
            )}
        </RayenSyncClinicalSection>
      )}
    </li>
  );
};

export const RayenSyncHistoryModal: React.FC<RayenSyncHistoryModalProps> = ({
  onOpenDecisions,
  isAdmin = false,
  isOpen,
  onClose,
  history: events,
  targetDate,
}) => {
  const history = React.useMemo(
    () => events.slice().sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    [events]
  );
  const counts = React.useMemo(
    () => (isAdmin ? syncIncidenceCounts(history) : []),
    [isAdmin, history]
  );
  const items = React.useMemo(() => groupHistory(history), [history]);
  const formattedTargetDate = formatRayenSyncTargetDate(targetDate);
  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <>
          Historial de sincronización{' '}
          <span className="whitespace-nowrap text-xs font-medium text-slate-500 max-sm:block">
            <span className="max-sm:sr-only">·</span> {formattedTargetDate}
          </span>
        </>
      }
      icon={<History size={19} />}
      size="xl"
      className="[&>div:first-child]:py-2.5"
      bodyClassName="px-4"
      headerIconColor="text-teal-700"
      dataModule="rayen-import"
      dataTestId="rayen-sync-history-modal"
    >
      {onOpenDecisions && (
        <button
          type="button"
          className="my-2 text-sm font-semibold text-teal-800 underline"
          onClick={onOpenDecisions}
        >
          Ver decisiones y rectificar
        </button>
      )}
      {isAdmin && targetDate && isOpen && (
        <RayenRecurringIssues key={targetDate} day={targetDate} history={history} />
      )}
      {items.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">Sin sincronizaciones registradas</p>
      ) : (
        <>
          {counts.length > 0 && (
            <details className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
              <summary className="cursor-pointer font-semibold">
                Diagnóstico de sincronización · Administración
              </summary>
              <p className="my-2">
                Intentos del día conservados en el historial. Cada causa se cuenta una vez por
                intento.
              </p>
              <table className="w-full text-left">
                <thead>
                  <tr>
                    <th>Causa</th>
                    <th>Intentos</th>
                    <th>Última vez</th>
                  </tr>
                </thead>
                <tbody>
                  {counts.map(row => (
                    <tr key={row.cause}>
                      <td className="break-all pr-2">{row.cause}</td>
                      <td>{row.count}</td>
                      <td>{formatRayenSyncIslandTime(row.last)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
          <ol
            className="divide-y divide-slate-100"
            aria-label={`Sincronizaciones del censo ${formattedTargetDate}`}
          >
            {items.map(events => (
              <HistoryEvent
                isAdmin={isAdmin}
                key={events[0].id}
                events={events}
                targetDate={targetDate}
              />
            ))}
          </ol>
          {isAdmin && <RayenSyncSessionReportButton history={history} />}
        </>
      )}
    </BaseModal>
  );
};
