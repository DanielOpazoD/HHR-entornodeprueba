/**
 * Presentational pieces of the ClinicalPanelDrawer (kept separate for the module-size budget):
 *   - EvolutionCard: one evolution / shift-change note, with the AUTHOR (person + role) up front.
 *   - IndicationDayCard: one calendar day of the indication sheet — active items as a compact
 *     list in clinical order, suspended/archived ones tucked behind a discreet toggle.
 */

import React, { useState } from 'react';
import clsx from 'clsx';
import { ChevronRight, Loader2, Printer } from 'lucide-react';
import type {
  ClinicalPanelEntry,
  ClinicalPanelIndicationDay,
  EvolutionProfession,
} from '@/features/rayen-import/clinical-panel';
import {
  formatDateDDMMYYYY,
  formatDateTimeCL,
  readClinicalTimestamp,
} from '@/utils/dateDisplayUtils';

/** Soft role-chip color per profession bucket, so the author's discipline reads without shouting. */
const PROFESSION_CHIP: Record<EvolutionProfession, string> = {
  medical: 'bg-sky-50 text-sky-800 ring-sky-100',
  nursing: 'bg-rose-50 text-rose-800 ring-rose-100',
  other: 'bg-violet-50 text-violet-800 ring-violet-100',
};

export const formatWhen = formatDateTimeCL;

const formatTime = (raw: string): string => readClinicalTimestamp(raw)?.hhmm ?? '';

const INDICATION_KIND_LABEL: Partial<Record<ClinicalPanelEntry['kind'], string>> = {
  diet: 'Régimen',
  rest: 'Reposo',
  pharma: 'Fármaco',
  'free-indication': 'Indicación',
};

export const EvolutionCard: React.FC<{
  entry: ClinicalPanelEntry;
  isLatest?: boolean;
  collapsible?: boolean;
  compact?: boolean;
  onPrint?: () => void;
  isPrinting?: boolean;
}> = ({
  entry,
  isLatest = false,
  collapsible = false,
  compact = false,
  onPrint,
  isPrinting = false,
}) => {
  const [expanded, setExpanded] = useState(isLatest);
  const [showAnnulledText, setShowAnnulledText] = useState(false);
  const stamp = compact ? readClinicalTimestamp(entry.publishedAt) : null;
  const author = entry.author || entry.role || 'Sin autor';
  const showPrintButton = Boolean(onPrint) && !entry.crossedOut;
  return (
    <article
      className={clsx(
        'group/evolution border-l-2',
        isLatest ? 'border-l-medical-600' : 'border-transparent',
        !compact && (collapsible ? 'px-2.5 py-2' : 'px-3 py-3.5'),
        !compact && isLatest && 'bg-medical-50/40',
        !compact && entry.crossedOut && 'opacity-60'
      )}
    >
      <header
        className={clsx(
          'flex justify-between gap-2',
          collapsible ? 'items-center' : 'items-start',
          compact && 'sticky top-0 px-2.5 py-1',
          compact && (isLatest ? 'bg-teal-50' : 'bg-slate-100')
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <span
            className={clsx(
              'text-[13px] font-semibold',
              compact && isLatest ? 'text-teal-900' : 'text-slate-800'
            )}
          >
            {author}
          </span>
          {entry.author && entry.role && (
            <span
              className={clsx(
                compact
                  ? 'text-xs text-slate-600'
                  : [
                      'rounded px-1 py-px text-xs font-medium ring-1',
                      PROFESSION_CHIP[entry.profession ?? 'other'],
                    ]
              )}
            >
              {entry.role}
            </span>
          )}
          {entry.kind === 'shift-change' && (
            <span className="rounded border border-slate-300 bg-slate-50 px-1 py-px text-xs font-semibold text-slate-600">
              Entrega turno
            </span>
          )}
          {entry.crossedOut && (
            <span className="rounded bg-slate-200 px-1 py-px text-xs font-semibold text-slate-600">
              Anulada
            </span>
          )}
        </div>
        <div
          className={clsx(
            'flex shrink-0',
            collapsible || showPrintButton ? 'items-center gap-1' : 'flex-col items-end gap-1'
          )}
        >
          {collapsible && !entry.crossedOut && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={`${expanded ? 'Ocultar' : 'Mostrar'} evolución de ${author} del ${formatWhen(entry.publishedAt)}`}
              onClick={() => setExpanded(value => !value)}
              className="order-last inline-flex size-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              <ChevronRight size={13} aria-hidden="true" className={expanded ? 'rotate-90' : ''} />
            </button>
          )}
          <time
            className="whitespace-nowrap text-xs tabular-nums text-slate-600"
            dateTime={entry.publishedAt}
          >
            {stamp ? (
              <>
                {formatDateDDMMYYYY(stamp.iso)}{' '}
                <span className="ml-1 font-semibold text-slate-800">{stamp.hhmm}</span>
              </>
            ) : (
              formatWhen(entry.publishedAt)
            )}
          </time>
          {showPrintButton && (
            <button
              type="button"
              onClick={onPrint}
              disabled={isPrinting}
              title="Imprimir evolución médica"
              aria-label={`Imprimir evolución médica de ${author} del ${formatWhen(entry.publishedAt)}`}
              className={clsx(
                'inline-flex size-6 shrink-0 items-center justify-center rounded bg-transparent transition-[opacity,color,background-color] print:hidden focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-progress disabled:opacity-50',
                compact && '-my-0.5 -mr-1',
                isLatest && compact
                  ? 'text-teal-700/50 opacity-75 group-hover/evolution:opacity-100 hover:bg-teal-900/5 hover:text-teal-800'
                  : 'text-slate-400/75 opacity-70 group-hover/evolution:opacity-100 hover:bg-slate-900/5 hover:text-teal-700'
              )}
            >
              {isPrinting ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Printer size={13} aria-hidden="true" />
              )}
            </button>
          )}
          {entry.crossedOut && (
            <button
              type="button"
              onClick={() => setShowAnnulledText(show => !show)}
              aria-expanded={showAnnulledText}
              aria-label={
                showAnnulledText ? 'Ocultar evolución anulada' : 'Mostrar evolución anulada'
              }
              className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              <ChevronRight
                size={12}
                className={clsx(showAnnulledText && 'rotate-90')}
                aria-hidden="true"
              />
              {showAnnulledText ? 'Ocultar' : 'Ver texto'}
            </button>
          )}
        </div>
      </header>
      {(entry.crossedOut ? showAnnulledText : !collapsible || expanded) && (
        <div
          className={clsx(
            compact && entry.crossedOut ? 'text-slate-500' : 'text-slate-800',
            compact
              ? 'space-y-1.5 px-2.5 pt-1.5 pb-2 text-[12.5px] leading-[1.5] xl:text-[13px]'
              : 'mt-2 max-w-[68ch] space-y-2.5 text-[13px] leading-relaxed xl:text-sm'
          )}
        >
          {entry.text.split(/\r?\n\s*\r?\n/).map((paragraph, index) => (
            <p
              key={index}
              className={clsx(
                'whitespace-pre-wrap',
                entry.crossedOut && 'line-through decoration-slate-400'
              )}
            >
              {paragraph}
            </p>
          ))}
        </div>
      )}
    </article>
  );
};

