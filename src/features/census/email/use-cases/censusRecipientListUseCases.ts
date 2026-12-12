import {
  deleteGlobalEmailRecipientListWithResult,
  saveGlobalEmailRecipientListWithResult,
  type GlobalEmailRecipientList,
} from '@/services/email/emailRecipientListService';
import { getSetting } from '@/services/storage/indexeddb/indexedDbSettingsService';
import type { CensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import { resolveCensusRecipientsBootstrap } from '@/features/census/email/controllers/censusEmailRecipientsBootstrapController';
import {
  buildCreatedRecipientList,
  buildRecipientListSavePayload,
  buildRecipientSyncPayload,
  resolveRecipientListForSelection,
  resolveBootstrapRecipientSelection,
  resolveCreateRecipientListError,
  resolveDeleteRecipientListError,
  resolveRecipientListFallback,
  resolveRenamedRecipientListName,
  resolveRenameRecipientListError,
  shouldSkipRecipientSync,
} from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import {
  resolveBootstrapRecipientFallbackMessage,
  resolveBootstrapRecipientRuntimeState,
  resolveStoredRecipientRuntimeState,
} from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import {
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type {
  ApplicationIssue,
  ApplicationOutcome,
} from '@/shared/contracts/applicationOutcomeTypes';

interface RecipientListServiceResultLike {
  issues?: ApplicationIssue[];
  userSafeMessage?: string;
}

const buildRecipientListValidationFailure = <TData>(
  data: TData,
  message: string
): ApplicationOutcome<TData> => createApplicationFailed(data, [{ kind: 'validation', message }]);

const buildRecipientListServiceFailure = <TData>(
  data: TData,
  result: RecipientListServiceResultLike
): ApplicationOutcome<TData> =>
  createApplicationFailed(data, result.issues ?? [], {
    userSafeMessage: result.userSafeMessage,
  });

const buildRecipientListUnknownFailure = <TData>(
  data: TData,
  error: unknown,
  fallbackMessage: string
): ApplicationOutcome<TData> =>
  createApplicationFailed(data, [
    {
      kind: 'unknown',
      message: error instanceof Error ? error.message : fallbackMessage,
    },
  ]);

interface RecipientListActor {
  uid?: string;
  email?: string | null;
}

export interface BootstrapCensusRecipientListsInput {
  canReadGlobalRecipientLists?: boolean;
  canManageGlobalRecipientLists: boolean;
  browserRuntime: CensusEmailBrowserRuntime;
  activeListStorageKey: string;
  user: RecipientListActor | null;
}

export interface LoadCensusRecipientRuntimeInput extends BootstrapCensusRecipientListsInput {
  enabled: boolean;
  recipientsStorageKey: string;
}

export type CensusRecipientRuntimeState = ReturnType<typeof resolveStoredRecipientRuntimeState>;

export const executeBootstrapCensusRecipientLists = async (
  input: BootstrapCensusRecipientListsInput
) => {
  try {
    const bootstrap = await resolveCensusRecipientsBootstrap(input);
    return createApplicationSuccess(bootstrap);
  } catch (error) {
    return buildRecipientListUnknownFailure(
      null,
      error,
      'No se pudieron cargar las listas de destinatarios del censo.'
    );
  }
};

export const executeLoadCensusRecipientRuntimeState = async (
  input: LoadCensusRecipientRuntimeInput
): Promise<ApplicationOutcome<CensusRecipientRuntimeState>> => {
  const canReadGlobalLists =
    input.canReadGlobalRecipientLists ?? input.canManageGlobalRecipientLists;
  const loadLocal = async (error: string | null = null) => {
    const [recipients, listId] = await Promise.all([
      getSetting<string[] | null>(input.recipientsStorageKey, null),
      getSetting<string | null>(input.activeListStorageKey, null),
    ]);
    return createApplicationSuccess(resolveStoredRecipientRuntimeState(recipients, listId, error));
  };
  if (!canReadGlobalLists || !input.enabled) return loadLocal();

  const bootstrapResult = await executeBootstrapCensusRecipientLists(input);
  if (bootstrapResult.status === 'success' && bootstrapResult.data) {
    return createApplicationSuccess(
      resolveBootstrapRecipientRuntimeState({
        ...resolveBootstrapRecipientSelection(bootstrapResult.data),
        syncError: bootstrapResult.data.syncError,
      })
    );
  }

  return loadLocal(resolveBootstrapRecipientFallbackMessage(bootstrapResult));
};

export interface SyncCensusRecipientListInput {
  canManageGlobalRecipientLists: boolean;
  recipientsReady: boolean;
  recipients: string[];
  lastRemoteRecipients: string[] | null;
  recipientLists: GlobalEmailRecipientList[];
  activeRecipientListId: string;
  actor: RecipientListActor | null;
}

export const executeSyncCensusRecipientList = async (
  input: SyncCensusRecipientListInput
): Promise<
  ApplicationOutcome<{
    skipped: boolean;
    list?: GlobalEmailRecipientList;
    conflict?: GlobalEmailRecipientList | null;
  }>
> => {
  try {
    const activeList = resolveRecipientListForSelection(
      input.recipientLists,
      input.activeRecipientListId
    );
    if (!activeList || shouldSkipRecipientSync(input)) {
      return createApplicationSuccess({ skipped: true });
    }

    const saveResult = await saveGlobalEmailRecipientListWithResult(
      buildRecipientSyncPayload({
        activeList,
        recipients: input.recipients,
        actor: input.actor,
      }),
      activeList
    );
    if (saveResult.status !== 'success') {
      return buildRecipientListServiceFailure(
        { skipped: false, conflict: saveResult.data?.conflict },
        saveResult
      );
    }

    return createApplicationSuccess({ skipped: false, list: saveResult.data?.list });
  } catch (error) {
    return buildRecipientListUnknownFailure(
      { skipped: false },
      error,
      'No se pudo sincronizar la lista global.'
    );
  }
};

export interface CreateCensusRecipientListInput {
  canManageGlobalRecipientLists: boolean;
  name: string;
  recipients: string[];
  recipientLists: GlobalEmailRecipientList[];
  actor: RecipientListActor | null;
}

export const executeCreateCensusRecipientList = async (
  input: CreateCensusRecipientListInput
): Promise<ApplicationOutcome<GlobalEmailRecipientList | null>> => {
  const validationError = resolveCreateRecipientListError(
    input.canManageGlobalRecipientLists,
    input.name
  );
  if (validationError) {
    return buildRecipientListValidationFailure(null, validationError);
  }

  try {
    const createdList = buildCreatedRecipientList(
      input.name,
      input.recipients,
      input.recipientLists.map(list => list.id),
      input.actor
    );

    const saveResult = await saveGlobalEmailRecipientListWithResult(
      buildRecipientListSavePayload({
        listId: createdList.id,
        name: createdList.name,
        description: createdList.description ?? '',
        recipients: input.recipients,
        actor: input.actor,
      })
    );
    if (saveResult.status !== 'success') {
      return buildRecipientListServiceFailure(null, saveResult);
    }

    return createApplicationSuccess(saveResult.data?.list ?? createdList);
  } catch (error) {
    return buildRecipientListUnknownFailure(null, error, 'No se pudo crear la lista global.');
  }
};

export interface RenameCensusRecipientListInput {
  canManageGlobalRecipientLists: boolean;
  activeList: GlobalEmailRecipientList | undefined;
  name: string;
  recipients: string[];
  actor: RecipientListActor | null;
}

export const executeRenameCensusRecipientList = async (
  input: RenameCensusRecipientListInput
): Promise<ApplicationOutcome<GlobalEmailRecipientList | null>> => {
  const validationError = resolveRenameRecipientListError(
    input.canManageGlobalRecipientLists,
    input.activeList,
    input.name
  );
  if (validationError || !input.activeList) {
    return buildRecipientListValidationFailure(null, validationError || 'Lista no encontrada.');
  }

  try {
    const resolvedName = resolveRenamedRecipientListName(input.activeList.id, input.name);
    const saveResult = await saveGlobalEmailRecipientListWithResult(
      buildRecipientListSavePayload({
        listId: input.activeList.id,
        name: resolvedName,
        description: input.activeList.description ?? '',
        recipients: input.recipients,
        actor: input.actor,
      }),
      input.activeList
    );
    if (saveResult.status !== 'success') {
      return buildRecipientListServiceFailure(null, saveResult);
    }

    return createApplicationSuccess(
      saveResult.data?.list ?? {
        ...input.activeList,
        name: resolvedName,
        recipients: input.recipients,
        updatedAt: new Date().toISOString(),
        updatedByUid: input.actor?.uid ?? null,
        updatedByEmail: input.actor?.email ?? null,
      }
    );
  } catch (error) {
    return buildRecipientListUnknownFailure(
      null,
      error,
      'No se pudo actualizar el nombre de la lista global.'
    );
  }
};

export interface DeleteCensusRecipientListInput {
  canManageGlobalRecipientLists: boolean;
  recipientLists: GlobalEmailRecipientList[];
  listId: string;
}

export const executeDeleteCensusRecipientList = async (
  input: DeleteCensusRecipientListInput
): Promise<ApplicationOutcome<{ fallbackList: GlobalEmailRecipientList | null }>> => {
  const validationError = resolveDeleteRecipientListError(
    input.canManageGlobalRecipientLists,
    input.recipientLists,
    input.listId
  );
  const fallbackList = resolveRecipientListFallback(input.recipientLists, input.listId);
  const expected = resolveRecipientListForSelection(input.recipientLists, input.listId);
  if (validationError || !fallbackList || !expected) {
    return buildRecipientListValidationFailure(
      { fallbackList: null },
      validationError || 'No se encontró lista alternativa.'
    );
  }

  try {
    const deleteResult = await deleteGlobalEmailRecipientListWithResult(input.listId, expected);
    if (deleteResult.status !== 'success') {
      return buildRecipientListServiceFailure({ fallbackList }, deleteResult);
    }
    return createApplicationSuccess({ fallbackList });
  } catch (error) {
    return buildRecipientListUnknownFailure(
      { fallbackList },
      error,
      'No se pudo eliminar la lista global.'
    );
  }
};
