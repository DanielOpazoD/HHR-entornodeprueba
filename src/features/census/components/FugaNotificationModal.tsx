import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BaseModal } from '@/components/shared/BaseModal';
import { MinimizedFormDock } from '@/components/shared/MinimizedFormDock';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { useUI } from '@/context/UIContext';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { MailWarning, Minus } from 'lucide-react';
import type { DischargeData } from '@/types/domain/movements';
import type { FugaSessionInvalidationReason } from '@/features/census/components/fugaNotificationHostStore';
import { useFugaNotificationModalModel } from '@/features/census/hooks/useFugaNotificationModalModel';

interface FugaNotificationModalProps {
  isOpen: boolean;
  onClose: () => void;
  dischargeItem: DischargeData;
  recordDate: string;
  nursesSignatureOverride?: string;
  invalidationReason?: FugaSessionInvalidationReason;
  minimized?: boolean;
  onMinimizedChange?: (minimized: boolean) => void;
}

export const FugaNotificationModal: React.FC<FugaNotificationModalProps> = ({
  isOpen,
  onClose,
  dischargeItem,
  recordDate,
  nursesSignatureOverride,
  invalidationReason = null,
  minimized: controlledMinimized,
  onMinimizedChange,
}) => {
  const { confirm } = useUI();
  const [uncontrolledMinimized, setUncontrolledMinimized] = useState(false);
  const confirmingCloseRef = useRef(false);

  const isControlled = controlledMinimized !== undefined;
  const minimized = isControlled ? controlledMinimized : uncontrolledMinimized;
  const setMinimized = useCallback(
    (next: boolean) => {
      if (isControlled) {
        onMinimizedChange?.(next);
      } else {
        setUncontrolledMinimized(next);
      }
    },
    [isControlled, onMinimizedChange]
  );

  const uncontrolledResetChanged = useChangedOnRender([isOpen, dischargeItem.id], 'updatesOnly');
  if (!isControlled && uncontrolledResetChanged) {
    setUncontrolledMinimized(false);
  }

  useEffect(() => {
    if (!isOpen) {
      confirmingCloseRef.current = false;
    }
  }, [isOpen]);

  const {
    isAdminUser,
    specialty,
    manualRecipients,
    testMode,
    testRecipient,
    note,
    automaticMessage,
    hasStaleSourceUpdate,
    isDirty,
    isSending,
    error,
    isPsychiatry,
    setManualRecipients,
    setTestMode,
    setTestRecipient,
    setNote,
    setAutomaticMessage,
    applyLatestAutomaticMessage,
    handleSend,
  } = useFugaNotificationModalModel({
    isOpen,
    onClose,
    dischargeItem,
    recordDate,
    nursesSignatureOverride,
    invalidationReason,
  });

  const isMinimized = isOpen && minimized;

  const handleRequestClose = useCallback(() => {
    if (isSending || confirmingCloseRef.current) return;
    if (!isDirty) {
      if (!isControlled) {
        setUncontrolledMinimized(false);
      }
      onClose();
      return;
    }

    confirmingCloseRef.current = true;
    setMinimized(false);
    void confirm({
      title: 'Cambios sin guardar',
      message:
        'Tienes cambios editados en la notificación de fuga. Si cierras ahora perderás este borrador.',
      confirmText: 'Cerrar sin guardar',
      cancelText: 'Seguir editando',
      variant: 'danger',
    })
      .then(confirmed => {
        if (confirmed) {
          onClose();
        }
      })
      .finally(() => {
        confirmingCloseRef.current = false;
      });
  }, [confirm, isControlled, isDirty, isSending, onClose, setMinimized]);

  return (
    <>
      <BaseModal
        isOpen={isOpen}
        minimized={isMinimized}
        onClose={handleRequestClose}
        title="Notificar fuga"
        icon={<MailWarning size={18} />}
        size="lg"
        dataTestId="fuga-notification-modal"
        headerActions={
          <button
            type="button"
            onClick={() => setMinimized(true)}
            disabled={isSending}
            data-testid="fuga-notification-minimize"
            aria-label="Minimizar notificación de fuga"
            title="Minimizar para seguir trabajando"
            className={buttonClassName('ghost', 'icon', 'shrink-0')}
          >
            <Minus size={16} aria-hidden="true" />
          </button>
        }
        bodyClassName="p-4 space-y-4"
      >
        <div className="space-y-3 text-sm text-slate-700">
          <p className="text-xs text-slate-600">
            Revisa y edita el mensaje automático del reporte antes de enviar. La nota complementaria
            es opcional y se agrega al final del correo.
          </p>

          {isAdminUser && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs space-y-2">
              <label className="inline-flex items-center gap-2 text-blue-900 font-semibold">
                <input
                  type="checkbox"
                  checked={testMode}
                  onChange={event => setTestMode(event.target.checked)}
                />
                Modo prueba (admin)
              </label>
              {testMode && (
                <>
                  <label className="block">
                    <span className="text-xs font-semibold text-blue-900">Correo de prueba</span>
                    <input
                      type="email"
                      value={testRecipient}
                      onChange={event => setTestRecipient(event.target.value)}
                      placeholder="correo.prueba@hospital.cl"
                      className="mt-1 w-full rounded-lg border border-blue-300 px-3 py-2 text-xs"
                    />
                  </label>
                  <p className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 font-semibold text-amber-800">
                    Estás enviando en modo prueba
                  </p>
                </>
              )}
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
            <p>
              <span className="font-semibold">Paciente:</span> {dischargeItem.patientName}
            </p>
            <p>
              <span className="font-semibold">RUT:</span> {dischargeItem.rut}
            </p>
            <p>
              <span className="font-semibold">Hora fuga:</span> {dischargeItem.time}
            </p>
            <p>
              <span className="font-semibold">Especialidad:</span>{' '}
              {String(specialty || 'No definida')}
            </p>
          </div>

          {isPsychiatry && !(isAdminUser && testMode) ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs">
              <p className="font-semibold text-emerald-700">
                Destinatarios automáticos Psiquiatría
              </p>
              <p className="mt-1 text-emerald-800">
                El envío usará la lista automática configurada para Psiquiatría en el backend.
              </p>
            </div>
          ) : !(isAdminUser && testMode) ? (
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Correos destinatarios</span>
              <textarea
                value={manualRecipients}
                onChange={event => setManualRecipients(event.target.value)}
                placeholder="ejemplo1@hospital.cl; ejemplo2@hospital.cl"
                rows={3}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </label>
          ) : null}

          {invalidationReason && (
            <div
              role="alert"
              data-testid="fuga-invalidated-warning"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800"
            >
              {invalidationReason === 'deleted'
                ? 'Este egreso fue eliminado del censo. El envío quedó bloqueado; puedes copiar tu borrador y cerrar este formulario.'
                : 'Este egreso ya no está registrado como Fuga en el censo. El envío quedó bloqueado.'}
            </div>
          )}

          {hasStaleSourceUpdate && (
            <div
              role="status"
              data-testid="fuga-source-updated-warning"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
            >
              <span>
                Los datos del egreso cambiaron en el censo mientras redactabas. Revisa tu texto o
                actualiza el mensaje automático.
              </span>
              <button
                type="button"
                onClick={applyLatestAutomaticMessage}
                className="shrink-0 rounded-md border border-amber-300 bg-white px-2.5 py-1 font-semibold text-amber-900 hover:bg-amber-100"
              >
                Actualizar mensaje
              </button>
            </div>
          )}

          <label className="block">
            <span className="text-xs font-semibold text-slate-700">
              Mensaje automático (editable)
            </span>
            <textarea
              value={automaticMessage}
              onChange={event => setAutomaticMessage(event.target.value)}
              rows={8}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-slate-700">
              Nota complementaria (opcional)
            </span>
            <textarea
              value={note}
              onChange={event => setNote(event.target.value)}
              placeholder="Agregar antecedentes clínicos o contextuales…"
              rows={4}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </label>

          {error && <p className="text-xs text-red-600 font-medium">{error}</p>}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={handleRequestClose}
              disabled={isSending}
              className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleSend}
              disabled={isSending || Boolean(invalidationReason)}
              className="px-3 py-1.5 text-xs rounded-lg bg-primary text-white hover:bg-primary-hover disabled:opacity-50"
            >
              {isSending ? 'Enviando…' : 'Enviar notificación'}
            </button>
          </div>
        </div>
      </BaseModal>
      {isMinimized && (
        <MinimizedFormDock
          title="Notificar fuga"
          subtitle={dischargeItem.patientName}
          dirty={isDirty}
          onRestore={() => setMinimized(false)}
          onClose={handleRequestClose}
          testId="fuga-notification-minimized-dock"
        />
      )}
    </>
  );
};
