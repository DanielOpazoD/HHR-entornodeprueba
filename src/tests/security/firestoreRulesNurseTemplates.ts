import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { Timestamp } from 'firebase/firestore';
import { describe, it } from 'vitest';

import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

// Plantillas personales de enfermería de la extensión (decisión del responsable, 28-11-2026):
// solo la propia cuenta individual activa, sin el plazo de doce horas de la sesión clínica.
export function registerNurseTemplatesRules({
  admin,
  nurse,
  firestoreForUser,
  setupDocBypass,
  NOW_MS,
}: FirestoreRulesHarness): void {
  describe('Nurse templates', () => {
    const owner = 'hhrn_11111111-1111-4111-8111-111111111111';
    const other = 'hhrn_22222222-2222-4222-8222-222222222222';
    const nowSeconds = Math.floor(NOW_MS / 1000);
    const session = (uid: string, overrides: Record<string, unknown> = {}) =>
      firestoreForUser(uid, {
        hhrAccountVersion: 3,
        role: 'nurse_hospital',
        auth_time: nowSeconds - 60,
        firebase: { sign_in_provider: 'password' },
        ...overrides,
      });
    const template = (extra: Record<string, unknown> = {}) => ({
      title: 'Ingreso de turno',
      body: 'Recibo paciente vigil. Signos: {signos}.',
      createdAt: Timestamp.fromMillis(NOW_MS),
      updatedAt: Timestamp.fromMillis(NOW_MS),
      ...extra,
    });
    const path = (uid: string, id = 'abcDEF123456') => `nurse_templates/${uid}/items/${id}`;
    const account = (uid: string, data: Record<string, unknown> = {}) =>
      setupDocBypass(`hhr_account_access/${uid}`, {
        status: 'active',
        role: 'nurse_hospital',
        version: 3,
        ...data,
      });

    it('the account owner keeps her own templates', async () => {
      await account(owner);
      await assertSucceeds(session(owner).doc(path(owner)).set(template()));
      await assertSucceeds(session(owner).doc(path(owner)).get());
      await assertSucceeds(session(owner).collection(`nurse_templates/${owner}/items`).get());
      await assertSucceeds(session(owner).doc(path(owner)).delete());
    });

    it('a session older than twelve hours still reaches only the templates', async () => {
      await account(owner);
      const old = session(owner, { auth_time: nowSeconds - 72 * 3600 });
      await assertSucceeds(old.doc(path(owner)).set(template()));
      await assertFails(old.doc(`userSettings/${owner}`).get());
    });

    it('another account, an admin or a nurse without an individual account cannot read or write them', async () => {
      await account(owner);
      await account(other);
      await setupDocBypass(path(owner), template());
      await assertFails(session(other).doc(path(owner)).get());
      await assertFails(session(other).doc(path(owner)).set(template()));
      await assertFails(admin().doc(path(owner)).get());
      await assertFails(nurse().doc(path(owner)).get());
    });

    it('a changed password, a suspended account or another sign-in provider closes them', async () => {
      await account(owner, { version: 4 });
      await assertFails(session(owner).doc(path(owner)).get());
      await account(owner, { status: 'suspended' });
      await assertFails(session(owner, { hhrAccountVersion: 3 }).doc(path(owner)).get());
      await account(owner, { credentialOperation: 'password-reset' });
      await assertFails(session(owner).doc(path(owner)).get());
      await account(owner);
      await assertFails(
        session(owner, { firebase: { sign_in_provider: 'google.com' } })
          .doc(path(owner))
          .get()
      );
      await account(owner, { role: 'viewer' });
      await assertFails(session(owner, { role: 'viewer' }).doc(path(owner)).get());
      await assertFails(session(owner, { role: 'viewer' }).doc(path(owner)).set(template()));
    });

    it('only a title and a text of bounded size, with their dates, and a safe identifier', async () => {
      await account(owner);
      const db = session(owner);
      await assertFails(db.doc(path(owner)).set(template({ patientRut: '11111111-1' })));
      await assertFails(db.doc(path(owner)).set(template({ title: '' })));
      await assertFails(db.doc(path(owner)).set(template({ body: 'x'.repeat(4001) })));
      await assertFails(db.doc(path(owner)).set(template({ updatedAt: '2026-11-28' })));
      await assertFails(db.doc(path(owner, 'no!')).set(template()));
    });

    describe('Shared free-plan presets (0-PHI)', () => {
      const presetPath = (id = 'presetABC12345') => `shared_free_plan_presets/${id}`;
      const preset = (extra: Record<string, unknown> = {}) => ({
        name: 'Control CSV',
        days: 5,
        times: ['08:00', '14:00', '20:00'],
        observation: 'CONTROL SIGNOS VITALES',
        skipPast: true,
        authorName: 'Enfermería HHR',
        authorUid: owner,
        createdAt: Timestamp.fromMillis(NOW_MS),
        updatedAt: Timestamp.fromMillis(NOW_MS),
        ...extra,
      });

      it('allows active HHR accounts to read shared presets and only author or admin to update/delete', async () => {
        await account(owner);
        await account(other);
        const ownerOldSession = session(owner, { auth_time: nowSeconds - 72 * 3600 });
        await assertSucceeds(ownerOldSession.doc(presetPath()).set(preset()));
        await assertSucceeds(session(other).collection('shared_free_plan_presets').get());

        // Another active HHR user cannot overwrite or delete someone else's preset
        await assertFails(
          session(other)
            .doc(presetPath())
            .set(preset({ days: 7, authorUid: other }))
        );
        await assertFails(session(other).doc(presetPath()).delete());

        // Author can update own preset without changing authorUid, and admin can moderate
        await assertSucceeds(
          ownerOldSession.doc(presetPath()).set(preset({ days: 7, authorUid: owner }))
        );
        await assertSucceeds(admin().doc(presetPath()).delete());
        await assertSucceeds(
          admin()
            .doc(presetPath('presetAdmin001'))
            .set(preset({ authorUid: 'user_admin' }))
        );
      });

      it('rejects role-less Google sessions, forged authorUid, suspended, revoked or malformed presets', async () => {
        const googleNoRole = firestoreForUser('outsider-google-uid', {
          email: 'outsider@gmail.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        await account(owner);
        await setupDocBypass(presetPath(), preset());
        await assertFails(googleNoRole.doc(presetPath()).get());
        await assertFails(
          googleNoRole
            .doc(presetPath('presetOutsider1'))
            .set(preset({ authorUid: 'outsider-google-uid' }))
        );
        await assertFails(googleNoRole.doc(presetPath()).delete());

        await account(owner, { status: 'suspended' });
        await assertFails(session(owner).doc(presetPath()).get());

        await account(owner, { role: 'viewer' });
        await assertFails(
          session(owner, { role: 'viewer' })
            .doc(presetPath('presetViewer01'))
            .set(preset({ authorUid: owner }))
        );
        await assertFails(session(owner, { role: 'viewer' }).doc(presetPath()).delete());

        await account(owner);
        const db = session(owner);
        // Forged authorUid rejected on create
        await assertFails(db.doc(presetPath('presetForged01')).set(preset({ authorUid: other })));
        await assertFails(
          db.doc(presetPath('presetBad00001')).set(preset({ patientRut: '11111111-1' }))
        );
        await assertFails(db.doc(presetPath('presetBad00002')).set(preset({ name: '' })));
        await assertFails(db.doc(presetPath('presetBad00003')).set(preset({ days: 0 })));
        await assertFails(db.doc(presetPath('presetBad00004')).set(preset({ days: 31 })));
        await assertFails(db.doc(presetPath('presetBad00005')).set(preset({ times: [] })));
        await assertFails(db.doc(presetPath('bad!')).set(preset()));
      });
    });
  });
}
