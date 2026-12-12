import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  areGlobalEmailRecipientsEqual,
  type GlobalEmailRecipientList,
  type RecipientReview,
  normalizeGlobalEmailRecipients,
} from '@/services/email/emailRecipientListSupport';
import { resolveDeferredRecipientSyncInput } from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import {
  buildCreateRecipientListMutationSpec,
  buildDeleteRecipientListMutationSpec,
  buildRenameRecipientListMutationSpec,
  resolveRecipientMutationFailureMessage,
  resolveRecipientSelectionRuntimeState,
  resolveActiveRecipientRuntimeState,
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
  recipientReview?: RecipientReview;
  flushRecipients: () => Promise<boolean> | undefined;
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

const initialSelection = (): RecipientRuntimeState & {
  recipientsReady: boolean;
  conflict?: GlobalEmailRecipientList | null;
} => ({
  ...resolveStoredRecipientRuntimeState(null),
  recipientsReady: false,
});

export const useCensusEmailRecipientRuntimeState = (owner = '') => {
  const [state, setState] = useState(initialSelection);
  const [previousOwner, setPreviousOwner] = useState(owner);
  const [isRecipientsSyncing, setIsRecipientsSyncing] = useState(false);

  if (previousOwner !== owner) {
    setPreviousOwner(owner);
    setState(initialSelection());
    setIsRecipientsSyncing(false);
  }

  // Read the list cache after any just-confirmed write, not the snapshot from the click.
  const setActiveRecipientListId = useCallback((listId: string, canRead = true) => {
    setState(current => {
      const next = resolveRecipientSelectionRuntimeState({
        canReadGlobalRecipientLists: canRead,
        canManageGlobalRecipientLists: false,
        recipientLists: current.recipientLists,
        listId,
      });
      return next.shouldApplyActiveList
        ? { ...next.runtimeState, recipientsReady: true }
        : { ...current, activeRecipientListId: next.activeRecipientListId };
    });
  }, []);

  const setRecipients = useCallback((recipients: string[]) => {
    setState(current => ({
      ...current,
      recipients,
      recipientsSyncError: current.lastRemoteRecipients ? null : current.recipientsSyncError,
    }));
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
        conflict: next.conflict,
        recipientLists: confirmed
          ? current.recipientLists.map(list =>
              list.id === current.activeRecipientListId
                ? (next.list ?? { ...list, recipients: confirmed })
                : list
            )
          : current.recipientLists,
        recipientsSource: next.recipientsSource ?? current.recipientsSource,
        lastRemoteRecipients: confirmed ?? current.lastRemoteRecipients,
        recipientsSyncError: next.recipientsSyncError,
      }));
    },
    []
  );

  const recipientReview = useMemo((): RecipientReview | undefined => {
    const shared = state.conflict;
    if (shared === undefined) return;
    const before = state.lastRemoteRecipients ?? [];
    const draft = normalizeGlobalEmailRecipients(state.recipients);
    const current = shared?.recipients ?? [];
    const added = draft.filter(address => !before.includes(address) && !current.includes(address));
    const removed = before.filter(address => !draft.includes(address) && current.includes(address));
    return {
      shared,
      added,
      removed,
      resolve: apply => {
        setState(previous => {
          if (previous !== state) return previous;
          const other = state.recipientLists.filter(
            list => list.id !== state.activeRecipientListId
          );
          const active = shared ?? other[0];
          if (!active) return { ...initialSelection(), recipients: [], recipientsReady: true };
          const list = shared
            ? state.recipientLists.map(item => (item.id === shared.id ? shared : item))
            : other;
          const recipients =
            apply && shared
              ? [...current.filter(address => !removed.includes(address)), ...added]
              : active.recipients;
          return {
            ...resolveActiveRecipientRuntimeState(list, active),
            recipients,
            recipientsReady: true,
          };
        });
      },
    };
  }, [state]);

  return {
    ...state,
    recipientReview,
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
  hasDraft?: boolean;
  setRecipientsSyncError: (message: string) => void;
  applyRecipientRuntimeState: (nextState: RecipientRuntimeState) => void;
}

