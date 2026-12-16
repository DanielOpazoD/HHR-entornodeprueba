import { useMemo, useState } from 'react';
import {
  resolveRecipientEdit,
  resolveBulkRecipients,
  resolveRemoveRecipient,
  resolveSafeRecipients,
  resolveVisibleRecipients,
} from '@/features/census/email/controllers/censusEmailRecipientsController';
const MAX_VISIBLE_RECIPIENTS = 9;

interface UseCensusEmailRecipientsEditorParams {
  recipients: string[];
  onRecipientsChange: (recipients: string[]) => void;
}

export const useCensusEmailRecipientsEditor = ({
  recipients,
  onRecipientsChange,
}: UseCensusEmailRecipientsEditorParams) => {
  const safeRecipients = useMemo(() => resolveSafeRecipients(recipients), [recipients]);
  const [newRecipient, setNewRecipient] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [bulkDraft, setBulkRecipients] = useState<string | null>(null);
  const bulkRecipients = bulkDraft ?? safeRecipients.join('\n');
  const [editing, setEditing] = useState<{ index: number; value: string } | null>(null);
  const [showAllRecipients, setShowAllRecipients] = useState(false);
  const { visibleRecipients, hiddenCount } = resolveVisibleRecipients({
    recipients: safeRecipients,
    showAll: showAllRecipients,
    maxVisible: MAX_VISIBLE_RECIPIENTS,
  });

  function apply(result: ReturnType<typeof resolveRecipientEdit>) {
    if (!result.ok) {
      setError(result.error.message);
      return false;
    }
    setError(null);
    onRecipientsChange(result.value.recipients);
    return true;
  }

  function addRecipient() {
    if (apply(resolveRecipientEdit({ recipients: safeRecipients, input: newRecipient })))
      setNewRecipient('');
  }
  function saveEditedRecipient() {
    if (
      editing &&
      apply(
        resolveRecipientEdit({
          recipients: safeRecipients,
          index: editing.index,
          input: editing.value,
        })
      )
    )
      setEditing(null);
  }
  function cancelBulkEdit() {
    setBulkRecipients(null);
    setError(null);
  }
  function toggleBulkEditor() {
    setBulkRecipients(previous => (previous === null ? safeRecipients.join('\n') : null));
    setError(null);
  }
  return {
    safeRecipients,
    visibleRecipients,
    hiddenRecipientsCount: hiddenCount,
    maxVisibleRecipients: MAX_VISIBLE_RECIPIENTS,
    newRecipient,
    error,
    showBulkEditor: bulkDraft !== null,
    bulkRecipients,
    editing,
    setEditing,
    showAllRecipients,
    setNewRecipient,
    setBulkRecipients,
    addRecipient,
    toggleBulkEditor,
    saveBulkRecipients: () => {
      if (apply(resolveBulkRecipients({ rawInput: bulkRecipients }))) cancelBulkEdit();
    },
    cancelBulkEdit,
    startEditRecipient: (index: number, value: string) => {
      setEditing({ index, value });
      setError(null);
    },
    saveEditedRecipient,
    removeRecipient: (index: number) => {
      apply(resolveRemoveRecipient({ recipients: safeRecipients, index }));
    },
    toggleShowAllRecipients: () => setShowAllRecipients(previous => !previous),
  };
};
