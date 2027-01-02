import React, { useCallback, useEffect, useState } from 'react';
import { formatShortClinicalInstant } from '@/utils/clinicalTimeFormat';
import {
  listInvalidClinicalEpisodes,
  removeInvalidClinicalEpisodeMark,
  type InvalidClinicalEpisodeRecord,
} from '@/services/repositories/invalidClinicalEpisodeService';

type State =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'ready'; marks: InvalidClinicalEpisodeRecord[] };

const stamp = (value: string | null) =>
  value ? (formatShortClinicalInstant(value) ?? 'Sin fecha') : 'pendiente';

/** Admin review of the episodes marked «paciente no válido», with undo. */
export const InvalidClinicalEpisodesPanel: React.FC = () => {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeFailed, setRemoveFailed] = useState(false);

  const show = useCallback(
    (read: ReturnType<typeof listInvalidClinicalEpisodes>) =>
      read.then(
        marks => setState({ kind: 'ready', marks }),
        () => setState({ kind: 'failed' })
      ),
    []
  );
  const load = () => show(listInvalidClinicalEpisodes());

  useEffect(() => {
    void show(listInvalidClinicalEpisodes());
  }, [show]);

  const remove = async (clinicalEpisodeId: string) => {
    setRemoving(clinicalEpisodeId);
    setRemoveFailed(false);
    try {
      await removeInvalidClinicalEpisodeMark(clinicalEpisodeId);
      await load();
    } catch {
      setRemoveFailed(true);
    } finally {
      setRemoving(null);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 text-xs">
      <h2 className="text-sm font-semibold text-slate-900">Pacientes marcados como no válidos</h2>
      <p className="mb-3 mt-0.5 text-xs text-slate-500">
        Al quitar una marca, la próxima sincronización con Eloísa vuelve a traer al paciente si el
        episodio sigue abierto, o registra su egreso si ya se cerró.
      </p>
      {state.kind === 'loading' && (
        <p role="status" className="text-slate-500">
          Cargando…
        </p>
      )}
      {state.kind === 'failed' && (
        <p role="alert" className="text-rose-700">
          No se pudo leer la lista.{' '}
          <button type="button" className="font-semibold underline" onClick={() => void load()}>
            Reintentar
          </button>
        </p>
      )}
      {state.kind === 'ready' && state.marks.length === 0 && (
        <p className="text-slate-500">No hay pacientes marcados.</p>
      )}
      {state.kind === 'ready' && state.marks.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full divide-y divide-slate-200 text-left">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 font-semibold">Episodio</th>
                <th className="px-3 py-2 font-semibold">Día del censo</th>
                <th className="px-3 py-2 font-semibold">Cama</th>
                <th className="px-3 py-2 font-semibold">Marcado</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {state.marks.map(mark => (
                <tr key={mark.clinicalEpisodeId} className="hover:bg-slate-50/70">
                  <td className="px-3 py-2 font-mono tabular-nums">{mark.clinicalEpisodeId}</td>
                  <td className="px-3 py-2 tabular-nums">{mark.censusDate}</td>
                  <td className="px-3 py-2 font-medium">{mark.bedId}</td>
                  <td className="px-3 py-2 tabular-nums text-slate-500">{stamp(mark.markedAt)}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                      disabled={removing !== null}
                      onClick={() => void remove(mark.clinicalEpisodeId)}
                    >
                      {removing === mark.clinicalEpisodeId ? 'Quitando…' : 'Quitar marca'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {removeFailed && (
        <p role="alert" className="mt-2 text-rose-700">
          No se pudo quitar la marca. Revisa la conexión.
        </p>
      )}
    </section>
  );
};
