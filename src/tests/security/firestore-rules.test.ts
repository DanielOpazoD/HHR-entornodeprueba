import { assertFails } from '@firebase/rules-unit-testing';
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
