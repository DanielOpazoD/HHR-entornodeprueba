import { useCallback, useMemo, useState } from 'react';
import {
  resolveAddRecipient,
  resolveBulkRecipients,
  resolveRemoveRecipient,
  resolveSafeRecipients,
  resolveUpdateRecipient,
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
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [showAllRecipients, setShowAllRecipients] = useState(false);
  const addRecipient = useCallback(() => {
    const resolution = resolveAddRecipient({
      recipients: safeRecipients,
      input: newRecipient,
    });

    if (!resolution.ok) {
      setError(resolution.error.message);
      return;
    }

    onRecipientsChange(resolution.value.recipients);
    setNewRecipient('');
    setError(null);
  }, [newRecipient, onRecipientsChange, safeRecipients]);

  const toggleBulkEditor = useCallback(() => {
    setBulkRecipients(previous => (previous === null ? safeRecipients.join('\n') : null));
    setError(null);
  }, [safeRecipients]);

  const saveBulkRecipients = useCallback(() => {
    const resolution = resolveBulkRecipients({
      rawInput: bulkRecipients,
    });

    if (!resolution.ok) {
      setError(resolution.error.message);
      return;
    }

    onRecipientsChange(resolution.value.recipients);
    setBulkRecipients(null);
    setError(null);
  }, [bulkRecipients, onRecipientsChange]);

  const cancelBulkEdit = useCallback(() => {
    setBulkRecipients(null);
    setError(null);
  }, []);

  const startEditRecipient = useCallback(
    (index: number) => {
      const recipient = safeRecipients[index];
      if (recipient === undefined) {
        return;
      }

      setEditingIndex(index);
      setEditingValue(recipient);
      setError(null);
    },
    [safeRecipients]
  );

  const saveEditedRecipient = useCallback(() => {
    if (editingIndex === null) {
      return;
    }

    const resolution = resolveUpdateRecipient({
      recipients: safeRecipients,
      index: editingIndex,
      input: editingValue,
    });

    if (!resolution.ok) {
      setError(resolution.error.message);
      return;
    }

    onRecipientsChange(resolution.value.recipients);
    setEditingIndex(null);
    setEditingValue('');
    setError(null);
  }, [editingIndex, editingValue, onRecipientsChange, safeRecipients]);

  const cancelEditRecipient = useCallback(() => {
    setEditingIndex(null);
    setEditingValue('');
  }, []);

  const removeRecipient = useCallback(
    (index: number) => {
      const resolution = resolveRemoveRecipient({
        recipients: safeRecipients,
        index,
      });

      if (!resolution.ok) {
        setError(resolution.error.message);
        return;
      }

      onRecipientsChange(resolution.value.recipients);
    },
    [onRecipientsChange, safeRecipients]
  );

  const toggleShowAllRecipients = useCallback(() => {
    setShowAllRecipients(previous => !previous);
  }, []);

  const { visibleRecipients, hiddenCount } = useMemo(
    () =>
      resolveVisibleRecipients({
        recipients: safeRecipients,
        showAll: showAllRecipients,
        maxVisible: MAX_VISIBLE_RECIPIENTS,
      }),
    [safeRecipients, showAllRecipients]
  );

  return {
    safeRecipients,
    visibleRecipients,
    hiddenRecipientsCount: hiddenCount,
    maxVisibleRecipients: MAX_VISIBLE_RECIPIENTS,
    newRecipient,
    error,
    showBulkEditor: bulkDraft !== null,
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
  };
};
