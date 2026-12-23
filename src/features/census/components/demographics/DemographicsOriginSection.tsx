import React from 'react';
import clsx from 'clsx';
import { resolveAdmissionDateOptions } from '@/features/census/domain/admissionDateOptions';
import { resolveAdmissionTimePickerModel } from '@/features/census/domain/admissionTimeOptions';
import { LocalDemographicsState, Origin } from './types';
import { DemographicsAdmissionOriginField } from './DemographicsAdmissionOriginField';
import { DemographicsSexField } from './DemographicsSexField';
const ADMISSION_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

interface DemographicsOriginSectionProps {
  localData: LocalDemographicsState;
  setLocalData: React.Dispatch<React.SetStateAction<LocalDemographicsState>>;
  recordDate: string;
  missingRequiredFields?: string[];
  canUseArbitraryAdmissionDate?: boolean;
}

const missingRequiredClass = 'border-amber-300 bg-amber-50/60 focus:border-amber-500';

export const DemographicsOriginSection: React.FC<DemographicsOriginSectionProps> = ({
  localData,
  setLocalData,
  recordDate,
  missingRequiredFields = [],
  canUseArbitraryAdmissionDate = false,
}) => {
  const isMissingRequired = (field: string): boolean => missingRequiredFields.includes(field);
  const admissionDateOptions = React.useMemo(
    () => resolveAdmissionDateOptions(recordDate, localData.admissionDate),
    [localData.admissionDate, recordDate]
  );
  const admissionTimeModel = React.useMemo(() => resolveAdmissionTimePickerModel(), []);
  // Only incomplete input belongs here. A complete time always comes from the form.
  const [partial, setPartial] = React.useState({ text: '', hour: '', minute: '' });
  const time = localData.admissionTime;
  const [hour = '', minute = ''] = time.split(':');
  const updateTime = (admissionTime: string) =>
    setLocalData(current => ({ ...current, admissionTime }));
  const updateAdmissionTimeText = (event: React.ChangeEvent<HTMLInputElement>) => {
    const text = event.target.value.trim();
    const valid = ADMISSION_TIME_PATTERN.test(text);
    setPartial({ text: valid ? '' : text, hour: '', minute: '' });
    updateTime(valid ? text : '');
  };
  const updateAdmissionTimePart =
    (part: 'hour' | 'minute') => (event: React.ChangeEvent<HTMLSelectElement>) => {
      const next = {
        ...(time
          ? { hour: /^\d{2}$/.test(hour) ? hour : '', minute: /^\d{2}$/.test(minute) ? minute : '' }
          : partial),
        text: '',
        [part]: event.target.value,
      };
      const complete = next.hour && next.minute;
      setPartial(complete ? { text: '', hour: '', minute: '' } : next);
      updateTime(complete ? `${next.hour}:${next.minute}` : '');
    };

  const updateAdmissionDate = (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const nextAdmissionDate = event.target.value;
    setLocalData(current => ({
      ...current,
      admissionDate: nextAdmissionDate,
    }));
  };

  return (
    <div className="space-y-3">
      <h4 className="flex items-center gap-2 text-sm font-semibold text-slate-800 pb-1.5 border-b border-slate-100">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-3.5 w-3.5 text-emerald-500"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"
          />
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"
          />
        </svg>
        Origen y Estadía
      </h4>

      <div className="space-y-3">
        <DemographicsAdmissionOriginField
          localData={localData}
          setLocalData={setLocalData}
          isOriginMissing={isMissingRequired('procedencia')}
          isOriginDetailsMissing={isMissingRequired('detalle de procedencia')}
          missingRequiredClass={missingRequiredClass}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div className="space-y-1">
            <label
              htmlFor="demographics-admission-date"
              className="block text-xs font-semibold text-slate-600"
            >
              Fecha de ingreso
            </label>
            {canUseArbitraryAdmissionDate ? (
              <input
                id="demographics-admission-date"
                name="admissionDate"
                type="date"
                aria-invalid={isMissingRequired('fecha de ingreso') || undefined}
                className={clsx(
                  'hhr-field',
                  isMissingRequired('fecha de ingreso') && missingRequiredClass
                )}
                value={localData.admissionDate}
                onChange={updateAdmissionDate}
              />
            ) : (
              <select
                id="demographics-admission-date"
                name="admissionDate"
                aria-invalid={isMissingRequired('fecha de ingreso') || undefined}
                className={clsx(
                  'hhr-field',
                  isMissingRequired('fecha de ingreso') && missingRequiredClass
                )}
                value={localData.admissionDate}
                onChange={updateAdmissionDate}
              >
                <option value="">-- Seleccionar --</option>
                {admissionDateOptions.map(option => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="space-y-1">
            <label
              htmlFor="demographics-admission-time"
              className="block text-xs font-semibold text-slate-600"
            >
              Hora de ingreso
            </label>
            <div
              role="group"
              aria-label="Configuración de hora de ingreso"
              className={clsx(
                // The three parts draw no outline of their own: the group shows the focus ring.
                'grid grid-cols-[minmax(3.75rem,1.2fr)_minmax(2.65rem,0.9fr)_minmax(2.65rem,0.9fr)] overflow-hidden rounded-xl border bg-white shadow-sm transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-teal-700',
                isMissingRequired('hora de ingreso')
                  ? 'border-amber-300 bg-amber-50/60'
                  : 'border-slate-200'
              )}
            >
              <input
                id="demographics-admission-time"
                name="admissionTime"
                type="text"
                inputMode="numeric"
                aria-label="Hora de ingreso"
                aria-invalid={isMissingRequired('hora de ingreso') || undefined}
                placeholder="14:00"
                className={clsx(
                  'w-full min-w-0 border-0 bg-transparent px-2 py-1.5 text-[13px] tabular-nums text-slate-700 outline-none transition-colors',
                  isMissingRequired('hora de ingreso') ? 'focus:bg-amber-50' : 'focus:bg-white'
                )}
                value={time || partial.text}
                onChange={updateAdmissionTimeText}
              />
              <select
                id="demographics-admission-time-hour"
                name="admissionTimeHour"
                aria-label="Hora de ingreso - horas"
                aria-invalid={isMissingRequired('hora de ingreso') || undefined}
                className={clsx(
                  'w-full min-w-0 border-0 border-l border-slate-200 bg-transparent px-1 py-1.5 text-center text-[12px] tabular-nums text-slate-700 outline-none transition-colors',
                  isMissingRequired('hora de ingreso') ? 'focus:bg-amber-50' : 'focus:bg-white'
                )}
                value={time ? hour : partial.hour}
                onChange={updateAdmissionTimePart('hour')}
              >
                <option value="">--</option>
                {admissionTimeModel.hourOptions.map(hour => (
                  <option key={hour} value={hour}>
                    {hour}
                  </option>
                ))}
              </select>
              <select
                id="demographics-admission-time-minute"
                name="admissionTimeMinute"
                aria-label="Hora de ingreso - minutos"
                aria-invalid={isMissingRequired('hora de ingreso') || undefined}
                className={clsx(
                  'w-full min-w-0 border-0 border-l border-slate-200 bg-transparent px-1 py-1.5 text-center text-[12px] tabular-nums text-slate-700 outline-none transition-colors',
                  isMissingRequired('hora de ingreso') ? 'focus:bg-amber-50' : 'focus:bg-white'
                )}
                value={time ? minute : partial.minute}
                onChange={updateAdmissionTimePart('minute')}
              >
                <option value="">--</option>
                {admissionTimeModel.minuteOptions.map(minute => (
                  <option key={minute} value={minute}>
                    {minute}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="demographics-origin-condition"
            className="block text-xs font-semibold text-slate-600"
          >
            Condición
          </label>
          <div className="relative">
            <select
              id="demographics-origin-condition"
              name="origin"
              className="hhr-field appearance-none cursor-pointer pr-8"
              value={localData.origin}
              onChange={e =>
                setLocalData(current => ({ ...current, origin: e.target.value as Origin }))
              }
            >
              <option value="Residente">Residente</option>
              <option value="Turista Nacional">Turista Nacional</option>
              <option value="Turista Extranjero">Turista Extranjero</option>
            </select>
            <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-4 w-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M19 9l-7 7-7-7"
                />
              </svg>
            </div>
          </div>
        </div>

        <div className="pt-1">
          <label
            className={clsx(
              'flex items-center gap-2.5 px-3 py-2 rounded-lg border transition-all cursor-pointer select-none',
              localData.isRapanui
                ? 'bg-amber-50 border-amber-200 shadow-sm'
                : 'bg-white border-slate-200 hover:bg-slate-50'
            )}
          >
            <div
              className={clsx(
                'w-5 h-5 rounded border flex items-center justify-center transition-colors',
                localData.isRapanui ? 'bg-amber-500 border-amber-600' : 'bg-white border-slate-300'
              )}
            >
              {localData.isRapanui && (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-3.5 w-3.5 text-white"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                >
                  <path
                    fillRule="evenodd"
                    d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                    clipRule="evenodd"
                  />
                </svg>
              )}
              <input
                id="demographics-is-rapanui"
                name="isRapanui"
                type="checkbox"
                className="sr-only"
                checked={localData.isRapanui}
                onChange={e =>
                  setLocalData(current => ({ ...current, isRapanui: e.target.checked }))
                }
              />
            </div>
            <div>
              <span
                className={clsx(
                  'text-[13px] font-bold block',
                  localData.isRapanui ? 'text-amber-900' : 'text-slate-700'
                )}
              >
                Pertenencia Rapanui
              </span>
            </div>
          </label>
        </div>

        <DemographicsSexField
          localData={localData}
          setLocalData={setLocalData}
          isMissingRequired={isMissingRequired('sexo')}
        />
      </div>
    </div>
  );
};
