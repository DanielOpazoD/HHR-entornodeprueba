import { CENSUS_DEFAULT_RECIPIENTS } from '@/constants/email';
import { resolveFailedApplicationOutcomeMessage } from '@/shared/contracts/applicationOutcomeMessage';
import type { CensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import {
  resolveLegacyRecipients,
  resolveStoredRecipients,
} from '@/features/census/email/controllers/censusEmailRecipientsController';
import {
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
  ensureGlobalEmailRecipientList,
  getGlobalEmailRecipientListsWithResult,
  type GlobalEmailRecipientList,
} from '@/services/email/emailRecipientListService';
import { getSetting, saveSettings } from '@/services/storage/indexeddb/indexedDbSettingsService';
import { censusEmailBootstrapLogger } from '@/hooks/hookLoggers';

export interface CensusEmailRecipientsBootstrapResult {
  recipients: string[];
  recipientsSource: 'firebase' | 'local' | 'default';
  recipientLists: GlobalEmailRecipientList[];
  activeRecipientList: GlobalEmailRecipientList | null;
  storedActiveListId?: string | null;
  syncError: string | null;
}

interface ResolveCensusRecipientsBootstrapParams {
  canReadGlobalRecipientLists?: boolean;
  canManageGlobalRecipientLists: boolean;
  browserRuntime: CensusEmailBrowserRuntime;
  activeListStorageKey: string;
  recipientsStorageKey: string;
  user: { uid?: string; email?: string | null } | null;
}

const readSharedLists = async () => {
  const result = await getGlobalEmailRecipientListsWithResult();
  const error = resolveFailedApplicationOutcomeMessage(
    result,
    'No se pudo cargar la lista global compartida.'
  );
  if (error) throw new Error(error);
  return result.data;
};

const resolvePreferredActiveList = (
  lists: GlobalEmailRecipientList[],
  storedActiveListId: string | null
): GlobalEmailRecipientList | null => {
  if (lists.length === 0) {
    return null;
  }

  if (storedActiveListId) {
    const storedList = lists.find(list => list.id === storedActiveListId);
    if (storedList) {
      return storedList;
    }
  }

  return lists.find(list => list.id === CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id) ?? lists[0] ?? null;
};

export const resolveCensusRecipientsBootstrap = async ({
  canReadGlobalRecipientLists,
  canManageGlobalRecipientLists,
  browserRuntime,
  activeListStorageKey,
  recipientsStorageKey,
  user,
}: ResolveCensusRecipientsBootstrapParams): Promise<CensusEmailRecipientsBootstrapResult> => {
  const canLoadGlobalLists = canReadGlobalRecipientLists ?? canManageGlobalRecipientLists;
  const [stored, storedActiveListId] = await Promise.all([
    getSetting<string[] | null>(recipientsStorageKey, null),
    canLoadGlobalLists ? getSetting<string | null>(activeListStorageKey, null) : null,
  ]);
  let localRecipients = resolveStoredRecipients(stored);
  const localSelection = (
    syncError: string | null = null
  ): CensusEmailRecipientsBootstrapResult => ({
    recipients: localRecipients ?? CENSUS_DEFAULT_RECIPIENTS,
    recipientsSource: localRecipients ? 'local' : 'default',
    recipientLists: [],
    activeRecipientList: null,
    storedActiveListId: syncError ? storedActiveListId : null,
    syncError,
  });
  if (!canLoadGlobalLists) return localSelection();

  if (!localRecipients) {
    localRecipients = resolveLegacyRecipients(browserRuntime.getLegacyRecipients());
    if (localRecipients) {
      const savedTo = await saveSettings({ [recipientsStorageKey]: localRecipients });
      // The fallback uses the same localStorage key as the original.
      if (savedTo === 'indexeddb') browserRuntime.clearLegacyRecipients();
    }
  }

  try {
    let lists = await readSharedLists();
    if (lists.length === 0 && canManageGlobalRecipientLists) {
      await ensureGlobalEmailRecipientList({
        listId: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id,
        name: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.name,
        description: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.description,
        recipients: localRecipients ?? CENSUS_DEFAULT_RECIPIENTS,
        updatedByUid: user?.uid ?? null,
        updatedByEmail: user?.email ?? null,
      });
      lists = await readSharedLists();
    }

    const activeRecipientList = resolvePreferredActiveList(lists, storedActiveListId);
    if (activeRecipientList) {
      return {
        recipients: activeRecipientList.recipients,
        recipientsSource: 'firebase',
        recipientLists: lists,
        activeRecipientList,
        syncError: null,
      };
    }
  } catch (error) {
    censusEmailBootstrapLogger.warn('Failed to load global recipient lists', error);
    return localSelection('No se pudo cargar la lista global compartida. Se usará la copia local.');
  }

  return localSelection();
};
