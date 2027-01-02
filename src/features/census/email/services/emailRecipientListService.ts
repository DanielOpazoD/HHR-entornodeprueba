import { doc, runTransaction } from 'firebase/firestore';
import { defaultFirestoreServiceRuntime as runtime } from '@/services/storage/firestore/firestoreServiceRuntime';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { firestoreDb } from '@/services/storage/firestore';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { classifySyncError } from '@/services/storage/syncErrorCatalog';
import {
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';

import { resolveApplicationOutcomeMessage } from '@/shared/contracts/applicationOutcomeMessage';
import {
  recipientListError,
  buildEnsuredGlobalEmailRecipientList,
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
  EMAIL_RECIPIENT_LISTS_COLLECTION,
  GLOBAL_EMAIL_RECIPIENT_LIST_QUERY,
  normalizeGlobalEmailRecipientList,
  normalizeGlobalEmailRecipientLists,
  normalizeGlobalEmailRecipients,
  areGlobalEmailRecipientsEqual,
  type GlobalEmailRecipientList,
  type SaveGlobalEmailRecipientListInput,
} from '@/features/census/email/services/emailRecipientListSupport';

export {
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
  normalizeGlobalEmailRecipients,
  type GlobalEmailRecipientList,
};

type GlobalEmailRecipientListOutcome<T> = ApplicationOutcome<T>;

export const getGlobalEmailRecipientListsWithResult = async (): Promise<
  GlobalEmailRecipientListOutcome<GlobalEmailRecipientList[]>
> => {
  try {
    const rawLists = await firestoreDb.getDocs<Partial<GlobalEmailRecipientList>>(
      EMAIL_RECIPIENT_LISTS_COLLECTION,
      GLOBAL_EMAIL_RECIPIENT_LIST_QUERY
    );

    return createApplicationSuccess(normalizeGlobalEmailRecipientLists(rawLists));
  } catch (error) {
    recordOperationalErrorTelemetry('integration', 'get_global_email_recipient_lists', error, {
      code: 'email_recipient_lists_fetch_failed',
      message: 'Failed to fetch global recipient lists.',
      // A denied read means the session lost access; the session guard handles and explains
      // that, and a mail cannot fix it. Logged as degraded, not mailed as a failure.
      severity: classifySyncError(error).category === 'authorization' ? 'warning' : 'error',
      userSafeMessage: 'No se pudieron cargar las listas globales de destinatarios.',
    });
    return createApplicationFailed(
      [],
      [
        {
          kind: 'unknown',
          message: 'No se pudieron cargar las listas globales de destinatarios.',
          userSafeMessage: 'No se pudieron cargar las listas globales de destinatarios.',
        },
      ]
    );
  }
};

// The snapshot is the one the editor saw, even if Firestore retries the callback.
const writeList = async (
  id: string,
  expected: GlobalEmailRecipientList | null,
  next: GlobalEmailRecipientList | null
) => {
  const session = guardAuthoringSession();
  await runtime.ready;
  const db = runtime.getDb();
  const ref = doc(db, EMAIL_RECIPIENT_LISTS_COLLECTION, id);
  return runTransaction(db, async transaction => {
    session.check();
    const snapshot = await transaction.get(ref);
    session.check();
    const current = normalizeGlobalEmailRecipientList(id, snapshot.data() ?? null);
    const matches =
      expected && current
        ? expected.id === id &&
          expected.updatedAt === current.updatedAt &&
          expected.name === current.name &&
          expected.description === current.description &&
          areGlobalEmailRecipientsEqual(expected.recipients, current.recipients)
        : expected === current;
    if (!matches || (!next && !current)) return current;
    if (next) transaction.set(ref, next);
    else transaction.delete(ref);
    return undefined;
  });
};

const staleList = {
  kind: 'conflict',
  message: 'La lista cambió en otro equipo. Revisa los destinatarios antes de continuar.',
} as const;

export const saveGlobalEmailRecipientListWithResult = async (
  input: SaveGlobalEmailRecipientListInput,
  expected: GlobalEmailRecipientList | null = null
): Promise<
  GlobalEmailRecipientListOutcome<{
    saved: boolean;
    list?: GlobalEmailRecipientList;
    conflict?: GlobalEmailRecipientList | null;
  }>
> => {
  const { listId } = input;
  try {
    const list = buildEnsuredGlobalEmailRecipientList(input);
    const error = recipientListError(list.recipients);
    if (error)
      return createApplicationFailed({ saved: false }, [{ kind: 'validation', message: error }]);
    const conflict = await writeList(listId, expected, list);
    if (conflict !== undefined)
      return createApplicationFailed({ saved: false, conflict }, [staleList]);
    return createApplicationSuccess({ saved: true, list });
  } catch (error) {
    recordOperationalErrorTelemetry('integration', 'save_global_email_recipient_list', error, {
      code: 'email_recipient_list_save_failed',
      message: 'Failed to save global recipient list.',
      severity: 'error',
      context: { listId },
      userSafeMessage: 'No se pudo guardar la lista global de destinatarios.',
    });
    return createApplicationFailed({ saved: false }, [
      {
        kind: 'unknown',
        message: 'No se pudo guardar la lista global de destinatarios.',
        userSafeMessage: 'No se pudo guardar la lista global de destinatarios.',
      },
    ]);
  }
};

export const deleteGlobalEmailRecipientListWithResult = async (
  listId: string,
  expected: GlobalEmailRecipientList
): Promise<GlobalEmailRecipientListOutcome<{ deleted: boolean }>> => {
  try {
    if ((await writeList(listId, expected, null)) !== undefined)
      return createApplicationFailed({ deleted: false }, [staleList]);
    return createApplicationSuccess({ deleted: true });
  } catch (error) {
    recordOperationalErrorTelemetry('integration', 'delete_global_email_recipient_list', error, {
      code: 'email_recipient_list_delete_failed',
      message: 'Failed to delete global recipient list.',
      severity: 'error',
      context: { listId },
      userSafeMessage: 'No se pudo eliminar la lista global de destinatarios.',
    });
    return createApplicationFailed({ deleted: false }, [
      {
        kind: 'unknown',
        message: 'No se pudo eliminar la lista global de destinatarios.',
        userSafeMessage: 'No se pudo eliminar la lista global de destinatarios.',
      },
    ]);
  }
};

export const ensureGlobalEmailRecipientList = async (
  input: SaveGlobalEmailRecipientListInput
): Promise<GlobalEmailRecipientList> => {
  const result = await saveGlobalEmailRecipientListWithResult(input);
  const list = result.data.list ?? result.data.conflict;
  if (list) return list;
  throw new Error(resolveApplicationOutcomeMessage(result, 'No se pudo preparar la lista global.'));
};
