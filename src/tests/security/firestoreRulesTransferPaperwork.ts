import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { serverTimestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';
import { transferPaperworkPacks } from '../../features/census/services/transfer-paperwork/catalog';
import { getTransferPaperworkFieldModes } from '../../features/census/services/transfer-paperwork/configuration';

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
    it('admits all hospital configurations together and denies clinical defaults for every document', async () => {
      const destinations = Object.fromEntries(
        transferPaperworkPacks.map(pack => [
          pack.id,
          Object.fromEntries(
            pack.documents.map(document => [
              document.id,
              {
                hidden: document.fields
                  .filter(
                    field =>
                      getTransferPaperworkFieldModes(field).includes('hidden') &&
                      !getTransferPaperworkFieldModes(field).includes('fixed')
                  )
                  .map(field => field.key),
                fixed: Object.fromEntries(
                  document.fields
                    .filter(field => getTransferPaperworkFieldModes(field).includes('fixed'))
                    .map(field => [field.key, 'Institucional'])
                ),
              },
            ])
          ),
        ])
      );
      let sequence = 0;
      const publish = async (
        db: ReturnType<typeof admin>,
        data: Omit<ReturnType<typeof policy>, 'destinations'> & { destinations: object },
        omitPack = ''
      ) => {
        const validationId = 'test-publication-' + String(++sequence).padStart(8, '0');
        for (const pack of transferPaperworkPacks) {
          if (pack.id === omitPack) continue;
          await db.doc(`${policyPath}/versions/${validationId}/destinations/${pack.id}`).set({
            schemaVersion: 1,
            revision: data.revision,
            documents: (data.destinations as Record<string, unknown>)[pack.id] ?? {},
            updatedAt: serverTimestamp(),
            updatedByUid: data.updatedByUid,
          });
        }
        await db.doc(policyPath).set({ ...data, validationVersion: 2, validationId });
        return validationId;
      };
      await assertFails(publish(nurse(), { ...policy(), destinations }));
      await assertFails(publish(admin(), { ...policy(), destinations }, 'instituto-neurocirugia'));
      expect((await admin().doc(policyPath).get()).exists).toBe(false);
      const publication = await assertSucceeds(publish(admin(), { ...policy(), destinations }));
      await assertFails(
        admin()
          .doc(policyPath)
          .set({ ...policy(2), destinations, validationVersion: 2, validationId: publication })
      );
      await assertFails(
        admin()
          .doc(`${policyPath}/versions/${publication}/destinations/hospital-salvador`)
          .update({ documents: {} })
      );
      const read = await assertSucceeds(nurse().doc(policyPath).get());
      expect(Object.keys(read.data()?.destinations)).toHaveLength(5);
      for (const pack of transferPaperworkPacks)
        for (const document of pack.documents) {
          for (const invalid of [
            { hidden: [], fixed: { patientName: 'Persona de otro caso' } },
            { hidden: ['patientName'], fixed: {} },
          ])
            await assertFails(
              publish(admin(), {
                ...policy(2),
                destinations: { ...destinations, [pack.id]: { [document.id]: invalid } },
              })
            );
        }
      await assertSucceeds(publish(admin(), { ...policy(2), destinations }));
    });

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
      for (const malformed of [
        null,
        [],
        {},
        { hidden: [] },
        { fixed: {} },
        { hidden: {}, fixed: {} },
        { hidden: 'iaasPrecautions', fixed: {} },
        { hidden: [], fixed: [] },
        { hidden: [], fixed: {}, extra: true },
        { hidden: ['iaasUgcEmail'], fixed: { iaasUgcEmail: 'equipo@example.test' } },
      ]) {
        await assertFails(
          admin()
            .doc(policyPath)
            .set({
              ...policy(),
              destinations: {
                'hospital-salvador': { 'salvador-iaas': malformed },
              },
            })
        );
      }
      for (const invalid of [null, '   ', '', 42, {}, [], 'a\nb', 'a'.repeat(31)]) {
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
