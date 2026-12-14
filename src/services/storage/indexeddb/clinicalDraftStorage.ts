import {
  authoringSessionScope,
  type AuthoringSessionGuard,
} from '@/services/session/authoringSession';
import { SESSION_GENERATION_KEY } from '@/services/session/sessionStorageTransition';
import { ensureDbReady, hospitalDB, isDatabaseInFallbackMode } from './indexedDbCore';

export const CLINICAL_DRAFTS_KEY = 'clinical-drafts-v1';
const lifetime = 8 * 60 * 60 * 1000;
interface Entry {
  id: string;
  revision: string;
  expires: number;
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
}

const encode = (value: string) => new TextEncoder().encode(value);
const digest = async (value: string) =>
  btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', encode(value))))
  );

// Only the editor opens this small collection. Expired entries are pruned on access,
// and logout clears it in the same transaction as the local census.
async function access(
  id: string,
  check: () => void,
  change?: (current?: Entry) => Entry | undefined
) {
  await ensureDbReady();
  if (isDatabaseInFallbackMode()) throw new Error('IndexedDB unavailable');
  const { settings } = hospitalDB;
  return hospitalDB.transaction('rw', settings, async () => {
    const stored = await settings.get(CLINICAL_DRAFTS_KEY);
    check();
    const entries = (stored?.value ?? []) as Entry[];
    const live = entries.filter(item => item.expires > Date.now());
    const current = live.find(item => item.id === id);
    if (!change && entries.length === live.length) return current;
    const next = change ? change(current) : current;
    const keep = live.filter(item => item.id !== id);
    if (next) keep.push(next);
    if (keep.length) await settings.put({ id: CLINICAL_DRAFTS_KEY, value: keep });
    else await settings.delete(CLINICAL_DRAFTS_KEY);
    return next;
  });
}

// Bind each encrypted delta to the admitted session and episode. The authenticated
// context (including the random session generation) is never copied into the entry.
export async function openClinicalDraft<Delta>(
  author: AuthoringSessionGuard,
  scope: string,
  base: string
) {
  const session = authoringSessionScope(author.session);
  const check = () => {
    author.check();
    if (!session || localStorage.getItem(SESSION_GENERATION_KEY) !== author.session.generation)
      throw new Error('Session changed');
  };
  check();
  const context = JSON.stringify([session, scope]);
  const [id, fingerprint] = await Promise.all([digest(context), digest(base)]);
  const entry = await access(id, check);
  const cipher = (item: Pick<Entry, 'iv' | 'expires' | 'revision'>) => ({
    name: 'AES-GCM',
    iv: item.iv,
    additionalData: encode(JSON.stringify([context, item.expires, item.revision])),
  });
  let pending;
  if (entry) {
    const bytes = await crypto.subtle.decrypt(cipher(entry), entry.key, entry.ciphertext);
    const [original, delta] = JSON.parse(new TextDecoder().decode(bytes)) as [string, Delta];
    pending = { delta, conflict: original !== fingerprint, expires: entry.expires };
  }
  check();

  // Keep writes in order, including a discard immediately following an in-flight edit.
  // A second tab that has since changed this slot wins over this editor's stale copy.
  let revision = entry?.revision;
  let tail = Promise.resolve();
  function write(delta: Delta | null) {
    const task = tail.then(async () => {
      check();
      let next: Entry | undefined;
      if (delta !== null) {
        const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
          'encrypt',
          'decrypt',
        ]);
        const header = {
          iv: crypto.getRandomValues(new Uint8Array(12)),
          expires: Date.now() + lifetime,
          revision: crypto.randomUUID(),
        };
        const ciphertext = await crypto.subtle.encrypt(
          cipher(header),
          key,
          encode(JSON.stringify([fingerprint, delta]))
        );
        next = { id, key, ciphertext, ...header };
      }
      await access(id, check, current => {
        if (current && current.revision !== revision) throw new Error('Draft changed');
        if (!current && revision && next) throw new Error('Draft removed');
        return next;
      });
      revision = next?.revision;
    });
    tail = task.catch(() => undefined);
    return task;
  }
  return { pending, write };
}
