import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { serverTimestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

const policyPath = 'hospitals/H1/settings/transferPaperworkPolicy';

const policy = (revision = 1) => ({
  schemaVersion: 1,
  revision,
  updatedAt: serverTimestamp(),
  updatedByUid: 'user_admin',
  destinations: {
    'hospital-salvador': {
      'salvador-iaas': {
        hidden: ['iaasAirbornePrecautions'],
        fixed: { iaasUgcEmail: 'equipo@example.test' },
      },
      'salvador-covid': {
        hidden: ['covidCough'],
        fixed: { covidPreparedRole: 'Enfermería' },
      },
      'salvador-ambulance': { hidden: ['ambulanceNotes'], fixed: {} },
    },
  },
});

export const registerTransferPaperworkRules = ({
  admin,
  authed,
  nurse,
  editor,
  unauth,
  unauthorizedAuthed,
}: FirestoreRulesHarness): void => {
  describe('Shared transfer paperwork policy', () => {
    it('permits admin publication and revisioned edits; census staff have read-only access', async () => {
      await assertFails(nurse().doc(policyPath).set(policy()));
      await assertFails(editor().doc(policyPath).set(policy()));
      await assertSucceeds(admin().doc(policyPath).set(policy()));

      const nursingRead = await assertSucceeds(nurse().doc(policyPath).get());
      expect(nursingRead.data()?.revision).toBe(1);
      await assertSucceeds(authed().doc(policyPath).get());
      await assertSucceeds(editor().doc(policyPath).get());
      await assertFails(unauth().doc(policyPath).get());
      await assertFails(unauthorizedAuthed().doc(policyPath).get());
      await assertFails(nurse().doc(policyPath).set(policy(2)));
      await assertFails(editor().doc(policyPath).update({ revision: 2 }));
      await assertFails(editor().doc(policyPath).delete());

      await assertSucceeds(admin().doc(policyPath).set(policy(2)));
      await assertFails(admin().doc(policyPath).set(policy(2)));
      await assertFails(admin().doc(policyPath).set(policy(4)));
      await assertFails(admin().doc(policyPath).delete());
    });

    it('rejects personal defaults, hiding a protected field and attributing a different author', async () => {
      await assertFails(
        admin()
          .doc(policyPath)
          .set({ ...policy(), updatedByUid: 'someone-else' })
      );
      await assertFails(
        admin()
          .doc(policyPath)
          .set({
            ...policy(),
            destinations: {
              'hospital-salvador': {
                'salvador-iaas': { hidden: ['rut'], fixed: {} },
              },
            },
          })
      );
      await assertFails(
        admin()
          .doc(policyPath)
          .set({
            ...policy(),
            destinations: {
              'hospital-salvador': {
                'salvador-ambulance': { hidden: [], fixed: { ambulanceOxygen: 'No' } },
              },
            },
          })
      );
      for (const invalid of [null, '   ']) {
        await assertFails(
          admin()
            .doc(policyPath)
            .set({
              ...policy(),
              destinations: {
                'hospital-salvador': {
                  'salvador-covid': { hidden: [], fixed: { covidPreparedRole: invalid } },
                },
              },
            })
        );
      }
    });
  });
};
