import { useCallback, useEffect, useMemo, useState } from 'react';
import { CENSUS_DEFAULT_RECIPIENTS } from '@/constants/email';
import {
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
  type GlobalEmailRecipientList,
} from '@/services/email/emailRecipientListSupport';
import { resolveDeferredRecipientSyncInput } from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import {
  applyRecipientSyncRuntimeMetadata,
  buildCreateRecipientListMutationSpec,
  buildDeleteRecipientListMutationSpec,
  buildRenameRecipientListMutationSpec,
  resolveRecipientMutationFailureMessage,
  resolveRecipientRuntimeMetadata,
  resolveRecipientSelectionRuntimeState,
  resolveRecipientSyncState,
  withRecipientListUseCases,
  type CensusEmailBrowserRuntime,
  type RecipientRuntimeMetadata,
  type RecipientRuntimeMutationSpec,
  type RecipientRuntimeState,
  type RecipientUseCaseResult,
} from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import { saveSetting } from '@/services/storage/indexeddb/indexedDbSettingsService';

const ACTIVE_LIST_STORAGE_KEY = 'censusEmailActiveRecipientListId';
const RECIPIENTS_STORAGE_KEY = 'censusEmailRecipients';
const DEFERRED_SYNC_DELAY_MS = 250;

export interface UseCensusEmailRecipientListsParams {
  canReadGlobalRecipientLists?: boolean;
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

export const useCensusEmailRecipientRuntimeState = () => {
  const [recipients, setRecipientsState] = useState<string[]>(CENSUS_DEFAULT_RECIPIENTS);
  const [recipientLists, setRecipientLists] = useState<GlobalEmailRecipientList[]>([]);
  const [recipientsSource, setRecipientsSource] = useState<'firebase' | 'local' | 'default'>(
    'default'
  );
  const [isRecipientsSyncing, setIsRecipientsSyncing] = useState(false);
  const [recipientsSyncError, setRecipientsSyncError] = useState<string | null>(null);
  const [runtimeMetadata, setRuntimeMetadata] = useState<RecipientRuntimeMetadata>({
    recipientsReady: false,
    activeRecipientListId: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id,
    lastRemoteRecipients: null,
  });

  const setActiveRecipientListId = useCallback((listId: string) => {
    setRuntimeMetadata(current => ({
      ...current,
      activeRecipientListId: listId,
    }));
  }, []);

  const setRecipients = useCallback((nextRecipients: string[]) => {
    setRecipientsState(nextRecipients);
  }, []);

  const applyRecipientRuntimeState = useCallback((nextState: RecipientRuntimeState) => {
    setRecipientLists(nextState.recipientLists);
    setRecipientsState(nextState.recipients);
    setRecipientsSource(nextState.recipientsSource);
    setRecipientsSyncError(nextState.recipientsSyncError);
    setRuntimeMetadata(resolveRecipientRuntimeMetadata(nextState));
  }, []);

  const applyRecipientSyncState = useCallback(
    (nextState: ReturnType<typeof resolveRecipientSyncState>) => {
      if (nextState.recipientsSource) {
        setRecipientsSource(nextState.recipientsSource);
      }
      setRecipientsSyncError(nextState.recipientsSyncError);
      setRuntimeMetadata(current => applyRecipientSyncRuntimeMetadata(current, nextState));
    },
    []
  );

  return {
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
  };
};

interface UseCensusEmailRecipientBootstrapEffectParams {
  canReadGlobalRecipientLists?: boolean;
  canManageGlobalRecipientLists: boolean;
  browserRuntime: CensusEmailBrowserRuntime;
  bootstrapEnabled: boolean;
  enabled: boolean;
  user: { uid?: string; email?: string | null } | null;
  applyRecipientRuntimeState: (nextState: RecipientRuntimeState) => void;
}

export const useCensusEmailRecipientBootstrapEffect = ({
  canReadGlobalRecipientLists,
  canManageGlobalRecipientLists,
  browserRuntime,
  bootstrapEnabled,
  enabled,
  user,
  applyRecipientRuntimeState,
}: UseCensusEmailRecipientBootstrapEffectParams): void => {
  const canLoadGlobalLists = canReadGlobalRecipientLists ?? canManageGlobalRecipientLists;
  useEffect(() => {
    if (!bootstrapEnabled) {
      return;
    }

    let isActive = true;

    const loadRecipients = async () => {
      const runtimeResult = await withRecipientListUseCases(
        ({ executeLoadCensusRecipientRuntimeState }) =>
          executeLoadCensusRecipientRuntimeState({
            canReadGlobalRecipientLists: canLoadGlobalLists,
            canManageGlobalRecipientLists,
            browserRuntime,
            enabled: bootstrapEnabled,
            activeListStorageKey: ACTIVE_LIST_STORAGE_KEY,
            recipientsStorageKey: RECIPIENTS_STORAGE_KEY,
            user,
          })
      );

      if (!isActive) return;

      if (runtimeResult.status === 'success' && runtimeResult.data) {
        applyRecipientRuntimeState(runtimeResult.data);
      }
    };

    void loadRecipients();

    return () => {
      isActive = false;
    };
  }, [
    bootstrapEnabled,
    browserRuntime,
    canLoadGlobalLists,
    canManageGlobalRecipientLists,
    enabled,
    applyRecipientRuntimeState,
    user,
  ]);
};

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

interface UseCensusEmailRecipientDeferredSyncEffectParams {
  enabled: boolean;
  canManageGlobalRecipientLists: boolean;
  recipientsReady: boolean;
  recipients: string[];
  lastRemoteRecipients: string[] | null;
  recipientLists: GlobalEmailRecipientList[];
  activeRecipientListId: string;
  user: { uid?: string; email?: string | null } | null;
  onSyncStart: () => void;
  onSyncState: (nextState: ReturnType<typeof resolveRecipientSyncState>) => void;
  onSyncComplete: () => void;
}

export const useCensusEmailRecipientDeferredSyncEffect = ({
  enabled,
  canManageGlobalRecipientLists,
  recipientsReady,
  recipients,
  lastRemoteRecipients,
  recipientLists,
  activeRecipientListId,
  user,
  onSyncStart,
  onSyncState,
  onSyncComplete,
}: UseCensusEmailRecipientDeferredSyncEffectParams): void => {
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const syncInput = resolveDeferredRecipientSyncInput({
      canManageGlobalRecipientLists,
      recipientsReady,
      recipients,
      lastRemoteRecipients,
      recipientLists,
      activeRecipientListId,
      actor: user,
    });
    if (!syncInput) {
      return;
    }

    let cancelled = false;
    const timeoutId = window.setTimeout(() => {
      onSyncStart();

      void withRecipientListUseCases(({ executeSyncCensusRecipientList }) =>
        executeSyncCensusRecipientList(syncInput)
      )
        .then(result => {
          if (cancelled) return;
          onSyncState(resolveRecipientSyncState(result, recipients));
        })
        .finally(() => {
          if (!cancelled) {
            onSyncComplete();
          }
        });
    }, DEFERRED_SYNC_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      onSyncComplete();
    };
  }, [
    activeRecipientListId,
    canManageGlobalRecipientLists,
    enabled,
    lastRemoteRecipients,
    onSyncComplete,
    onSyncStart,
    onSyncState,
    recipientLists,
    recipients,
    recipientsReady,
    user,
  ]);
};

