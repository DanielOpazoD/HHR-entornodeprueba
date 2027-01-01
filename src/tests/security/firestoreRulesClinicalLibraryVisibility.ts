import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { serverTimestamp, Timestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';
import { CLINICAL_LIBRARY_ENTRIES } from '../../features/clinical-library/domain/libraryCatalog';
import { SCORE_DEFINITIONS } from '../../features/clinical-library/domain/scoreDefinitions';

const visibilityPath = 'hospitals/H1/settings/clinicalLibraryVisibility';

const validPayload = (
  revision = 1,
  overrides: Partial<{
    schemaVersion: unknown;
    revision: unknown;
    hiddenEntryIds: unknown;
    hiddenScoreIds: unknown;
    updatedAt: unknown;
    updatedByUid: unknown;
  }> = {}
) => ({
  schemaVersion: 1,
  revision,
  hiddenEntryIds: ['medif-latam', 'infusion'],
  hiddenScoreIds: ['sas', 'cam-icu'],
  updatedAt: serverTimestamp(),
  updatedByUid: 'user_admin',
  ...overrides,
});

export const registerClinicalLibraryVisibilityRules = ({
  admin,
  adminWithoutClaim,
  authed,
  nurse,
  doctor,
  specialist,
  editor,
  unauth,
  unauthorizedAuthed,
}: FirestoreRulesHarness): void => {
  describe('Clinical library global visibility policy', () => {
    it('reserves the shared catalog and its file parts for administrators to modify', async () => {
      for (const name of [
        'clinicalLibraryDocuments',
        'clinicalLibraryFile_upload-' + 'a'.repeat(32) + '_0',
      ]) {
        const path = 'hospitals/H1/settings/' + name;
        await assertSucceeds(admin().doc(path).set({ revision: 1 }));
        for (const db of [authed(), nurse(), doctor(), specialist(), editor()]) {
          await assertSucceeds(db.doc(path).get());
          await assertFails(db.doc(path).update({ revision: 2 }));
          await assertFails(db.doc(path).delete());
        }
        await assertFails(unauth().doc(path).get());
        await assertFails(unauthorizedAuthed().doc(path).get());
        await assertSucceeds(admin().doc(path).delete());
        await assertFails(nurse().doc(path).set({ revision: 1 }));
      }
    });

    it('allows all clinical roles to read, restricts writes to admin with monotonic revision, and blocks deletion', async () => {
      // Non-admin clinical roles cannot create.
      for (const db of [authed(), nurse(), doctor(), specialist(), editor()]) {
        await assertFails(db.doc(visibilityPath).set(validPayload(1)));
      }
      await assertFails(unauth().doc(visibilityPath).set(validPayload(1)));
      await assertFails(unauthorizedAuthed().doc(visibilityPath).set(validPayload(1)));

      // Admin creates revision 1.
      await assertSucceeds(admin().doc(visibilityPath).set(validPayload(1)));

      // All six clinical roles can read; unauthenticated and outsider cannot.
      for (const db of [
        admin(),
        adminWithoutClaim(),
        authed(),
        nurse(),
        doctor(),
        specialist(),
        editor(),
      ]) {
        const snap = await assertSucceeds(db.doc(visibilityPath).get());
        expect(snap.data()?.revision).toBe(1);
      }
      await assertFails(unauth().doc(visibilityPath).get());
      await assertFails(unauthorizedAuthed().doc(visibilityPath).get());

      // Non-admin clinical roles cannot update or delete.
      for (const db of [authed(), nurse(), doctor(), specialist(), editor()]) {
        await assertFails(db.doc(visibilityPath).set(validPayload(2)));
        await assertFails(db.doc(visibilityPath).delete());
      }

      // Admin updates require exact revision + 1 (including dynamic config-based admin).
      await assertSucceeds(
        adminWithoutClaim()
          .doc(visibilityPath)
          .set(validPayload(2, { updatedByUid: 'user_admin_dynamic', hiddenEntryIds: [] }))
      );
      await assertFails(admin().doc(visibilityPath).set(validPayload(2)));
      await assertFails(admin().doc(visibilityPath).set(validPayload(4)));

      // Even admin cannot delete the visibility policy document (reset via empty lists instead).
      await assertFails(admin().doc(visibilityPath).delete());
    });

    it('accepts every canonical catalog entry ID (24), legacy clinical-checklists transition ID and every canonical score ID (9)', async () => {
      const allEntryIds = CLINICAL_LIBRARY_ENTRIES.map(entry => entry.id);
      const allScoreIds = SCORE_DEFINITIONS.map(score => score.id);
      expect(allEntryIds).toHaveLength(24);
      expect(allScoreIds).toHaveLength(9);

      await assertSucceeds(
        admin()
          .doc(visibilityPath)
          .set(
            validPayload(1, {
              hiddenEntryIds: [...allEntryIds, 'clinical-checklists'],
              hiddenScoreIds: allScoreIds,
            })
          )
      );

      // Resetting back to all visible (empty lists) succeeds on revision 2.
      await assertSucceeds(
        admin()
          .doc(visibilityPath)
          .set(validPayload(2, { hiddenEntryIds: [], hiddenScoreIds: [] }))
      );
    });

    it('rejects author spoofing, manual timestamps, extra fields, duplicates, wrong types and unknown IDs', async () => {
      // Must start at revision 1 on create.
      await assertFails(admin().doc(visibilityPath).set(validPayload(0)));
      await assertFails(admin().doc(visibilityPath).set(validPayload(2)));

      // Author spoofing and client-supplied timestamp.
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { updatedByUid: 'someone-else' }))
      );
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { updatedAt: Timestamp.fromMillis(1_700_000_000_000) }))
      );

      // Extra field, wrong schemaVersion, missing field.
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set({ ...validPayload(1), extraField: true })
      );
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { schemaVersion: 2 }))
      );
      const { hiddenScoreIds: _omitted, ...missingField } = validPayload(1);
      await assertFails(admin().doc(visibilityPath).set(missingField));

      // Unknown IDs, duplicates, wrong item types and oversized lists.
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { hiddenEntryIds: ['unknown-doc-id'] }))
      );
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { hiddenScoreIds: ['unknown-score'] }))
      );
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { hiddenEntryIds: ['medif-latam', 'medif-latam'] }))
      );
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { hiddenScoreIds: ['news2', 'news2'] }))
      );
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { hiddenEntryIds: [123] }))
      );
      await assertFails(
        admin()
          .doc(visibilityPath)
          .set(validPayload(1, { hiddenScoreIds: { news2: true } }))
      );
    });
  });
};
