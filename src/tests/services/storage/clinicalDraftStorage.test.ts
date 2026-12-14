// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import {
  SESSION_GENERATION_KEY,
  setSessionGeneration,
} from '@/services/session/sessionStorageTransition';
import { clearSessionDailyRecords } from '@/services/session/sessionSyncQueuePreservation';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import {
  CLINICAL_DRAFTS_KEY,
  openClinicalDraft,
} from '@/services/storage/indexeddb/clinicalDraftStorage';

function admit(owner = 'user:synthetic', generation = 'session-a') {
  localStorage.setItem(SESSION_GENERATION_KEY, generation);
  localStorage.setItem(SESSION_OWNER_KEY, owner);
  setSessionGeneration(generation, owner);
}
const open = (scope = 'hospital-day-bed-episode', base = 'original diagnosis') =>
  openClinicalDraft<{ pathology: string }>(guardAuthoringSession(), scope, base);
const read = () => hospitalDB.settings.get(CLINICAL_DRAFTS_KEY);
const delta = { pathology: 'Synthetic temporary text' };

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  admit();
});
afterEach(async () => {
  await hospitalDB.settings.delete(CLINICAL_DRAFTS_KEY);
  setSessionGeneration(null);
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('binds encrypted changes to the admitted owner, session and scope, with no plaintext fallback', async () => {
  const slot = await open();
  await slot.write(delta);
  const row = await read();
  expect(row?.value).toMatchObject([
    { key: { extractable: false }, ciphertext: expect.anything() },
  ]);
  for (const value of [
    delta.pathology,
    'user:synthetic',
    'original diagnosis',
    'hospital-day-bed-episode',
    'session-a',
  ]) {
    expect(JSON.stringify(row)).not.toContain(value);
  }
  expect(JSON.stringify(localStorage)).not.toContain(delta.pathology);
  expect((await open('other-episode')).pending).toBeUndefined();
  expect((await open()).pending).toMatchObject({ delta, conflict: false });
  expect((await open(undefined, 'new diagnosis')).pending).toMatchObject({ delta, conflict: true });
  admit('user:other', 'session-b');
  expect((await open()).pending).toBeUndefined();
  await expect(slot.write(null)).rejects.toThrow();
  admit('user:synthetic', 'session-new');
  expect((await open()).pending).toBeUndefined();
  await clearSessionDailyRecords('user:synthetic');
  expect(await read()).toBeUndefined();
});
it('serializes changes, prevents stale tab deletion and removes a discarded draft', async () => {
  const a = await open();
  const b = await open();
  await a.write(delta);
  await expect(b.write(null)).rejects.toThrow();
  expect((await open()).pending?.delta).toEqual(delta);
  await Promise.all([a.write({ pathology: 'another change' }), a.write(null)]);
  expect(await read()).toBeUndefined();
});
it('prunes expired drafts on access and rejects tampering', async () => {
  await (await open()).write(delta);
  const stored = (await read())!;
  const entries = stored.value as { ciphertext: ArrayBuffer }[];
  new Uint8Array(entries[0].ciphertext)[0] ^= 1;
  await hospitalDB.settings.put(stored);
  await expect(open()).rejects.toThrow();
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 3600000 + 1);
  expect((await open()).pending).toBeUndefined();
  expect(await read()).toBeUndefined();
});
