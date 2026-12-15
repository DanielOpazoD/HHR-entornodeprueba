import { useState } from 'react';
import { DEVICE_OPTIONS, VVP_DEVICE_KEYS } from '@/constants/clinicalDeviceConstants';
import { addCalendarDays, isCalendarDate } from '@/utils/clinicalDateUtils';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { calculateDeviceDays } from '@/utils/clinicalStayDayUtils';
import type { PatientData } from '@/types/domain/patient';
import {
  manualWithdrawals,
  validDeviceName,
  installedDevices,
  type DeviceDecision,
  type Installation,
} from '../domain/deviceReview';

const button =
  'rounded-md border border-slate-300 bg-white px-3 py-2 font-medium text-slate-700 enabled:hover:border-teal-600 aria-pressed:border-teal-700 aria-pressed:bg-teal-700 aria-pressed:text-white disabled:opacity-40';
const field = 'min-w-0 rounded-md border border-slate-300 bg-white p-2 text-sm';
const label = (type: string) => (type === 'CUP' ? 'Sonda Foley (CUP)' : type);
const dateText = (date: string) => (date ? date.split('-').reverse().join('/') : 'Sin fecha');
const options = [
  ...DEVICE_OPTIONS,
  ...VVP_DEVICE_KEYS,
  'SNY',
  'PICC',
  'TQ',
  'CNAF',
  'VMNI',
  'Catéter subcutáneo',
  'Drenaje',
];
type Answer = { choice: 'Sí' | 'No' | 'No lo sé'; date?: string; customDate?: boolean };
type Props = {
  correcting?: boolean;
  patient: PatientData;
  day: string;
  disabled: boolean;
  onConfirm: (decision: DeviceDecision) => void;
  onCancel: () => void;
};

