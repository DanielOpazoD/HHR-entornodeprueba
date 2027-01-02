import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import {
  areGlobalEmailRecipientsEqual,
  buildGlobalEmailRecipientListId,
} from '@/features/census/email/services/emailRecipientListSupport';
import {
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
  getGlobalEmailRecipientListsWithResult,
  normalizeGlobalEmailRecipients,
  saveGlobalEmailRecipientListWithResult,
  deleteGlobalEmailRecipientListWithResult,
  ensureGlobalEmailRecipientList,
} from '@/features/census/email/services/emailRecipientListService';

const tx = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
vi.mock('@/services/storage/firestore/firestoreServiceRuntime', () => ({
  defaultFirestoreServiceRuntime: { getDb: () => ({}) },
}));
vi.mock('firebase/firestore', () => ({
  doc: (_: unknown, collection: string, id: string) => collection + '/' + id,
  runTransaction: (_: unknown, run: (t: typeof tx) => unknown) => run(tx),
}));
vi.mock('@/services/storage/firestore', () => ({
  firestoreDb: {
    getDocs: vi.fn().mockResolvedValue([]),
  },
}));

import { firestoreDb } from '@/services/storage/firestore';
import {
  clearOperationalTelemetryEvents,
  getOperationalTelemetryEvents,
} from '@/services/observability/operationalTelemetryRecorder';

