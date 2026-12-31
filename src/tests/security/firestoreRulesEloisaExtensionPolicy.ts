import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { serverTimestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

const policyPath = 'hospitals/H1/settings/eloisaExtensionPolicy';

const validModules = (overrides: Record<string, unknown> = {}) => ({
  worklists: true,
  chart: true,
  evolution: true,
  treatment: true,
  exams: true,
  documents: true,
  nursing: false,
  ...overrides,
});

const validPolicy = (revision = 1, uid = 'user_admin') => ({
  schemaVersion: 1,
  revision,
  minVersion: '0.48.976',
  medical: validModules({ nursing: false }),
  nursing: validModules({ nursing: true }),
  unknown: validModules({ evolution: false, nursing: false }),
  updatedAt: serverTimestamp(),
  updatedByUid: uid,
});

export const registerEloisaExtensionPolicyRules = ({
  admin,
  authed,
  nurse,
  editor,
  unauth,
  unauthorizedAuthed,
}: FirestoreRulesHarness): void => {
  describe('Shared Eloísa extension role feature policy', () => {
    it('allows only admins to publish/update monotonically, clinical users to read, and forbids deletion', async () => {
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

    it('rejects non-boolean payloads, unknown module keys, extra fields and uid spoofing', async () => {
      await assertFails(admin().doc(policyPath).set(validPolicy(1, 'other_uid')));
      await assertFails(
        admin()
          .doc(policyPath)
          .set({ ...validPolicy(1), remoteScript: 'alert(1)' })
      );
      await assertFails(
        admin()
          .doc(policyPath)
          .set({ ...validPolicy(1), medical: validModules({ evolution: 'yes' }) })
      );
      await assertFails(
        admin()
          .doc(policyPath)
          .set({ ...validPolicy(1), medical: validModules({ customSelector: true }) })
      );
    });
  });
};
