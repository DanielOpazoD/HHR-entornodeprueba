import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountFixture } from './nursingAccounts.test-support';

const require = createRequire(import.meta.url);
const {
  createAccountCredentials,
} = require('../../../functions/lib/accounts/accountCredentials.js');
const logger = createRequire(
  require.resolve('../../../functions/lib/accounts/accountCredentials.js')
)('firebase-functions/logger');
const {
  beginInitialPassword,
} = require('../../../functions/lib/accounts/accountInitialPassword.js');
const {
  ACCESS,
  INDEX,
  INVITES,
  INITIAL_PASSWORD_MS,
  buildInitialPasswordState,
  digest,
  normalizeRut,
} = require('../../../functions/lib/accounts/accountPolicy.js');
const rut = '111111111';
const uid = 'synthetic-login-account';
const email = `${uid}@accounts.hhr.invalid`;
const input = { rut, password: 'Synthetic1', apiKey: 'synthetic-key' };

const verifiedSession = () => ({
  uid,
  token: {
    hhrAccountVersion: 1,
    auth_time: Date.parse('2026-10-20T03:00:00Z') / 1000,
    firebase: { sign_in_provider: 'password' },
  },
  timings: { passwordRequestMs: 35, revocationCheckMs: 9 },
});
const setup = () => {
  const f = accountFixture();
  const indexPath = `${INDEX}/${digest(normalizeRut(rut))}`;
  const accessPath = `${ACCESS}/${uid}`;
  f.documents.set(indexPath, { uid });
  f.documents.set(accessPath, { status: 'active', version: 1, role: 'nurse_hospital' });
  const events: string[] = [];
  const batchReads: string[][] = [];
  const firestore = {
    ...f.firestore,
    collection: (name: string) => {
      const collection = f.firestore.collection(name);
      return {
        ...collection,
        doc: (id?: string) => {
          const ref = collection.doc(id);
          return {
            ...ref,
            get: async () => {
              events.push(`read:${ref.path}`);
              return ref.get();
            },
          };
        },
      };
    },
    runTransaction: <T>(callback: Parameters<typeof f.firestore.runTransaction<T>>[0]) =>
      f.firestore.runTransaction(tx =>
        callback({
          ...tx,
          getAll: async (...refs) => {
            batchReads.push(refs.map(ref => ref.path));
            return tx.getAll(...refs);
          },
        })
      ),
  };
  const passwordVerifier = vi.fn(async () => {
    events.push('provider');
    return verifiedSession();
  });
  const credentials = createAccountCredentials({ ...f, firestore, passwordVerifier });
  return {
    ...f,
    firestore,
    credentials,
    passwordVerifier,
    events,
    batchReads,
    indexPath,
    accessPath,
  };
};

