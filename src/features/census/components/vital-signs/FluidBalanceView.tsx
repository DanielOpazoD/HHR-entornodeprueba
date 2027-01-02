/** «Balance»: intakes and outputs of the period by stretch, read from Eloísa when it opens. */
import React, { useEffect, useId, useState } from 'react';
import {
  BALANCE_DAY_START_HOUR,
  buildFluidWindows,
  describeFluidStretch,
  FLUID_DAY_STARTS,
  FLUID_GROUPINGS,
  fluidDay,
  fluidHour,
  MAX_FLUID_LOOKBACK_DAYS,
  resolveFluidLookback,
  showMl,
  showSignedMl,
  sumFluidsByName,
  type FluidDayStart,
  type FluidGrouping,
  type FluidStretch,
} from '@/features/census/controllers/fluidBalanceWindows';
import type {
  VitalsDateRange,
  VitalsPeriod,
} from '@/features/census/controllers/vitalsHistoryPeriod';
import { printHtmlDocument } from '@/features/census/services/printIframeDocument';
import type { PatientFluidBalance } from '@/types/domain/patient';
import { FluidBalanceDetail } from '../patient-row/FluidBalanceDetail';
import type { FluidBalanceState } from './useStayVitals';
import { buildFluidBalancePrintHtml } from './vitalsPrint';
import { ChoiceButton, CopyButton, FeedbackButton, TextAction, useElementWidth } from './vitalsUi';

const INTAKE = '#0f766e';
const OUTPUT = '#94a3b8';
const STATE_TEXT = { partial: 'parcial', ongoing: 'en curso' } as const;
const ACTION = 'rounded font-semibold text-[#005f5a] hover:underline [@media(pointer:coarse)]:h-11';

const Choices = <T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) => (
  <div role="group" aria-label={label} className="flex items-center gap-0.5">
    <span aria-hidden="true" className="mr-0.5 text-[11px] text-slate-500">
      {label}
    </span>
    {options.map(option => (
      <ChoiceButton
        key={option.value}
        selected={option.value === value}
        aria-pressed={option.value === value}
        onClick={() => onChange(option.value)}
        className="!px-2"
      >
        {option.label}
      </ChoiceButton>
    ))}
  </div>
);

interface StretchProps {
  stretches: FluidStretch[];
  grouping: FluidGrouping;
}

const PAD = { left: 44, right: 6, top: 8, bottom: 18 };
const HEIGHT = 160;

