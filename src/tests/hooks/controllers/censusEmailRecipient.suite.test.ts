import {
  resolveRecipientListForSelection,
  resolveRecipientListsAfterCreate,
  resolveRecipientListsAfterDelete,
  resolveRecipientListsAfterRename,
  resolveRecipientSelectionAfterDelete,
} from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import {
  applyRecipientSyncRuntimeMetadata,
  buildCreateRecipientListMutationSpec,
  buildDeleteRecipientListMutationSpec,
  buildRenameRecipientListMutationSpec,
  resolveActiveRecipientRuntimeState,
  resolveBootstrapRecipientFallbackMessage,
  resolveBootstrapRecipientRuntimeState,
  resolveRecipientMutationFailureMessage,
  resolveRecipientRuntimeMetadata,
  resolveRecipientSelectionRuntimeState,
  resolveRecipientSyncState,
  resolveStoredRecipientRuntimeState,
} from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import { CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST } from '@/services/email/emailRecipientListService';
import type { GlobalEmailRecipientList } from '@/services/email/emailRecipientListService';
import { describe, expect, it, vi } from 'vitest';

describe('censusEmailRecipientMutationActionController', () => {
  describe('censusEmailRecipientMutationActionController', () => {
    const actor = { uid: 'user-1', email: 'nurse@example.com' };
    const recipients = ['uno@example.com'];
    const buildList = (
      partial: Partial<GlobalEmailRecipientList> & Pick<GlobalEmailRecipientList, 'id' | 'name'>
    ): GlobalEmailRecipientList => ({
      description: '',
      recipients: [],
      scope: 'global',
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedByUid: actor.uid,
      updatedByEmail: actor.email,
      ...partial,
    });

    const recipientLists: GlobalEmailRecipientList[] = [
      buildList({
        ...CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
        recipients: [],
      }),
      buildList({
        id: 'custom-list',
        name: 'Personalizada',
        recipients: ['dos@example.com'],
      }),
    ];

    it('builds create mutation spec with expected fallback and runtime state', async () => {
      const executeCreateCensusRecipientList = vi.fn().mockResolvedValue({
        status: 'success',
        data: {
          id: 'new-list',
          name: 'Nueva lista',
          description: '',
          recipients,
          createdAt: '2026-01-02T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
          createdByUid: actor.uid,
          createdByEmail: actor.email,
          updatedByUid: actor.uid,
          updatedByEmail: actor.email,
        },
      });

      const spec = buildCreateRecipientListMutationSpec({
        canManageGlobalRecipientLists: true,
        name: 'Nueva lista',
        recipients,
        recipientLists,
        actor,
      });

      const result = await spec.execute({
        executeCreateCensusRecipientList,
      } as never);

      expect(spec.fallbackMessage).toBe('No se pudo crear la nueva lista global.');
      expect(executeCreateCensusRecipientList).toHaveBeenCalledWith({
        canManageGlobalRecipientLists: true,
        name: 'Nueva lista',
        recipients,
        recipientLists,
        actor,
      });
      expect(result.data?.id).toBe('new-list');

      const runtimeState = spec.resolveRuntimeState(result.data!);
      expect(runtimeState?.activeRecipientListId).toBe('new-list');
      expect(runtimeState?.recipients).toEqual(recipients);
    });

    it('builds rename mutation spec using the current active list', async () => {
      const executeRenameCensusRecipientList = vi.fn().mockResolvedValue({
        status: 'success',
        data: {
          ...recipientLists[1],
          name: 'Renombrada',
          recipients,
        },
      });

      const spec = buildRenameRecipientListMutationSpec({
        canManageGlobalRecipientLists: true,
        activeRecipientListId: 'custom-list',
        name: 'Renombrada',
        recipients,
        recipientLists,
        actor,
      });

      const result = await spec.execute({
        executeRenameCensusRecipientList,
      } as never);

      expect(spec.fallbackMessage).toBe('No se pudo actualizar el nombre de la lista global.');
      expect(executeRenameCensusRecipientList).toHaveBeenCalledWith({
        canManageGlobalRecipientLists: true,
        activeList: recipientLists[1],
        name: 'Renombrada',
        recipients,
        actor,
      });
      expect(spec.resolveRuntimeState(result.data!)?.activeRecipientListId).toBe('custom-list');
    });

    it('builds delete mutation spec with fallback runtime state', async () => {
      const executeDeleteCensusRecipientList = vi.fn().mockResolvedValue({
        status: 'success',
        data: { fallbackList: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST },
      });

      const spec = buildDeleteRecipientListMutationSpec({
        canManageGlobalRecipientLists: true,
        recipientLists,
        listId: 'custom-list',
      });

      const result = await spec.execute({
        executeDeleteCensusRecipientList,
      } as never);

      expect(spec.fallbackMessage).toBe('No se pudo eliminar la lista global seleccionada.');
      expect(executeDeleteCensusRecipientList).toHaveBeenCalledWith({
        canManageGlobalRecipientLists: true,
        recipientLists,
        listId: 'custom-list',
      });
      expect(spec.resolveRuntimeState(result.data!)?.activeRecipientListId).toBe(
        CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id
      );
      expect(spec.resolveRuntimeState({ fallbackList: null })).toBeNull();
    });
  });
});

