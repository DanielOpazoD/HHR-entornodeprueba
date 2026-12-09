import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteField, serverTimestamp } from 'firebase/firestore';
import { describe, it } from 'vitest';

import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

/**
 * Split days (phase 1a): episode documents are server-written like specialtyDecisions, and no
 * client update may touch the day marker or move a marked day's revision back (or off an integer).
 * Synthetic data.
 */
export function registerClinicalDerivedRules(harness: FirestoreRulesHarness): void {
  const { admin, nurse, doctor, specialist, editor, authed, unauth, unauthorizedAuthed } = harness;
  const { NOW_MS, CURRENT_RECORD_DATE, setupDocBypass } = harness;
  const recordPath = `hospitals/H1/dailyRecords/${CURRENT_RECORD_DATE}`;
  const episodesPath = `${recordPath}/clinicalDerived`;
  const episodePath = `${episodesPath}/ep_synthetic_a`;
  const marker = { version: 1, generation: 'gen_synthetic_a' };
  const episode = {
    schemaVersion: 1,
    date: CURRENT_RECORD_DATE,
    clinicalEpisodeId: 'ep_synthetic_a',
    layoutGeneration: marker.generation,
    dayRevision: 5,
    vitalSignsHistory: null,
  };
  const baseDay = {
    date: CURRENT_RECORD_DATE,
    dateTimestamp: NOW_MS,
    nursesDayShift: ['Enfermera Sintética'],
    beds: { R1: { bedId: 'R1', clinicalEpisodeId: 'ep_synthetic_a', medicalHandoffNote: '' } },
    meta: { revision: 5 },
  };
  const markedDay = { ...baseDay, clinicalDerivedLayout: marker };
  const { meta: _meta, ...withoutMeta } = markedDay;

  describe('Split-day clinicalDerived episode documents', () => {
    it('clinical roles read episode documents; outsiders and anonymous users do not', async () => {
      await setupDocBypass(episodePath, episode);
      for (const db of [admin, nurse, doctor, specialist, editor, authed]) {
        await assertSucceeds(db().doc(episodePath).get());
        await assertSucceeds(db().collection(episodesPath).get());
      }
      await assertFails(unauthorizedAuthed().doc(episodePath).get());
      await assertFails(unauth().collection(episodesPath).get());
    });

    it('no client role creates, edits or deletes an episode document', async () => {
      await setupDocBypass(episodePath, episode);
      for (const db of [admin, nurse, editor, doctor, specialist]) {
        await assertFails(db().doc(`${episodesPath}/ep_synthetic_new`).set(episode));
        await assertFails(db().doc(episodePath).update({ vitalSignsHistory: [] }));
        await assertFails(db().doc(episodePath).set({ dayRevision: 6 }, { merge: true }));
        await assertFails(db().doc(episodePath).delete());
      }
    });

    it('a client update never adds, changes or removes the day marker', async () => {
      await setupDocBypass(recordPath, baseDay);
      for (const db of [admin, nurse]) {
        await assertFails(db().doc(recordPath).update({ clinicalDerivedLayout: marker }));
      }

      await setupDocBypass(recordPath, markedDay);
      const other = { ...marker, generation: 'gen_synthetic_b' };
      for (const db of [admin, nurse]) {
        await assertFails(db().doc(recordPath).update({ clinicalDerivedLayout: other }));
        await assertFails(
          db().doc(recordPath).set({ clinicalDerivedLayout: other }, { merge: true })
        );
        await assertFails(db().doc(recordPath).update({ 'clinicalDerivedLayout.version': 2 }));
        await assertFails(db().doc(recordPath).update({ clinicalDerivedLayout: deleteField() }));
        // A full save from a copy taken before the day was marked.
        await assertFails(db().doc(recordPath).set(baseDay));
      }
    });

    it('a marked day keeps ordinary edits and full saves that carry its marker and untouched meta', async () => {
      await setupDocBypass(recordPath, markedDay);
      await assertSucceeds(
        nurse()
          .doc(recordPath)
          .update({ nursesDayShift: ['Otra Enfermera'], lastUpdated: serverTimestamp() })
      );
      await assertSucceeds(
        nurse()
          .doc(recordPath)
          .set({ ...markedDay, lastUpdated: serverTimestamp() })
      );
      await assertFails(
        admin()
          .doc(recordPath)
          .set({ ...markedDay, meta: { revision: 6 }, lastUpdated: serverTimestamp() })
      );
    });

    it('neither marked nor unmarked days allow client mutations to server-owned meta', async () => {
      await setupDocBypass(recordPath, markedDay);
      for (const db of [admin, nurse]) {
        await assertFails(
          db().doc(recordPath).update({ 'meta.revision': 4, lastUpdated: serverTimestamp() })
        );
        await assertFails(
          db().doc(recordPath).update({ 'meta.revision': 6, lastUpdated: serverTimestamp() })
        );
        // Episode documents copy the day revision as an integer.
        await assertFails(
          db().doc(recordPath).update({ 'meta.revision': 5.5, lastUpdated: serverTimestamp() })
        );
        await assertFails(
          db().doc(recordPath).update({ 'meta.revision': '6', lastUpdated: serverTimestamp() })
        );
        await assertFails(
          db()
            .doc(recordPath)
            .set({ ...markedDay, meta: {}, lastUpdated: serverTimestamp() })
        );
        await assertFails(
          db()
            .doc(recordPath)
            .set({ ...withoutMeta, lastUpdated: serverTimestamp() })
        );
      }

      await setupDocBypass(recordPath, baseDay);
      for (const db of [admin, nurse]) {
        await assertFails(
          db().doc(recordPath).update({ 'meta.revision': 4, lastUpdated: serverTimestamp() })
        );
        await assertFails(
          db()
            .doc(recordPath)
            .set({ ...baseDay, meta: {}, lastUpdated: serverTimestamp() })
        );
      }
    });

    it('no client creates a day that already carries a marker or server-owned meta', async () => {
      for (const db of [admin, nurse]) {
        await assertFails(
          db()
            .doc(recordPath)
            .set({ ...markedDay, lastUpdated: serverTimestamp() })
        );
      }
      const { clinicalDerivedLayout: _marker, ...unmarkedWithMeta } = markedDay;
      for (const db of [admin, nurse]) {
        await assertFails(
          db()
            .doc(recordPath)
            .set({ ...unmarkedWithMeta, lastUpdated: serverTimestamp() })
        );
      }
      // The same day without marker or meta is created with serverTimestamp() as usual.
      const { meta: _ignoredMeta, ...unmarkedCopy } = unmarkedWithMeta;
      await assertSucceeds(
        nurse()
          .doc(recordPath)
          .set({ ...unmarkedCopy, lastUpdated: serverTimestamp() })
      );
    });
  });
}
