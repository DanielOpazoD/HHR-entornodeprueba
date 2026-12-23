import { ModalFooter } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import PasswordInput from '@/components/ui/PasswordInput';
import type { useNursingPasswordChange } from '@/hooks/useNursingPasswordChange';
import { NURSING_PASSWORD_HINT } from '@/services/auth/nursingPasswordPolicy';

export type NursingPasswordForm = ReturnType<typeof useNursingPasswordChange>;

const LABEL_CLASS = 'block space-y-1 text-xs font-medium text-slate-700';

/**
 * Change of a private nursing password. The form state lives in «Mi cuenta», which also holds
 * the dialog open while the change is in flight. Enter submits the native form.
 */
export function NursingPasswordPanel({
  form,
  onClose,
}: {
  form: NursingPasswordForm;
  onClose: () => void;
}) {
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
  } = form;

  return (
    <form onSubmit={submit} aria-busy={busy} className="space-y-3">
      <p className="text-xs leading-relaxed text-slate-600">
        Sólo tú conoces tu clave. El cambio cerrará tus otras sesiones. {NURSING_PASSWORD_HINT}
      </p>
      <label className={LABEL_CLASS}>
        <span>Clave actual</span>
        <PasswordInput
          autoFocus
          autoComplete="current-password"
          value={currentPassword}
          onChange={e => setCurrentPassword(e.target.value)}
          required
          maxLength={128}
          className="hhr-field"
          disabled={busy}
        />
      </label>
      <label className={LABEL_CLASS}>
        <span>Nueva clave</span>
        <PasswordInput
          autoComplete="new-password"
          value={password}
          onChange={e => setPassword(e.target.value)}
          required
          minLength={6}
          maxLength={128}
          className="hhr-field"
          disabled={busy}
        />
      </label>
      <label className={LABEL_CLASS}>
        <span>Repite la nueva clave</span>
        <PasswordInput
          autoComplete="new-password"
          value={confirmation}
          onChange={e => setConfirmation(e.target.value)}
          required
          minLength={6}
          maxLength={128}
          className="hhr-field"
          disabled={busy}
        />
      </label>
      {message && (
        <p
          role="status"
          className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
        >
          {message}
        </p>
      )}
      <ModalFooter onCancel={onClose} cancelLabel="Cerrar" cancelDisabled={busy}>
        <button type="submit" disabled={busy} className={buttonClassName('primary')}>
          {busy ? 'Cambiando…' : 'Cambiar clave'}
        </button>
      </ModalFooter>
    </form>
  );
}
