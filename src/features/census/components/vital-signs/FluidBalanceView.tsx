/** «Balance»: intakes and outputs of the period by stretch, read from Eloísa when it opens. */
import React, { useEffect, useId, useState } from 'react';
import { Moon, Plus, Printer, RefreshCw, SlidersHorizontal, Sun } from 'lucide-react';
import {
  balanceCloseOf,
  buildFluidWindows,
  describeUrineRate,
  FLUID_GROUPINGS,
  fluidDay,
  fluidHour,
  foldEmptyStretches,
  resolveFluidLookback,
  showMl,
  showSignedMl,
  sumFluidsByName,
  urineReferenceFor,
  type FluidContent,
  type FluidGrouping,
  type FluidStretch,
} from '@/features/census/controllers/fluidBalanceWindows';
import {
  describeManualShare,
  FLUID_CONTENT_NAME,
  fluidSummaryText,
  fluidTotals,
  joinFluidTotals,
} from '@/features/census/controllers/fluidBalanceSummary';
import type {
  VITALS_PERIODS,
  VitalsDateRange,
  VitalsPeriod,
} from '@/features/census/controllers/vitalsHistoryPeriod';
import {
  describeVitalsAge,
  nameVitalsHours,
} from '@/features/census/controllers/vitalsHistoryPeriod';
import {
  joinManualDiuresis,
  newDiuresisDraft,
  readDiuresisDraft,
} from '@/features/census/controllers/manualDiuresis';
import { printHtmlDocument } from '@/features/census/services/printIframeDocument';
import type { VitalSignsProfile } from '@/constants/vitalSignsThresholds';
import type { VitalsDayHours } from '@/services/storage/tableConfigDefaults';
import type { FluidBalanceRecord, PatientFluidBalance } from '@/types/domain/patient';
import { FluidBalanceDetail } from '../patient-row/FluidBalanceDetail';
import { FluidBalanceChart } from './FluidBalanceChart';
import { DayHoursControl, WeightControl } from './FluidBalanceSettings';
import { CopyMenu } from './CopyMenu';
import { AddDiuresisForm, ManualMark } from './ManualDiuresis';
import { usePatientWeight, type FluidBalanceState } from './useFluidBalance';
import { useManualDiuresis } from './useManualDiuresis';
import { buildFluidBalancePrintHtml } from './vitalsPrint';
import { ChoiceButton, FeedbackButton, IconAction, TextAction } from './vitalsUi';

const STATE_TEXT = { partial: 'parcial', ongoing: 'en curso', unread: 'solo HHR' } as const;
/** An empty stretch: nothing was recorded, or nobody read it. */
const emptyText = (stretch: FluidStretch): string =>
  stretch.state === 'unread' ? 'sin leer en Eloísa' : 'sin registros';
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

interface FluidColumn {
  title: string;
  strong?: boolean;
  value: (stretch: FluidStretch) => string;
}

/** Only the columns that say something: without both sides there is no balance to show. */
const columnsFor = (
  content: FluidContent,
  grouping: FluidGrouping,
  weightKg: number | null,
  hasUrine: boolean
): FluidColumn[] => {
  const intake = { title: 'Ingresos', value: (item: FluidStretch) => showMl(item.intake) };
  const output = { title: 'Egresos', value: (item: FluidStretch) => showMl(item.output) };
  const urine = { title: 'Diuresis', value: (item: FluidStretch) => showMl(item.urine) };
  if (content === 'intake') return [{ ...intake, strong: true }];
  if (content === 'balance') {
    return [
      intake,
      output,
      { title: 'Balance', strong: true, value: item => showSignedMl(item.net) },
      { title: 'Acumulado', value: item => showSignedMl(item.accumulated) },
    ];
  }
  // By the hour, a rate would only repeat the volume of a single void.
  const rates: FluidColumn[] =
    grouping === 1
      ? []
      : [
          { title: 'ml/h', value: item => describeUrineRate(item, weightKg).perHour },
          ...(weightKg
            ? [
                {
                  title: 'ml/kg/h',
                  value: (item: FluidStretch) => describeUrineRate(item, weightKg).perKg,
                },
              ]
            : []),
        ];
  if (content === 'urine') return [{ ...urine, strong: true }, ...rates];
  return [{ ...output, strong: true }, ...(hasUrine ? [urine, ...rates] : [])];
};

