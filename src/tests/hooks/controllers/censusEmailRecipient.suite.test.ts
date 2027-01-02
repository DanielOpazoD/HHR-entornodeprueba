import {
  resolveRecipientListForSelection,
  upsertRecipientListState,
  resolveRecipientListsAfterDelete,
} from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import {
  resolveActiveRecipientRuntimeState,
  resolveBootstrapRecipientFallbackMessage,
  resolveRecipientSyncState,
  resolveStoredRecipientRuntimeState,
} from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import { CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST } from '@/features/census/email/services/emailRecipientListService';
import type { GlobalEmailRecipientList } from '@/features/census/email/services/emailRecipientListService';
import { describe, expect, it } from 'vitest';

describe('censusEmailRecipientMutationController', () => {
  const lists: GlobalEmailRecipientList[] = [
    {
      id: 'default',
      name: 'Default',
      description: '',
      recipients: ['a@example.com'],
      scope: 'global',
      updatedAt: '2026-04-14T00:00:00.000Z',
      updatedByUid: 'u1',
      updatedByEmail: 'a@example.com',
    },
    {
      id: 'custom',
      name: 'Custom',
      description: '',
      recipients: ['b@example.com'],
      scope: 'global',
      updatedAt: '2026-04-14T00:00:00.000Z',
      updatedByUid: 'u2',
      updatedByEmail: 'b@example.com',
    },
  ];

  it('resolves the selected recipient list when it exists', () => {
    expect(resolveRecipientListForSelection(lists, 'custom')).toMatchObject({
      id: 'custom',
      name: 'Custom',
    });
    expect(resolveRecipientListForSelection(lists, 'missing')).toBeUndefined();
  });

  it('removes a deleted list from the available recipient lists', () => {
    expect(resolveRecipientListsAfterDelete(lists, 'custom')).toEqual([
      {
        id: 'default',
        name: 'Default',
        description: '',
        recipients: ['a@example.com'],
        scope: 'global',
        updatedAt: '2026-04-14T00:00:00.000Z',
        updatedByUid: 'u1',
        updatedByEmail: 'a@example.com',
      },
    ]);
  });

  it('adds a created list and marks it as the next active list', () => {
    const created = {
      id: 'new-list',
      name: 'Nueva',
      description: '',
      recipients: ['c@example.com'],
      scope: 'global',
      updatedAt: '2026-04-14T00:00:00.000Z',
      updatedByUid: 'u3',
      updatedByEmail: 'c@example.com',
    } satisfies GlobalEmailRecipientList;

    expect(upsertRecipientListState(lists, created)).toEqual([created, ...lists]);
  });
  it('upserts the renamed list without changing the rest of the collection', () => {
    expect(
      upsertRecipientListState(lists, {
        ...lists[1],
        name: 'Renombrada',
      })
    ).toEqual([
      lists[0],
      {
        ...lists[1],
        name: 'Renombrada',
      },
    ]);
  });
});
describe('censusEmailRecipientRuntimeController', () => {
  it('builds the fallback bootstrap message', () => {
    expect(resolveBootstrapRecipientFallbackMessage({ status: 'error' })).toBe(
      'No se pudo cargar la lista global compartida. Se usará la copia local.'
    );
  });

  it('promotes synced recipients to firebase source when sync succeeds', () => {
    expect(
      resolveRecipientSyncState(
        {
          status: 'success',
          data: { skipped: false },
        },
        ['uno@example.com']
      )
    ).toEqual({
      recipientsSource: 'firebase',
      recipientsSyncError: null,
      lastRemoteRecipients: ['uno@example.com'],
    });
  });

  it('keeps source unchanged when sync succeeds but was skipped', () => {
    expect(
      resolveRecipientSyncState(
        {
          status: 'success',
          data: { skipped: true },
        },
        ['uno@example.com']
      )
    ).toEqual({
      recipientsSource: null,
      recipientsSyncError: null,
      lastRemoteRecipients: null,
    });
  });

  it('returns a user-safe sync error when sync fails', () => {
    expect(
      resolveRecipientSyncState(
        {
          status: 'error',
          userSafeMessage: 'Sync custom failed',
        },
        ['uno@example.com']
      )
    ).toEqual({
      recipientsSource: null,
      recipientsSyncError: 'Sync custom failed',
      lastRemoteRecipients: null,
    });
  });

  it('builds a stored runtime state with sync metadata reset', () => {
    expect(
      resolveStoredRecipientRuntimeState(['Local@Test.com'], 'custom-list', 'sync failed')
    ).toEqual({
      recipientLists: [],
      recipients: ['local@test.com'],
      recipientsSource: 'local',
      activeRecipientListId: 'custom-list',
      recipientsSyncError: 'sync failed',
      lastRemoteRecipients: null,
    });
  });

  it('keeps confirmed addresses on bootstrap and resets the warning on selection', () => {
    const list: GlobalEmailRecipientList = {
      ...CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
      recipients: ['uno@example.com'],
      scope: 'global',
      updatedAt: '2026-04-14T10:00:00.000Z',
      updatedByUid: null,
      updatedByEmail: null,
    };
    const selected = {
      recipientLists: [list],
      recipients: list.recipients,
      recipientsSource: 'firebase' as const,
      activeRecipientListId: list.id,
      lastRemoteRecipients: list.recipients,
    };
    expect(resolveActiveRecipientRuntimeState([list], list)).toEqual({
      ...selected,
      recipientsSyncError: null,
    });
  });
});
