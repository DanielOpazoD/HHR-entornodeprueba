import React, { useMemo } from 'react';
import { Mail } from 'lucide-react';
import { buildCensusEmailBody } from '@/constants/email';
import { BaseModal } from '@/components/shared/BaseModal';
import { useCensusEmailRecipientsEditor } from '@/features/census/hooks/useCensusEmailRecipientsEditor';
import { CensusEmailRecipientsSection } from '@/features/census/components/email-config/CensusEmailRecipientsSection';
import { CensusEmailMessageSection } from '@/features/census/components/email-config/CensusEmailMessageSection';
import { CensusEmailTestModeSection } from '@/features/census/components/email-config/CensusEmailTestModeSection';
import {
  areGlobalEmailRecipientsEqual,
  type GlobalEmailRecipientList,
  type RecipientReview,
} from '@/services/email/emailRecipientListSupport';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onKeepLocal?: () => void;
  recipients: string[];
  onRecipientsChange: (recipients: string[]) => void;
  recipientLists: GlobalEmailRecipientList[];
  activeRecipientListId: string;
  onActiveRecipientListChange: (listId: string) => void;
  onCreateRecipientList: (name: string) => Promise<void>;
  onRenameRecipientList: (name: string) => Promise<void>;
  onDeleteRecipientList: (listId: string) => Promise<void>;
  recipientsSource: 'firebase' | 'local' | 'default';
  isRecipientsSyncing: boolean;
  recipientsSyncError: string | null;
  recipientReview?: RecipientReview;
  message: string;
  onMessageChange: (message: string) => void;
  onResetMessage?: () => void;
  date: string;
  nursesSignature?: string;
  isAdminUser: boolean;
  testModeEnabled: boolean;
  onTestModeChange: (enabled: boolean) => void;
  testRecipient: string;
  onTestRecipientChange: (value: string) => void;
}

export const CensusEmailConfigModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onKeepLocal,
  recipients,
  onRecipientsChange,
  recipientLists,
  activeRecipientListId,
  onActiveRecipientListChange,
  onCreateRecipientList,
  onRenameRecipientList,
  onDeleteRecipientList,
  recipientsSource,
  isRecipientsSyncing,
  recipientsSyncError,
  recipientReview,
  message,
  onMessageChange,
  onResetMessage,
  date,
  nursesSignature,
  isAdminUser,
  testModeEnabled,
  onTestModeChange,
  testRecipient,
  onTestRecipientChange,
}) => {
  const {
    safeRecipients,
    visibleRecipients,
    hiddenRecipientsCount,
    maxVisibleRecipients,
    newRecipient,
    error,
    showBulkEditor,
    bulkRecipients,
    editingIndex,
    editingValue,
    showAllRecipients,
    setNewRecipient,
    setBulkRecipients,
    setEditingValue,
    addRecipient,
    toggleBulkEditor,
    saveBulkRecipients,
    cancelBulkEdit,
    startEditRecipient,
    saveEditedRecipient,
    cancelEditRecipient,
    removeRecipient,
    toggleShowAllRecipients,
  } = useCensusEmailRecipientsEditor({
    isOpen,
    recipients,
    onRecipientsChange,
  });

  const defaultMessage = useMemo(
    () => buildCensusEmailBody(date, nursesSignature),
    [date, nursesSignature]
  );

  const handleResetMessage = () => {
    if (onResetMessage) {
      onResetMessage();
      return;
    }

    onMessageChange(defaultMessage);
  };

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
      title={
        <div>
          <span className="block text-lg font-bold text-slate-800">Envío de Correo</span>
          <p className="text-xs text-slate-500 font-medium">
            Personaliza destinatarios y el mensaje antes de enviar el censo.
          </p>
        </div>
      }
      icon={<Mail size={20} />}
      size="5xl"
      headerIconColor="text-blue-600"
      scrollableBody={false}
      bodyClassName="p-4 space-y-3"
      className="max-w-[88vw]"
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
                    className="font-semibold underline"
                    onClick={() => recipientReview.resolve(false)}
                  >
                    {recipientReview.shared ? 'Usar lista vigente' : 'Descartar borrador'}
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
                canManageGlobalRecipientLists={isAdminUser}
                safeRecipients={safeRecipients}
                visibleRecipients={visibleRecipients}
                hiddenRecipientsCount={hiddenRecipientsCount}
                maxVisibleRecipients={maxVisibleRecipients}
                showAllRecipients={showAllRecipients}
                showBulkEditor={showBulkEditor}
                recipientLists={recipientLists}
                activeRecipientListId={activeRecipientListId}
                onActiveRecipientListChange={onActiveRecipientListChange}
                onCreateRecipientList={onCreateRecipientList}
                onRenameRecipientList={onRenameRecipientList}
                onDeleteRecipientList={onDeleteRecipientList}
                recipientsSource={recipientsSource}
                isRecipientsSyncing={isRecipientsSyncing}
                recipientsSyncError={recipientReview ? 'Borrador sin guardar' : recipientsSyncError}
                bulkRecipients={bulkRecipients}
                newRecipient={newRecipient}
                editingIndex={editingIndex}
                editingValue={editingValue}
                error={error}
                onToggleShowAllRecipients={toggleShowAllRecipients}
                onToggleBulkEditor={toggleBulkEditor}
                onBulkRecipientsChange={setBulkRecipients}
                onBulkCancel={cancelBulkEdit}
                onBulkSave={saveBulkRecipients}
                onNewRecipientChange={setNewRecipient}
                onAddRecipient={addRecipient}
                onStartEditRecipient={startEditRecipient}
                onEditingValueChange={setEditingValue}
                onSaveEditedRecipient={saveEditedRecipient}
                onCancelEditRecipient={cancelEditRecipient}
                onRemoveRecipient={removeRecipient}
              />

              <CensusEmailTestModeSection
                isAdminUser={isAdminUser}
                testModeEnabled={testModeEnabled}
                onTestModeChange={onTestModeChange}
                testRecipient={testRecipient}
                onTestRecipientChange={onTestRecipientChange}
              />
            </fieldset>
          </div>

          <div className="flex flex-col h-full">
            <CensusEmailMessageSection
              message={message}
              onMessageChange={onMessageChange}
              onResetMessage={handleResetMessage}
            />
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-100 pt-2">
          {!recipientReview && retry && !isRecipientsSyncing && (
            <button
              type="button"
              onClick={onKeepLocal}
              className="mr-3 text-xs font-medium text-slate-600"
            >
              Cerrar con copia local
            </button>
          )}
          <button
            onClick={recipientReview ? onKeepLocal : onClose}
            className="px-5 py-1.5 rounded-xl bg-slate-900 text-white text-[11px] font-bold hover:bg-black transition-all active:scale-95 shadow-md shadow-slate-200"
          >
            {recipientReview
              ? 'Cerrar con borrador'
              : isRecipientsSyncing
                ? 'Guardando…'
                : retry
                  ? 'Reintentar y cerrar'
                  : 'Confirmar y Cerrar'}
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
