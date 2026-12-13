import React, { useId, useState } from 'react';
import { Pencil, Plus, Settings2, Trash2, Users, X } from 'lucide-react';
import { ModalSection } from '@/components/shared/BaseModal';
import { useCensusEmailRecipientsEditor } from '@/features/census/hooks/useCensusEmailRecipientsEditor';
import {
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
  type GlobalEmailRecipientList,
} from '@/services/email/emailRecipientListSupport';

interface CensusEmailRecipientsSectionProps {
  canManageGlobalRecipientLists?: boolean;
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
}

export const CensusEmailRecipientsSection: React.FC<CensusEmailRecipientsSectionProps> = ({
  canManageGlobalRecipientLists = true,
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
    recipients,
    onRecipientsChange,
  });

  const listSelectId = useId();
  const activeRecipientList = recipientLists.find(list => list.id === activeRecipientListId);
  const [listDraft, setListDraft] = useState<{ action: 'rename' | 'create'; name: string } | null>(
    null
  );
  const renaming = listDraft?.action === 'rename';

  return (
    <ModalSection
      title="Destinatarios"
      icon={<Users size={15} className="text-teal-700" />}
      variant="info"
      className="p-3"
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-600">
        <span>
          {recipientsSource === 'firebase'
            ? 'Lista compartida'
            : recipientsSource === 'local'
              ? 'Copia local'
              : 'Destinatarios predeterminados'}
        </span>
        {!canManageGlobalRecipientLists && (
          <span>· Solo administración puede editar la lista compartida.</span>
        )}
        <span role="status" className={recipientsSyncError ? 'text-amber-800' : 'text-teal-700'}>
          {recipientsSyncError || (isRecipientsSyncing && 'Sincronizando cambios…')}
        </span>
      </div>

      <div className="space-y-2 mb-2 pb-2 border-b border-slate-100">
        <div className="space-y-1">
          <label htmlFor={listSelectId} className="text-[10px] font-semibold text-slate-700">
            Lista activa
          </label>
          <select
            id={listSelectId}
            disabled={!recipientLists.length}
            value={activeRecipientListId}
            onChange={event => onActiveRecipientListChange(event.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-700 focus:outline-none focus:ring-2 focus:border-teal-600 focus:ring-teal-600/30"
          >
            {!recipientLists.length && (
              <option value={activeRecipientListId}>Sin listas disponibles</option>
            )}
            {recipientLists.map(list => (
              <option key={list.id} value={list.id}>
                {list.name}
              </option>
            ))}
          </select>
        </div>

        {canManageGlobalRecipientLists && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={
                !activeRecipientList ||
                activeRecipientListId === CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id
              }
              aria-expanded={renaming}
              onClick={() =>
                setListDraft(
                  renaming ? null : { action: 'rename', name: activeRecipientList?.name ?? '' }
                )
              }
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              <Settings2 size={12} />
              Renombrar
            </button>
            <button
              type="button"
              aria-expanded={listDraft?.action === 'create'}
              onClick={() =>
                setListDraft(listDraft?.action === 'create' ? null : { action: 'create', name: '' })
              }
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"
            >
              <Plus size={12} />
              Crear lista
            </button>
            <button
              type="button"
              onClick={() => void onDeleteRecipientList(activeRecipientListId)}
              disabled={!activeRecipientList || recipientLists.length <= 1}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-[10px] font-semibold text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 size={12} />
              Eliminar
            </button>
          </div>
        )}

        {canManageGlobalRecipientLists && listDraft && (
          <div className="grid grid-cols-[1fr_auto] gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-2">
            <input
              type="text"
              value={listDraft.name}
              onChange={event => setListDraft({ ...listDraft, name: event.target.value })}
              placeholder={renaming ? 'Nombre de la lista' : 'Nueva lista de correos'}
              className="rounded-md border border-slate-200 px-2.5 py-1.5 text-[11px] focus:outline-none focus:ring-2 focus:border-teal-600 focus:ring-teal-600/30"
            />
            <button
              type="button"
              disabled={!listDraft.name.trim()}
              onClick={() =>
                void (renaming ? onRenameRecipientList : onCreateRecipientList)(listDraft.name)
              }
              className="inline-flex items-center justify-center gap-1 rounded-md bg-teal-700 px-2.5 py-1.5 text-[10px] font-semibold text-white hover:bg-teal-800"
            >
              {renaming ? <Pencil size={11} /> : <Plus size={11} />}
              {renaming ? 'Guardar' : 'Crear'}
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between mb-1.5">
        <div className="flex items-center gap-3">
          {safeRecipients.length > maxVisibleRecipients && !showBulkEditor && (
            <button
              onClick={toggleShowAllRecipients}
              className="text-[10px] font-semibold text-teal-700 hover:text-teal-900 underline underline-offset-2"
            >
              {showAllRecipients ? 'Ocultar lista' : `Mostrar todos (${safeRecipients.length})`}
            </button>
          )}
          {canManageGlobalRecipientLists && (
            <button
              onClick={toggleBulkEditor}
              className="text-[10px] font-semibold text-slate-500 hover:text-slate-800"
            >
              {showBulkEditor ? '← Edición individual' : 'Edición masiva'}
            </button>
          )}
        </div>
      </div>

      {canManageGlobalRecipientLists && showBulkEditor ? (
        <div className="space-y-1.5">
          <textarea
            value={bulkRecipients}
            onChange={event => setBulkRecipients(event.target.value)}
            rows={3}
            className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-[11px] focus:outline-none focus:ring-2 focus:border-teal-600 focus:ring-teal-600/30 bg-white"
            placeholder="ejemplo1@hospital.cl&#10;ejemplo2@hospital.cl"
          />
          <div className="flex gap-2 justify-end">
            <button
              onClick={cancelBulkEdit}
              className="px-2 py-1 rounded-lg border border-slate-200 text-slate-600 text-[10px] font-semibold hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              onClick={saveBulkRecipients}
              className="px-2.5 py-1 rounded-md bg-teal-600 hover:bg-teal-700 text-white text-[10px] font-semibold"
            >
              Guardar
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1 min-h-[34px] p-1.5 bg-slate-50/50 rounded-lg border border-slate-100">
            {safeRecipients.length === 0 && (
              <p className="text-[10px] text-slate-400 italic px-2 py-1">
                No hay destinatarios configurados.
              </p>
            )}
            {visibleRecipients.map((email, index) => (
              <div
                key={`${email}-${index}`}
                className="flex items-center gap-1 bg-white border border-slate-200 rounded-full pl-2 pr-1 py-0.5 text-[10px] font-medium text-slate-700"
              >
                {canManageGlobalRecipientLists && editingIndex === index ? (
                  <input
                    type="email"
                    value={editingValue}
                    onChange={event => setEditingValue(event.target.value)}
                    onBlur={saveEditedRecipient}
                    onKeyDown={event => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        saveEditedRecipient();
                      }
                      if (event.key === 'Escape') {
                        event.stopPropagation();
                        event.preventDefault();
                        cancelEditRecipient();
                      }
                    }}
                    autoFocus
                    className="text-[10px] px-1 py-0 border-none focus:ring-0 bg-transparent w-full font-medium"
                  />
                ) : canManageGlobalRecipientLists ? (
                  <button
                    type="button"
                    onClick={() => startEditRecipient(index)}
                    className="text-left focus:outline-none hover:text-teal-700 transition-colors truncate max-w-[108px]"
                    title={email}
                  >
                    {email}
                  </button>
                ) : (
                  <span className="truncate max-w-[140px] pr-1" title={email}>
                    {email}
                  </span>
                )}
                {canManageGlobalRecipientLists && (
                  <button
                    onClick={() => removeRecipient(index)}
                    className="p-0.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-all"
                    aria-label={`Eliminar ${email}`}
                  >
                    <X size={9} />
                  </button>
                )}
              </div>
            ))}
            {hiddenRecipientsCount > 0 && (
              <div className="text-[9px] text-slate-400 px-2 py-1 font-bold italic self-center">
                + {hiddenRecipientsCount}
              </div>
            )}
          </div>

          {canManageGlobalRecipientLists && (
            <div className="relative">
              <input
                type="email"
                placeholder="Agregar correo…"
                value={newRecipient}
                onChange={event => setNewRecipient(event.target.value)}
                onKeyDown={event => event.key === 'Enter' && addRecipient()}
                className="w-full border border-slate-200 rounded-lg pl-3 pr-9 py-1.5 text-[11px] focus:outline-none focus:ring-2 focus:border-teal-600 focus:ring-teal-600/30 bg-white"
              />
              <button
                aria-label="Agregar correo"
                onClick={addRecipient}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 bg-teal-50 text-teal-700 rounded-md hover:bg-teal-100 transition-all"
              >
                <Plus size={12} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}
      {error && <p className="text-[11px] text-red-700 mt-1 font-medium px-1">✕ {error}</p>}
    </ModalSection>
  );
};
