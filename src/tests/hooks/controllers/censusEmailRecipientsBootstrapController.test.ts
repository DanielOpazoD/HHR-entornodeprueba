import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCensusRecipientsBootstrap } from '@/features/census/email/controllers/censusEmailRecipientsBootstrapController';

vi.mock('@/services/storage/indexeddb/indexedDbSettingsService', () => ({
  getSetting: vi.fn(),
  saveSettings: vi.fn().mockResolvedValue('indexeddb'),
}));

vi.mock('@/features/census/email/services/emailRecipientListService', () => ({
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST: {
    id: 'census-default',
    name: 'Censo diario (predeterminado)',
    description: 'Lista global reutilizable para envios predeterminados de censo diario.',
  },
  ensureGlobalEmailRecipientList: vi.fn().mockResolvedValue(undefined),
  getGlobalEmailRecipientListsWithResult: vi.fn().mockResolvedValue({
    status: 'success',
    data: [],
    issues: [],
  }),
}));

import { getSetting, saveSettings } from '@/services/storage/indexeddb/indexedDbSettingsService';
import {
  ensureGlobalEmailRecipientList,
  getGlobalEmailRecipientListsWithResult,
} from '@/features/census/email/services/emailRecipientListService';

describe('censusEmailRecipientsBootstrapController', () => {
  const browserRuntime = {
    getLegacyRecipients: vi.fn(),
    clearLegacyRecipients: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns local recipients when user cannot manage global lists', async () => {
    vi.mocked(getSetting).mockResolvedValueOnce(['local@test.com']);

    const result = await resolveCensusRecipientsBootstrap({
      canManageGlobalRecipientLists: false,
      browserRuntime,
      activeListStorageKey: 'active',
      recipientsStorageKey: 'censusEmailRecipients',
      user: null,
    });

    expect(result.recipients).toEqual(['local@test.com']);
    expect(result.recipientsSource).toBe('local');
  });

  it('creates default global list when none exists', async () => {
    vi.mocked(getSetting)
      .mockResolvedValueOnce(['seed@test.com'])
      .mockResolvedValueOnce('census-default');
    vi.mocked(getGlobalEmailRecipientListsWithResult)
      .mockResolvedValueOnce({
        status: 'success',
        data: [],
        issues: [],
      } as never)
      .mockResolvedValueOnce({
        status: 'success',
        data: [
          {
            id: 'census-default',
            name: 'Global',
            description: null,
            recipients: ['seed@test.com'],
            scope: 'global',
            updatedAt: '2026-03-03T10:00:00.000Z',
            updatedByUid: null,
            updatedByEmail: null,
          },
        ],
        issues: [],
      } as never);

    const result = await resolveCensusRecipientsBootstrap({
      canManageGlobalRecipientLists: true,
      browserRuntime,
      activeListStorageKey: 'active',
      recipientsStorageKey: 'censusEmailRecipients',
      user: { email: 'admin@test.com', uid: '1' },
    });

    expect(ensureGlobalEmailRecipientList).toHaveBeenCalledWith(
      expect.objectContaining({
        listId: 'census-default',
        recipients: ['seed@test.com'],
      })
    );
    expect(result.recipientsSource).toBe('firebase');
    expect(result.lastRemoteRecipients).toEqual(['seed@test.com']);
    expect(result.recipientsSyncError).toBeNull();
    expect(result.activeRecipientListId).toBe('census-default');
  });

  it.each(['empty', 'offline'])(
    'retains the migrated selection when shared lists are %s',
    async mode => {
      vi.mocked(getSetting).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      if (mode === 'offline') {
        vi.mocked(getGlobalEmailRecipientListsWithResult).mockRejectedValueOnce(
          new Error('offline')
        );
      }
      browserRuntime.getLegacyRecipients.mockReturnValue(JSON.stringify(['legacy@test.com']));

      const result = await resolveCensusRecipientsBootstrap({
        canManageGlobalRecipientLists: true,
        browserRuntime,
        activeListStorageKey: 'active',
        recipientsStorageKey: 'censusEmailRecipients',
        user: { email: 'admin@test.com', uid: '1' },
      });

      expect(result.recipients).toEqual(['legacy@test.com']);
      expect(result.recipientsSource).toBe('local');
      expect(result.activeRecipientListId).toBe('census-default');
      expect(result.lastRemoteRecipients).toBeNull();
      expect(saveSettings).toHaveBeenCalledWith({ censusEmailRecipients: ['legacy@test.com'] });
      expect(browserRuntime.clearLegacyRecipients).toHaveBeenCalled();
    }
  );

  it.each(['localStorage', undefined] as const)(
    'keeps the browser copy when migration ends in %s',
    async savedTo => {
      vi.mocked(getSetting).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      vi.mocked(saveSettings).mockResolvedValueOnce(savedTo);
      browserRuntime.getLegacyRecipients.mockReturnValue(JSON.stringify(['legacy@example.test']));
      const result = await resolveCensusRecipientsBootstrap({
        canManageGlobalRecipientLists: false,
        canReadGlobalRecipientLists: true,
        browserRuntime,
        activeListStorageKey: 'active',
        recipientsStorageKey: 'censusEmailRecipients',
        user: null,
      });
      expect(result.recipients).toEqual(['legacy@example.test']);
      expect(browserRuntime.clearLegacyRecipients).not.toHaveBeenCalled();
    }
  );

  it('falls back to local recipients when firebase returns a failed outcome', async () => {
    vi.mocked(getSetting).mockResolvedValueOnce(['local@test.com']).mockResolvedValueOnce('night');
    vi.mocked(getGlobalEmailRecipientListsWithResult).mockResolvedValueOnce({
      status: 'failed',
      data: [],
      issues: [
        { message: 'firebase denied', userSafeMessage: 'No se pudo cargar la lista global.' },
      ],
      userSafeMessage: 'No se pudo cargar la lista global.',
    } as never);

    const result = await resolveCensusRecipientsBootstrap({
      canManageGlobalRecipientLists: true,
      browserRuntime,
      activeListStorageKey: 'active',
      recipientsStorageKey: 'censusEmailRecipients',
      user: { email: 'admin@test.com', uid: '1' },
    });

    expect(result.recipients).toEqual(['local@test.com']);
    expect(result.recipientsSource).toBe('local');
    expect(result.activeRecipientListId).toBe('night');
    expect(result.recipientsSyncError).toContain('No se pudo cargar la lista global');
  });
});
