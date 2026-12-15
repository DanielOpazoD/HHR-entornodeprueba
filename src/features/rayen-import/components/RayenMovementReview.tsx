import { useState } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RecoveryCase, ReviewExit } from '../domain/rayenRecoveryCases';
import { movementOptions } from '../domain/movementReview';

type Exit = Parameters<ReviewExit>[0];
const labels = { discharge: 'Alta', transfer: 'Traslado a otro centro', cma: 'Egreso CMA' };
const choice =
  'rounded-md border border-teal-700 bg-white px-3 py-2 text-sm font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-50';

export function RayenMovementReview({
  record,
  item,
  disabled,
  onCancel,
  onConfirm,
  onExit,
}: {
  record: DailyRecord;
  item: RecoveryCase;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: (target: string) => void;
  onExit?: (action: Exit) => void;
}) {
  const [answer, setAnswer] = useState<'stay' | 'move' | 'exit'>();
  const [target, setTarget] = useState('');
  const options = movementOptions(record, item);
  const destination = answer === 'stay' ? item.bed : options?.beds.find(b => b.id === target)?.id;
  return (
    <fieldset disabled={disabled} className="space-y-3 rounded-md bg-slate-50 p-3">
      <p className="font-semibold text-slate-900">
        {answer === 'exit'
          ? '¿Qué tipo de egreso fue?'
          : answer === 'move'
            ? '¿En qué cama está ahora?'
            : answer === 'stay'
              ? '¿Confirmas que sigue en esta cama?'
              : item.kind === 'bed'
                ? '¿Dónde está el paciente?'
                : '¿Sigue hospitalizado?'}
      </p>
      {!options ? (
        <p>Revisa la cama y la cuna por separado en las acciones del censo.</p>
      ) : (
        <>
          {!answer && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={choice} onClick={() => setAnswer('stay')}>
                Sigue en {item.bed}
              </button>
              <button type="button" className={choice} onClick={() => setAnswer('move')}>
                Está en otra cama
              </button>
              <button type="button" className={choice} onClick={() => setAnswer('exit')}>
                Ya egresó
              </button>
            </div>
          )}
          {answer === 'move' &&
            (options.beds.length ? (
              <label className="block">
                <span className="sr-only">Cama actual</span>
                <select
                  className="mt-1 block w-full rounded border border-slate-300 bg-white p-2"
                  value={destination ?? ''}
                  onChange={e => setTarget(e.target.value)}
                >
                  <option value="">Selecciona una cama libre</option>
                  {options.beds.map(b => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>No hay camas libres disponibles. Verifica la ocupación en el censo.</p>
            ))}
          {answer === 'exit' &&
            (onExit ? (
              <>
                <div className="flex flex-wrap gap-2">
                  {options.exits.map(exit => (
                    <button
                      type="button"
                      key={exit}
                      className={choice}
                      onClick={() => onExit(exit)}
                    >
                      {labels[exit]}
                    </button>
                  ))}
                </div>
                <p className="text-xs">Completa y confirma el egreso en el siguiente paso.</p>
              </>
            ) : (
              <p>Abre las acciones del paciente en el censo para registrar el egreso.</p>
            ))}
          {destination && (
            <button
              type="button"
              className="rounded-md bg-teal-700 px-3 py-2 font-semibold text-white"
              onClick={() => onConfirm(destination)}
            >
              {answer === 'stay'
                ? 'Confirmar que sigue en ' + destination
                : 'Confirmar cambio de ' + item.bed + ' a ' + destination}
            </button>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-4 text-sm">
        {answer && (
          <button
            type="button"
            onClick={() => {
              setAnswer(undefined);
              setTarget('');
            }}
          >
            Volver
          </button>
        )}
        <button type="button" className="underline" onClick={onCancel}>
          Resolver después
        </button>
      </div>
    </fieldset>
  );
}
