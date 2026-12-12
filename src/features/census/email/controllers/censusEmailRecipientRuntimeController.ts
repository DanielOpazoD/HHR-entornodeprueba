import {
  resolveRecipientListForSelection,
  resolveRecipientListsAfterCreate,
  resolveRecipientListsAfterRename,
  resolveRecipientSelectionAfterDelete,
  resolveStoredRecipientSelection,
  type BootstrapRecipientSelectionState,
  type CensusRecipientSelectionSource,
  type CensusRecipientSelectionState,
} from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import { resolveApplicationOutcomeMessage } from '@/shared/contracts/applicationOutcomeMessage';
import type { GlobalEmailRecipientList } from '@/services/email/emailRecipientListSupport';

export interface CensusEmailBrowserRuntime {
  getLegacyRecipients: () => string | null;
  clearLegacyRecipients: () => void;
}

export const defaultCensusEmailBrowserRuntime: CensusEmailBrowserRuntime = {
  getLegacyRecipients: () => {
    try {
      return typeof localStorage !== 'undefined'
        ? localStorage.getItem('censusEmailRecipients')
        : null;
    } catch {
      return null;
    }
  },
  clearLegacyRecipients: () => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('censusEmailRecipients');
      }
    } catch {
      // Storage may be unavailable in restricted browser contexts.
    }
  },
};

export type CensusRecipientListUseCasesModule =
  typeof import('@/features/census/email/use-cases/censusRecipientListUseCases');

export type RecipientUseCaseResult<T = unknown> = {
  status: string;
  data?: T;
  issues?: Array<{ message?: string; userSafeMessage?: string }>;
  userSafeMessage?: string;
};

export const withRecipientListUseCases = async <T>(
  run: (useCases: CensusRecipientListUseCasesModule) => Promise<RecipientUseCaseResult<T>>
): Promise<RecipientUseCaseResult<T>> => {
  try {
    const useCases = await import('@/features/census/email/use-cases/censusRecipientListUseCases');
    return await run(useCases);
  } catch {
    return {
      status: 'failed',
      userSafeMessage:
        'No se pudieron cargar las acciones de las listas de destinatarios. Intente nuevamente.',
    };
  }
};

export interface RecipientRuntimeState extends CensusRecipientSelectionState {
  recipientLists: GlobalEmailRecipientList[];
  recipientsSyncError: string | null;
  lastRemoteRecipients: string[] | null;
}

export const resolveActiveRecipientRuntimeState = (
  recipientLists: GlobalEmailRecipientList[],
  list: GlobalEmailRecipientList
): RecipientRuntimeState => ({
  recipientLists,
  recipients: list.recipients,
  recipientsSource: 'firebase',
  activeRecipientListId: list.id,
  recipientsSyncError: null,
  lastRemoteRecipients: list.recipients,
});

export const resolveRecipientSelectionRuntimeState = ({
  canReadGlobalRecipientLists,
  canManageGlobalRecipientLists,
  recipientLists,
  listId,
}: {
  canReadGlobalRecipientLists?: boolean;
  canManageGlobalRecipientLists: boolean;
  recipientLists: GlobalEmailRecipientList[];
  listId: string;
}):
  | { shouldApplyActiveList: false; activeRecipientListId: string }
  | { shouldApplyActiveList: true; runtimeState: RecipientRuntimeState } => {
  const canSelectGlobalLists = canReadGlobalRecipientLists ?? canManageGlobalRecipientLists;
  const activeList = resolveRecipientListForSelection(recipientLists, listId);
  if (!activeList || !canSelectGlobalLists) {
    return {
      shouldApplyActiveList: false,
      activeRecipientListId: listId,
    };
  }

  return {
    shouldApplyActiveList: true,
    runtimeState: resolveActiveRecipientRuntimeState(recipientLists, activeList),
  };
};

export const resolveStoredRecipientRuntimeState = (
  storedRecipients: string[] | null,
  storedActiveListId?: string | null,
  syncError: string | null = null
): RecipientRuntimeState => ({
  ...resolveStoredRecipientSelection(storedRecipients, storedActiveListId),
  recipientLists: [],
  recipientsSyncError: syncError,
  lastRemoteRecipients: null,
});

export const resolveBootstrapRecipientRuntimeState = (
  input: BootstrapRecipientSelectionState & {
    syncError: string | null;
  }
): RecipientRuntimeState => ({
  recipientLists: input.recipientLists,
  recipients: input.recipients,
  recipientsSource: input.recipientsSource,
  activeRecipientListId: input.activeRecipientListId,
  recipientsSyncError: input.syncError,
  lastRemoteRecipients: input.lastRemoteRecipients,
});

export const resolveBootstrapRecipientFallbackMessage = (result: RecipientUseCaseResult): string =>
  resolveApplicationOutcomeMessage(
    result,
    'No se pudo cargar la lista global compartida. Se usará la copia local.'
  );