/** Day and night are a sun and a moon beside a date said once; read aloud, each keeps its name. */
const StretchName: React.FC<{ stretch: FluidStretch; repeatsDate: boolean }> = ({
  stretch: { name, part, start },
  repeatsDate,
}) => {
  if (!part) return name;
  const Icon = part === 'day' ? Sun : Moon;
  return (
    <span title={name} className="inline-flex items-center gap-2 align-middle">
      <span className="sr-only">{name}</span>
      <span aria-hidden="true" className={repeatsDate ? 'invisible' : undefined}>
        {fluidDay(start)}
      </span>
      <Icon
        size={14}
        aria-hidden="true"
        className={part === 'day' ? 'text-amber-500' : 'text-slate-500'}
      />
    </span>
  );
};

const StretchRow: React.FC<{
  /** One stretch, or several in a row without records, oldest first. */
  line: FluidStretch[];
  /** The row above already says this date. */
  repeatsDate: boolean;
  grouping: FluidGrouping;
  columns: FluidColumn[];
  signed: boolean;
  /** Takes off a diuresis added in HHR, for whoever may write it. */
  onRemove?: (id: string) => Promise<void>;
}> = ({ line, repeatsDate, grouping, columns, signed, onRemove }) => {
  const stretch = line[0]!;
  const last = line.length > 1 ? line.at(-1) : undefined;
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const name = <StretchName stretch={stretch} repeatsDate={repeatsDate} />;
  const state = !last &&
    stretch.state &&
    (stretch.records.length > 0 || stretch.state !== 'unread') && (
      <small className="block text-[10.5px] text-slate-500 sm:ml-1 sm:inline">
        {STATE_TEXT[stretch.state]}
      </small>
    );
  if (stretch.records.length === 0) {
    return (
      <tr>
        <th scope="row" className="text-left font-normal">
          {name}
          {last && (
            <>
              <span className="mx-1.5 text-slate-500">a</span>
              <StretchName stretch={last} repeatsDate={false} />
            </>
          )}
          {state}
        </th>
        <td colSpan={columns.length} className="!text-center text-[11px] text-slate-500">
          {emptyText(stretch)}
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
        {columns.map(column => (
          <td key={column.title} className={column.strong ? 'font-semibold' : undefined}>
            {column.value(stretch)}
          </td>
        ))}
      </tr>
      {open && (
        <tr id={detailId}>
          <td colSpan={columns.length + 1} className="bg-[#f5f9fc] !text-left">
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
                    {signed && (record.kind === 'in' ? '+' : '−')}
                    {showMl(record.ml)}
                  </b>
                  {record.manualId && (
                    <ManualMark
                      name={`${showMl(record.ml)} ml de las ${fluidHour(record.at)}`}
                      onRemove={onRemove && (() => onRemove(record.manualId!))}
                    />
                  )}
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
  encounterId?: string;
  censusDate: string;
  admissionDate?: string;
  period: VitalsPeriod;
  /** The ones that fit in the stay, to copy any of them. */
  periods: typeof VITALS_PERIODS;
  /** How the window names the period, for the printed sheet and the copied text. */
  periodName: string;
  dates: VitalsDateRange;
  dayHours: VitalsDayHours;
  state: FluidBalanceState;
  load: (lookbackDays: number) => void;
  cancel: () => void;
  /** Totals of the census day, shown while Eloísa cannot be read. */
  saved?: PatientFluidBalance;
  /** Age group, for the reference line of the diuresis per kilogram. */
  profile: VitalSignsProfile;
}

export const FluidBalanceView: React.FC<FluidBalanceViewProps> = ({
  patient,
  encounterId,
  censusDate,
  admissionDate,
  period,
  periods,
  periodName,
  dates,
  dayHours,
  state,
  load,
  cancel,
  saved,
  profile,
}) => {
  const [showOptions, setShowOptions] = useState(false);
  const optionsId = useId();
  const [grouping, setGrouping] = useState<FluidGrouping>(12);
  const [accumulated, setAccumulated] = useState(false);
  const [onlyUrine, setOnlyUrine] = useState(false);
  const weight = usePatientWeight(encounterId);
  const { weightKg } = weight;
  const manual = useManualDiuresis(encounterId);
  const [isAdding, setIsAdding] = useState(false);
  const [lastAdded, setLastAdded] = useState<{ id: string; at: number; ml: number } | null>(null);
  const lookback = resolveFluidLookback({ period, dates, censusDate, admissionDate });
  // A failed or cancelled read waits for the person; a longer period reads again by itself.
  const [stopped, setStopped] = useState(false);
  const missing = state.phase === 'ready' ? state.lookbackDays < lookback : state.phase === 'idle';
  useEffect(() => {
    if (missing && !stopped) load(lookback);
  }, [missing, stopped, load, lookback]);

  const joined = joinManualDiuresis(state.phase === 'ready' ? state.records : [], manual.entries);
  const close = balanceCloseOf(censusDate, dayHours);
  const hasOwn = joined.records.some(record => record.manualId && record.at < close);
  const addForm = isAdding && (
    <AddDiuresisForm
      initial={newDiuresisDraft(censusDate, dayHours)}
      read={draft =>
        readDiuresisDraft(draft, { censusDate, admissionDate, dayHours, records: joined.records })
      }
      onSave={async entry => {
        const saved = await manual.add(entry);
        setLastAdded(saved);
        return saved;
      }}
      onClose={() => setIsAdding(false)}
    />
  );
  const addAction = manual.canEdit && !isAdding && (
    <IconAction
      label="Agregar diuresis"
      icon={Plus}
      title="Agregar diuresis: se guarda en HHR, no en Eloísa"
      onClick={() => {
        setLastAdded(null);
        setIsAdding(true);
      }}
    />
  );
  // Without Eloísa and without any saved day, what was added in HHR is still shown.
  const onlyOwn = state.phase === 'error' && hasOwn;

  if (state.phase !== 'ready' && !onlyOwn) {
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
        {state.phase === 'error' && (
          <div className="text-center text-[11.5px]">
            {addAction}
            {addForm}
          </div>
        )}
        <FluidBalanceDetail balance={saved} censusDate={censusDate} />
      </div>
    );
  }
  const read =
    state.phase === 'ready'
      ? state
      : {
          unread: 0,
          windowStart: null,
          readUntil: undefined,
        };

  const build = (wanted: VitalsPeriod, records: FluidBalanceRecord[]) =>
    buildFluidWindows({
      records,
      windowStart: read.windowStart,
      readUntil: read.readUntil,
      period: wanted,
      dates,
      censusDate,
      admissionDate,
      grouping,
      dayHours,
    });
  /** What was recorded in a period, or its diuresis alone when that is what the person chose. */
  const buildAsShown = (wanted: VitalsPeriod) => {
    const whole = build(wanted, joined.records);
    const canIsolateUrine = whole.urine !== null && whole.content !== 'urine';
    return {
      canIsolateUrine,
      windows:
        onlyUrine && canIsolateUrine
          ? build(
              wanted,
              joined.records.filter(record => record.isUrine)
            )
          : whole,
    };
  };
  const { windows, canIsolateUrine } = buildAsShown(period);
  const { content, records, stretches } = windows;
  const name = FLUID_CONTENT_NAME[content];
  const showAccumulated = accumulated && content === 'balance';
  const totals = fluidTotals(windows, weightKg);
  const byName = (['in', 'out'] as const)
    .map(kind => ({
      title: kind === 'in' ? 'Ingresos' : 'Egresos',
      items: sumFluidsByName(records, kind).map(item => `${item.name} ${showMl(item.ml)}`),
    }))
    .filter(group => group.items.length > 0 && content !== 'urine');
  const summary = joinFluidTotals(totals);
  const columns = columnsFor(content, windows.grouping, weightKg, windows.urine !== null);
  const perKgReference = urineReferenceFor(profile);
  const { lastUrineAt } = windows;
  const age = lastUrineAt !== null && windows.isOpen && describeVitalsAge(lastUrineAt, censusDate);
  const lastUrine =
    lastUrineAt !== null &&
    `Última diuresis ${age || `el ${fluidDay(lastUrineAt)} a las ${fluidHour(lastUrineAt)}`}`;
  // The whole stay may need a longer read than the period on screen.
  const stayLookback = resolveFluidLookback({ period: 'all', dates, censusDate, admissionDate });
  const isStayRead = state.phase === 'error' || state.lookbackDays >= stayLookback;
  const isStayReady = isStayRead && !(state.phase === 'ready' && state.reading);
  const copyOptions = periods
    .filter(({ value }) =>
      value === 'dates' ? period === 'dates' : value === 'all' || value >= 24
    )
    .map(({ value }) => {
      const label =
        value === 'all'
          ? 'Todo el período'
          : value === 'dates'
            ? periodName
            : nameVitalsHours(value);
      return {
        label,
        text:
          value === 'all' && !isStayReady
            ? null
            : fluidSummaryText(buildAsShown(value).windows, {
                periodName: value === 'all' ? 'Toda la estadía' : label,
                weightKg,
                windowStart: read.windowStart,
                readUntil: read.readUntil,
              }),
      };
    });
  // Newest first, like the rest of the window.
  const lines = foldEmptyStretches(stretches).reverse();
  const manualText = describeManualShare(windows);
  const notes = [
    read.unread > 0 &&
      `${read.unread === 1 ? 'Un registro' : `${read.unread} registros`} de Eloísa sin hora, tipo o volumen legible no ${read.unread === 1 ? 'está sumado' : 'están sumados'}.`,
    state.phase === 'error' && `${state.message} Solo se muestra lo agregado en HHR.`,
    state.phase === 'ready' &&
      state.failure &&
      `${state.failure} Se muestra lo guardado hasta el ${fluidDay(state.readUntil ?? 0)} ${fluidHour(state.readUntil ?? 0)}.`,
    state.phase === 'ready' &&
      state.lacksSaved &&
      'No se pudo leer lo guardado en HHR; puede faltar diuresis agregada a mano.',
    ...joined.alike
      .filter(({ manual: { manualId } }) => records.some(record => record.manualId === manualId))
      .map(
        ({ manual: entry, eloisa }) =>
          `Posible duplicado: ${showMl(entry.ml)} ml el ${fluidDay(entry.at)} a las ${fluidHour(entry.at)} (HHR) y a las ${fluidHour(eloisa.at)} (Eloísa). Si es la misma, quita la de HHR.`
      ),
    state.phase === 'ready' &&
      windows.cut &&
      !state.reading &&
      `Hay balance leído desde el ${fluidDay(Date.parse(`${state.windowStart}T00:00:00Z`))}.`,
  ].filter((note): note is string => Boolean(note));
  const describe = (stretch: FluidStretch): string => {
    if (!stretch.records.length) return `${stretch.name}: ${emptyText(stretch)}`;
    if (content === 'balance')
      return `${stretch.name}: ${showSignedMl(stretch.net)} · acumulado ${showSignedMl(stretch.accumulated)}`;
    return `${stretch.name}: ${columns
      .map((column, index) =>
        index === 0
          ? `${column.value(stretch)} ml`
          : column.title === 'Diuresis'
            ? `diuresis ${column.value(stretch)}`
            : `${column.value(stretch)} ${column.title}`
      )
      .join(' · ')}`;
  };

  return (
    <div>
      {(records.length > 0 || addAction) && (
        <div className="flex items-center justify-between gap-x-4 text-[11.5px] tabular-nums text-slate-500">
          <span className="leading-tight">
            {[lastUrine, manualText].filter(Boolean).join(' · ')}
          </span>
          <span className="flex shrink-0 gap-x-1">
            {addAction}
            {records.length > 0 && (
              <IconAction
                label="Opciones"
                icon={SlidersHorizontal}
                aria-expanded={showOptions}
                aria-controls={showOptions ? optionsId : undefined}
                onClick={() => setShowOptions(value => !value)}
                className={showOptions ? 'bg-slate-100 text-[#005f5a]' : undefined}
              />
            )}
          </span>
        </div>
      )}
      {addForm}
      {lastAdded && !records.some(record => record.manualId === lastAdded.id) && (
        <p role="status" className="mt-1.5 text-[11.5px] text-slate-600">
          Guardada: {showMl(lastAdded.ml)} ml el {fluidDay(lastAdded.at)} a las{' '}
          {fluidHour(lastAdded.at)}. Está fuera del período en pantalla.
        </p>
      )}
      {records.length > 0 && showOptions && (
        <div
          id={optionsId}
          className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-2.5 py-1"
        >
          <Choices
            label="Agrupar"
            options={FLUID_GROUPINGS.filter(option => windows.groupings.includes(option.value))}
            value={windows.grouping}
            onChange={setGrouping}
          />
          {content === 'balance' && (
            <Choices
              label="Ver"
              options={[
                { value: 'stretch', label: 'Por tramo' },
                { value: 'accumulated', label: 'Acumulado' },
              ]}
              value={accumulated ? 'accumulated' : 'stretch'}
              onChange={value => setAccumulated(value === 'accumulated')}
            />
          )}
          {canIsolateUrine && (
            <Choices
              label="Mostrar"
              options={[
                { value: 'all', label: 'Todos' },
                { value: 'urine', label: 'Solo diuresis' },
              ]}
              value={onlyUrine ? 'urine' : 'all'}
              onChange={value => setOnlyUrine(value === 'urine')}
            />
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] tabular-nums text-slate-500 sm:ml-auto">
            <DayHoursControl hours={dayHours} />
            {windows.urine !== null && (
              <WeightControl
                weightKg={weightKg}
                isKept={weight.isKept}
                hasFailed={weight.hasFailed}
                onChange={weight.save}
              />
            )}
          </div>
        </div>
      )}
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
          <dl className="my-1.5 grid auto-cols-[minmax(0,1fr)] grid-flow-col gap-1.5 tabular-nums">
            {totals.map(item => (
              <div
                key={item.label}
                className="flex min-w-0 flex-col items-center rounded-lg border border-slate-200 px-0.5 py-1 text-center"
              >
                <dt className="text-[11px] leading-tight text-slate-500">{item.label}</dt>
                <dd className="whitespace-nowrap text-base font-bold leading-tight text-slate-800">
                  {item.value}
                  <small className="ml-0.5 hidden text-[10px] font-normal text-slate-500 sm:inline">
                    {item.unit}
                  </small>
                </dd>
                {item.note && (
                  <dd className="text-[10px] leading-tight text-slate-500">{item.note}</dd>
                )}
              </div>
            ))}
          </dl>
          <FluidBalanceChart
            stretches={stretches}
            grouping={windows.grouping}
            content={content}
            accumulated={showAccumulated}
            reference={
              content === 'urine' && windows.grouping > 1 && weightKg && perKgReference
                ? {
                    perHour: perKgReference * weightKg,
                    name: `${perKgReference.toLocaleString('es-CL')} ml/kg/h`,
                  }
                : undefined
            }
            label={`${summary}.`}
            describe={describe}
          />
          <div className="relative isolate mt-1 max-h-[40vh] min-h-28 overflow-auto rounded-lg border border-[#d8e2ec] sm:max-h-none sm:min-h-0 sm:overflow-visible">
            <table className="w-full border-separate border-spacing-0 text-[12px] tabular-nums text-slate-700 [&_td]:border-b [&_td]:border-[#eef2f6] [&_td]:px-1 [&_td]:py-1 [&_td]:text-right sm:[&_td]:px-2 [&_th]:border-b [&_th]:border-[#eef2f6] [&_th]:px-1 [&_th]:py-1 sm:[&_th]:whitespace-nowrap sm:[&_th]:px-2">
              <thead>
                <tr className="text-[#3b526b]">
                  {['Tramo', ...columns.map(column => column.title)].map((title, index) => (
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
                {lines.map((line, index) => (
                  <StretchRow
                    key={`${windows.grouping}-${line[0]!.start}`}
                    line={line}
                    repeatsDate={
                      line.length === 1 &&
                      line[0]!.part === 'day' &&
                      lines[index - 1]?.length === 1 &&
                      lines[index - 1]![0]!.part === 'night'
                    }
                    grouping={windows.grouping}
                    columns={columns}
                    signed={content === 'balance'}
                    onRemove={manual.canEdit ? manual.remove : undefined}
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
      {onlyOwn && <FluidBalanceDetail balance={saved} censusDate={censusDate} />}
      <footer className="mt-1.5 flex flex-wrap items-center justify-end gap-1 text-slate-500">
        {state.phase === 'ready' && state.reading ? (
          <span
            role="status"
            title="Actualizando…"
            className="inline-flex h-7 w-7 items-center justify-center"
          >
            <RefreshCw
              size={16}
              aria-hidden="true"
              className="animate-spin motion-reduce:animate-none"
            />
            <span className="sr-only">Actualizando…</span>
          </span>
        ) : (
          <IconAction label="Actualizar" icon={RefreshCw} onClick={() => load(lookback)} />
        )}
        {records.length > 0 && (
          <>
            <CopyMenu
              label="Copiar resumen"
              onOpen={() => {
                if (!isStayRead) load(stayLookback);
              }}
              options={copyOptions}
            />
            <FeedbackButton
              label="Imprimir"
              icon={Printer}
              done="Imprimir"
              failed="No se pudo imprimir"
              action={() =>
                printHtmlDocument(
                  buildFluidBalancePrintHtml({
                    ...patient,
                    title: name,
                    period: periodName,
                    totals: totals.map(item => `${item.label} ${item.value} ${item.unit}`),
                    columns: columns.map(column => column.title),
                    groups: byName,
                    notes: [...(manualText ? [`${manualText.replace('i', 'I')}.`] : []), ...notes],
                    rows: lines.map(([stretch, ...more]) => ({
                      name: `${stretch!.name}${more.length ? ` a ${more.at(-1)!.name}` : ''}${stretch!.state === 'unread' && !stretch!.records.length ? ` (${emptyText(stretch!)})` : !more.length && stretch!.state ? ` (${STATE_TEXT[stretch!.state]})` : ''}`,
                      values: columns.map(column =>
                        stretch!.records.length || column.title === 'Acumulado'
                          ? column.value(stretch!)
                          : '—'
                      ),
                    })),
                  })
                )
              }
            />
          </>
        )}
      </footer>
    </div>
  );
};
