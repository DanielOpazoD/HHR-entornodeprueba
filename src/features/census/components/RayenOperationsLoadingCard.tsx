import { History, RefreshCw, UsersRound } from 'lucide-react';

/** Matches the synchronization card without loading its runtime or claiming connection health. */
export const RayenOperationsLoadingCard = ({ offline = false }: { offline?: boolean }) => (
  <div
    className="h-full min-h-[76px] w-full rounded-lg border border-slate-200/90 bg-white"
    role="status"
    aria-busy={!offline}
    aria-label={offline ? 'Eloísa sin conexión' : 'Cargando panel de Eloísa'}
    data-testid="rayen-operations-loading"
  >
    <div className="flex h-full min-w-0 flex-col justify-between gap-1.5 px-2 py-[3px]">
      <div className="flex min-h-8 min-w-[210px] items-center pl-10">
        <div className="min-w-0 flex-1">
          <button
            disabled
            type="button"
            aria-label="Estado de conexión de Eloísa"
            className="flex min-h-6 -my-1 w-full min-w-0 items-center gap-1.5 rounded"
          >
            <span className="census-toolbar-title text-slate-700">Eloísa</span>
          </button>
          <p className="mt-0.5 text-[10px] font-medium tabular-nums text-slate-500">
            {offline ? 'Sin conexión' : 'Cargando controles…'}
          </p>
        </div>
      </div>
      <div className="flex min-w-0 items-center justify-end gap-1">
        <button
          disabled
          type="button"
          aria-label="Abrir historial de sincronización del día"
          className="relative inline-flex size-7 min-h-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500"
        >
          <History size={14} aria-hidden="true" />
        </button>
        <button
          disabled
          type="button"
          className="relative inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0 text-[10px] font-semibold text-slate-600 disabled:opacity-50"
        >
          <UsersRound size={14} aria-hidden="true" /> Dotación
        </button>
        <button
          disabled
          type="button"
          className="inline-flex h-7 w-28 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md bg-teal-700 px-1.5 py-0 text-[10px] font-semibold text-white disabled:opacity-70"
        >
          <RefreshCw size={13} strokeWidth={2.5} aria-hidden="true" /> Sincronizar
        </button>
      </div>
    </div>
  </div>
);
