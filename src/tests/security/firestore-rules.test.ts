import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { it } from 'vitest';
import { registerMigrationReleaseGuards } from './firestoreRulesMigrationReleaseGuards';
/* @flake-safe: Safe usage of Date for setup only */

import { registerFirestoreRulesAccessGroups } from './firestoreRulesAccessGroups';
import { registerClinicalDerivedRules } from './firestoreRulesClinicalDerived';
import { registerFirestoreRulesDomainGroups } from './firestoreRulesDomainGroups';
import { registerFirestoreRulesIdentityGroups } from './firestoreRulesIdentityGroups';
import { registerFirestoreRulesSuite } from './firestoreRulesTestHarness';
import { registerClinicalDocumentIntegrityRules } from './firestoreRulesClinicalDocumentIntegrity';
import { registerFirestoreRulesTemporalBoundaries } from './firestoreRulesTemporalBoundaries';
import { registerInvalidClinicalEpisodeRules } from './firestoreRulesInvalidClinicalEpisodes';
import { registerFluidBalanceRules } from './firestoreRulesFluidBalances';
import { registerNurseTemplatesRules } from './firestoreRulesNurseTemplates';
import { registerSyncIncidentsRules } from './firestoreRulesSyncIncidents';
import { registerClinicalLibraryVisibilityRules } from './firestoreRulesClinicalLibraryVisibility';
import { registerTransferPaperworkRules } from './firestoreRulesTransferPaperwork';
import { registerEloisaExtensionPolicyRules } from './firestoreRulesEloisaExtensionPolicy';
import { registerActiveFeaturesPolicyRules } from './firestoreRulesActiveFeaturesPolicy';

registerFirestoreRulesSuite(harness => {
  it('exige la credencial de la pasarela para Firestore incluso con sesión vigente', async () => {
    const authTime = Math.floor(harness.NOW_MS / 1000);
    const uid = 'gateway-admin';
    const email = 'admin.dynamic@example.com';
    const grant = { authTime, expiresAt: harness.NOW_MS + 600000 };
    const token = { email, auth_time: authTime };
    const db = (claims: Record<string, unknown>) => harness.firestoreForUser(uid, claims);
    const delegated = {
      ...token,
      auth_time: authTime + 1,
      firebase: { sign_in_provider: 'custom' },
      hhrGateway: true,
      hhrGatewayLogin: authTime,
      hhrGatewayProvider: 'google.com',
    };
    await harness.setupDocBypass('config/individualAccounts', {
      deviceMode: 'enforce',
      networkControls: { firestore: true },
      deviceSessions: { [uid]: grant },
    });
    await assertFails(db(token).doc('config/roles').get());
    await assertFails(
      db({ ...token, hhrGateway: true })
        .doc('config/roles')
        .get()
    );
    await assertSucceeds(db(delegated).doc('config/roles').get());
    await assertFails(
      db({ ...delegated, hhrGatewayLogin: authTime - 1 })
        .doc('config/roles')
        .get()
    );
    await assertFails(
      db(delegated).doc('config/individualAccounts').update({ networkControls: {} })
    );
    await assertFails(db(delegated).doc('hhr_security_audit/record').set({ enabled: false }));
    await harness.setupDocBypass('config/individualAccounts', {
      networkControls: { firestore: false, storage: true },
      deviceSessions: { [uid]: grant },
    });
    await assertSucceeds(db(token).doc('config/roles').get());
  });
  it('vincula el permiso de equipo a la cuenta y al inicio de sesión y admite revocación', async () => {
    const authTime = Math.floor(harness.NOW_MS / 1000);
    const db = (uid: string, login: number) =>
      harness.firestoreForUser(uid, { email: 'admin.dynamic@example.com', auth_time: login });
    const policy = (expiresAt: number) =>
      harness.setupDocBypass('config/individualAccounts', {
        deviceMode: 'enforce',
        deviceSessions: { first: { authTime, expiresAt } },
      });
    const first = db('first', authTime);
    await policy(harness.NOW_MS + 600000);
    await assertSucceeds(first.doc('config/roles').get());
    await assertFails(first.doc('config/individualAccounts').update({ deviceMode: 'off' }));
    await assertFails(db('second', authTime).doc('config/roles').get());
    await assertFails(
      db('first', authTime - 1)
        .doc('config/roles')
        .get()
    );
    await policy(harness.NOW_MS - 1);
    await assertFails(first.doc('config/roles').get());
    await harness.setupDocBypass('config/individualAccounts', { deviceMode: 'enforce' });
    await assertFails(first.doc('config/roles').get());
    await harness.setupDocBypass('config/individualAccounts', { deviceMode: 'off' });
    await assertSucceeds(first.doc('config/roles').get());
    await assertFails(harness.unauth().doc('config/roles').get());
  });
  it('reserva el resumen de laboratorio al servidor incluso para cuentas clínicas', async () => {
    for (const db of [harness.unauth(), harness.nurse(), harness.admin()]) {
      const labs = db.collection('hhr_episode_labs');
      const doc = labs.doc('a'.repeat(64));
      await assertFails(doc.get());
      await assertFails(labs.get());
      await assertFails(doc.set({ text: '{}' }));
      await assertFails(doc.delete());
    }
  });
  it('reserva las proyecciones diarias CUDYR (cudyrMonths y days) exclusivamente al servidor', async () => {
    for (const db of [harness.unauth(), harness.nurse(), harness.admin()]) {
      const monthDoc = db.doc('hospitals/hanga_roa/cudyrMonths/2026-09');
      const dayDoc = db.doc('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r1');
      await assertFails(monthDoc.get());
      await assertFails(monthDoc.set({ policyVersion: 3 }));
      await assertFails(monthDoc.delete());
      await assertFails(dayDoc.get());
      await assertFails(dayDoc.set({ policyVersion: 3 }));
      await assertFails(dayDoc.delete());
    }
  });
  registerFirestoreRulesAccessGroups(harness);
  registerClinicalDerivedRules(harness);
  registerFirestoreRulesDomainGroups(harness);
  registerMigrationReleaseGuards(harness);
  registerFirestoreRulesIdentityGroups(harness);
  registerClinicalDocumentIntegrityRules(harness);
  registerInvalidClinicalEpisodeRules(harness);
  registerFluidBalanceRules(harness);
  registerNurseTemplatesRules(harness);
  registerSyncIncidentsRules(harness);
  registerClinicalLibraryVisibilityRules(harness);
  registerTransferPaperworkRules(harness);
  registerEloisaExtensionPolicyRules(harness);
  registerActiveFeaturesPolicyRules(harness);
  registerFirestoreRulesTemporalBoundaries();
});