interface UseCensusEmailRecipientMutationActionsParams {
  canManageGlobalRecipientLists: boolean;
  recipients: string[];
  recipientLists: GlobalEmailRecipientList[];
  activeRecipientListId: string;
  user: { uid?: string; email?: string | null } | null;
  runRecipientRuntimeMutation: <TData>(spec: RecipientRuntimeMutationSpec<TData>) => Promise<void>;
}

export const useCensusEmailRecipientMutationActions = ({
  canManageGlobalRecipientLists,
  recipients,
  recipientLists,
  activeRecipientListId,
  user,
  runRecipientRuntimeMutation,
}: UseCensusEmailRecipientMutationActionsParams) => {
  const createRecipientList = useCallback(
    async (name: string) => {
      await runRecipientRuntimeMutation(
        buildCreateRecipientListMutationSpec({
          canManageGlobalRecipientLists,
          name,
          recipients,
          recipientLists,
          actor: user,
        })
      );
    },
    [canManageGlobalRecipientLists, recipients, recipientLists, runRecipientRuntimeMutation, user]
  );

  const renameActiveRecipientList = useCallback(
    async (name: string) => {
      await runRecipientRuntimeMutation(
        buildRenameRecipientListMutationSpec({
          canManageGlobalRecipientLists,
          activeRecipientListId,
          name,
          recipients,
          recipientLists,
          actor: user,
        })
      );
    },
    [
      activeRecipientListId,
      canManageGlobalRecipientLists,
      recipients,
      recipientLists,
      runRecipientRuntimeMutation,
      user,
    ]
  );

  const deleteRecipientList = useCallback(
    async (listId: string) => {
      await runRecipientRuntimeMutation(
        buildDeleteRecipientListMutationSpec({
          canManageGlobalRecipientLists,
          recipientLists,
          listId,
        })
      );
    },
    [canManageGlobalRecipientLists, recipientLists, runRecipientRuntimeMutation]
  );

  return {
    createRecipientList,
    renameActiveRecipientList,
    deleteRecipientList,
  };
};

const isSuccessfulRecipientMutation = <TData>(
  result: RecipientUseCaseResult<TData>
): result is RecipientUseCaseResult<NonNullable<TData>> & {
  status: 'success';
  data: NonNullable<TData>;
} => result.status === 'success' && result.data != null;

export const useCensusEmailRecipientLists = ({
  canReadGlobalRecipientLists,
  canManageGlobalRecipientLists,
  browserRuntime,
  bootstrapEnabled,
  enabled,
  user,
}: UseCensusEmailRecipientListsParams): UseCensusEmailRecipientListsReturn => {
  const canLoadGlobalLists = canReadGlobalRecipientLists ?? canManageGlobalRecipientLists;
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
        canReadGlobalRecipientLists: canLoadGlobalLists,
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
      canLoadGlobalLists,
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
      } catch {
        setRecipientsSyncError(
          'No se pudieron cargar las acciones de las listas de destinatarios. Intente nuevamente.'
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
    canReadGlobalRecipientLists: canLoadGlobalLists,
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