describe('censusEmailRecipientMutationController', () => {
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

      expect(resolveRecipientListsAfterCreate(lists, created)).toEqual({
        recipientLists: [created, ...lists],
        activeRecipientList: created,
      });
    });

    it('upserts the renamed list without changing the rest of the collection', () => {
      expect(
        resolveRecipientListsAfterRename(lists, {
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

    it('resolves the next active list after deleting the current global list', () => {
      expect(
        resolveRecipientSelectionAfterDelete({
          recipientLists: lists,
          listId: 'custom',
          fallbackList: lists[0],
        })
      ).toEqual({
        recipientLists: [lists[0]],
        activeRecipientListId: 'default',
      });
    });
  });
});

describe('censusEmailRecipientRuntimeController', () => {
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

    it('maps mutation failures through the shared outcome message resolver', () => {
      expect(
        resolveRecipientMutationFailureMessage(
          {
            status: 'error',
            userSafeMessage: 'Mutation custom failed',
          },
          'fallback'
        )
      ).toBe('Mutation custom failed');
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

    it('builds a bootstrap runtime state preserving remote recipients and sync error', () => {
      expect(
        resolveBootstrapRecipientRuntimeState({
          recipientLists: [
            {
              id: 'census-default',
              name: 'Censo',
              description: 'desc',
              recipients: ['uno@example.com'],
              scope: 'global',
              updatedAt: '2026-04-14T10:00:00.000Z',
              updatedByUid: null,
              updatedByEmail: null,
            },
          ],
          recipients: ['uno@example.com'],
          recipientsSource: 'firebase',
          activeRecipientListId: 'census-default',
          lastRemoteRecipients: ['uno@example.com'],
          syncError: 'bootstrap warning',
        })
      ).toEqual({
        recipientLists: [
          {
            id: 'census-default',
            name: 'Censo',
            description: 'desc',
            recipients: ['uno@example.com'],
            scope: 'global',
            updatedAt: '2026-04-14T10:00:00.000Z',
            updatedByUid: null,
            updatedByEmail: null,
          },
        ],
        recipients: ['uno@example.com'],
        recipientsSource: 'firebase',
        activeRecipientListId: 'census-default',
        recipientsSyncError: 'bootstrap warning',
        lastRemoteRecipients: ['uno@example.com'],
      });
    });

    it('builds the active recipient runtime state from a selected remote list', () => {
      expect(
        resolveActiveRecipientRuntimeState(
          [
            {
              id: 'census-default',
              name: 'Censo',
              description: 'desc',
              recipients: ['uno@example.com'],
              scope: 'global',
              updatedAt: '2026-04-14T10:00:00.000Z',
              updatedByUid: null,
              updatedByEmail: null,
            },
          ],
          {
            id: 'census-default',
            name: 'Censo',
            description: 'desc',
            recipients: ['uno@example.com'],
            scope: 'global',
            updatedAt: '2026-04-14T10:00:00.000Z',
            updatedByUid: null,
            updatedByEmail: null,
          }
        )
      ).toEqual({
        recipientLists: [
          {
            id: 'census-default',
            name: 'Censo',
            description: 'desc',
            recipients: ['uno@example.com'],
            scope: 'global',
            updatedAt: '2026-04-14T10:00:00.000Z',
            updatedByUid: null,
            updatedByEmail: null,
          },
        ],
        recipients: ['uno@example.com'],
        recipientsSource: 'firebase',
        activeRecipientListId: 'census-default',
        recipientsSyncError: null,
        lastRemoteRecipients: ['uno@example.com'],
      });
    });

    it('projects runtime state into explicit metadata for render-safe consumers', () => {
      expect(
        resolveRecipientRuntimeMetadata({
          recipientLists: [],
          recipients: ['uno@example.com'],
          recipientsSource: 'firebase',
          activeRecipientListId: 'census-default',
          recipientsSyncError: null,
          lastRemoteRecipients: ['uno@example.com'],
        })
      ).toEqual({
        recipientsReady: true,
        activeRecipientListId: 'census-default',
        lastRemoteRecipients: ['uno@example.com'],
      });
    });

    it('merges sync updates without losing existing runtime metadata', () => {
      expect(
        applyRecipientSyncRuntimeMetadata(
          {
            recipientsReady: true,
            activeRecipientListId: 'custom-list',
            lastRemoteRecipients: ['anterior@example.com'],
          },
          {
            recipientsSource: 'firebase',
            recipientsSyncError: null,
            lastRemoteRecipients: ['nuevo@example.com'],
          }
        )
      ).toEqual({
        recipientsReady: true,
        activeRecipientListId: 'custom-list',
        lastRemoteRecipients: ['nuevo@example.com'],
      });

      expect(
        applyRecipientSyncRuntimeMetadata(
          {
            recipientsReady: true,
            activeRecipientListId: 'custom-list',
            lastRemoteRecipients: ['anterior@example.com'],
          },
          {
            recipientsSource: null,
            recipientsSyncError: 'sync failed',
            lastRemoteRecipients: null,
          }
        )
      ).toEqual({
        recipientsReady: true,
        activeRecipientListId: 'custom-list',
        lastRemoteRecipients: ['anterior@example.com'],
      });
    });

    it('resolves selection runtime state depending on permissions and existing lists', () => {
      expect(
        resolveRecipientSelectionRuntimeState({
          canManageGlobalRecipientLists: false,
          recipientLists: [],
          listId: 'custom',
        })
      ).toEqual({
        shouldApplyActiveList: false,
        activeRecipientListId: 'custom',
      });

      expect(
        resolveRecipientSelectionRuntimeState({
          canManageGlobalRecipientLists: true,
          recipientLists: [
            {
              id: 'census-default',
              name: 'Censo',
              description: 'desc',
              recipients: ['uno@example.com'],
              scope: 'global',
              updatedAt: '2026-04-14T10:00:00.000Z',
              updatedByUid: null,
              updatedByEmail: null,
            },
          ],
          listId: 'census-default',
        })
      ).toEqual({
        shouldApplyActiveList: true,
        runtimeState: {
          recipientLists: [
            {
              id: 'census-default',
              name: 'Censo',
              description: 'desc',
              recipients: ['uno@example.com'],
              scope: 'global',
              updatedAt: '2026-04-14T10:00:00.000Z',
              updatedByUid: null,
              updatedByEmail: null,
            },
          ],
          recipients: ['uno@example.com'],
          recipientsSource: 'firebase',
          activeRecipientListId: 'census-default',
          recipientsSyncError: null,
          lastRemoteRecipients: ['uno@example.com'],
        },
      });
    });
  });
});
