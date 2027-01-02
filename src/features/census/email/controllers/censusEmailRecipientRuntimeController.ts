import {
  resolveStoredRecipientSelection,
  type CensusRecipientSelectionSource,
  type CensusRecipientSelectionState,
} from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import { resolveApplicationOutcomeMessage } from '@/shared/contracts/applicationOutcomeMessage';
import {
  normalizeGlobalEmailRecipients,
  type GlobalEmailRecipientList,
} from '@/features/census/email/services/emailRecipientListSupport';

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

export interface RecipientReview {
  shared: GlobalEmailRecipientList | null;
  added: string[];
  removed: string[];
  fallbackName?: string;
  resolve: (apply: boolean) => void;
}

// Reapply only the local delta. An address removed elsewhere must not be
// reintroduced just because it was still present in the original draft.
export const buildRecipientReview = (
  state: RecipientRuntimeState,
  shared: GlobalEmailRecipientList | null,
  commit: (next: RecipientRuntimeState) => void
): RecipientReview => {
  const before = state.lastRemoteRecipients ?? [];
  const draft = normalizeGlobalEmailRecipients(state.recipients);
  const current = shared?.recipients ?? [];
  const added = draft.filter(address => !before.includes(address) && !current.includes(address));
  const removed = before.filter(address => !draft.includes(address) && current.includes(address));
  const lists = shared
    ? state.recipientLists.map(item => (item.id === shared.id ? shared : item))
    : state.recipientLists.filter(list => list.id !== state.activeRecipientListId);
  const active = shared ?? lists[0];
  return {
    shared,
    added,
    removed,
    fallbackName: shared ? undefined : active?.name,
    resolve: apply => {
      if (!active) return commit({ ...resolveStoredRecipientRuntimeState(null), recipients: [] });
      const next = resolveActiveRecipientRuntimeState(lists, active);
      if (apply && shared)
        next.recipients = [...current.filter(address => !removed.includes(address)), ...added];
      commit(next);
    },
  };
};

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
