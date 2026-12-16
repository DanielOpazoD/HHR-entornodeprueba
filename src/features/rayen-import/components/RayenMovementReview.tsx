import { useState } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RecoveryCase, ReviewExit } from '../domain/rayenRecoveryCases';
import { ownerKey } from '../domain/reviewReceipt';
import { validDestination, type movementOptions } from '../domain/movementReview';

type Exit = Parameters<ReviewExit>[0];
const labels = { discharge: 'Alta', transfer: 'Traslado a otro centro', cma: 'Egreso CMA' };
const choice =
  'rounded-md border border-teal-700 bg-white px-3 py-2 text-sm font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-50';

export function RayenMovementReview({
  record,
  item,
  options,
  disabled,
  onCancel,
  onConfirm,
  onExit,
}: {
  record: DailyRecord;
  item: RecoveryCase;
  options: ReturnType<typeof movementOptions>;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: (target: string, swapKey?: string) => void;
  onExit?: (action: Exit) => void;
}) {
  const [answer, setAnswer] = useState<'stay' | 'move' | 'exit' | 'swap'>();
  const [{ target, swapKey }, select] = useState<{ target: string; swapKey?: string }>({
    target: '',
  });
  const peer = record.beds[target];
  const swap = answer === 'swap';
  const choices = swap ? options?.swaps : options?.beds;
  const destination =
    answer === 'stay'
      ? item.bed
      : target && (!swap || swapKey) && validDestination(options, target, peer, swapKey)
        ? target
        : '';
  return (
    <fieldset disabled={disabled} className="space-y-3 rounded-md bg-slate-50 p-3">
      <p className="font-semibold text-slate-900">
        {answer === 'swap'
          ? '¿Con quién intercambió cama?'
          : answer === 'exit'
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
              {!!options.swaps.length && (
                <button type="button" className={choice} onClick={() => setAnswer('swap')}>
                  Intercambiar camas
                </button>
              )}
              <button type="button" className={choice} onClick={() => setAnswer('exit')}>
                Ya egresó
              </button>
            </div>
          )}
          {(swap || answer === 'move') &&
            (choices?.length ? (
              <select
                aria-label={swap ? 'Otra cama ocupada' : 'Cama actual'}
                className="block w-full rounded border border-slate-300 bg-white p-2"
                value={destination}
                onChange={e => {
                  const id = e.target.value;
                  select({
                    target: id,
                    swapKey: swap && id ? ownerKey(record.beds[id]!) : undefined,
                  });
                }}
              >
                <option value="">
                  {swap ? 'Selecciona la otra cama' : 'Selecciona una cama libre'}
                </option>
                {choices.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {swap ? id + ' · ' + record.beds[id]!.patientName : name}
                  </option>
                ))}
              </select>
            ) : (
              <p>
                {swap
                  ? 'No hay camas disponibles para intercambiar.'
                  : 'No hay camas libres disponibles. Verifica la ocupación en el censo.'}
              </p>
            ))}
          {swap && destination && peer && (
            <div>
              <p>
                {item.patient.patientName} · {item.bed} → {destination}
              </p>
              <p>
                {peer.patientName} · {destination} → {item.bed}
              </p>
            </div>
          )}
          {target && !destination && <p>La ocupación cambió. Vuelve a seleccionar la cama.</p>}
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
              onClick={() => onConfirm(destination, swapKey)}
            >
              {answer === 'swap'
                ? 'Confirmar intercambio'
                : answer === 'stay'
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
              select({ target: '' });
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