export function RayenDeviceReview({
  correcting,
  patient,
  day,
  disabled,
  onConfirm,
  onCancel,
}: Props) {
  const rows = installedDevices(patient);
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  const [additions, setAdditions] = useState<Installation[]>([]);
  const [more, setMore] = useState<boolean>();
  const [type, setType] = useState('');
  const [custom, setCustom] = useState('');
  const [date, setDate] = useState('');
  const today = getClinicalCalendarDateISO();
  const max = day < today ? day : today;
  const [dates, setDates] = useState<Record<number, string>>({});
  const removed = correcting ? manualWithdrawals(patient) : [];
  const correctedWithdrawals = removed.flatMap(row =>
    dates[row.index] !== undefined && dates[row.index] !== (row.removalDate ?? 'unknown')
      ? [{ index: row.index, date: dates[row.index]! }]
      : []
  );
  const invalidDate = correctedWithdrawals.some(
    ({ date, index }) =>
      date !== 'unknown' &&
      (!isCalendarDate(date) ||
        date > max ||
        date < patient.deviceInstanceHistory![index]!.installationDate)
  );
  const unknown = rows.some(row => answers[row.index]?.choice === 'No lo sé');
  const answered = rows.every(row => {
    const answer = answers[row.index];
    return (
      answer?.choice === 'Sí' ||
      (answer?.choice === 'No' &&
        (answer.date === 'unknown' ||
          (!!answer.date &&
            isCalendarDate(answer.date) &&
            answer.date >= row.installationDate &&
            answer.date <= max)))
    );
  });
  const active = [...rows.filter(row => answers[row.index]?.choice === 'Sí'), ...additions];
  const name = type === 'other' ? custom.trim() : type;
  const taken = (value: string) =>
    active.some(row => row.type.toLowerCase() === value.toLowerCase());
  const validName = validDeviceName(name) && !taken(name);
  const duplicate = additions.some(a =>
    rows.some(row => row.type === a.type && answers[row.index]?.choice === 'Sí')
  );
  const withdrawals = rows.flatMap(({ index }) =>
    answers[index]?.choice === 'No' ? [{ index, date: answers[index]?.date ?? '' }] : []
  );
  const choose = (index: number, answer: Answer) => {
    setAnswers({ ...answers, [index]: answer });
    setMore(undefined);
  };
  const add = () => {
    setAdditions([...additions, { type: name, installationDate: date }]);
    setType('');
    setCustom('');
    setDate('');
    setMore(false);
  };
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3 text-xs">
      {removed.map(row => {
        const date = dates[row.index] ?? row.removalDate ?? 'unknown';
        return (
          <div key={row.index} className="space-y-2 rounded bg-slate-50 p-2">
            <label className="block">
              Retiro de {label(row.type)} instalado el {dateText(row.installationDate)}
              <input
                className={field + ' ml-2'}
                type="date"
                min={row.installationDate}
                max={max}
                value={date === 'unknown' ? '' : date}
                onChange={e => setDates({ ...dates, [row.index]: e.target.value })}
              />
            </label>
            <button
              type="button"
              className={button}
              aria-pressed={date === 'unknown'}
              onClick={() => setDates({ ...dates, [row.index]: 'unknown' })}
            >
              Fecha desconocida
            </button>
          </div>
        );
      })}
      {invalidDate && <p role="alert">Revisa las fechas de retiro.</p>}
      {rows.map((row, i) => {
        const answer = answers[row.index];
        const withdrawal = answer?.date;
        const setWithdrawal = (value: string, customDate = false) =>
          choose(row.index, { choice: 'No', date: value, customDate });
        return (
          <fieldset key={row.index} className="min-w-0 rounded-lg bg-slate-50 px-3 py-2">
            <legend className="sr-only">
              {label(row.type)} · {i + 1}
            </legend>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold text-slate-900">
                  {label(row.type)} · {dateText(row.installationDate)} {row.installationTime}{' '}
                  {row.location}
                </p>
                <p className="mt-1">¿Continúa instalado?</p>
              </div>
              <div className="flex flex-wrap gap-1">
                {(['Sí', 'No', 'No lo sé'] as const).map(choice => (
                  <button
                    type="button"
                    className={button}
                    key={choice}
                    aria-pressed={choice === answer?.choice}
                    onClick={() => choose(row.index, { choice })}
                  >
                    {choice}
                  </button>
                ))}
              </div>
            </div>
            {answer?.choice === 'No' && (
              <div className="mt-2 border-t border-slate-200 pt-2">
                <p className="mb-2 font-medium">¿Cuándo se retiró el dispositivo?</p>
                <div className="flex flex-wrap gap-1">
                  {[
                    ['Hoy', today],
                    ['Ayer', addCalendarDays(today, -1)],
                    ['Otra fecha', ''],
                    ['Fecha desconocida', 'unknown'],
                  ].map(([text, value]) => (
                    <button
                      key={text}
                      type="button"
                      className={button}
                      aria-pressed={answer.customDate ? value === '' : withdrawal === value}
                      disabled={
                        !!value &&
                        value !== 'unknown' &&
                        (value > max || value < row.installationDate)
                      }
                      onClick={() => setWithdrawal(value!, value === '')}
                    >
                      {text}
                    </button>
                  ))}
                </div>
                {answer.customDate && (
                  <input
                    className={field + ' mt-2'}
                    aria-label="Fecha de retiro"
                    type="date"
                    min={row.installationDate}
                    max={max}
                    value={withdrawal}
                    onChange={e => setWithdrawal(e.target.value, true)}
                  />
                )}
                {withdrawal &&
                  withdrawal !== 'unknown' &&
                  (withdrawal < row.installationDate || withdrawal > max) && (
                    <p role="alert">Elige una fecha entre la instalación y el día del censo.</p>
                  )}
              </div>
            )}
          </fieldset>
        );
      })}
      {unknown && (
        <p role="status">
          La revisión queda pendiente hasta que puedas confirmar todos los dispositivos.
        </p>
      )}
      {answered && (
        <>
          <p className="font-medium text-slate-900">
            ¿Hay otro dispositivo instalado que falte registrar?
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              className={button}
              type="button"
              aria-pressed={more === true}
              onClick={() => setMore(true)}
            >
              Sí, agregar dispositivo
            </button>
            <button
              className={button}
              type="button"
              aria-pressed={more === false}
              onClick={() => setMore(false)}
            >
              No, ninguno más
            </button>
          </div>
          {more && (
            <div className="flex flex-wrap items-end gap-2 rounded-lg bg-slate-50 p-3">
              <label className="grid min-w-36 flex-1 gap-1">
                Dispositivo
                <select
                  aria-label="Dispositivo"
                  className={field}
                  value={type}
                  onChange={e => setType(e.target.value)}
                >
                  <option value="">Seleccionar</option>
                  {[...new Set([...options, ...rows.map(row => row.type)])]
                    .filter(t => !taken(t))
                    .map(t => (
                      <option key={t} value={t}>
                        {label(t)}
                      </option>
                    ))}
                  <option value="other">Otro</option>
                </select>
              </label>
              {type === 'other' && (
                <label className="grid min-w-0 gap-1">
                  Nombre
                  <input
                    className={field}
                    maxLength={60}
                    value={custom}
                    onChange={e => setCustom(e.target.value)}
                  />
                </label>
              )}
              <label className="grid min-w-0 gap-1">
                Fecha de instalación
                <input
                  type="date"
                  className={field}
                  max={max}
                  value={date}
                  onChange={e => setDate(e.target.value)}
                />
              </label>
              <button
                className={button}
                type="button"
                disabled={!validName || !isCalendarDate(date) || date > max}
                onClick={add}
              >
                Agregar
              </button>
              {name && !validName && (
                <p role="alert">Revisa el nombre o selecciona un dispositivo distinto.</p>
              )}
            </div>
          )}
          {more === false && (
            <div className="space-y-2 rounded-lg border border-teal-200 bg-teal-50 p-3">
              <p className="font-semibold text-teal-950">
                {active.length
                  ? '¿Confirmas que estos son los dispositivos vigentes?'
                  : '¿Confirmas que el paciente no tiene dispositivos invasivos?'}
              </p>
              {active.map((row, i) => {
                const days = calculateDeviceDays(row.installationDate, day);
                return (
                  <p className="flex flex-wrap items-center justify-between gap-1" key={i}>
                    <span>
                      {additions.includes(row) && <strong>Nuevo · </strong>}
                      {label(row.type)} · {dateText(row.installationDate)} {row.installationTime}{' '}
                      {row.location} {days && ' · Día ' + days}
                    </span>
                    {additions.includes(row) && (
                      <button
                        type="button"
                        className="underline"
                        onClick={() => {
                          setAdditions(additions.filter(a => a !== row));
                          setMore(undefined);
                        }}
                      >
                        Quitar de la lista
                      </button>
                    )}
                  </p>
                );
              })}
              {duplicate && <p role="alert">Quita el dispositivo repetido antes de confirmar.</p>}
              {withdrawals.map(({ index, date }) => {
                const previous = rows.find(row => row.index === index)!;
                return (
                  <p key={index} className="border-t border-teal-200 pt-2 text-slate-600">
                    Retiro de {label(previous.type)}
                    {previous.installationDate &&
                      ' del ' + dateText(previous.installationDate)} ·{' '}
                    {date === 'unknown' ? 'Fecha desconocida' : dateText(date)}
                  </p>
                );
              })}
              <button
                type="button"
                className="rounded-md bg-teal-700 px-3 py-2 font-semibold text-white disabled:opacity-50"
                disabled={duplicate || invalidDate}
                onClick={() =>
                  onConfirm({
                    withdrawals,
                    additions,
                    ...(correctedWithdrawals.length && { correctedWithdrawals }),
                  })
                }
              >
                {active.length ? 'Confirmar dispositivos vigentes' : 'Confirmar sin dispositivos'}
              </button>
            </div>
          )}
        </>
      )}
      <button type="button" className="font-medium text-slate-600 underline" onClick={onCancel}>
        Resolver después
      </button>
    </fieldset>
  );
}
