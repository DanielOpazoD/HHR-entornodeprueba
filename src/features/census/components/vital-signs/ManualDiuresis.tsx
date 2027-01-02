/** Adding a diuresis by hand to «Balance», and taking off one added by mistake. */
import React, { useId, useState } from 'react';
import type { DiuresisDraft } from '@/features/census/controllers/manualDiuresis';
import { Time24Input } from '@/components/ui/Time24Input';
import { FIELD, TextAction } from './vitalsUi';

export const AddDiuresisForm: React.FC<{
  initial: DiuresisDraft;
  read: (draft: DiuresisDraft) => { at: number; ml: number } | { error: string };
  onSave: (entry: { id: string; at: number; ml: number }) => Promise<void>;
  onClose: () => void;
}> = ({ initial, read, onSave, onClose }) => {
  const [draft, setDraft] = useState(initial);
  // Kept between attempts, so one that did arrive is not saved twice.
  const [id] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const errorId = useId();
  const field = (name: keyof DiuresisDraft) => ({
    value: draft[name],
    disabled: isSaving,
    'aria-describedby': error ? errorId : undefined,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setDraft(current => ({ ...current, [name]: value }));
      setError('');
    },
  });
  const submit = async () => {
    if (isSaving) return;
    const entry = read(draft);
    if ('error' in entry) {
      setError(entry.error);
      return;
    }
    setError('');
    setIsSaving(true);
    try {
      await onSave({ id, ...entry });
      onClose();
    } catch {
      setError('No se pudo guardar. Inténtalo de nuevo.');
      setIsSaving(false);
    }
  };
  return (
    <form
      aria-label="Agregar diuresis"
      className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11.5px] tabular-nums text-slate-600"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || isSaving) return;
        // Only the form closes, not the window.
        event.stopPropagation();
        onClose();
      }}
    >
      <label className="inline-flex items-center gap-1">
        Fecha
        <input type="date" {...field('day')} className={`${FIELD} w-32`} />
      </label>
      <label className="inline-flex items-center gap-1">
        Hora
        <Time24Input
          autoFocus={!initial.time}
          disabled={isSaving}
          value={draft.time}
          onValueChange={time => {
            setDraft(current => ({ ...current, time }));
            setError('');
          }}
          className={`${FIELD} w-14 text-center`}
        />
      </label>
      <label className="inline-flex items-center gap-1">
        Diuresis
        <input
          inputMode="numeric"
          autoComplete="off"
          autoFocus={Boolean(initial.time)}
          {...field('volume')}
          className={`${FIELD} w-16 text-right`}
        />
        ml
      </label>
      <span className="inline-flex items-center gap-3">
        <TextAction type="submit" disabled={isSaving}>
          {isSaving ? 'Guardando…' : 'Guardar'}
        </TextAction>
        <TextAction disabled={isSaving} onClick={onClose}>
          Cancelar
        </TextAction>
      </span>
      {error && (
        <span id={errorId} role="alert" className="text-amber-800">
          {error}
        </span>
      )}
    </form>
  );
};

/** Says that a record was added in HHR; whoever may write it takes it off, after confirming. */
export const ManualMark: React.FC<{ name: string; onRemove?: () => Promise<void> }> = ({
  name,
  onRemove,
}) => {
  const [phase, setPhase] = useState<'idle' | 'asking' | 'removing' | 'failed'>('idle');
  const remove = async () => {
    setPhase('removing');
    try {
      await onRemove?.();
    } catch {
      setPhase('failed');
    }
  };
  return (
    <span className="ml-1 inline-flex items-center gap-1.5 text-[11px] text-slate-500">
      <span title="Agregada en HHR; no está escrita en Eloísa">HHR</span>
      {onRemove &&
        (phase === 'idle' ? (
          <TextAction aria-label={`Quitar ${name}`} onClick={() => setPhase('asking')}>
            Quitar
          </TextAction>
        ) : phase === 'removing' ? (
          <span role="status">Quitando…</span>
        ) : (
          <span role={phase === 'failed' ? 'alert' : undefined} className="inline-flex gap-1.5">
            {phase === 'failed' ? 'No se pudo quitar.' : '¿Quitar?'}
            <TextAction autoFocus onClick={() => void remove()}>
              {phase === 'failed' ? 'Reintentar' : 'Sí'}
            </TextAction>
            <TextAction onClick={() => setPhase('idle')}>No</TextAction>
          </span>
        ))}
    </span>
  );
};
