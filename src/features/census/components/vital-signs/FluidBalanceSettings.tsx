/** Two discreet settings of «Balance»: the patient's weight and the hours of day and night. */
import React, { useContext, useState } from 'react';
import { AuthContext } from '@/context/AuthContext';
import { TableConfigContext } from '@/context/TableConfigContext';
import { parseWeightKg } from '@/features/census/controllers/fluidBalanceWindows';
import { showHour, VITALS_DAY_HOUR_OPTIONS } from '@/features/census/controllers/vitalsDaySegments';
import type { VitalsDayHours } from '@/services/storage/tableConfigDefaults';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { TextAction } from './vitalsUi';

const FIELD =
  'h-7 rounded-md border border-slate-300 bg-white px-1 text-[12px] text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 [@media(pointer:coarse)]:h-11';

/** Used only to read the diuresis per kilogram. */
export const WeightControl: React.FC<{
  weightKg: number | null;
  /** Whether it stays with the patient's balance or only in this session. */
  isKept: boolean;
  /** It should have been saved and it was not. */
  hasFailed: boolean;
  onChange: (weightKg: number | null) => void;
}> = ({ weightKg, isKept, hasFailed, onChange }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const shown = weightKg?.toLocaleString('es-CL', { maximumFractionDigits: 3 }) ?? '';
  const close = () => {
    setDraft(null);
    setInvalid(false);
  };
  if (draft === null) {
    return (
      <>
        <TextAction
          title={`Para ver la diuresis en ml/kg/h. ${isKept && !hasFailed ? 'Se guarda con el balance del paciente.' : 'Solo lo ves tú, en esta sesión.'}`}
          onClick={() => setDraft(shown)}
        >
          {weightKg ? `Peso ${shown} kg` : 'Agregar peso'}
        </TextAction>
        {hasFailed && (
          <span role="alert" className="text-amber-800">
            {weightKg ? 'Peso sin guardar' : 'Cambio sin guardar'} ·{' '}
            <TextAction onClick={() => onChange(weightKg)}>Reintentar</TextAction>
          </span>
        )}
      </>
    );
  }
  return (
    <form
      className="inline-flex items-center gap-1"
      onSubmit={event => {
        event.preventDefault();
        const next = parseWeightKg(draft);
        if (draft.trim() && next === null) {
          setInvalid(true);
          return;
        }
        onChange(next);
        close();
      }}
    >
      <label className="inline-flex items-center gap-1">
        Peso
        <input
          autoFocus
          inputMode="decimal"
          autoComplete="off"
          value={draft}
          aria-invalid={invalid}
          onChange={event => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={event => {
            if (event.key !== 'Escape') return;
            // Only the field closes, not the window.
            event.stopPropagation();
            close();
          }}
          className={`${FIELD} w-14 text-right`}
        />
        kg
      </label>
      <TextAction type="submit">Usar</TextAction>
      {invalid && (
        <span role="alert" className="text-amber-800">
          Entre 0,3 y 400 kg
        </span>
      )}
    </form>
  );
};

/** Everyone reads the hours; an admin changes them for the whole hospital. */
export const DayHoursControl: React.FC<{ hours: VitalsDayHours }> = ({ hours }) => {
  const save = useContext(TableConfigContext)?.setCensusSetting;
  const isAdmin = isAdminAppRole(useContext(AuthContext)?.role);
  const [draft, setDraft] = useState<VitalsDayHours | null>(null);
  const [phase, setPhase] = useState<'idle' | 'saving' | 'failed'>('idle');
  const text = `Día ${showHour(hours.day)} · Noche ${showHour(hours.night)}`;
  if (!isAdmin || !save) return <span>{text}</span>;
  if (!draft) {
    return (
      <TextAction
        title="Cambiar a qué hora parten el día y la noche, para todos los usuarios"
        onClick={() => {
          setPhase('idle');
          setDraft(hours);
        }}
      >
        {text}
      </TextAction>
    );
  }
  const submit = async () => {
    setPhase('saving');
    try {
      await save('vitalsDayHours', draft);
      setDraft(null);
      setPhase('idle');
    } catch {
      setPhase('failed');
    }
  };
  return (
    <form
      aria-label="Horario de día y noche"
      className="inline-flex flex-wrap items-center gap-1.5"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      {(['day', 'night'] as const).map(part => (
        <label key={part} className="inline-flex items-center gap-1">
          {part === 'day' ? 'Día' : 'Noche'}
          <select
            value={draft[part]}
            disabled={phase === 'saving'}
            onChange={event => setDraft({ ...draft, [part]: Number(event.target.value) })}
            className={FIELD}
          >
            {VITALS_DAY_HOUR_OPTIONS[part].map(hour => (
              <option key={hour} value={hour}>
                {showHour(hour)}
              </option>
            ))}
          </select>
        </label>
      ))}
      <TextAction type="submit" disabled={phase === 'saving'}>
        {phase === 'saving' ? 'Guardando…' : 'Guardar para todos'}
      </TextAction>
      <TextAction disabled={phase === 'saving'} onClick={() => setDraft(null)}>
        Cancelar
      </TextAction>
      {phase === 'failed' && (
        <span role="alert" className="text-amber-800">
          No se pudo guardar
        </span>
      )}
    </form>
  );
};
