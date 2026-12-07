import { useCallback, useEffect, useMemo } from 'react';
import type { GlobalEmailRecipientList } from '@/services/email/emailRecipientListService';
import type { CensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailBrowserRuntimeController';
import type { RecipientRuntimeMutationSpec } from '@/features/census/email/controllers/censusEmailRecipientMutationActionController';
import {
  resolveRecipientMutationFailureMessage,
  resolveRecipientSelectionRuntimeState,
} from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import {
  withRecipientListUseCases,
  type RecipientUseCaseResult,
} from '@/features/census/email/controllers/censusEmailRecipientUseCaseLoader';
import { useCensusEmailRecipientBootstrapEffect } from '@/features/census/email/hooks/useCensusEmailRecipientBootstrapEffect';
import { useCensusEmailRecipientDeferredSyncEffect } from '@/features/census/email/hooks/useCensusEmailRecipientDeferredSyncEffect';
import { useCensusEmailRecipientMutationActions } from '@/features/census/email/hooks/useCensusEmailRecipientMutationActions';
import { useCensusEmailRecipientRuntimeState } from '@/features/census/email/hooks/useCensusEmailRecipientRuntimeState';
import { saveSetting } from '@/services/storage/indexeddb/indexedDbSettingsService';

const ACTIVE_LIST_STORAGE_KEY = 'censusEmailActiveRecipientListId';
const RECIPIENTS_STORAGE_KEY = 'censusEmailRecipients';

export interface UseCensusEmailRecipientListsParams {
  canManageGlobalRecipientLists: boolean;
  browserRuntime: CensusEmailBrowserRuntime;
  bootstrapEnabled: boolean;
  enabled: boolean;
  user: { uid?: string; email?: string | null } | null;
}

export interface UseCensusEmailRecipientListsReturn {
  recipients: string[];
  setRecipients: (recipients: string[]) => void;
  recipientLists: GlobalEmailRecipientList[];
  activeRecipientListId: string;
  setActiveRecipientListId: (listId: string) => void;
  createRecipientList: (name: string) => Promise<void>;
  renameActiveRecipientList: (name: string) => Promise<void>;
  deleteRecipientList: (listId: string) => Promise<void>;
  recipientsSource: 'firebase' | 'local' | 'default';
  isRecipientsSyncing: boolean;
  recipientsSyncError: string | null;
}

interface UseCensusEmailRecipientPersistenceEffectParams {
  activeRecipientListId: string;
  recipientsReady: boolean;
  recipients: string[];
}

export const useCensusEmailRecipientPersistenceEffect = ({
  activeRecipientListId,
  recipientsReady,
  recipients,
}: UseCensusEmailRecipientPersistenceEffectParams): void => {
  useEffect(() => {
    if (!recipientsReady) return;
    void saveSetting(RECIPIENTS_STORAGE_KEY, recipients);
    void saveSetting(ACTIVE_LIST_STORAGE_KEY, activeRecipientListId);
  }, [activeRecipientListId, recipients, recipientsReady]);
};

const isSuccessfulRecipientMutation = <TData>(
  result: RecipientUseCaseResult<TData>
): result is RecipientUseCaseResult<NonNullable<TData>> & {
  status: 'success';
  data: NonNullable<TData>;
} => result.status === 'success' && result.data != null;

export const useCensusEmailRecipientLists = ({
  canManageGlobalRecipientLists,
  browserRuntime,
  bootstrapEnabled,
  enabled,
  user,
}: UseCensusEmailRecipientListsParams): UseCensusEmailRecipientListsReturn => {
  const {
    recipients,
    setRecipients,
    recipientLists,
    recipientsSource,
    isRecipientsSyncing,
    setIsRecipientsSyncing,
    recipientsSyncError,
    setRecipientsSyncError,
    runtimeMetadata,
    setActiveRecipientListId,
    applyRecipientRuntimeState,
    applyRecipientSyncState,
  } = useCensusEmailRecipientRuntimeState();

  const selectActiveRecipientList = useCallback(
    (listId: string) => {
      const nextState = resolveRecipientSelectionRuntimeState({
        canManageGlobalRecipientLists,
        recipientLists,
        listId,
      });

      if (!nextState.shouldApplyActiveList) {
        setActiveRecipientListId(nextState.activeRecipientListId);
        return;
      }

      applyRecipientRuntimeState(nextState.runtimeState);
    },
    [
      applyRecipientRuntimeState,
      canManageGlobalRecipientLists,
      recipientLists,
      setActiveRecipientListId,
    ]
  );

  const runRecipientRuntimeMutation = useCallback(
    async <T>(spec: RecipientRuntimeMutationSpec<T>) => {
      setIsRecipientsSyncing(true);
      setRecipientsSyncError(null);

      try {
        const result = await withRecipientListUseCases(useCases => spec.execute(useCases));
        if (isSuccessfulRecipientMutation(result)) {
          const nextState = spec.resolveRuntimeState(result.data);
          if (nextState) {
            applyRecipientRuntimeState(nextState);
          }
          return;
        }

        setRecipientsSyncError(
          resolveRecipientMutationFailureMessage(result, spec.fallbackMessage)
        );
      } finally {
        setIsRecipientsSyncing(false);
      }
    },
    [applyRecipientRuntimeState, setIsRecipientsSyncing, setRecipientsSyncError]
  );

  const deferredSyncHandlers = useMemo(
    () => ({
      onSyncStart: () => {
        setIsRecipientsSyncing(true);
        setRecipientsSyncError(null);
      },
      onSyncState: applyRecipientSyncState,
      onSyncComplete: () => {
        setIsRecipientsSyncing(false);
      },
    }),
    [applyRecipientSyncState, setIsRecipientsSyncing, setRecipientsSyncError]
  );

  useCensusEmailRecipientBootstrapEffect({
    canManageGlobalRecipientLists,
    browserRuntime,
    bootstrapEnabled,
    enabled,
    user,
    applyRecipientRuntimeState,
  });

  useCensusEmailRecipientPersistenceEffect({
    activeRecipientListId: runtimeMetadata.activeRecipientListId,
    recipientsReady: runtimeMetadata.recipientsReady,
    recipients,
  });

  useCensusEmailRecipientDeferredSyncEffect({
    enabled,
    canManageGlobalRecipientLists,
    recipientsReady: runtimeMetadata.recipientsReady,
    recipients,
    lastRemoteRecipients: runtimeMetadata.lastRemoteRecipients,
    recipientLists,
    activeRecipientListId: runtimeMetadata.activeRecipientListId,
    user,
    ...deferredSyncHandlers,
  });

  const { createRecipientList, renameActiveRecipientList, deleteRecipientList } =
    useCensusEmailRecipientMutationActions({
      canManageGlobalRecipientLists,
      recipients,
      recipientLists,
      activeRecipientListId: runtimeMetadata.activeRecipientListId,
      user,
      runRecipientRuntimeMutation,
      onLoadError: setRecipientsSyncError,
    });

  return {
    recipients,
    setRecipients,
    recipientLists,
    activeRecipientListId: runtimeMetadata.activeRecipientListId,
    setActiveRecipientListId: selectActiveRecipientList,
    createRecipientList,
    renameActiveRecipientList,
    deleteRecipientList,
    recipientsSource,
    isRecipientsSyncing,
    recipientsSyncError,
  };
};
