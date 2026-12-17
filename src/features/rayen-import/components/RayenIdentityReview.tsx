import { useState, useMemo } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RecoveryCase } from '../domain/rayenRecoveryCases';
import { canConfirmIdentity, matchesReviewDocument } from '../domain/identityReview';

export function RayenIdentityReview({
  record,
  item,
  disabled,
  onConfirm,
  onCancel,
}: {
  record: DailyRecord;
  item: RecoveryCase;
  disabled: boolean;
  onConfirm: (document: string) => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [checked, setChecked] = useState(false);
  const ids = item.identity;
  const canConfirm = useMemo(() => canConfirmIdentity(record, item), [record, item]);
  const valid = ids && matchesReviewDocument(ids, typed);
  return (
    <fieldset className="space-y-3 rounded-md bg-slate-50 p-3" disabled={disabled}>
      {ids && canConfirm ? (
        <>
          <p>RUT en HHR al detectar la diferencia · {ids.localDocument}</p>
          <label className="block">
            Escribe el RUT verificado para este episodio
            <input
              className="mt-1 block w-full rounded border p-2"
              value={typed}
              onChange={e => {
                setTyped(e.target.value);
                setChecked(false);
              }}
            />
          </label>
          {typed && !valid && <p>El RUT debe coincidir con uno de los dos documentos.</p>}
          <label className="block">
            <input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />{' '}
            Verifiqué que ambos registros corresponden a la misma persona.
          </label>
          <button
            type="button"
            className="rounded bg-teal-700 px-3 py-2 font-semibold text-white disabled:opacity-50"
            disabled={!valid || !checked}
            onClick={() => onConfirm(typed)}
          >
            Confirmar RUT en HHR
          </button>
        </>
      ) : (
        <p>Identidad ambigua. Verifica ambos registros en origen antes de volver a sincronizar.</p>
      )}
      <button type="button" className="ml-3 underline" onClick={onCancel}>
        Resolver después
      </button>
    </fieldset>
  );
}
