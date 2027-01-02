import { CENSUS_DEFAULT_RECIPIENTS } from '@/constants/email';
import {
  areGlobalEmailRecipientsEqual,
  buildGlobalEmailRecipientListId,
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
  type GlobalEmailRecipientList,
} from '@/features/census/email/services/emailRecipientListSupport';
import { resolveStoredRecipients } from '@/features/census/email/controllers/censusEmailRecipientsController';

interface RecipientListActor {
  uid?: string | null;
  email?: string | null;
}

export type CensusRecipientSelectionSource = 'firebase' | 'local' | 'default';

export interface CensusRecipientSelectionState {
  recipients: string[];
  recipientsSource: CensusRecipientSelectionSource;
  activeRecipientListId: string;
}

export interface DeferredRecipientSyncInput {
  canManageGlobalRecipientLists: boolean;
  recipientsReady: boolean;
  recipients: string[];
  lastRemoteRecipients: string[] | null;
  recipientLists: GlobalEmailRecipientList[];
  activeRecipientListId: string;
  actor: { uid?: string; email?: string | null } | null;
}

export const resolveCreateRecipientListError = (
  canManageGlobalRecipientLists: boolean,
  name: string
): string | null => {
  if (!canManageGlobalRecipientLists) {
    return 'Tu usuario no tiene permisos para crear listas globales.';
  }
  if (!name.trim()) {
    return 'Debes ingresar un nombre para la nueva lista.';
  }
  return null;
};

export const resolveRenameRecipientListError = (
  canManageGlobalRecipientLists: boolean,
  activeList: GlobalEmailRecipientList | undefined,
  name: string
): string | null => {
  if (!canManageGlobalRecipientLists) {
    return 'Tu usuario no tiene permisos para editar listas globales.';
  }
  if (!activeList || !name.trim()) {
    return 'Debes ingresar un nombre valido para la lista.';
  }
  return null;
};

export const resolveDeleteRecipientListError = (
  canManageGlobalRecipientLists: boolean,
  recipientLists: GlobalEmailRecipientList[],
  listId: string
): string | null => {
  if (!canManageGlobalRecipientLists) {
    return 'Tu usuario no tiene permisos para eliminar listas globales.';
  }
  if (recipientLists.length <= 1) {
    return 'Debe existir al menos una lista global de correos.';
  }
  if (!recipientLists.some(list => list.id !== listId)) {
    return 'No se encontro una lista alternativa para mantener activa.';
  }
  return null;
};

export const buildCreatedRecipientList = (
  name: string,
  recipients: string[],
  existingIds: string[],
  actor: RecipientListActor | null
): GlobalEmailRecipientList => {
  const trimmedName = name.trim();
  const description = `Lista global creada desde el modulo de correo de censo: ${trimmedName}.`;

  return {
    id: buildGlobalEmailRecipientListId(trimmedName, existingIds),
    name: trimmedName,
    description,
    recipients,
    scope: 'global',
    updatedAt: new Date().toISOString(),
    updatedByUid: actor?.uid ?? null,
    updatedByEmail: actor?.email ?? null,
  };
};

export const resolveRenamedRecipientListName = (
  activeListId: string,
  requestedName: string
): string =>
  activeListId === CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id
    ? CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.name
    : requestedName.trim();

export const resolveRecipientListFallback = (
  recipientLists: GlobalEmailRecipientList[],
  listId: string
): GlobalEmailRecipientList | null => recipientLists.find(list => list.id !== listId) ?? null;

export const upsertRecipientListState = (
  previousLists: GlobalEmailRecipientList[],
  nextList: GlobalEmailRecipientList
): GlobalEmailRecipientList[] => {
  const existingIndex = previousLists.findIndex(list => list.id === nextList.id);
  if (existingIndex === -1) {
    return [nextList, ...previousLists];
  }

  const updatedLists = [...previousLists];
  updatedLists[existingIndex] = nextList;
  return updatedLists;
};

export const resolveRecipientListForSelection = (
  recipientLists: GlobalEmailRecipientList[],
  listId: string
): GlobalEmailRecipientList | undefined => recipientLists.find(list => list.id === listId);

export const resolveRecipientListsAfterDelete = (
  recipientLists: GlobalEmailRecipientList[],
  listId: string
): GlobalEmailRecipientList[] => recipientLists.filter(list => list.id !== listId);

export const resolveStoredRecipientSelection = (
  storedRecipients: string[] | null,
  storedActiveListId?: string | null
): CensusRecipientSelectionState => {
  const resolvedStoredRecipients = resolveStoredRecipients(storedRecipients);
  return {
    recipients: resolvedStoredRecipients ?? CENSUS_DEFAULT_RECIPIENTS,
    recipientsSource: resolvedStoredRecipients ? 'local' : 'default',
    activeRecipientListId: storedActiveListId ?? CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id,
  };
};

export const shouldSkipRecipientSync = (input: {
  canManageGlobalRecipientLists: boolean;
  recipientsReady: boolean;
  recipients: string[];
  lastRemoteRecipients: string[] | null;
}): boolean =>
  !input.canManageGlobalRecipientLists ||
  !input.recipientsReady ||
  areGlobalEmailRecipientsEqual(input.recipients, input.lastRemoteRecipients);

export const buildRecipientSyncPayload = (input: {
  activeList: GlobalEmailRecipientList;
  recipients: string[];
  actor: { uid?: string; email?: string | null } | null;
}) => ({
  listId: input.activeList.id,
  name: input.activeList.name,
  description: input.activeList.description ?? CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.description,
  recipients: input.recipients,
  updatedByUid: input.actor?.uid ?? null,
  updatedByEmail: input.actor?.email ?? null,
});

export const resolveDeferredRecipientSyncInput = (
  input: DeferredRecipientSyncInput
): DeferredRecipientSyncInput | null =>
  shouldSkipRecipientSync(input) ||
  !resolveRecipientListForSelection(input.recipientLists, input.activeRecipientListId)
    ? null
    : input;
