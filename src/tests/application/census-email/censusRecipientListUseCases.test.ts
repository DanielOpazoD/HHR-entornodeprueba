import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  executeCreateCensusRecipientList,
  executeDeleteCensusRecipientList,
  executeLoadCensusRecipientRuntimeState,
  executeRenameCensusRecipientList,
  executeSyncCensusRecipientList,
} from '@/features/census/email/use-cases/censusRecipientListUseCases';
import * as emailRecipientListService from '@/features/census/email/services/emailRecipientListService';
import * as indexedDbSettingsService from '@/services/storage/indexeddb/indexedDbSettingsService';
import * as bootstrapController from '@/features/census/email/controllers/censusEmailRecipientsBootstrapController';
import type { CensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';

vi.mock('@/features/census/email/services/emailRecipientListService', () => ({
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST: {
    id: 'census-default',
    name: 'Destinatarios predeterminados de censo diario',
    description: 'Lista global reutilizable para envios predeterminados de censo diario.',
  },
  areGlobalEmailRecipientsEqual: (left: string[] = [], right: string[] = []) =>
    JSON.stringify(left) === JSON.stringify(right),
  buildGlobalEmailRecipientListId: vi.fn((name: string) => name.toLowerCase().replace(/\s+/g, '-')),
  deleteGlobalEmailRecipientListWithResult: vi.fn().mockResolvedValue({
    status: 'success',
    data: { deleted: true },
    issues: [],
  }),
  saveGlobalEmailRecipientListWithResult: vi.fn().mockResolvedValue({
    status: 'success',
    data: { saved: true },
    issues: [],
  }),
}));

vi.mock('@/features/census/email/controllers/censusEmailRecipientsBootstrapController', () => ({
  resolveCensusRecipientsBootstrap: vi.fn(),
}));

vi.mock('@/services/storage/indexeddb/indexedDbSettingsService', () => ({
  getSetting: vi.fn(),
}));

describe('censusRecipientListUseCases', () => {
  const browserRuntime: CensusEmailBrowserRuntime = {
    getLegacyRecipients: () => null,
    clearLegacyRecipients: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads the shared selection without a second local read', async () => {
    vi.mocked(bootstrapController.resolveCensusRecipientsBootstrap).mockResolvedValueOnce({
      recipients: ['a@test.com'],
      recipientsSource: 'firebase',
      recipientLists: [],
      activeRecipientListId: 'census-default',
      lastRemoteRecipients: ['a@test.com'],
      recipientsSyncError: null,
    });

    const result = await executeLoadCensusRecipientRuntimeState({
      enabled: true,
      recipientsStorageKey: 'recipients',
      canManageGlobalRecipientLists: true,
      browserRuntime,
      activeListStorageKey: 'key',
      user: null,
    });

    expect(result.status).toBe('success');
    expect(result.data?.recipients).toEqual(['a@test.com']);
    expect(indexedDbSettingsService.getSetting).not.toHaveBeenCalled();
  });

  it('loads stored runtime state when global management is disabled', async () => {
    vi.mocked(indexedDbSettingsService.getSetting)
      .mockResolvedValueOnce(['stored@test.com'])
      .mockResolvedValueOnce('custom-list');

    const result = await executeLoadCensusRecipientRuntimeState({
      canManageGlobalRecipientLists: false,
      browserRuntime,
      enabled: true,
      activeListStorageKey: 'active-key',
      recipientsStorageKey: 'recipients-key',
      user: null,
    });

    expect(result.status).toBe('success');
    expect(result.data).toMatchObject({
      recipients: ['stored@test.com'],
      activeRecipientListId: 'custom-list',
      recipientsSource: 'local',
    });
  });

  it('falls back to stored runtime state when bootstrap fails', async () => {
    vi.mocked(bootstrapController.resolveCensusRecipientsBootstrap).mockRejectedValueOnce(
      new Error('bootstrap failed')
    );
    vi.mocked(indexedDbSettingsService.getSetting)
      .mockResolvedValueOnce(['fallback@test.com'])
      .mockResolvedValueOnce('night');

    const result = await executeLoadCensusRecipientRuntimeState({
      canManageGlobalRecipientLists: true,
      browserRuntime,
      enabled: true,
      activeListStorageKey: 'active-key',
      recipientsStorageKey: 'recipients-key',
      user: null,
    });

    expect(result.status).toBe('success');
    expect(result.data).toMatchObject({
      recipients: ['fallback@test.com'],
      activeRecipientListId: 'night',
      recipientsSource: 'local',
    });
    expect(result.data?.recipientsSyncError).toBe('bootstrap failed');
  });

  it('keeps the stored runtime state when the UI is disabled even if management is allowed', async () => {
    vi.mocked(indexedDbSettingsService.getSetting)
      .mockResolvedValueOnce(['stored@test.com'])
      .mockResolvedValueOnce('custom-list');

    const result = await executeLoadCensusRecipientRuntimeState({
      canManageGlobalRecipientLists: true,
      browserRuntime,
      enabled: false,
      activeListStorageKey: 'active-key',
      recipientsStorageKey: 'recipients-key',
      user: null,
    });

    expect(bootstrapController.resolveCensusRecipientsBootstrap).not.toHaveBeenCalled();
    expect(result.status).toBe('success');
    expect(result.data).toMatchObject({
      recipients: ['stored@test.com'],
      activeRecipientListId: 'custom-list',
      recipientsSource: 'local',
    });
  });

  it('creates a list through the application layer', async () => {
    vi.mocked(
      emailRecipientListService.saveGlobalEmailRecipientListWithResult
    ).mockResolvedValueOnce({ status: 'success', data: { saved: true }, issues: [] });

    const result = await executeCreateCensusRecipientList({
      canManageGlobalRecipientLists: true,
      name: 'Nueva Lista',
      recipients: ['a@test.com'],
      recipientLists: [],
      actor: { email: 'admin@test.com' },
    });

    expect(result.status).toBe('success');
    expect(result.data?.name).toBe('Nueva Lista');
    expect(emailRecipientListService.saveGlobalEmailRecipientListWithResult).toHaveBeenCalledWith(
      expect.objectContaining({ listId: result.data?.id, updatedByEmail: 'admin@test.com' }),
      null
    );
  });

  it('renames a list through the application layer', async () => {
    vi.mocked(
      emailRecipientListService.saveGlobalEmailRecipientListWithResult
    ).mockResolvedValueOnce({ status: 'success', data: { saved: true }, issues: [] });

    const result = await executeRenameCensusRecipientList({
      canManageGlobalRecipientLists: true,
      activeList: {
        id: 'custom',
        name: 'Vieja',
        description: '',
        recipients: ['a@test.com'],
        scope: 'global',
        updatedAt: '',
        updatedByUid: null,
        updatedByEmail: null,
      },
      name: 'Nueva',
      recipients: ['a@test.com'],
      actor: { email: 'admin@test.com' },
    });

    expect(result.status).toBe('success');
    expect(result.data?.name).toBe('Nueva');
    expect(emailRecipientListService.saveGlobalEmailRecipientListWithResult).toHaveBeenCalledWith(
      expect.objectContaining({ listId: 'custom', name: 'Nueva' }),
      expect.objectContaining({ id: 'custom', name: 'Vieja' })
    );
  });

  it('deletes a list through the application layer', async () => {
    vi.mocked(
      emailRecipientListService.deleteGlobalEmailRecipientListWithResult
    ).mockResolvedValueOnce({ status: 'success', data: { deleted: true }, issues: [] });

    const result = await executeDeleteCensusRecipientList({
      canManageGlobalRecipientLists: true,
      listId: 'custom',
      recipientLists: [
        {
          id: 'custom',
          name: 'Custom',
          description: '',
          recipients: ['a@test.com'],
          scope: 'global',
          updatedAt: '',
          updatedByUid: null,
          updatedByEmail: null,
        },
        {
          id: 'fallback',
          name: 'Fallback',
          description: '',
          recipients: ['b@test.com'],
          scope: 'global',
          updatedAt: '',
          updatedByUid: null,
          updatedByEmail: null,
        },
      ],
    });

    expect(result.status).toBe('success');
    expect(result.data?.id).toBe('fallback');
  });

  it('skips recipient sync when there is nothing to persist', async () => {
    const result = await executeSyncCensusRecipientList({
      canManageGlobalRecipientLists: true,
      recipientsReady: true,
      recipients: ['a@test.com'],
      lastRemoteRecipients: ['a@test.com'],
      recipientLists: [],
      activeRecipientListId: 'census-default',
      actor: null,
    });

    expect(result.status).toBe('success');
    expect(result.data.skipped).toBe(true);
  });

  it('never writes a local selection to another list if the selected list was not loaded', async () => {
    const result = await executeSyncCensusRecipientList({
      canManageGlobalRecipientLists: true,
      recipientsReady: true,
      recipients: ['local@example.test'],
      lastRemoteRecipients: null,
      recipientLists: [
        {
          id: 'census-default',
          name: 'Global',
          scope: 'global',
          description: null,
          recipients: [],
          updatedAt: '',
          updatedByUid: null,
          updatedByEmail: null,
        },
      ],
      activeRecipientListId: 'night',
      actor: null,
    });
    expect(result.data.skipped).toBe(true);
    expect(emailRecipientListService.saveGlobalEmailRecipientListWithResult).not.toHaveBeenCalled();
  });
});