const BalanceChart: React.FC<StretchProps & { accumulated: boolean; label: string }> = ({
  stretches,
  grouping,
  accumulated,
  label,
}) => {
  const [host, width] = useElementWidth();
  const [cursor, setCursor] = useState<number | null>(null);
  const read = cursor === null ? undefined : stretches[cursor];
  const values = accumulated
    ? stretches.map(item => item.accumulated)
    : stretches.flatMap(item => [item.intake ?? 0, -(item.output ?? 0)]);
  const high = Math.max(0, ...values);
  const low = Math.min(0, ...values);
  const plot = HEIGHT - PAD.top - PAD.bottom;
  const step = (width - PAD.left - PAD.right) / stretches.length;
  const bar = Math.max(2, Math.min(24, step - 3));
  const x = (index: number) => PAD.left + step * (index + 0.5);
  const y = (value: number) => PAD.top + ((high - value) / (high - low || 1)) * plot;
  const every = Math.ceil(stretches.length / Math.max(2, Math.floor((width - PAD.left) / 62)));
  // Short stretches name their hour, and the day where it changes.
  const axisLabel = (start: number, index: number) =>
    grouping >= 12 || index === 0 || fluidHour(start) === '00:00'
      ? fluidDay(start)
      : fluidHour(start);
  const moveTo = (clientX: number, box: DOMRect) => {
    const index = Math.floor((((clientX - box.left) / box.width) * width - PAD.left) / step);
    setCursor(Math.min(stretches.length - 1, Math.max(0, index)));
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const current = cursor ?? stretches.length;
    const next = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      Home: 0,
      End: stretches.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setCursor(Math.min(stretches.length - 1, Math.max(0, next)));
  };
  return (
    <figure ref={host as React.RefObject<HTMLElement>} className="min-w-0">
      <figcaption className="flex min-h-4 flex-wrap items-center gap-x-3 text-[11px] text-slate-500">
        {accumulated ? (
          <span>Balance acumulado, ml</span>
        ) : (
          <>
            <span>
              <i className="mr-1 inline-block h-2 w-2.5" style={{ background: INTAKE }} />
              Ingresos
            </span>
            <span>
              <i className="mr-1 inline-block h-2 w-2.5" style={{ background: OUTPUT }} />
              Egresos
            </span>
            <span>
              <i className="mr-1 inline-block w-3 border-t-2 border-slate-900 align-middle" />
              diferencia
            </span>
          </>
        )}
        <output className="ml-auto tabular-nums text-slate-700">
          {read &&
            `${describeFluidStretch(read, grouping)}: ${showSignedMl(read.net)} · acumulado ${showSignedMl(read.accumulated)}`}
        </output>
      </figcaption>
      <svg
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        tabIndex={0}
        aria-label={`${label} Flechas para recorrer los tramos.`}
        className="block h-auto w-full touch-pan-y focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
        onPointerMove={event => moveTo(event.clientX, event.currentTarget.getBoundingClientRect())}
        onPointerDown={event => moveTo(event.clientX, event.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setCursor(null)}
        onBlur={() => setCursor(null)}
        onKeyDown={onKeyDown}
      >
        {cursor !== null && (
          <rect
            x={PAD.left + step * cursor}
            y={PAD.top}
            width={step}
            height={plot}
            fill="#eef4f3"
          />
        )}
        {[...new Set([high, 0, low])].map(value => (
          <text
            key={value}
            x={PAD.left - 5}
            y={y(value) + 3.5}
            textAnchor="end"
            fontSize={10}
            fill="#64748b"
          >
            {accumulated ? showSignedMl(value) : showMl(Math.abs(value))}
          </text>
        ))}
        {stretches.map((item, index) => (
          <g key={item.start}>
            {!accumulated && (
              <g opacity={item.state ? 0.55 : 1}>
                <rect
                  x={x(index) - bar / 2}
                  width={bar}
                  y={y(item.intake ?? 0)}
                  height={y(0) - y(item.intake ?? 0)}
                  fill={INTAKE}
                />
                <rect
                  x={x(index) - bar / 2}
                  width={bar}
                  y={y(0)}
                  height={y(-(item.output ?? 0)) - y(0)}
                  fill={OUTPUT}
                />
              </g>
            )}
            {!accumulated && item.records.length > 0 && (
              <line
                x1={x(index) - bar / 2 - 2}
                x2={x(index) + bar / 2 + 2}
                y1={y(item.net)}
                y2={y(item.net)}
                stroke="#0f172a"
                strokeWidth={2}
              />
            )}
            {index % every === 0 && (
              <text x={x(index)} y={HEIGHT - 4} textAnchor="middle" fontSize={10} fill="#64748b">
                {axisLabel(item.start, index)}
              </text>
            )}
          </g>
        ))}
        <line x1={PAD.left} x2={width - PAD.right} y1={y(0)} y2={y(0)} stroke="#94a3b8" />
        {accumulated && (
          <>
            <polyline
              points={stretches
                .map((item, index) => `${x(index).toFixed(1)},${y(item.accumulated).toFixed(1)}`)
                .join(' ')}
              fill="none"
              stroke={INTAKE}
              strokeWidth={2}
              strokeLinejoin="round"
            />
            {stretches.map((item, index) => (
              <circle
                key={item.start}
                cx={x(index)}
                cy={y(item.accumulated)}
                r={stretches.length > 40 ? 2 : 3.5}
                fill={INTAKE}
                stroke="#fff"
              />
            ))}
          </>
        )}
      </svg>
    </figure>
  );
};

const StretchRow: React.FC<{ stretch: FluidStretch; grouping: FluidGrouping }> = ({
  stretch,
  grouping,
}) => {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const name = describeFluidStretch(stretch, grouping);
  const state = stretch.state && (
    <small className="block text-[10.5px] text-slate-500 sm:ml-1 sm:inline">
      {STATE_TEXT[stretch.state]}
    </small>
  );
  if (stretch.records.length === 0) {
    return (
      <tr>
        <th scope="row" className="text-left font-normal">
          {name}
          {state}
        </th>
        <td colSpan={4} className="!text-center text-[11px] text-slate-500">
          sin registros
        </td>
      </tr>
    );
  }
  return (
    <>
      <tr className="cursor-pointer hover:bg-[#f5f9fc]" onClick={() => setOpen(value => !value)}>
        <th scope="row" className="text-left font-normal">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            onClick={event => {
              event.stopPropagation();
              setOpen(value => !value);
            }}
            className="rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 [@media(pointer:coarse)]:min-h-9"
          >
            {name}
          </button>
          {state}
        </th>
        <td>{showMl(stretch.intake)}</td>
        <td>{showMl(stretch.output)}</td>
        <td className="font-semibold">{showSignedMl(stretch.net)}</td>
        <td>{showSignedMl(stretch.accumulated)}</td>
      </tr>
      {open && (
        <tr id={detailId}>
          <td colSpan={5} className="bg-[#f5f9fc] !text-left">
            <ul className="flex flex-wrap gap-x-4 gap-y-0.5">
              {stretch.records.map(record => (
                <li key={record.key}>
                  <span className="text-slate-500">
                    {grouping === 24 || fluidDay(record.at) !== fluidDay(stretch.start)
                      ? `${fluidDay(record.at)} `
                      : ''}
                    {fluidHour(record.at)}
                  </span>{' '}
                  {record.name}{' '}
                  <b className="font-semibold">
                    {record.kind === 'in' ? '+' : '−'}
                    {showMl(record.ml)}
                  </b>
                </li>
              ))}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
};

interface FluidBalanceViewProps {
  patient: { patientName: string; rut?: string; age?: string };
  censusDate: string;
  admissionDate?: string;
  period: VitalsPeriod;
  /** How the window names the period, for the printed sheet and the copied text. */
  periodName: string;
  dates: VitalsDateRange;
  state: FluidBalanceState;
  load: (lookbackDays: number) => void;
  cancel: () => void;
  /** Totals of the census day, shown while Eloísa cannot be read. */
  saved?: PatientFluidBalance;
}

export const FluidBalanceView: React.FC<FluidBalanceViewProps> = ({
  patient,
  censusDate,
  admissionDate,
  period,
  periodName,
  dates,
  state,
  load,
  cancel,
  saved,
}) => {
  const [grouping, setGrouping] = useState<FluidGrouping>(12);
  const [dayStart, setDayStart] = useState<FluidDayStart>(BALANCE_DAY_START_HOUR);
  const [accumulated, setAccumulated] = useState(false);
  const [onlyUrine, setOnlyUrine] = useState(false);
  const lookback = resolveFluidLookback({ period, dates, censusDate, admissionDate });
  // A failed or cancelled read waits for the person; a longer period reads again by itself.
  const [stopped, setStopped] = useState(false);
  const missing = state.phase === 'ready' ? state.lookbackDays < lookback : state.phase === 'idle';
  useEffect(() => {
    if (missing && !stopped) load(lookback);
  }, [missing, stopped, load, lookback]);

  if (state.phase !== 'ready') {
    return (
      <div className="space-y-2">
        <p className="flex flex-wrap items-center justify-center gap-2 py-5 text-[12px] text-slate-500">
          {state.phase === 'error' ? (
            <span role="alert" className="text-amber-800">
              {state.message}
            </span>
          ) : (
            <span role="status">
              {stopped ? 'Lectura cancelada.' : 'Leyendo el balance en Eloísa…'}
            </span>
          )}
          {state.phase === 'error' || stopped ? (
            <TextAction
              onClick={() => {
                setStopped(false);
                load(lookback);
              }}
            >
              {stopped ? 'Leer' : 'Reintentar'}
            </TextAction>
          ) : (
            <TextAction
              onClick={() => {
                setStopped(true);
                cancel();
              }}
            >
              Cancelar
            </TextAction>
          )}
        </p>
        <FluidBalanceDetail balance={saved} censusDate={censusDate} />
      </div>
    );
  }

  const windows = buildFluidWindows({
    records: onlyUrine
      ? state.records.filter(record => record.kind === 'in' || record.isUrine)
      : state.records,
    windowStart: state.windowStart,
    period,
    dates,
    censusDate,
    admissionDate,
    grouping,
    dayStart,
  });
  const { records, stretches, intake, output, net } = windows;
  const urine = records.filter(record => record.isUrine);
  const netLabel = onlyUrine ? 'Ingresos − diuresis' : 'Balance';
  const totals = [
    { label: 'Ingresos', value: showMl(intake) },
    { label: 'Egresos', value: showMl(output) },
    {
      label: 'Diuresis',
      value: showMl(urine.length ? urine.reduce((sum, record) => sum + record.ml, 0) : null),
    },
    { label: netLabel, value: showSignedMl(net) },
  ];
  const byName = (['in', 'out'] as const)
    .map(kind => ({
      title: kind === 'in' ? 'Ingresos' : 'Egresos',
      items: sumFluidsByName(records, kind).map(item => `${item.name} ${showMl(item.ml)}`),
    }))
    .filter(group => group.items.length > 0);
  const summary = totals.map(item => `${item.label} ${item.value} ml`).join(', ');
  const notes = [
    state.unread > 0 &&
      `${state.unread === 1 ? 'Un registro' : `${state.unread} registros`} de Eloísa sin hora, tipo o volumen legible no ${state.unread === 1 ? 'está sumado' : 'están sumados'}.`,
    windows.cut && `Solo se leen los últimos ${MAX_FLUID_LOOKBACK_DAYS} días.`,
  ].filter((note): note is string => Boolean(note));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Choices
          label="Agrupar"
          options={FLUID_GROUPINGS.filter(option => windows.groupings.includes(option.value))}
          value={windows.grouping}
          onChange={setGrouping}
        />
        {windows.grouping === 24 && (
          <Choices
            label="Día desde"
            options={FLUID_DAY_STARTS}
            value={dayStart}
            onChange={setDayStart}
          />
        )}
        <Choices
          label="Ver"
          options={[
            { value: 'stretch', label: 'Por tramo' },
            { value: 'accumulated', label: 'Acumulado' },
          ]}
          value={accumulated ? 'accumulated' : 'stretch'}
          onChange={value => setAccumulated(value === 'accumulated')}
        />
        <Choices
          label="Egresos"
          options={[
            { value: 'all', label: 'Todos' },
            { value: 'urine', label: 'Solo diuresis' },
          ]}
          value={onlyUrine ? 'urine' : 'all'}
          onChange={value => setOnlyUrine(value === 'urine')}
        />
      </div>
      {notes.map(note => (
        <p key={note} role="note" className="mt-1.5 text-[11.5px] text-amber-800">
          {note}
        </p>
      ))}
      {records.length === 0 ? (
        <p className="py-6 text-center text-[12px] text-slate-500">
          Sin registros de balance en el período.
        </p>
      ) : (
        <>
          <dl className="my-2 grid grid-cols-4 gap-1.5 tabular-nums">
            {totals.map(item => (
              <div
                key={item.label}
                className="flex min-w-0 flex-col items-center justify-between rounded-lg border border-slate-200 px-0.5 py-1 text-center"
              >
                <dt className="text-[11px] leading-tight text-slate-500">{item.label}</dt>
                <dd className="whitespace-nowrap text-base font-bold leading-tight text-slate-800">
                  {item.value}
                  <small className="ml-0.5 hidden text-[10px] font-normal text-slate-500 sm:inline">
                    ml
                  </small>
                </dd>
              </div>
            ))}
          </dl>
          <BalanceChart
            stretches={stretches}
            grouping={windows.grouping}
            accumulated={accumulated}
            label={`${summary}.`}
          />
          <div className="relative isolate mt-1 max-h-[40vh] min-h-28 overflow-auto rounded-lg border border-[#d8e2ec] sm:max-h-none sm:min-h-0 sm:overflow-visible">
            <table className="w-full border-separate border-spacing-0 text-[12px] tabular-nums text-slate-700 [&_td]:border-b [&_td]:border-[#eef2f6] [&_td]:px-1 [&_td]:py-1 [&_td]:text-right sm:[&_td]:px-2 [&_th]:border-b [&_th]:border-[#eef2f6] [&_th]:px-1 [&_th]:py-1 sm:[&_th]:whitespace-nowrap sm:[&_th]:px-2">
              <thead>
                <tr className="text-[#3b526b]">
                  {[
                    'Tramo',
                    'Ingresos',
                    'Egresos',
                    onlyUrine ? 'Diferencia' : 'Balance',
                    'Acumulado',
                  ].map((title, index) => (
                    <th
                      key={title}
                      scope="col"
                      className={`sticky top-0 z-10 bg-[#f4f7fa] text-[11px] font-semibold sm:text-[12px] ${index ? 'text-right' : 'text-left'}`}
                    >
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...stretches].reverse().map(stretch => (
                  <StretchRow
                    key={`${windows.grouping}-${stretch.start}`}
                    stretch={stretch}
                    grouping={windows.grouping}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {byName.map(group => (
            <p key={group.title} className="mt-1 text-[11.5px] tabular-nums text-slate-600">
              <span className="font-semibold">{group.title}:</span> {group.items.join(' · ')}
            </p>
          ))}
        </>
      )}
      <footer className="mt-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-slate-500">
        <span>
          {records.length} {records.length === 1 ? 'registro' : 'registros'} en ml · leído en Eloísa{' '}
          {state.readAt} · — sin registro
        </span>
        <span className="flex gap-4">
          <TextAction onClick={() => load(lookback)}>Actualizar</TextAction>
          {records.length > 0 && (
            <>
              <CopyButton
                label="Copiar balance"
                text={`Balance hídrico, ${periodName}: ${summary}.`}
                className={ACTION}
              />
              <FeedbackButton
                label="Imprimir balance"
                done="Imprimir balance"
                failed="No se pudo imprimir"
                action={() =>
                  printHtmlDocument(
                    buildFluidBalancePrintHtml({
                      ...patient,
                      period: periodName,
                      totals,
                      groups: byName,
                      notes,
                      rows: [...stretches].reverse().map(stretch => ({
                        name: `${describeFluidStretch(stretch, windows.grouping)}${stretch.state ? ` (${STATE_TEXT[stretch.state]})` : ''}`,
                        values: [
                          showMl(stretch.intake),
                          showMl(stretch.output),
                          stretch.records.length ? showSignedMl(stretch.net) : '—',
                          showSignedMl(stretch.accumulated),
                        ],
                      })),
                      netLabel,
                    })
                  )
                }
                className={ACTION}
              />
            </>
          )}
        </span>
      </footer>
    </div>
  );
};