const IndicationLine: React.FC<{ entry: ClinicalPanelEntry; muted?: boolean }> = ({
  entry,
  muted = false,
}) => (
  <li
    className={clsx(
      'grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-1.5 rounded px-1 py-0.5 text-[13px] leading-snug',
      muted ? 'bg-slate-50 text-slate-500' : 'text-slate-700'
    )}
    title={[entry.author, entry.role, formatTime(entry.publishedAt)].filter(Boolean).join(' · ')}
  >
    <span className="rounded bg-slate-100 px-1 py-px text-xs font-medium text-slate-600">
      {INDICATION_KIND_LABEL[entry.kind]}
    </span>
    <span className={clsx('min-w-0', muted && 'line-through decoration-slate-400')}>
      <span className="block font-semibold text-slate-700">{entry.title}</span>
      {entry.text && <span className="block text-xs text-slate-500">{entry.text}</span>}
    </span>
    {!muted && entry.kind === 'pharma' && entry.validitySource === 'daily-validation' && (
      <span
        className="shrink-0 rounded bg-emerald-50 px-1 py-px text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200"
        title={`Vigente por validación diaria del tratamiento${entry.prescribedAt ? ` · indicada el ${formatWhen(entry.prescribedAt)}` : ''}`}
      >
        Vigente
      </span>
    )}
    {muted && (
      <span
        className={clsx(
          'shrink-0 rounded px-1 py-px text-xs font-semibold',
          entry.suspended ? 'bg-amber-100 text-amber-700' : 'bg-slate-200 text-slate-600'
        )}
      >
        {entry.finalized ? 'Finalizada' : entry.suspended ? 'Suspendida' : 'Archivada'}
      </span>
    )}
  </li>
);

export const IndicationDayCard: React.FC<{
  day: ClinicalPanelIndicationDay;
  headerAction?: React.ReactNode;
}> = ({ day, headerAction }) => {
  const [showSuspended, setShowSuspended] = useState(false);
  return (
    <section className="rounded-md border border-slate-200 bg-white p-2">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-slate-100 pb-1">
        <h3
          className={clsx(
            'flex items-baseline gap-1.5 text-xs font-semibold text-slate-600',
            !headerAction && 'w-full justify-between'
          )}
        >
          <span>{day.label}</span>
          {headerAction && (
            <span aria-hidden="true" className="font-normal text-slate-300">
              ·
            </span>
          )}
          <span className="font-medium tabular-nums text-slate-500">
            {day.active.length} activas
          </span>
        </h3>
        {headerAction}
      </div>
      {day.active.length > 0 ? (
        <ul className="space-y-1">
          {day.active.map(entry => (
            <IndicationLine key={`${entry.kind}-${entry.id}`} entry={entry} />
          ))}
        </ul>
      ) : (
        <p className="text-xs italic text-slate-500">Sin indicaciones activas este día.</p>
      )}
      {day.suspended.length > 0 && (
        <div className="mt-1.5 border-t border-slate-100 pt-1">
          <button
            type="button"
            onClick={() => setShowSuspended(open => !open)}
            className="flex items-center gap-0.5 text-xs font-medium text-slate-500 transition-colors hover:text-slate-700"
            aria-expanded={showSuspended}
          >
            <ChevronRight
              size={11}
              className={clsx('transition-transform', showSuspended && 'rotate-90')}
            />
            {day.suspended.length} {day.suspended.length === 1 ? 'inactiva' : 'inactivas'}
          </button>
          {showSuspended && (
            <ul className="mt-1 space-y-1">
              {day.suspended.map(entry => (
                <IndicationLine key={`${entry.kind}-${entry.id}`} entry={entry} muted />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
};
