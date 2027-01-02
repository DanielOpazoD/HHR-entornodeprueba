import {
  deleteGlobalEmailRecipientListWithResult,
  saveGlobalEmailRecipientListWithResult,
  type GlobalEmailRecipientList,
} from '@/features/census/email/services/emailRecipientListService';
import { getSetting } from '@/services/storage/indexeddb/indexedDbSettingsService';
import type { RecipientRuntimeState } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import {
  resolveCensusRecipientsBootstrap,
  type ResolveCensusRecipientsBootstrapParams,
} from '@/features/census/email/controllers/censusEmailRecipientsBootstrapController';
import {
  buildCreatedRecipientList,
  buildRecipientSyncPayload,
  resolveRecipientListForSelection,
  type DeferredRecipientSyncInput,
  resolveCreateRecipientListError,
  resolveDeleteRecipientListError,
  resolveRecipientListFallback,
  resolveRenamedRecipientListName,
  resolveRenameRecipientListError,
  shouldSkipRecipientSync,
} from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import {
  resolveBootstrapRecipientFallbackMessage,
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

export const executeLoadCensusRecipientRuntimeState = async (
  input: ResolveCensusRecipientsBootstrapParams & { enabled: boolean }
): Promise<ApplicationOutcome<RecipientRuntimeState>> => {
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

  try {
    return createApplicationSuccess(await resolveCensusRecipientsBootstrap(input));
  } catch (error) {
    const failure = buildRecipientListUnknownFailure(
      null,
      error,
      'No se pudieron cargar las listas de destinatarios del censo.'
    );
    return loadLocal(resolveBootstrapRecipientFallbackMessage(failure));
  }
};

export const executeSyncCensusRecipientList = async (
  input: DeferredRecipientSyncInput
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

// Creating requires absence. Renaming requires the version originally selected.
async function saveRecipientList(
  list: GlobalEmailRecipientList,
  expected: GlobalEmailRecipientList | null
): Promise<ApplicationOutcome<GlobalEmailRecipientList | null>> {
  const { id, name, description, recipients, updatedByUid, updatedByEmail } = list;
  const result = await saveGlobalEmailRecipientListWithResult(
    { listId: id, name, description: description ?? '', recipients, updatedByUid, updatedByEmail },
    expected
  );
  if (result.status !== 'success') return buildRecipientListServiceFailure(null, result);
  return createApplicationSuccess(result.data?.list ?? list);
}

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

    return await saveRecipientList(createdList, null);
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
    const { activeList, actor, recipients } = input;
    return await saveRecipientList(
      {
        ...activeList,
        name: resolveRenamedRecipientListName(activeList.id, input.name),
        recipients,
        updatedAt: new Date().toISOString(),
        updatedByUid: actor?.uid ?? null,
        updatedByEmail: actor?.email ?? null,
      },
      activeList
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
): Promise<ApplicationOutcome<GlobalEmailRecipientList | null>> => {
  const validationError = resolveDeleteRecipientListError(
    input.canManageGlobalRecipientLists,
    input.recipientLists,
    input.listId
  );
  const fallbackList = resolveRecipientListFallback(input.recipientLists, input.listId);
  const expected = resolveRecipientListForSelection(input.recipientLists, input.listId);
  if (validationError || !fallbackList || !expected) {
    return buildRecipientListValidationFailure(
      null,
      validationError || 'No se encontró lista alternativa.'
    );
  }

  try {
    const deleteResult = await deleteGlobalEmailRecipientListWithResult(input.listId, expected);
    if (deleteResult.status !== 'success') {
      return buildRecipientListServiceFailure(null, deleteResult);
    }
    return createApplicationSuccess(fallbackList);
  } catch (error) {
    return buildRecipientListUnknownFailure(null, error, 'No se pudo eliminar la lista global.');
  }
};
