import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import { accountFixture } from './nursingAccounts.test-support';
const require = createRequire(import.meta.url);
const {
  createAccountAdministration,
} = require('../../../functions/lib/accounts/accountAdministration.js');
const {
  createAccountCredentials,
} = require('../../../functions/lib/accounts/accountCredentials.js');
const { hasCurrentAccountSession } = require('../../../functions/lib/accounts/accountPolicy.js');
const setup = async (role = 'nurse_hospital') => {
  const f = accountFixture();
  const admin = createAccountAdministration(f);
  const credentials = createAccountCredentials(f);
  const { uid } = await admin.createAccount(
    { name: 'Persona Sintética', role, rut: '111111111', identityVerified: true },
    f.context
  );
  const initial = await credentials.signInWithRut(
    { rut: '111111111', password: '11111111' },
    f.context
  );
  await credentials.activateAccount(
    {
      rut: '111111111',
      activationToken: initial.activationToken,
      password: 'Synthetic123',
      recoveryEmail: 'test@example.invalid',
    },
    f.context
  );
  await admin.manageAccount({ uid, action: 'approve_setup', approvalVersion: 1 }, f.context);
  const ref = `hhr_account_access/${uid}`;
  const session = {
    auth: {
      uid,
      token: {
        hhrAccountVersion: f.documents.get(ref)?.version,
        auth_time: f.now() / 1000,
        firebase: { sign_in_provider: 'password' },
      },
    },
  };
  const manage = (action: string, extra = {}) =>
    admin.manageAccount({ uid, action, ...extra }, f.context);
  return { ...f, uid, ref, admin, credentials, session, manage };
};
describe('plain-language individual account management', () => {
  it.each(['admin', 'doctor_urgency', 'doctor_specialist', 'viewer'])(
    'preserves the assigned %s role on activation',
    async role => {
      const f = await setup(role);
      expect(f.documents.get(f.ref)?.role).toBe(role);
      expect(f.users.get(f.uid)?.customClaims).toMatchObject({ role });
    }
  );
  it('reset invalidates sessions, passwords and invites and requires initial setup again', async () => {
    const f = await setup();
    const beforePrivate = structuredClone(f.documents.get(`hhr_account_private/${f.uid}`));
    const resetResult = await f.manage('reset');
    expect(resetResult).not.toHaveProperty('initialPassword');
    expect(hasCurrentAccountSession(f.documents.get(f.ref), f.session, f.now())).toBe(false);
    await expect(
      f.credentials.signInWithRut({ rut: '111111111', password: 'Synthetic123' }, f.context)
    ).rejects.toThrow();
    await expect(
      f.credentials.signInWithRut({ rut: '111111111', password: '11111110' }, f.context)
    ).rejects.toThrow();
    const setupToken = await f.credentials.signInWithRut(
      { rut: '111111111', password: '11111111' },
      f.context
    );
    expect(setupToken.requiresSetup).toBe(true);
    expect(f.documents.get(f.ref)?.status).toBe('pending');
    expect(f.documents.get(`hhr_account_private/${f.uid}`)).toEqual(beforePrivate);
    expect(f.users.get(f.uid)?.disabled).toBe(true);
  });
  it('disables and re-enables without changing the personal password or allowing stale sessions', async () => {
    const f = await setup();
    await f.manage('suspend');
    await expect(
      f.credentials.signInWithRut({ rut: '111111111', password: 'Synthetic123' }, f.context)
    ).rejects.toThrow();
    await f.manage('enable');
    expect(f.users.get(f.uid)?.password).toBe('Synthetic123');
    await expect(
      f.credentials.signInWithRut({ rut: '111111111', password: 'Synthetic123' }, f.context)
    ).resolves.toHaveProperty('credentialEmail');
    expect(hasCurrentAccountSession(f.documents.get(f.ref), f.session, f.now())).toBe(false);
  });
  it('updates name/role in access and Auth while retaining RUT, recovery email and credentials', async () => {
    const f = await setup();
    const privateData = structuredClone(f.documents.get(`hhr_account_private/${f.uid}`));
    await f.manage('update', { name: 'Nombre Corregido', role: 'viewer' });
    expect(f.documents.get(f.ref)).toMatchObject({ name: 'Nombre Corregido', role: 'viewer' });
    expect(f.users.get(f.uid)).toMatchObject({
      displayName: 'Nombre Corregido',
      password: 'Synthetic123',
      customClaims: { role: 'viewer' },
    });
    expect(f.documents.get(`hhr_account_private/${f.uid}`)).toEqual(privateData);
    expect(hasCurrentAccountSession(f.documents.get(f.ref), f.session, f.now())).toBe(false);
    const audit = [...f.documents.values()].find(d => d.action === 'update');
    expect(audit).toMatchObject({
      previousName: 'Persona Sintética',
      previousRole: 'nurse_hospital',
      role: 'viewer',
    });
  });
  it('deletes only the Auth user; keeps the identity tombstone, audit and all historical data', async () => {
    const f = await setup();
    const clinical = { authorUid: f.uid, cudyr: { score: 9 }, note: 'Synthetic historical note' };
    f.documents.set('clinical/synthetic', structuredClone(clinical));
    await f.manage('delete');
    expect(f.auth.deleteUser).toHaveBeenCalledWith(f.uid);
    expect(f.users.has(f.uid)).toBe(false);
    expect(f.documents.get(f.ref)).toMatchObject({
      status: 'retired',
      name: 'Persona Sintética',
      credentialOperation: null,
    });
    expect(f.documents.get('clinical/synthetic')).toEqual(clinical);
    for (const action of ['enable', 'reset', 'suspend', 'update', 'invite'])
      await expect(f.manage(action, { name: 'Nombre Nuevo', role: 'admin' })).rejects.toThrow();
  });
  it('only admins may list accounts, and mutations still need a recent login', async () => {
    const f = await setup();
    expect((await f.admin.listAccounts({}, f.context)).accounts[0].recoveryEmail).toBe(
      'test@example.invalid'
    );
    await expect(f.admin.listAccounts({}, f.session)).rejects.toThrow();
    for (const action of ['reset', 'update', 'enable', 'delete'])
      await expect(f.admin.manageAccount({ uid: f.uid, action }, f.session)).rejects.toThrow();
    const stale = {
      ...f.context,
      auth: {
        ...f.context.auth,
        token: { ...f.context.auth.token, auth_time: f.now() / 1000 - 901 },
      },
    };
    const listed = await f.admin.listAccounts({}, stale);
    expect(listed.accounts).toHaveLength(1);
    expect(listed.writeUntil).toBeLessThan(f.now());
    await expect(
      f.admin.manageAccount({ uid: f.uid, action: 'reset' }, stale)
    ).rejects.toMatchObject({
      code: 'failed-precondition',
      details: { reason: 'recent-login' },
    });
    await expect(f.admin.createAccount({}, stale)).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    await expect(f.admin.enableIndividualOnly({}, stale)).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    await expect(f.admin.listAccounts({}, undefined)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(
      f.admin.listAccounts({}, { auth: { ...stale.auth, token: {} } })
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });
  it('admits a current RUT administrator after 15 minutes, but rejects a revoked version', async () => {
    const f = await setup('admin');
    const { createAuthHelpers } = require('../../../functions/lib/auth/authHelpersFactory.js');
    const service = createAccountAdministration({
      ...f,
      helpers: createAuthHelpers(f),
      now: Date.now,
    });
    const ctx = structuredClone(f.session);
    ctx.auth.token.auth_time = Math.floor(Date.now() / 1000) - 901;
    expect((await service.listAccounts({}, ctx)).accounts).toHaveLength(1);
    ctx.auth.token.hhrAccountVersion = 0;
    await expect(service.listAccounts({}, ctx)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
  it('an admin cannot remove their own access, even through a direct call', async () => {
    const f = await setup('admin');
    f.helpers.resolveRoleForEmail.mockResolvedValue('admin');
    for (const action of ['suspend', 'reset', 'delete', 'update', 'revoke', 'invite', 'retire']) {
      await expect(f.admin.manageAccount({ uid: f.uid, action }, f.session)).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
    expect(f.documents.get(f.ref)?.status).toBe('active');
  });
  it('repairs an old pending account in place and never returns a secret in the list', async () => {
    const f = accountFixture();
    const admin = createAccountAdministration(f);
    const credentials = createAccountCredentials(f);
    const rut = '111111111';
    const { uid } = await admin.createAccount(
      { rut, role: 'viewer', name: 'Prueba local', identityVerified: true },
      f.context
    );
    const doc = f.documents.get('hhr_account_access/' + uid)!;
    delete doc.initialPasswordExpiresAt;
    delete doc.initialPasswordHash;
    const list = async () => (await admin.listAccounts({}, f.context)).accounts;
    expect(await list()).toMatchObject([{ uid, status: 'pending', approvalVersion: null }]);
    const request = await credentials.signInWithRut({ rut, password: '11111111' }, f.context);
    const data = {
      rut,
      activationToken: request.activationToken,
      password: 'Test1234',
      recoveryEmail: 'test@example.invalid',
    };
    const approval = { uid, action: 'approve_setup', approvalVersion: 1 };
    await expect(admin.manageAccount(approval, f.context)).rejects.toThrow();
    const laterNow = () => f.now() + 90 * 86400000;
    const delayed = createAccountCredentials({ ...f, now: laterNow });
    expect(await delayed.activateAccount(data, f.context)).toEqual({ awaitingApproval: true });
    const rows = await list();
    expect(rows).toMatchObject([
      { uid, status: 'awaiting_approval', approvalVersion: 1, recoveryEmail: data.recoveryEmail },
    ]);
    expect(JSON.stringify(rows)).not.toContain(request.activationToken.split('.')[1]);
    expect(rows[0]).not.toHaveProperty('setupRequest');
    expect(f.users.get(uid)?.disabled).toBe(true);
    await expect(admin.manageAccount(approval, {})).rejects.toThrow();
    await expect(
      admin.manageAccount({ ...approval, approvalVersion: 2 }, f.context)
    ).rejects.toThrow();
    await expect(credentials.activateAccount(data, f.context)).rejects.toThrow();
    const now = () => laterNow() + 365 * 86400000;
    const later = createAccountAdministration({ ...f, now });
    const fresh = {
      auth: { ...f.context.auth, token: { ...f.context.auth.token, auth_time: now() / 1000 } },
    };
    await expect(later.manageAccount(approval, f.context)).rejects.toThrow();
    await later.manageAccount(approval, fresh);
    await expect(later.manageAccount(approval, fresh)).rejects.toThrow();
    expect(await list()).toMatchObject([{ uid, status: 'active', approvalVersion: null }]);
    await admin.manageAccount({ uid, action: 'reset' }, f.context);
    await expect(credentials.activateAccount(data, f.context)).rejects.toThrow();
    expect(f.users.size).toBe(1);
  });
  it('keeps approval pending through suspension and edits and prevents stale approvals after reset', async () => {
    const f = await setup();
    async function register() {
      await f.manage('reset');
      const rut = '111111111';
      const { activationToken } = await f.credentials.signInWithRut(
        { rut, password: '11111111' },
        f.context
      );
      await f.credentials.activateAccount(
        { rut, activationToken, password: 'Test1234', recoveryEmail: 'test@example.invalid' },
        f.context
      );
      return f.documents.get(f.ref)?.version;
    }
    const approvalVersion = await register();
    await f.manage('suspend');
    await expect(f.manage('approve_setup', { approvalVersion })).rejects.toThrow();
    await f.manage('enable');
    await f.manage('update', { name: 'Nuevo Nombre', role: 'viewer' });
    expect(f.documents.get(f.ref)?.status).toBe('awaiting_approval');
    expect(f.users.get(f.uid)?.disabled).toBe(true);
    const current = await register();
    await expect(f.manage('approve_setup', { approvalVersion })).rejects.toThrow();
    await f.manage('approve_setup', { approvalVersion: current });
    expect(f.users.get(f.uid)?.disabled).toBe(false);
  });
  it('editing a pending account clears the obsolete code and keeps the same RUT', async () => {
    const f = await setup();
    await f.manage('reset');
    await f.manage('update', { name: 'Nuevo nombre', role: 'viewer' });
    const { accounts } = await f.admin.listAccounts({}, f.context);
    expect(accounts).toMatchObject([
      { uid: f.uid, rut: '11111111-1', status: 'pending', approvalVersion: null },
    ]);
    expect(f.documents.get(f.ref)?.initialPasswordHash).toBeNull();
  });
  it('rejects invented roles and protected Google UIDs without touching Auth', async () => {
    const f = await setup();
    const before = f.auth.updateUser.mock.calls.length;
    await expect(f.manage('update', { name: 'Valid Name', role: 'owner' })).rejects.toThrow();
    await expect(
      f.admin.manageAccount({ uid: 'google-admin', action: 'delete' }, f.context)
    ).rejects.toThrow();
    expect(f.auth.updateUser).toHaveBeenCalledTimes(before);
  });
  it('a suspension during reset wins over late provider completion', async () => {
    const f = await setup();
    const update = f.auth.updateUser.getMockImplementation()!;
    f.auth.updateUser.mockImplementationOnce(async (uid, data) => {
      await f.manage('suspend');
      return update(uid, data);
    });
    await expect(f.manage('reset')).rejects.toThrow();
    expect(f.documents.get(f.ref)).toMatchObject({
      status: 'suspended',
      initialPasswordEnabled: false,
      credentialOperation: null,
    });
    expect(f.users.get(f.uid)?.disabled).toBe(true);
  });
  it('re-enables an established legacy password without guessing incomplete configurations', async () => {
    const f = await setup();
    await f.manage('suspend');
    const account = { ...f.documents.get(f.ref) };
    delete account.suspendedFrom;
    f.documents.set(f.ref, account);
    expect((await f.admin.listAccounts({}, f.context)).accounts[0].canEnable).toBe(true);
    await f.manage('enable');
    expect(f.users.get(f.uid)?.password).toBe('Synthetic123');
    expect(f.users.get(f.uid)?.disabled).toBe(false);
    await f.manage('suspend');
    const pendingLegacy: Record<string, unknown> = { ...f.documents.get(f.ref), version: 999 };
    delete pendingLegacy.suspendedFrom;
    f.documents.set(f.ref, pendingLegacy);
    await expect(f.manage('enable')).rejects.toThrow();
  });
  it('can complete real Auth deletion of an account retired by the old API', async () => {
    const f = await setup();
    await f.manage('retire');
    expect(f.users.has(f.uid)).toBe(true);
    expect((await f.admin.listAccounts({}, f.context)).accounts[0].deletedAt).toBeNull();
    await f.manage('delete');
    expect(f.users.has(f.uid)).toBe(false);
    expect(f.documents.get(f.ref)?.deletedAt).toBe(f.now());
  });
  it('uncertain Auth deletion fails closed and can be completed after the worker lifetime', async () => {
    const f = await setup();
    f.auth.deleteUser.mockRejectedValueOnce(new Error('transient'));
    await expect(f.manage('delete')).rejects.toThrow();
    expect(f.documents.get(f.ref)?.status).toBe('retired');
    await expect(f.manage('delete')).rejects.toThrow();
    const later = createAccountAdministration({ ...f, now: () => f.now() + 300001 });
    await later.manageAccount(
      { uid: f.uid, action: 'delete' },
      {
        ...f.context,
        auth: {
          ...f.context.auth,
          token: { ...f.context.auth.token, auth_time: (f.now() + 300001) / 1000 },
        },
      }
    );
    expect(f.users.has(f.uid)).toBe(false);
    expect(f.documents.get(f.ref)?.credentialOperation).toBeNull();
  });
});