describe('RUT sign-in reads without permission caching', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'info').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('prepares the service without reading accounts or consuming attempts', async () => {
    const f = setup();
    const documents = new Map(f.documents);
    const doc = vi.spyOn(f.firestore, 'doc');
    await expect(
      f.credentials.signInWithRut({ ...input, warmup: true }, f.context)
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect(doc).not.toHaveBeenCalled();

    const prepare = () => f.credentials.signInWithRut({ warmup: true }, f.context);
    await expect(Promise.all([prepare(), prepare()])).resolves.toEqual([null, null]);
    expect(doc).toHaveBeenCalledExactlyOnceWith('hhr_runtime/login');
    expect(f.documents).toEqual(documents);
    expect(f.batchReads).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.passwordVerifier).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('does not wait for a slow preparation or retry it after failure', async () => {
    const f = setup();
    const ref = f.firestore.doc('hhr_runtime/login');
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof ref.get>>>();
    const get = vi.fn(() => pending.promise);
    const doc = vi.spyOn(f.firestore, 'doc').mockReturnValueOnce({ ...ref, get });
    const prepare = () => f.credentials.signInWithRut({ warmup: true }, f.context);
    const first = prepare();
    expect(get).toHaveBeenCalledOnce();
    await expect(f.credentials.signInWithRut(input, f.context)).resolves.toMatchObject({ uid });
    pending.reject(new Error('Unavailable'));
    await expect(first).rejects.toThrow('Unavailable');
    await expect(prepare()).resolves.toBeNull();
    expect(doc).toHaveBeenCalledOnce();
    expect(f.batchReads).toHaveLength(1);
  });

  it('skips the extra read if a login started first', async () => {
    const f = setup();
    const doc = vi.spyOn(f.firestore, 'doc');
    await f.credentials.signInWithRut(input, f.context);
    await f.credentials.signInWithRut({ warmup: true }, f.context);
    expect(doc).not.toHaveBeenCalled();
  });

  it('uses one grouped counter/index read and only checks access after password verification', async () => {
    const f = setup();
    await expect(f.credentials.signInWithRut(input, f.context)).resolves.toEqual({
      credentialEmail: email,
      uid,
      role: 'nurse_hospital',
    });
    expect(f.batchReads).toEqual([
      [
        `hhr_account_rate_limits/${digest(`ip:${f.context.rawRequest.ip}`)}`,
        `hhr_account_rate_limits/${digest(`account:${digest(normalizeRut(rut))}`)}`,
        f.indexPath,
      ],
    ]);
    expect(f.events).toEqual(['provider', `read:${f.accessPath}`]);
    expect(f.passwordVerifier).toHaveBeenCalledWith({
      auth: f.auth,
      email,
      password: input.password,
      apiKey: input.apiKey,
      returnVerifiedSession: true,
    });
    expect(f.auth.setCustomUserClaims).not.toHaveBeenCalled();
    expect(f.auth.updateUser).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('rut_sign_in_timing', {
      rateLimitMs: expect.any(Number),
      rateLimitAttempts: 1,
      rateLimitBeforeReadMs: expect.any(Number),
      rateLimitReadMs: expect.any(Number),
      rateLimitAfterReadMs: expect.any(Number),
      initialPasswordMs: expect.any(Number),
      passwordVerificationMs: expect.any(Number),
      passwordRequestMs: 35,
      revocationCheckMs: 9,
      accountAccessMs: expect.any(Number),
      totalMs: expect.any(Number),
    });
  });

  it('returns the admitted role even when recording the timings fails', async () => {
    const f = setup();
    vi.mocked(logger.info).mockImplementationOnce(() => {
      throw new Error('synthetic log failure');
    });
    await expect(f.credentials.signInWithRut(input, f.context)).resolves.toEqual({
      credentialEmail: email,
      uid,
      role: 'nurse_hospital',
    });
  });

  it.each([
    { status: 'suspended' },
    { status: 'retired' },
    { credentialOperation: 'reset-in-flight' },
  ])('rejects access changed during password verification: %j', async changed => {
    const f = setup();
    f.passwordVerifier.mockImplementationOnce(async () => {
      f.documents.set(f.accessPath, { ...f.documents.get(f.accessPath), ...changed });
      return verifiedSession();
    });
    await expect(f.credentials.signInWithRut(input, f.context)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(f.auth.setCustomUserClaims).not.toHaveBeenCalled();
  });

  it.each(['pending', 'retired'])('never returns a role for a %s account', async status => {
    const f = setup();
    f.documents.set(f.accessPath, { status, version: 1, role: 'admin' });
    await expect(f.credentials.signInWithRut(input, f.context)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it.each(['admin', 'doctor_hospital', 'nurse_hospital'])(
    'returns the current active role %s without another read',
    async role => {
      const f = setup();
      f.documents.set(f.accessPath, { status: 'active', version: 1, role });
      await expect(f.credentials.signInWithRut(input, f.context)).resolves.toEqual({
        credentialEmail: email,
        uid,
        role,
      });
      expect(f.events).toEqual(['provider', `read:${f.accessPath}`]);
    }
  );

  it.each([
    { hhrAccountVersion: 2 },
    { auth_time: Date.parse('2026-10-19T03:00:00Z') / 1000 },
    { firebase: { sign_in_provider: 'google.com' } },
  ])('uses the same session authority as checkUserRole: %j', async tokenChange => {
    const f = setup();
    const verified = verifiedSession();
    f.passwordVerifier.mockResolvedValueOnce({
      ...verified,
      token: { ...verified.token, ...tokenChange },
    });
    await expect(f.credentials.signInWithRut(input, f.context)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('rechecks access on the next login instead of reusing the previous active result', async () => {
    const f = setup();
    await f.credentials.signInWithRut(input, f.context);
    f.documents.set(f.accessPath, { status: 'suspended', version: 2 });
    await expect(f.credentials.signInWithRut(input, f.context)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(f.events).toEqual([
      'provider',
      `read:${f.accessPath}`,
      'provider',
      `read:${f.accessPath}`,
    ]);
  });

  it('still verifies unknown accounts through the provider and never returns their credential email', async () => {
    const f = setup();
    f.documents.delete(f.indexPath);
    await expect(f.credentials.signInWithRut(input, f.context)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(f.passwordVerifier).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'unknown-account@accounts.hhr.invalid' })
    );
    expect(f.events).toEqual(['provider']);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('issues setup only for the exact hashed one-time code, rejects the numeric RUT body, expires after 24h and consumes on use', async () => {
    const f = setup();
    const initialCode = 'K7M9-P4X2';
    f.documents.set(f.accessPath, {
      status: 'pending',
      version: 1,
      ...buildInitialPasswordState(uid, 1, initialCode, f.now()),
    });
    // Public numeric RUT body must never grant setup.
    await expect(
      f.credentials.signInWithRut({ ...input, password: '11111111' }, f.context)
    ).rejects.toMatchObject({ code: 'permission-denied' });
    // Wrong temporary code must fail closed without creating an invite.
    await expect(
      f.credentials.signInWithRut({ ...input, password: 'AAAA-2222' }, f.context)
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect([...f.documents.keys()].filter(path => path.startsWith(`${INVITES}/`))).toEqual([]);
    // Expired temporary code (>24h) is rejected.
    await expect(
      beginInitialPassword({
        firestore: f.firestore,
        uid,
        password: initialCode,
        now: () => f.now() + INITIAL_PASSWORD_MS + 1,
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });
    // Valid temporary code issues a setup token and consumes itself atomically.
    await expect(
      f.credentials.signInWithRut({ ...input, password: initialCode }, f.context)
    ).resolves.toEqual({ requiresSetup: true, activationToken: expect.any(String) });
    expect(f.auth.updateUser).not.toHaveBeenCalled();
    expect(f.documents.get(f.accessPath)).toMatchObject({
      status: 'pending',
      initialPasswordEnabled: false,
      initialPasswordHash: null,
      initialPasswordExpiresAt: null,
    });
    // Replaying the same one-time code is rejected.
    await expect(
      f.credentials.signInWithRut({ ...input, password: initialCode }, f.context)
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it.each([
    { status: 'suspended' },
    { initialPasswordEnabled: false },
    { version: 2 },
    { credentialOperation: 'new-reset' },
  ])('revalidates setup after a concurrent account change: %j', async changed => {
    const f = setup();
    const initialCode = 'K7M9-P4X2';
    f.documents.set(f.accessPath, {
      status: 'pending',
      version: 1,
      ...buildInitialPasswordState(uid, 1, initialCode, f.now()),
    });
    const firestore = {
      ...f.firestore,
      runTransaction: <T>(callback: Parameters<typeof f.firestore.runTransaction<T>>[0]) => {
        f.documents.set(f.accessPath, { ...f.documents.get(f.accessPath), ...changed });
        return f.firestore.runTransaction(callback);
      },
    };
    await expect(
      beginInitialPassword({
        firestore,
        uid,
        password: initialCode,
        now: f.now,
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect([...f.documents.keys()].filter(path => path.startsWith(`${INVITES}/`))).toEqual([]);
  });
});