export const useCensusEmailRecipientBootstrapEffect = ({
  canReadGlobalRecipientLists,
  canManageGlobalRecipientLists,
  browserRuntime,
  bootstrapEnabled,
  enabled,
  hasDraft,
  user,
  applyRecipientRuntimeState,
  setRecipientsSyncError,
}: UseCensusEmailRecipientBootstrapEffectParams): void => {
  const canLoadGlobalLists = canReadGlobalRecipientLists ?? canManageGlobalRecipientLists;
  const epoch = useSessionEpoch();
  const loaded = useRef(false);
  useEffect(() => {
    loaded.current = false;
  }, [bootstrapEnabled, canLoadGlobalLists, canManageGlobalRecipientLists, epoch, user]);
  useEffect(() => {
    if (enabled) loaded.current = false;
  }, [enabled]);
  useEffect(() => {
    // Refresh shared lists on opening, never on closing or over a local draft.
    if (hasDraft) loaded.current = true;
    if (!bootstrapEnabled || loaded.current) return;

    let isActive = true;
    const session = guardAuthoringSession();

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

      if (!isActive || !session.isCurrent()) return;

      if (runtimeResult.status === 'success' && runtimeResult.data) {
        loaded.current = true;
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
    hasDraft,
    epoch,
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
  autoSave?: boolean;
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
  autoSave = true,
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
}: UseCensusEmailRecipientDeferredSyncEffectParams) => {
  const pending = useRef<(() => Promise<boolean>) | null>(null);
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

    const session = guardAuthoringSession();
    let cancelled = false;
    let saving: Promise<boolean> | undefined;
    const save = async () => {
      if (cancelled || !session.isCurrent()) return false;
      onSyncStart();
      const result = await withRecipientListUseCases(({ executeSyncCensusRecipientList }) => {
        session.check();
        return executeSyncCensusRecipientList(syncInput);
      });
      if (cancelled || !session.isCurrent()) return false;
      const next = resolveRecipientSyncState(result, recipients);
      onSyncState(next);
      onSyncComplete();
      saving = undefined;
      return next.recipientsSyncError === null;
    };
    const flush = () => {
      window.clearTimeout(timer);
      return (saving ??= save());
    };
    const timer = autoSave ? window.setTimeout(flush, DEFERRED_SYNC_DELAY_MS) : undefined;
    pending.current = flush;
    return () => {
      cancelled = true;
      pending.current = null;
      window.clearTimeout(timer);
      onSyncComplete();
    };
  }, [
    autoSave,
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
  return useCallback(() => pending.current?.(), []);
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
  user: account,
}: UseCensusEmailRecipientListsParams): UseCensusEmailRecipientListsReturn => {
  const { uid, email } = account ?? {};
  const user = useMemo(() => (uid || email ? { uid, email } : null), [uid, email]);
  const epoch = useSessionEpoch();
  const canLoadGlobalLists = canReadGlobalRecipientLists ?? canManageGlobalRecipientLists;
  const {
    recipientReview,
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
  } = useCensusEmailRecipientRuntimeState(`${epoch}:${uid ?? email ?? ''}:${canLoadGlobalLists}`);

  const runRecipientRuntimeMutation = useCallback(
    async <T>(spec: RecipientRuntimeMutationSpec<T>) => {
      const session = guardAuthoringSession();
      setIsRecipientsSyncing(true);
      setRecipientsSyncError(null);

      try {
        const result = await withRecipientListUseCases<T>(useCases => {
          session.check();
          return spec.execute(useCases);
        });
        if (!session.isCurrent()) return;
        if (result.status === 'success' && result.data != null) {
          const nextState = spec.resolveRuntimeState(result.data);
          if (nextState) applyRecipientMutation(nextState);
          return;
        }

        setRecipientsSyncError(
          resolveRecipientMutationFailureMessage(result, spec.fallbackMessage)
        );
      } finally {
        if (session.isCurrent()) setIsRecipientsSyncing(false);
      }
    },
    [applyRecipientMutation, setIsRecipientsSyncing, setRecipientsSyncError]
  );

  const deferredSyncHandlers = useMemo(
    () => ({
      onSyncStart: () => setIsRecipientsSyncing(true),
      onSyncState: applyRecipientSyncState,
      onSyncComplete: () => setIsRecipientsSyncing(false),
    }),
    [applyRecipientSyncState, setIsRecipientsSyncing]
  );

  useCensusEmailRecipientBootstrapEffect({
    canReadGlobalRecipientLists: canLoadGlobalLists,
    canManageGlobalRecipientLists,
    browserRuntime,
    bootstrapEnabled,
    enabled,
    hasDraft:
      lastRemoteRecipients !== null &&
      !areGlobalEmailRecipientsEqual(recipients, lastRemoteRecipients),
    user,
    applyRecipientRuntimeState,
    setRecipientsSyncError,
  });

  useCensusEmailRecipientPersistenceEffect({
    activeRecipientListId,
    recipientsReady,
    recipients,
  });

  const flushRecipients = useCensusEmailRecipientDeferredSyncEffect({
    enabled: enabled && !recipientReview,
    canManageGlobalRecipientLists,
    recipientsReady,
    recipients,
    lastRemoteRecipients,
    recipientLists,
    activeRecipientListId,
    user,
    autoSave: !recipientsSyncError,
    ...deferredSyncHandlers,
  });

  const selectActiveRecipientList = useCallback(
    async (listId: string) => {
      const saving = flushRecipients();
      if (!saving || (await saving)) setActiveRecipientListId(listId, canLoadGlobalLists);
    },
    [flushRecipients, canLoadGlobalLists, setActiveRecipientListId]
  );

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
    flushRecipients,
    recipientReview,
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
