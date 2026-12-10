import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { serverTimestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';
import { transferPaperworkPacks } from '../../features/census/services/transfer-paperwork/catalog';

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

let publicationSequence = 0;

const publishPolicyV2 = async (
  db: ReturnType<FirestoreRulesHarness['admin']>,
  data: Omit<ReturnType<typeof policy>, 'destinations'> & { destinations: Record<string, unknown> },
  omitPack = ''
) => {
  const validationId = 'test-publication-' + String(++publicationSequence).padStart(8, '0');
  for (const pack of transferPaperworkPacks) {
    if (pack.id === omitPack) continue;
    await db.doc(`${policyPath}/versions/${validationId}/destinations/${pack.id}`).set({
      schemaVersion: 1,
      revision: data.revision,
      documents: data.destinations[pack.id] ?? {},
      updatedAt: serverTimestamp(),
      updatedByUid: data.updatedByUid,
    });
  }
  await db.doc(policyPath).set({ ...data, validationVersion: 2, validationId });
  return validationId;
};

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
      await assertFails(publishPolicyV2(nurse(), policy()));
      await assertFails(publishPolicyV2(editor(), policy()));
      const publication = await assertSucceeds(publishPolicyV2(admin(), policy()));

      const nursingRead = await assertSucceeds(nurse().doc(policyPath).get());
      expect(nursingRead.data()?.revision).toBe(1);
      await assertSucceeds(authed().doc(policyPath).get());
      await assertSucceeds(editor().doc(policyPath).get());
      await assertFails(unauth().doc(policyPath).get());
      await assertFails(unauthorizedAuthed().doc(policyPath).get());
      await assertFails(publishPolicyV2(nurse(), policy(2)));
      await assertFails(editor().doc(policyPath).update({ revision: 2 }));
      await assertFails(editor().doc(policyPath).delete());

      // Published packs remain immutable once created.
      await assertFails(
        admin()
          .doc(`${policyPath}/versions/${publication}/destinations/hospital-salvador`)
          .update({ documents: {} })
      );

      // Revisions must increment monotonically (+1) and cannot be deleted.
      await assertSucceeds(publishPolicyV2(admin(), policy(2)));
      await assertFails(publishPolicyV2(admin(), policy(2)));
      await assertFails(publishPolicyV2(admin(), policy(4)));
      await assertFails(admin().doc(policyPath).delete());
    });

    it('rejects author spoofing, unknown destination keys and malformed payloads', async () => {
      await assertFails(publishPolicyV2(admin(), { ...policy(), updatedByUid: 'someone-else' }));
      await assertFails(
        publishPolicyV2(admin(), {
          ...policy(),
          destinations: { 'unknown-hospital': {} },
        })
      );
      await assertFails(
        admin()
          .doc(policyPath)
          .set({ ...policy(), extraField: true })
      );
    });
  });
};
