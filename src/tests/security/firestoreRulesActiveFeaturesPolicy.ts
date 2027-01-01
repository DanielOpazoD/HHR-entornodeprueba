import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { serverTimestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

const policyPath = 'hospitals/H1/settings/activeFeatures';

const validPolicy = (
  revision = 1,
  uid = 'user_admin',
  features: Record<string, unknown> = {
    clinicalExplorer: 'hidden',
    documentScanner: 'admin',
    woundCare: 'hidden',
    transferPaperwork: 'active',
  }
) => ({
  schemaVersion: 1,
  revision,
  features,
  updatedAt: serverTimestamp(),
  updatedByUid: uid,
});

export const registerActiveFeaturesPolicyRules = ({
  admin,
  authed,
  nurse,
  editor,
  unauth,
  unauthorizedAuthed,
}: FirestoreRulesHarness): void => {
  describe('Hospital active features promotion policy', () => {
    it('allows only admins to create/update monotonically, clinical users to read, and forbids deletion', async () => {
      await assertFails(nurse().doc(policyPath).set(validPolicy(1, 'user_nurse')));
      await assertFails(editor().doc(policyPath).set(validPolicy(1, 'user_editor')));
      await assertSucceeds(admin().doc(policyPath).set(validPolicy(1)));

      const nurseSnap = await assertSucceeds(nurse().doc(policyPath).get());
      expect(nurseSnap.data()?.revision).toBe(1);
      await assertSucceeds(authed().doc(policyPath).get());
      await assertFails(unauth().doc(policyPath).get());
      await assertFails(unauthorizedAuthed().doc(policyPath).get());

      await assertSucceeds(admin().doc(policyPath).set(validPolicy(2)));
      await assertFails(admin().doc(policyPath).set(validPolicy(2)));
      await assertFails(admin().doc(policyPath).set(validPolicy(4)));
      await assertFails(admin().doc(policyPath).delete());
    });

    it('rejects invalid stages, unknown feature keys, extra fields, and uid spoofing', async () => {
      await assertFails(admin().doc(policyPath).set(validPolicy(1, 'other_uid')));
      await assertFails(
        admin()
          .doc(policyPath)
          .set({ ...validPolicy(1), extraField: true })
      );
      await assertFails(
        admin()
          .doc(policyPath)
          .set(
            validPolicy(1, 'user_admin', {
              clinicalExplorer: 'beta',
              documentScanner: 'hidden',
              woundCare: 'hidden',
              transferPaperwork: 'active',
            })
          )
      );
      await assertFails(
        admin()
          .doc(policyPath)
          .set(
            validPolicy(1, 'user_admin', {
              clinicalExplorer: 'hidden',
              documentScanner: 'hidden',
              woundCare: 'hidden',
              transferPaperwork: 'active',
              rogueFeature: 'active',
            })
          )
      );
    });
  });
};
