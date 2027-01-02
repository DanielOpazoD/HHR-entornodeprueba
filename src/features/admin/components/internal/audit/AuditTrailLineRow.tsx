import React from 'react';
import clsx from 'clsx';
import { Braces, Copy } from 'lucide-react';
import type {
  AuditTrailChange,
  AuditTrailEvent,
  AuditTrailLine,
} from '@/features/admin/types/auditTrailTypes';
import type { AuditTrailViewPreferences } from '@/features/admin/services/auditTrail/auditTrailPreferences';
import { AUDIT_TRAIL_STATUS_LABELS } from '@/features/admin/services/auditTrail/auditTrailCatalog';
import { writeClipboardText } from '@/shared/runtime/browserClipboardRuntime';
import { formatClinicalClock, formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';
import { FOCUS_RING, formatAuditTrailMoment } from './auditTrailDisplay';

const LONG_VALUE = 120;
/** Longer lists show their first lines; the rest one click away (export always has all). */
const COLLAPSE_AFTER = 8;
const COLLAPSED_LINES = 6;

const ChangeValue: React.FC<{ value?: string; tone: 'before' | 'after' }> = ({ value, tone }) => {
  const [expanded, setExpanded] = React.useState(false);
  if (!value) return <span className="text-slate-400">vacío</span>;
  const isLong = value.length > LONG_VALUE;
  const text = isLong && !expanded ? `${value.slice(0, LONG_VALUE - 1)}…` : value;
  return (
    <span
      className={
        tone === 'before' ? 'text-slate-400 line-through decoration-slate-300' : 'text-slate-800'
      }
    >
      {text}
      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded(current => !current)}
          className="ml-1 text-[11px] font-medium text-sky-700 no-underline hover:underline"
        >
          {expanded ? 'menos' : 'más'}
        </button>
      )}
    </span>
  );
};

interface AuditTrailChangesProps {
  changes: AuditTrailChange[];
  /** Field already named by the statement ("Edad"): only the values are shown. */
  hideField?: string;
}

/** "Campo: antes → después", one per line. */
export const AuditTrailChanges: React.FC<AuditTrailChangesProps> = ({ changes, hideField }) => {
  const [showAll, setShowAll] = React.useState(false);
  if (changes.length === 0) return null;
  const collapsible = changes.length > COLLAPSE_AFTER;
  const visible = collapsible && !showAll ? changes.slice(0, COLLAPSED_LINES) : changes;
  return (
    <ul className="mt-0.5 space-y-0.5">
      {visible.map((change, index) => (
        <li key={`${change.field}-${index}`} className="break-words text-xs leading-5">
          {change.field !== hideField && <span className="text-slate-500">{change.field}: </span>}
          <ChangeValue value={change.before} tone="before" />
          <span className="mx-1 text-slate-400" aria-hidden>
            →
          </span>
          <span className="sr-only">cambió a</span>
          <ChangeValue value={change.after} tone="after" />
        </li>
      ))}
      {collapsible && (
        <li>
          <button
            type="button"
            onClick={() => setShowAll(current => !current)}
            className="text-[11px] font-medium text-sky-700 hover:underline"
          >
            {showAll ? 'menos' : `${changes.length - COLLAPSED_LINES} más`}
          </button>
        </li>
      )}
    </ul>
  );
};

/** Raw exception internals are never shown, even if an old record still carries them. */
const HIDDEN_KEYS = new Set(['stack', 'componentStack']);

const withoutHiddenKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutHiddenKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !HIDDEN_KEYS.has(key))
        .map(([key, item]) => [key, withoutHiddenKeys(item)])
    );
  }
  return value;
};

const Fact: React.FC<{ label: string; value?: string }> = ({ label, value }) =>
  value ? (
    <>
      <dt className="text-slate-400">{label}</dt>
      <dd className="break-all font-mono text-slate-700">{value}</dd>
    </>
  ) : null;

