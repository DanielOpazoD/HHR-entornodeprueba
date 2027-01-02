/** Adding a diuresis by hand to «Balance», and taking off one added by mistake. */
import React, { useEffect, useId, useRef, useState } from 'react';
import { fluidDay, fluidHour, showMl } from '@/features/census/controllers/fluidBalanceWindows';
import type { DiuresisDraft } from '@/features/census/controllers/manualDiuresis';
import { Time24Input } from '@/components/ui/Time24Input';
import { FIELD, TextAction } from './vitalsUi';

const SLOW_MS = 10_000;

export const AddDiuresisForm: React.FC<{
  initial: DiuresisDraft;
  read: (draft: DiuresisDraft) => { at: number; ml: number } | { error: string };
  /** Gives back what stays saved under that `id`. */
  onSave: (entry: { id: string; at: number; ml: number }) => Promise<{ at: number; ml: number }>;
  onClose: () => void;
}> = ({ initial, read, onSave, onClose }) => {
  const [draft, setDraft] = useState(initial);
  // Kept between attempts, so one that did arrive is not saved twice.
  const [id, setId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isSlow, setIsSlow] = useState(false);
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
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
    const slow = setTimeout(() => setIsSlow(true), SLOW_MS);
    try {
      const saved = await onSave({ id, ...entry });
      if (!isOpen.current) return;
      if (saved.at === entry.at && saved.ml === entry.ml) {
        onClose();
        return;
      }
      // An earlier attempt did arrive, with what was typed then.
      setId(crypto.randomUUID());
      setError(
        `Ya se había guardado ${showMl(saved.ml)} ml el ${fluidDay(saved.at)} a las ${fluidHour(saved.at)}. Si está mal, quítala en la tabla.`
      );
    } catch (failure) {
      setError(
        (failure as { code?: unknown } | null)?.code === 'permission-denied'
          ? 'Firebase no permite guardarla con tu perfil.'
          : 'No se pudo confirmar que se guardó. Reintenta: no se guardará dos veces.'
      );
    } finally {
      clearTimeout(slow);
      setIsSlow(false);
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
        if (event.key !== 'Escape') return;
        // Only the form closes, not the window.
        event.stopPropagation();
        if (!isSaving || isSlow) onClose();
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
        <TextAction disabled={isSaving && !isSlow} onClick={onClose}>
          {isSlow ? 'Cerrar' : 'Cancelar'}
        </TextAction>
      </span>
      {isSlow && (
        <span role="status">
          Firebase aún no responde. Si cierras, puede guardarse igual: revisa la tabla antes de
          repetirla.
        </span>
      )}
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