describe('emailRecipientListService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearOperationalTelemetryEvents();
    tx.get.mockResolvedValue({ data: () => undefined });
  });
  afterEach(() => {
    setSessionGeneration(null);
  });

  it('keeps malformed addresses visible for correction and deduplicates entries', () => {
    expect(
      normalizeGlobalEmailRecipients([' A@MAIL.COM ', 'bad-email', 'a@mail.com', '', 1] as unknown)
    ).toEqual(['a@mail.com', 'bad-email']);
  });

  it('compares recipient lists after normalization', () => {
    expect(areGlobalEmailRecipientsEqual(['A@mail.com'], ['a@mail.com'])).toBe(true);
    expect(areGlobalEmailRecipientsEqual(['a@mail.com'], ['b@mail.com'])).toBe(false);
  });

  it('builds unique ids from user-provided names', () => {
    expect(buildGlobalEmailRecipientListId('Lista Jefatura', ['lista-jefatura'])).toBe(
      'lista-jefatura-2'
    );
  });

  it('persists a normalized global list', async () => {
    await saveGlobalEmailRecipientListWithResult({
      listId: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id,
      name: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.name,
      description: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.description,
      recipients: ['A@MAIL.COM', 'a@mail.com'],
      updatedByUid: 'user-1',
      updatedByEmail: 'admin@test.com',
    });

    expect(tx.set).toHaveBeenCalledWith(
      'emailRecipientLists/' + CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id,
      expect.objectContaining({
        recipients: ['a@mail.com'],
        updatedByUid: 'user-1',
        updatedByEmail: 'admin@test.com',
      })
    );
  });

  it.each([
    { recipients: ['valid@example.invalid', 'bad-email'] },
    { recipients: Array.from({ length: 26 }, (_, i) => `test${i}@example.invalid`) },
  ])('rejects the whole invalid list before opening a transaction', async ({ recipients }) => {
    const result = await saveGlobalEmailRecipientListWithResult({
      listId: 'night',
      name: 'Noche',
      recipients,
    });
    expect(result.status).toBe('failed');
    expect(result.issues[0].kind).toBe('validation');
    expect(tx.get).not.toHaveBeenCalled();
    expect(tx.set).not.toHaveBeenCalled();
  });

  it('returns a typed save failure when persistence fails', async () => {
    tx.get.mockRejectedValueOnce(new Error('boom'));

    const result = await saveGlobalEmailRecipientListWithResult({
      listId: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id,
      name: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.name,
      description: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.description,
      recipients: ['a@mail.com'],
    });

    expect(result.status).toBe('failed');
    expect(result.data.saved).toBe(false);
  });

  it('reports a safe message during initialization when persistence fails', async () => {
    tx.get.mockRejectedValueOnce(new Error('boom'));

    await expect(
      ensureGlobalEmailRecipientList({
        listId: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.id,
        name: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.name,
        description: CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST.description,
        recipients: ['a@mail.com'],
      })
    ).rejects.toThrow('No se pudo guardar la lista global de destinatarios.');
  });

  it('lists normalized recipient lists from the collection', async () => {
    vi.mocked(firestoreDb.getDocs).mockResolvedValueOnce([
      {
        id: 'lista-1',
        name: 'Lista 1',
        recipients: ['A@MAIL.COM'],
        updatedAt: '2026-03-02T10:00:00.000Z',
      },
    ]);

    const result = await getGlobalEmailRecipientListsWithResult();
    expect(firestoreDb.getDocs).toHaveBeenCalledWith(
      'emailRecipientLists',
      expect.objectContaining({ source: 'server' })
    );
    expect(result.status).toBe('success');
    expect(result.data).toEqual([
      expect.objectContaining({
        id: 'lista-1',
        recipients: ['a@mail.com'],
      }),
    ]);
  });

  it('returns a typed list failure when collection loading throws', async () => {
    vi.mocked(firestoreDb.getDocs).mockRejectedValueOnce(new Error('boom'));

    const result = await getGlobalEmailRecipientListsWithResult();

    expect(result.status).toBe('failed');
    expect(result.data).toEqual([]);
  });

  it('reports a failed list load as a failure, and a denied one as degraded (not mailed)', async () => {
    setSessionGeneration('test-email', 'user:test');
    clearOperationalTelemetryEvents();
    vi.mocked(firestoreDb.getDocs).mockRejectedValueOnce(new Error('boom'));
    await getGlobalEmailRecipientListsWithResult();
    expect(getOperationalTelemetryEvents().at(-1)).toMatchObject({
      operation: 'get_global_email_recipient_lists',
      status: 'failed',
    });

    vi.mocked(firestoreDb.getDocs).mockRejectedValueOnce(
      Object.assign(new Error('Missing or insufficient permissions.'), {
        code: 'permission-denied',
      })
    );
    const denied = await getGlobalEmailRecipientListsWithResult();
    expect(denied.status).toBe('failed');
    expect(getOperationalTelemetryEvents().at(-1)).toMatchObject({
      operation: 'get_global_email_recipient_lists',
      status: 'degraded',
    });
  });

  const snapshot = {
    id: 'lista-1',
    name: 'Equipo',
    description: null,
    scope: 'global' as const,
    recipients: ['a@example.invalid'],
    updatedAt: '2026-12-01',
    updatedByUid: null,
    updatedByEmail: null,
  };
  it.each([
    undefined,
    { ...snapshot, updatedAt: '2026-12-02' },
    { ...snapshot, name: 'Otro equipo' },
    { ...snapshot, recipients: [] },
  ])('rejects stale edits, renames and deletes (%#)', async current => {
    tx.get.mockResolvedValue({ data: () => current });
    const edit = await saveGlobalEmailRecipientListWithResult(
      { ...snapshot, name: 'Nuevo', listId: snapshot.id },
      snapshot
    );
    const remove = await deleteGlobalEmailRecipientListWithResult(snapshot.id, snapshot);
    expect(edit.issues[0]?.kind).toBe('conflict');
    expect(remove.issues[0]?.kind).toBe('conflict');
    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.delete).not.toHaveBeenCalled();
  });
  it('prevents a colliding create and permits a versioned deletion', async () => {
    tx.get.mockResolvedValue({ data: () => snapshot });
    expect(
      (await saveGlobalEmailRecipientListWithResult({ ...snapshot, listId: snapshot.id })).status
    ).toBe('failed');
    expect((await deleteGlobalEmailRecipientListWithResult(snapshot.id, snapshot)).status).toBe(
      'success'
    );
    expect(tx.delete).toHaveBeenCalledOnce();
    expect(tx.set).not.toHaveBeenCalled();
  });
  it('returns a typed delete failure when deletion throws', async () => {
    tx.get.mockRejectedValueOnce(new Error('boom'));

    const result = await deleteGlobalEmailRecipientListWithResult('lista-1', snapshot);

    expect(result.status).toBe('failed');
    expect(result.data.deleted).toBe(false);
  });
});