/** What is behind the statement: identifiers, origin and the stored document. */
const AuditTrailTechnicalDetails: React.FC<{ events: AuditTrailEvent[] }> = ({ events }) => (
  <div className="space-y-3">
    {events.map(event => {
      const { source } = event;
      const json = JSON.stringify(withoutHiddenKeys(source.details ?? {}), null, 2);
      return (
        <div key={event.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
          <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-[11px]">
            <Fact
              label="Fecha y hora"
              value={`${formatClinicalDayMonthYear(event.at)} ${formatClinicalClock(event.at, true)}`}
            />
            <Fact label="Acción" value={source.action} />
            <Fact label="Entidad" value={`${source.entityType} · ${source.entityId}`} />
            <Fact
              label="Funcionario"
              value={[event.actor.email, event.actor.uid].filter(Boolean).join(' · ')}
            />
            <Fact label="Responsables" value={event.authors} />
            <Fact label="Conexión" value={event.sessionId} />
            <Fact label="Dispositivo" value={event.device} />
            <Fact label="IP" value={event.ipAddress} />
            <Fact
              label="Censo"
              value={event.censusDate ? formatClinicalDayMonthYear(event.censusDate) : undefined}
            />
            <Fact label="ID" value={event.id} />
          </dl>
          <div className="mt-2 flex items-start gap-2">
            <pre className="max-h-48 flex-1 overflow-auto rounded-md bg-white p-2 font-mono text-[11px] leading-4 text-slate-600 ring-1 ring-slate-200">
              {json}
            </pre>
            <button
              type="button"
              aria-label="Copiar detalle técnico"
              onClick={() => void writeClipboardText(json).catch(() => undefined)}
              className={clsx(
                'rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:text-slate-800',
                FOCUS_RING
              )}
            >
              <Copy size={13} />
            </button>
          </div>
        </div>
      );
    })}
  </div>
);

interface AuditTrailLineRowProps {
  line: AuditTrailLine;
  showActor: boolean;
  showPatient: boolean;
  withDate: boolean;
  preferences: AuditTrailViewPreferences;
  onSelectActor: (actorKey: string) => void;
  onSelectPatient: (name: string) => void;
}

const STATUS_BADGES = {
  review: 'border-amber-200 bg-amber-50 text-amber-800',
  auto: 'border-slate-200 bg-slate-50 text-slate-500',
} as const;

const Statement: React.FC<{ event: AuditTrailEvent; repeat: number }> = ({ event, repeat }) => {
  const singleField = event.changes.length === 1 ? event.changes[0]?.field : undefined;
  return (
    <div>
      <span className="font-medium text-slate-800">{event.label}</span>
      {event.detail && <span className="text-slate-500"> · {event.detail}</span>}
      {repeat > 1 && <span className="ml-1 tabular-nums text-slate-500">×{repeat}</span>}
      <AuditTrailChanges
        changes={event.changes}
        hideField={singleField === event.label ? singleField : undefined}
      />
      {event.notes?.map(note => (
        <p key={note} className="text-xs leading-5 text-slate-500">
          {note}
        </p>
      ))}
    </div>
  );
};

/** One line: when, who, on whom, and what changed; the technical record stays one click away. */
export const AuditTrailLineRow: React.FC<AuditTrailLineRowProps> = ({
  line,
  showActor,
  showPatient,
  withDate,
  preferences,
  onSelectActor,
  onSelectPatient,
}) => {
  const [technicalOpen, setTechnicalOpen] = React.useState(false);
  const [first] = line.events;
  if (!first) return null;
  const isAccessBurst = first.category === 'access' && line.events.length > 1;
  const status = line.events.find(event => event.status === 'review')?.status ?? first.status;
  const patient = first.patient;
  const comfortable = preferences.density === 'comfortable';

  return (
    <li className={clsx('px-4', comfortable ? 'py-3' : 'py-2')}>
      {/* Phones: when, who and on whom on one line, what happened below. */}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1 text-[13px] sm:flex-nowrap">
        <span
          className={clsx(
            'shrink-0 pt-px text-xs tabular-nums text-slate-500',
            withDate ? 'w-[150px]' : 'w-[84px]'
          )}
        >
          {formatAuditTrailMoment(line.from, line.to, withDate)}
        </span>

        {showActor && (
          <button
            type="button"
            title="Ver solo este funcionario"
            onClick={() => onSelectActor(first.actor.key)}
            className={clsx(
              'min-w-0 truncate text-left text-xs text-slate-600 hover:text-sky-700 sm:w-[140px] sm:shrink-0',
              FOCUS_RING
            )}
          >
            {first.actor.name}
            {first.authors && (
              <span className="block truncate text-[11px] text-slate-400" title={first.authors}>
                {first.authors}
              </span>
            )}
          </button>
        )}

        {showPatient && (
          <div className="min-w-0 text-xs sm:w-[190px] sm:shrink-0">
            {patient ? (
              <button
                type="button"
                title="Ver solo este paciente"
                onClick={() => onSelectPatient(patient.name)}
                className={clsx(
                  'block max-w-full truncate text-left font-medium text-slate-700 hover:text-sky-700',
                  FOCUS_RING
                )}
              >
                {patient.name}
              </button>
            ) : (
              <span className="text-slate-400">—</span>
            )}
            {patient && (preferences.columns.document || preferences.columns.bed) && (
              <span className="block truncate text-[11px] text-slate-400">
                {[
                  preferences.columns.document ? patient.document : undefined,
                  preferences.columns.bed ? patient.bedId : undefined,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </div>
        )}

        <div className="order-last min-w-0 basis-full space-y-1 sm:order-none sm:flex-1 sm:basis-auto">
          {isAccessBurst ? (
            <Statement event={first} repeat={line.events.length} />
          ) : (
            line.events.map(event => <Statement key={event.id} event={event} repeat={1} />)
          )}
          {preferences.columns.device && (first.device || first.ipAddress) && (
            <p className="text-[11px] text-slate-400">
              {[first.device, first.ipAddress].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {status !== 'ok' && (
            <span
              className={clsx(
                'rounded-md border px-1.5 py-0.5 text-[11px] font-medium',
                STATUS_BADGES[status]
              )}
            >
              {AUDIT_TRAIL_STATUS_LABELS[status]}
            </span>
          )}
          <button
            type="button"
            aria-expanded={technicalOpen}
            aria-label="Detalle técnico"
            title="Detalle técnico"
            onClick={() => setTechnicalOpen(open => !open)}
            className={clsx(
              'rounded-md p-1 text-slate-300 transition hover:bg-slate-100 hover:text-slate-600',
              technicalOpen && 'bg-slate-100 text-slate-600',
              FOCUS_RING
            )}
          >
            <Braces size={14} />
          </button>
        </div>
      </div>

      {technicalOpen && (
        <div className={clsx('mt-2', withDate ? 'sm:pl-[162px]' : 'sm:pl-[96px]')}>
          <AuditTrailTechnicalDetails events={line.events} />
        </div>
      )}
    </li>
  );
};
