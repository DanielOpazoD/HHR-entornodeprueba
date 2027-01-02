/** Views and period of the vital signs window; every view reads the same controls. */
import React from 'react';
import { MAX_VITALS_HISTORY } from '@/constants/vitalSignsThresholds';
import type { VitalsHistoryRow } from '@/features/census/controllers/vitalSignsView';
import {
  resolveVitalsSpan,
  VITALS_PERIODS,
  type VitalsDateRange,
  type VitalsPeriod,
} from '@/features/census/controllers/vitalsHistoryPeriod';
import type { VitalSignKey } from '@/features/census/controllers/vitalsDisplay';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { VitalsTable } from './VitalsTable';
import { VitalsChartsView, VitalsGlycemiaView, VitalsPressureView } from './VitalsTrendViews';
import type { StayVitalsState } from './useStayVitals';
import { ChoiceButton, TextAction } from './vitalsUi';

export type VitalsView = 'table' | 'charts' | 'pressure' | 'glycemia' | 'balance';

const VIEWS: ReadonlyArray<{ key: VitalsView; label: string }> = [
  { key: 'table', label: 'Tabla' },
  { key: 'charts', label: 'Gráficos' },
  { key: 'pressure', label: 'Presión' },
  { key: 'glycemia', label: 'Glicemia' },
  { key: 'balance', label: 'Balance' },
];

const counted = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

interface VitalsWorkspaceProps {
  /** Every control at hand and the ones of the period, newest first. */
  rows: VitalsHistoryRow[];
  inPeriod: VitalsHistoryRow[];
  reference: number;
  period: VitalsPeriod;
  onPeriod: (period: VitalsPeriod) => void;
  dates: VitalsDateRange;
  onDates: (change: Partial<VitalsDateRange>) => void;
  view: VitalsView;
  onView: (view: VitalsView) => void;
  focus: VitalSignKey | null;
  colorsVisible: boolean;
  stay: {
    state: StayVitalsState;
    available: boolean;
    load: () => void;
    cancel: () => void;
  };
  /** Content of «Balance»; the tab exists only when Eloísa can be asked for it. */
  balance?: React.ReactNode;
}

export const VitalsWorkspace: React.FC<VitalsWorkspaceProps> = ({
  rows,
  inPeriod,
  reference,
  period,
  onPeriod,
  dates,
  onDates,
  view,
  onView,
  focus,
  colorsVisible,
  stay,
  balance,
}) => {
  const [latest] = rows;
  const views = VIEWS.filter(item => item.key !== 'balance' || balance);
  const trend = {
    rows: inPeriod,
    span: resolveVitalsSpan(inPeriod, period, reference),
    colorsVisible,
  };
  const provenance = `${counted(inPeriod.length, 'control', 'controles')} · ${
    stay.state.phase === 'ready'
      ? `${rows.length} en la estadía, leída en Eloísa ${stay.state.readAt}${
          stay.state.complete ? '' : ' (puede faltar algún control)'
        }`
      : `${counted(rows.length, 'guardado', 'guardados')}${
          rows.length >= MAX_VITALS_HISTORY ? ` (máximo ${MAX_VITALS_HISTORY})` : ''
        }`
  }`;
  const moveTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = views.findIndex(item => item.key === view);
    const next = (index + step + views.length) % views.length;
    onView(views[next]!.key);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  return (
    // From tablet up the window does not scroll: the open view does, under its fixed controls.
    <section className="sm:flex sm:min-h-44 sm:flex-col">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1 border-b border-slate-200 pb-1.5">
        <div
          role="tablist"
          aria-label="Vista"
          className="-ml-1 flex min-w-0 gap-0.5 sm:ml-0"
          onKeyDown={moveTab}
        >
          {views.map(item => (
            <ChoiceButton
              key={item.key}
              role="tab"
              selected={view === item.key}
              aria-selected={view === item.key}
              tabIndex={view === item.key ? 0 : -1}
              onClick={() => onView(item.key)}
              className="!px-1.5 sm:!px-2.5"
            >
              {item.label}
            </ChoiceButton>
          ))}
        </div>
        <div role="group" aria-label="Período" className="hidden gap-0.5 sm:flex">
          {VITALS_PERIODS.map(option => (
            <ChoiceButton
              key={option.value}
              selected={period === option.value}
              aria-pressed={period === option.value}
              onClick={() => onPeriod(option.value)}
            >
              {option.label}
            </ChoiceButton>
          ))}
        </div>
        <select
          aria-label="Período"
          value={String(period)}
          onChange={event =>
            onPeriod(
              VITALS_PERIODS.find(option => String(option.value) === event.target.value)?.value ??
                period
            )
          }
          className="ml-auto h-8 rounded-lg border border-slate-300 bg-white px-1 text-[12px] text-slate-700 sm:hidden [@media(pointer:coarse)]:h-11"
        >
          {VITALS_PERIODS.map(option => (
            <option key={option.value} value={String(option.value)}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {period === 'dates' && (
        <div className="mb-2 flex flex-wrap items-center gap-3 text-[12px] text-slate-600">
          {(['from', 'to'] as const).map(bound => (
            <label key={bound} className="inline-flex items-center gap-1">
              {bound === 'from' ? 'Desde' : 'Hasta'}
              <input
                type="date"
                value={dates[bound]}
                min={rows.at(-1)?.recordedDate}
                max={latest?.recordedDate}
                onChange={event => onDates({ [bound]: event.target.value })}
                className="h-8 rounded-lg border border-slate-300 bg-white px-1.5 [@media(pointer:coarse)]:h-11"
              />
            </label>
          ))}
        </div>
      )}

      <div
        role="tabpanel"
        aria-label={VIEWS.find(item => item.key === view)?.label}
        className={`sm:min-h-0 sm:overflow-y-auto ${view === 'table' ? 'sm:flex sm:flex-col' : ''}`}
      >
        {view === 'balance' ? (
          balance
        ) : inPeriod.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-slate-500">
            Sin controles en {VITALS_PERIODS.find(option => option.value === period)?.name}. El
            último es del {formatDateDDMMYYYY(latest?.recordedDate)} {latest?.time}.{' '}
            <TextAction onClick={() => onPeriod('all')}>Ver todo</TextAction>
          </p>
        ) : (
          <>
            {view === 'table' && <VitalsTable rows={inPeriod} colorsVisible={colorsVisible} />}
            {view === 'charts' && <VitalsChartsView {...trend} focus={focus} />}
            {view === 'pressure' && <VitalsPressureView {...trend} />}
            {view === 'glycemia' && <VitalsGlycemiaView {...trend} />}
          </>
        )}
      </div>

      {view !== 'balance' && (
        <footer className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-500">
          <span>{provenance}</span>
          {stay.available && stay.state.phase !== 'ready' && (
            <span className="inline-flex items-center gap-2">
              {stay.state.phase === 'loading' && <span role="status">Leyendo en Eloísa…</span>}
              {stay.state.phase === 'error' && (
                <span role="alert" className="text-amber-800">
                  {stay.state.message}
                </span>
              )}
              <TextAction onClick={stay.state.phase === 'loading' ? stay.cancel : stay.load}>
                {
                  { idle: 'Traer toda la estadía', loading: 'Cancelar', error: 'Reintentar' }[
                    stay.state.phase
                  ]
                }
              </TextAction>
            </span>
          )}
        </footer>
      )}
    </section>
  );
};
