import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Clock3, Moon, Sun } from 'lucide-react';
import {
  calculate,
  dateLabel,
  isNonBusiness,
  makeShift,
  hours,
  periodInfo,
} from '../domain/overtime.mjs';

export function ShiftForm({ initial, initialDate, period, onSave, onCancel }) {
  const calendar = periodInfo(period);
  const [date, setDate] = useState(initial?.date || initialDate || calendar.first);
  const [kind, setKind] = useState(initial?.kind || 'night');
  const [start, setStart] = useState(initial?.start || '17:00');
  const [end, setEnd] = useState(initial?.end || '20:00');
  const [nextDay, setNextDay] = useState(initial ? initial.endDate !== initial.date : false);
  const [note, setNote] = useState(initial?.note || '');
  const [noteOpen, setNoteOpen] = useState(Boolean(initial?.note));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const draftId = useRef(initial?.id);
  const startInput = useRef(null);
  const canAddAnother = !initial && kind === 'custom';
  let shift, validation;
  try {
    if (date.slice(0, 7) !== period) throw new Error('Selecciona un día del mes elegido.');
    if (kind !== 'custom' || (start && end))
      shift = makeShift({ date, kind, start, end, nextDay, note });
  } catch (cause) {
    validation = cause.message;
  }
  const total = shift && calculate(shift);
  return (
    <div className="form-page">
      <button className="back text-button" disabled={saving} onClick={onCancel}>
        <ArrowLeft size={18} /> Volver a mis horas
      </button>
      <h1>{initial ? 'Editar turno' : 'Registrar horas extras'}</h1>
      <form
        onSubmit={async event => {
          event.preventDefault();
          if (!shift || saving) return;
          const keepOpen = canAddAnother && event.nativeEvent.submitter?.value === 'another';
          draftId.current ??= crypto.randomUUID();
          setError('');
          setSaving(true);
          try {
            await onSave({ date, kind, start, end, nextDay, note, id: draftId.current }, keepOpen);
            if (keepOpen) {
              draftId.current = undefined;
              setStart('');
              setEnd('');
              setNextDay(false);
              setNote('');
              setNoteOpen(false);
              startInput.current?.focus();
            }
          } catch (cause) {
            setError(cause.message);
          } finally {
            setSaving(false);
          }
        }}
      >
        <label>
          Fecha del turno
          <input
            type="date"
            min={calendar.first}
            max={calendar.last}
            value={date}
            onInput={event => {
              setDate(event.currentTarget.value);
              setError('');
            }}
            required
          />
        </label>
        <fieldset className="turn-options">
          <legend className="sr-only">Tipo de turno</legend>
          {[
            ['long', 'Turno largo', Sun],
            ['night', 'Turno noche', Moon],
            ['custom', 'Otro horario', Clock3],
          ].map(([value, text, Icon]) => (
            <button
              type="button"
              key={value}
              aria-pressed={kind === value}
              className={kind === value ? 'selected' : ''}
              onClick={() => {
                setKind(value);
                setError('');
              }}
            >
              <Icon size={27} />
              <span>{text}</span>
            </button>
          ))}
        </fieldset>
        {kind === 'custom' && (
          <div className="custom-time">
            <label>
              Entrada
              <input
                ref={startInput}
                type="time"
                value={start}
                onInput={event => {
                  setStart(event.currentTarget.value);
                  setError('');
                }}
                required
              />
            </label>
            <label>
              Salida
              <input
                type="time"
                value={end}
                onInput={event => {
                  setEnd(event.currentTarget.value);
                  setError('');
                }}
                required
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={nextDay}
                onChange={event => {
                  setNextDay(event.target.checked);
                  setError('');
                }}
              />{' '}
              Termina al día siguiente
            </label>
          </div>
        )}
        {shift && (
          <div className="shift-summary">
            <div className="time-preview">
              <span>Horario del turno</span>
              <strong>
                {shift.start}
                <ArrowRight className="accent" size={31} />
                {shift.end}
              </strong>
              <p>
                Termina {dateLabel(shift.endDate)} ·{' '}
                {isNonBusiness(shift.endDate) ? 'día inhábil' : 'día hábil'}
              </p>
            </div>
            <div className="form-total">
              <span>Total de horas extras</span>
              <strong>
                {hours(total.total)} <small>h</small>
              </strong>
              <p>
                {hours(total.diurnal)} h diurnas · {hours(total.nocturnal)} h nocturnas/festivas
              </p>
            </div>
          </div>
        )}
        <details
          className="optional-note"
          open={noteOpen}
          onToggle={event => setNoteOpen(event.currentTarget.open)}
        >
          <summary>Agregar observación (opcional)</summary>
          <label>
            <span>
              Motivo u observación <span className="muted">(opcional)</span>
            </span>
            <textarea
              value={note}
              maxLength={200}
              rows={3}
              placeholder="Ej. Reemplazo de turno, necesidad de servicio…"
              onChange={event => setNote(event.target.value)}
            />
            <small className="counter">{note.length}/200</small>
          </label>
        </details>
        {(error || validation) && (
          <p className="error" role="alert">
            {error || validation}
          </p>
        )}
        <div className="form-actions">
          <button type="submit" className="primary" disabled={!shift || saving}>
            {saving ? 'Guardando…' : 'Guardar turno'}
          </button>
          {canAddAnother && (
            <button type="submit" value="another" className="secondary" disabled={!shift || saving}>
              Guardar y agregar otro tramo
            </button>
          )}
          <button type="button" className="text-button" disabled={saving} onClick={onCancel}>
            Cancelar
          </button>
        </div>
      </form>
    </div>
  );
}
