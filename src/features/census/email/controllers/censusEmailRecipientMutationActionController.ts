import type { GlobalEmailRecipientList } from '@/services/email/emailRecipientListService';
import {
  resolveRecipientListForSelection,
  resolveRecipientListsAfterCreate,
  resolveRecipientListsAfterRename,
  resolveRecipientSelectionAfterDelete,
} from '@/features/census/email/controllers/censusEmailRecipientMutationController';
import {
  resolveActiveRecipientRuntimeState,
  type RecipientRuntimeState,
} from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import type {
  CensusRecipientListUseCasesModule,
  RecipientUseCaseResult,
} from '@/features/census/email/controllers/censusEmailRecipientUseCaseLoader';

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