export const resolveRecipientSyncState = (
  result: RecipientUseCaseResult<{
    skipped?: boolean;
    list?: GlobalEmailRecipientList;
    conflict?: GlobalEmailRecipientList | null;
  }>,
  recipients: string[]
): {
  list?: GlobalEmailRecipientList;
  conflict?: GlobalEmailRecipientList | null;
  recipientsSource: CensusRecipientSelectionSource | null;
  recipientsSyncError: string | null;
  lastRemoteRecipients: string[] | null;
} => {
  if (result.status === 'success') {
    if (result.data?.skipped) {
      return {
        recipientsSource: null,
        recipientsSyncError: null,
        lastRemoteRecipients: null,
      };
    }

    return {
      recipientsSource: 'firebase',
      recipientsSyncError: null,
      lastRemoteRecipients: recipients,
      ...(result.data?.list && { list: result.data.list }),
    };
  }

  return {
    recipientsSource: null,
    ...(result.data?.conflict !== undefined && { conflict: result.data.conflict }),
    recipientsSyncError: resolveApplicationOutcomeMessage(
      result,
      'No se pudo sincronizar la lista global compartida. Se mantiene la copia local.'
    ),
    lastRemoteRecipients: null,
  };
};

export const resolveRecipientMutationFailureMessage = (
  result: RecipientUseCaseResult,
  fallbackMessage: string
): string => resolveApplicationOutcomeMessage(result, fallbackMessage);

interface RecipientListActor {
  uid?: string;
  email?: string | null;
}

export interface RecipientRuntimeMutationSpec<TData> {
  execute: (useCases: CensusRecipientListUseCasesModule) => Promise<RecipientUseCaseResult<TData>>;
  resolveRuntimeState: (data: NonNullable<TData>) => RecipientRuntimeState | null;
  fallbackMessage: string;
}

interface RecipientRuntimeMutationBaseInput {
  canManageGlobalRecipientLists: boolean;
  recipientLists: GlobalEmailRecipientList[];
  actor: RecipientListActor | null;
}

interface CreateRecipientListMutationInput extends RecipientRuntimeMutationBaseInput {
  name: string;
  recipients: string[];
}

export const buildCreateRecipientListMutationSpec = (
  input: CreateRecipientListMutationInput
): RecipientRuntimeMutationSpec<GlobalEmailRecipientList | null> => ({
  execute: ({ executeCreateCensusRecipientList }) =>
    executeCreateCensusRecipientList({
      canManageGlobalRecipientLists: input.canManageGlobalRecipientLists,
      name: input.name,
      recipients: input.recipients,
      recipientLists: input.recipientLists,
      actor: input.actor,
    }),
  resolveRuntimeState: result => {
    const nextState = resolveRecipientListsAfterCreate(input.recipientLists, result);
    return resolveActiveRecipientRuntimeState(
      nextState.recipientLists,
      nextState.activeRecipientList
    );
  },
  fallbackMessage: 'No se pudo crear la nueva lista global.',
});

interface RenameRecipientListMutationInput extends RecipientRuntimeMutationBaseInput {
  activeRecipientListId: string;
  name: string;
  recipients: string[];
}

export const buildRenameRecipientListMutationSpec = (
  input: RenameRecipientListMutationInput
): RecipientRuntimeMutationSpec<GlobalEmailRecipientList | null> => ({
  execute: ({ executeRenameCensusRecipientList }) =>
    executeRenameCensusRecipientList({
      canManageGlobalRecipientLists: input.canManageGlobalRecipientLists,
      activeList: resolveRecipientListForSelection(
        input.recipientLists,
        input.activeRecipientListId
      ),
      name: input.name,
      recipients: input.recipients,
      actor: input.actor,
    }),
  resolveRuntimeState: result => {
    const nextRecipientLists = resolveRecipientListsAfterRename(input.recipientLists, result);
    return resolveActiveRecipientRuntimeState(nextRecipientLists, result);
  },
  fallbackMessage: 'No se pudo actualizar el nombre de la lista global.',
});

interface DeleteRecipientListMutationInput {
  canManageGlobalRecipientLists: boolean;
  recipientLists: GlobalEmailRecipientList[];
  listId: string;
}

export const buildDeleteRecipientListMutationSpec = (
  input: DeleteRecipientListMutationInput
): RecipientRuntimeMutationSpec<{ fallbackList: GlobalEmailRecipientList | null }> => ({
  execute: ({ executeDeleteCensusRecipientList }) =>
    executeDeleteCensusRecipientList({
      canManageGlobalRecipientLists: input.canManageGlobalRecipientLists,
      recipientLists: input.recipientLists,
      listId: input.listId,
    }),
  resolveRuntimeState: result => {
    if (!result.fallbackList) {
      return null;
    }
    const nextState = resolveRecipientSelectionAfterDelete({
      recipientLists: input.recipientLists,
      listId: input.listId,
      fallbackList: result.fallbackList,
    });
    return resolveActiveRecipientRuntimeState(nextState.recipientLists, result.fallbackList);
  },
  fallbackMessage: 'No se pudo eliminar la lista global seleccionada.',
});
