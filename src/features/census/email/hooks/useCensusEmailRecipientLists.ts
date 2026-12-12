import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GlobalEmailRecipientList } from '@/services/email/emailRecipientListSupport';
import { resolveDeferredRecipientSyncInput } from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import {
  buildCreateRecipientListMutationSpec,
  buildDeleteRecipientListMutationSpec,
  buildRenameRecipientListMutationSpec,
  resolveRecipientMutationFailureMessage,
  resolveRecipientSelectionRuntimeState,
  resolveRecipientSyncState,
  resolveStoredRecipientRuntimeState,
  withRecipientListUseCases,
  type CensusEmailBrowserRuntime,
  type RecipientRuntimeMutationSpec,
  type RecipientRuntimeState,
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
  const [state, setState] = useState(() => ({
    ...resolveStoredRecipientRuntimeState(null),
    recipientsReady: false,
  }));
  const [isRecipientsSyncing, setIsRecipientsSyncing] = useState(false);

  const setActiveRecipientListId = useCallback((activeRecipientListId: string) => {
    setState(current => ({ ...current, activeRecipientListId }));
  }, []);

  const setRecipients = useCallback((recipients: string[]) => {
    setState(current => ({ ...current, recipients }));
  }, []);

  const setRecipientsSyncError = useCallback((recipientsSyncError: string | null) => {
    setState(current =>
      current.recipientsSyncError === recipientsSyncError
        ? current
        : { ...current, recipientsSyncError }
    );
  }, []);

  const applyRecipientRuntimeState = useCallback((next: RecipientRuntimeState) => {
    setState({ ...next, recipientsReady: true });
  }, []);

  // The callback captures the selection at submission. A delayed reply must
  // not replace a newly loaded list, a later selection or an edit in progress.
  const applyRecipientMutation = useCallback(
    (next: RecipientRuntimeState) => {
      setState(current => {
        if (current.recipientLists !== state.recipientLists) return current;
        const switched = current.activeRecipientListId !== state.activeRecipientListId;
        const edited =
          current.recipients !== state.recipients &&
          current.activeRecipientListId === next.activeRecipientListId;
        if (switched || edited) return { ...current, recipientLists: next.recipientLists };
        return { ...next, recipientsReady: true };
      });
    },
    [state]
  );

  const applyRecipientSyncState = useCallback(
    (next: ReturnType<typeof resolveRecipientSyncState>) => {
      const confirmed = next.lastRemoteRecipients;
      setState(current => ({
        ...current,
        recipientLists: confirmed
          ? current.recipientLists.map(list =>
              list.id === current.activeRecipientListId ? { ...list, recipients: confirmed } : list
            )
          : current.recipientLists,
        recipientsSource: next.recipientsSource ?? current.recipientsSource,
        lastRemoteRecipients: confirmed ?? current.lastRemoteRecipients,
        recipientsSyncError: next.recipientsSyncError,
      }));
    },
    []
  );

  return {
    ...state,
    setRecipients,
    isRecipientsSyncing,
    setIsRecipientsSyncing,
    setRecipientsSyncError,
    setActiveRecipientListId,
    applyRecipientRuntimeState,
    applyRecipientMutation,
    applyRecipientSyncState,
  };
};

interface UseCensusEmailRecipientBootstrapEffectParams extends UseCensusEmailRecipientListsParams {
  setRecipientsSyncError: (message: string) => void;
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
  setRecipientsSyncError,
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
      } else {
        setRecipientsSyncError(
          runtimeResult.userSafeMessage ??
            'No se pudieron cargar los destinatarios. Intente nuevamente.'
        );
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
    setRecipientsSyncError,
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
  return useMemo(() => {
    const lists = { canManageGlobalRecipientLists, recipientLists };
    const selection = { ...lists, recipients, actor: user };
    return {
      createRecipientList: (name: string) =>
        runRecipientRuntimeMutation(buildCreateRecipientListMutationSpec({ ...selection, name })),
      renameActiveRecipientList: (name: string) =>
        runRecipientRuntimeMutation(
          buildRenameRecipientListMutationSpec({
            ...selection,
            activeRecipientListId,
            name,
          })
        ),
      deleteRecipientList: (listId: string) =>
        runRecipientRuntimeMutation(buildDeleteRecipientListMutationSpec({ ...lists, listId })),
    };
  }, [
    activeRecipientListId,
    canManageGlobalRecipientLists,
    recipientLists,
    recipients,
    runRecipientRuntimeMutation,
    user,
  ]);
};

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
    activeRecipientListId,
    recipientsReady,
    lastRemoteRecipients,
    setActiveRecipientListId,
    applyRecipientRuntimeState,
    applyRecipientMutation,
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
        const result = await withRecipientListUseCases(spec.execute);
        if (result.status === 'success' && result.data != null) {
          const nextState = spec.resolveRuntimeState(result.data);
          if (nextState) applyRecipientMutation(nextState);
          return;
        }

        setRecipientsSyncError(
          resolveRecipientMutationFailureMessage(result, spec.fallbackMessage)
        );
      } finally {
        setIsRecipientsSyncing(false);
      }
    },
    [applyRecipientMutation, setIsRecipientsSyncing, setRecipientsSyncError]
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
    setRecipientsSyncError,
  });

  useCensusEmailRecipientPersistenceEffect({
    activeRecipientListId,
    recipientsReady,
    recipients,
  });

  useCensusEmailRecipientDeferredSyncEffect({
    enabled,
    canManageGlobalRecipientLists,
    recipientsReady,
    recipients,
    lastRemoteRecipients,
    recipientLists,
    activeRecipientListId,
    user,
    ...deferredSyncHandlers,
  });

  const { createRecipientList, renameActiveRecipientList, deleteRecipientList } =
    useCensusEmailRecipientMutationActions({
      canManageGlobalRecipientLists,
      recipients,
      recipientLists,
      activeRecipientListId,
      user,
      runRecipientRuntimeMutation,
    });

  return {
    recipients,
    setRecipients,
    recipientLists,
    activeRecipientListId,
    setActiveRecipientListId: selectActiveRecipientList,
    createRecipientList,
    renameActiveRecipientList,
    deleteRecipientList,
    recipientsSource,
    isRecipientsSyncing,
    recipientsSyncError,
  };
};
