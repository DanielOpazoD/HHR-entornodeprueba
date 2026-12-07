import { useCallback } from 'react';
import PasswordInput from '@/components/ui/PasswordInput';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';
import { NURSING_PASSWORD_HINT } from '@/services/auth/nursingPasswordPolicy';
import { useNursingPasswordChange } from '@/hooks/useNursingPasswordChange';
import { createPortal } from 'react-dom';

export default function NursingPasswordDialog({ onClose }: { onClose: () => void }) {
  const {
    currentPassword,
    setCurrentPassword,
    password,
    setPassword,
    confirmation,
    setConfirmation,
    busy,
    message,
    submit,
  } = useNursingPasswordChange();
  const handleSafeClose = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  const { modalRef } = useBaseModalLifecycle({ isOpen: true, onClose: handleSafeClose });

  // The navbar's transform would make `fixed` relative to the bar, cutting the dialog off.
  return createPortal(
    <div
      ref={modalRef}
      tabIndex={-1}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4 focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="private-password-title"
      onMouseDown={event => {
        if (event.target === event.currentTarget) handleSafeClose();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          handleSafeClose();
        }
      }}
    >
      <form
        onSubmit={submit}
        className="w-full max-w-md space-y-4 rounded-xl bg-white p-6 text-slate-900"
      >
        <h2 id="private-password-title" className="text-lg font-semibold">
          Cambiar mi clave
        </h2>
        <p className="text-sm">Sólo tú conoces tu clave. El cambio cerrará tus otras sesiones.</p>
        <p className="text-sm">{NURSING_PASSWORD_HINT}</p>
        <label className="block">
          Clave actual
          <PasswordInput
            autoFocus
            autoComplete="current-password"
            value={currentPassword}
            onChange={e => setCurrentPassword(e.target.value)}
            required
            maxLength={128}
            className="block w-full rounded border p-2"
            disabled={busy}
          />
        </label>
        <label className="block">
          Nueva clave
          <PasswordInput
            autoComplete="new-password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
            minLength={6}
            maxLength={128}
            className="block w-full rounded border p-2"
            disabled={busy}
          />
        </label>
        <label className="block">
          Repite la nueva clave
          <PasswordInput
            autoComplete="new-password"
            value={confirmation}
            onChange={e => setConfirmation(e.target.value)}
            required
            minLength={6}
            maxLength={128}
            className="block w-full rounded border p-2"
            disabled={busy}
          />
        </label>
        {message && <p role="status">{message}</p>}
        <div className="flex justify-end gap-3">
          <button type="button" disabled={busy} onClick={onClose}>
            Cerrar
          </button>
          <button disabled={busy} className="rounded bg-sky-700 px-4 py-2 text-white">
            {busy ? 'Cambiando…' : 'Cambiar clave'}
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
}
