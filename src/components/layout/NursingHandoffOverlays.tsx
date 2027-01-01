import { useLayoutEffect, useRef, useState } from 'react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import {
  useRetainedNursingHandoffOwners,
  type NursingLogoutPrompt,
} from '@/hooks/useNursingHandoffLogout';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

export const NursingHandoffLogoutDialog = ({ choose }: NursingLogoutPrompt) => {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="unsent-nursing-title"
      onCancel={event => {
        event.preventDefault();
        choose('cancel');
      }}
      className="max-w-md rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-lg backdrop:bg-slate-900/35"
    >
      <h2 id="unsent-nursing-title" className="text-sm font-semibold text-slate-900">
        Entrega de turno sin enviar
      </h2>
      <p className="my-3 text-xs leading-relaxed text-slate-600">
        La entrega de enfermería sigue en este equipo y aún no se confirmó su envío.
      </p>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={() => choose('cancel')}
          className={buttonClassName('ghost', 'sm')}
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={() => choose('leave')}
          className={buttonClassName(
            'outline',
            'sm',
            'border-amber-200 text-amber-800 hover:border-amber-300 hover:bg-amber-50'
          )}
        >
          Salir igual (queda guardado en este equipo)
        </button>
        <button
          type="button"
          onClick={() => choose('retry')}
          className={buttonClassName('primary', 'sm')}
          autoFocus
        >
          Reintentar
        </button>
      </div>
    </dialog>
  );
};

export const NursingHandoffSessionNotice = ({ uid }: { uid: string }) => {
  const owners = useRetainedNursingHandoffOwners(uid);
  const [dismissed, setDismissed] = useState(false);
  if (!owners.length || dismissed) return null;
  return (
    <div
      role="status"
      style={{ zIndex: LAYER_Z_INDEX.pageNotice }}
      className="fixed bottom-4 right-4 max-w-sm rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-slate-800 shadow-md"
    >
      Hay una entrega de turno de {owners.join(', ')} sin enviar en este equipo.
      <button
        type="button"
        aria-label="Cerrar aviso de entrega pendiente"
        onClick={() => setDismissed(true)}
        className="ml-3 underline"
      >
        Cerrar
      </button>
    </div>
  );
};
