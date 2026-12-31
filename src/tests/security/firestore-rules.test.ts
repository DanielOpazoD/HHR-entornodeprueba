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
import { registerNurseTemplatesRules } from './firestoreRulesNurseTemplates';
import { registerSyncIncidentsRules } from './firestoreRulesSyncIncidents';
import { registerClinicalLibraryVisibilityRules } from './firestoreRulesClinicalLibraryVisibility';
import { registerTransferPaperworkRules } from './firestoreRulesTransferPaperwork';
import { registerEloisaExtensionPolicyRules } from './firestoreRulesEloisaExtensionPolicy';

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
  registerFirestoreRulesAccessGroups(harness);
  registerClinicalDerivedRules(harness);
  registerFirestoreRulesDomainGroups(harness);
  registerMigrationReleaseGuards(harness);
  registerFirestoreRulesIdentityGroups(harness);
  registerClinicalDocumentIntegrityRules(harness);
  registerInvalidClinicalEpisodeRules(harness);
  registerNurseTemplatesRules(harness);
  registerSyncIncidentsRules(harness);
  registerClinicalLibraryVisibilityRules(harness);
  registerTransferPaperworkRules(harness);
  registerEloisaExtensionPolicyRules(harness);
  registerFirestoreRulesTemporalBoundaries();
});
