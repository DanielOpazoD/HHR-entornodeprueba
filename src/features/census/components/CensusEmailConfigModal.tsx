import React from 'react';
import { Mail, MessageSquare, RefreshCw } from 'lucide-react';
import { buildCensusEmailBody } from '@/constants/email';
import { BaseModal, ModalFooter, ModalSection } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { CensusEmailRecipientsSection } from '@/features/census/components/email-config/CensusEmailRecipientsSection';
import { CensusEmailTestModeSection } from '@/features/census/components/email-config/CensusEmailTestModeSection';
import { areGlobalEmailRecipientsEqual } from '@/features/census/email/services/emailRecipientListSupport';

import type { CensusEmailRecipients, UseCensusEmailReturn } from '@/context/CensusContext';

type Props = CensusEmailRecipients &
  React.ComponentProps<typeof CensusEmailTestModeSection> &
  Pick<UseCensusEmailReturn, 'message' | 'onMessageChange'> & {
    isOpen: boolean;
    onClose: () => void;
    onKeepLocal?: () => void;
    onResetMessage?: () => void;
    date: string;
    nursesSignature?: string;
  };

export const CensusEmailConfigModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onKeepLocal,
  recipientReview,
  message,
  onMessageChange,
  onResetMessage,
  date,
  nursesSignature,
  isAdminUser,
  testModeEnabled,
  setTestModeEnabled,
  testRecipient,
  setTestRecipient,
  ...recipientProps
}) => {
  const {
    recipients,
    recipientLists,
    activeRecipientListId,
    isRecipientsSyncing,
    recipientsSyncError,
  } = recipientProps;
  const handleResetMessage =
    onResetMessage ?? (() => onMessageChange(buildCensusEmailBody(date, nursesSignature)));

  const activeList = recipientLists.find(list => list.id === activeRecipientListId);
  const retry =
    isAdminUser &&
    recipientsSyncError &&
    onKeepLocal &&
    activeList &&
    !areGlobalEmailRecipientsEqual(recipients, activeList.recipients);
  return (
    <BaseModal
      isOpen={isOpen}
      onClose={recipientReview && onKeepLocal ? onKeepLocal : onClose}
      title="Envío del censo"
      icon={<Mail size={17} />}
      size="3xl"
      headerIconColor="text-teal-700"
      bodyClassName="p-4 space-y-3"
    >
      <div className="space-y-3">
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] gap-3">
          <div className="min-w-0 space-y-2">
            {recipientReview && (
              <section
                role="alert"
                className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-slate-800"
              >
                <strong>
                  {recipientReview.shared
                    ? 'La lista compartida cambió'
                    : 'La lista fue eliminada en otro equipo'}
                </strong>
                {recipientReview.shared && (
                  <div className="max-h-32 space-y-1 overflow-auto break-words">
                    <p>
                      Vigente · {recipientReview.shared.name} ·{' '}
                      {recipientReview.shared.recipients.join(', ') || 'Sin destinatarios'}
                    </p>
                    {recipientReview.added.length > 0 && (
                      <p>Agregar · {recipientReview.added.join(', ')}</p>
                    )}
                    {recipientReview.removed.length > 0 && (
                      <p>Quitar · {recipientReview.removed.join(', ')}</p>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    className="font-semibold text-slate-700 hover:underline"
                    onClick={() => recipientReview.resolve(false)}
                  >
                    {recipientReview.shared
                      ? 'Usar lista vigente'
                      : recipientReview.fallbackName
                        ? 'Usar lista «' + recipientReview.fallbackName + '»'
                        : 'Descartar borrador'}
                  </button>
                  {recipientReview.shared &&
                    recipientReview.added.length + recipientReview.removed.length > 0 && (
                      <button
                        type="button"
                        className="rounded-md bg-teal-700 px-3 py-1.5 font-semibold text-white"
                        onClick={() => recipientReview.resolve(true)}
                      >
                        Aplicar estos cambios
                      </button>
                    )}
                </div>
              </section>
            )}
            <fieldset
              disabled={isRecipientsSyncing || !!recipientReview}
              className="min-w-0 space-y-3"
            >
              <CensusEmailRecipientsSection
                {...recipientProps}
                canManageGlobalRecipientLists={isAdminUser}
                activeRecipientList={activeList}
                key={`${activeRecipientListId}:${recipientReview ? 'review' : 'edit'}`}
                recipientsSyncError={recipientReview ? 'Borrador sin guardar' : recipientsSyncError}
              />

              <CensusEmailTestModeSection
                isAdminUser={isAdminUser}
                testModeEnabled={testModeEnabled}
                setTestModeEnabled={setTestModeEnabled}
                testRecipient={testRecipient}
                setTestRecipient={setTestRecipient}
              />
            </fieldset>
          </div>

          <div className="flex flex-col h-full">
            <ModalSection
              title="Mensaje"
              icon={<MessageSquare size={16} className="text-teal-700" />}
              className="flex-1 flex flex-col p-3"
            >
              <div className="flex-1 flex flex-col space-y-1.5">
                <textarea
                  aria-label="Mensaje del correo"
                  value={message}
                  onChange={event => onMessageChange(event.target.value)}
                  rows={8}
                  className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-[11px] bg-white flex-1 min-h-[150px] lg:min-h-[210px]"
                  placeholder="Escribe el mensaje aquí…"
                />
                <div className="flex justify-end pt-0.5">
                  <button
                    onClick={handleResetMessage}
                    className="flex items-center gap-1 text-[11px] text-teal-700 hover:text-teal-900 font-semibold transition-colors"
                  >
                    <RefreshCw size={10} /> Restablecer
                  </button>
                </div>
              </div>
            </ModalSection>
          </div>
        </div>

        <ModalFooter
          start={
            !recipientReview && retry && !isRecipientsSyncing ? (
              <button
                type="button"
                onClick={onKeepLocal}
                className={buttonClassName('ghost', 'sm')}
              >
                Cerrar con copia local
              </button>
            ) : undefined
          }
          className="pt-2.5"
        >
          <button
            type="button"
            onClick={recipientReview ? onKeepLocal : onClose}
            className={buttonClassName('primary', 'sm')}
          >
            {recipientReview
              ? 'Cerrar con borrador'
              : isRecipientsSyncing
                ? 'Guardando…'
                : retry
                  ? 'Reintentar y cerrar'
                  : 'Confirmar y cerrar'}
          </button>
        </ModalFooter>
      </div>
    </BaseModal>
  );
};
