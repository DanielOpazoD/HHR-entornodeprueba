import { describe, it } from 'vitest';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { serverTimestamp } from 'firebase/firestore';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

const basePath = 'hospitals/H1/syncIncidents';
const validId = 'si_0123456789abcdef';
const resolvedId = 'si_fedcba9876543210';

const makeIncident = (uid: string, overrides: Record<string, unknown> = {}) => ({
  runId: 'run-sync-001',
  censusDate: '2026-12-28',
  occurredAt: serverTimestamp(),
  actorUid: uid,
  code: 'principal-bed-collision',
  outcome: 'blocked',
  bedId: 'H5C1',
  bedType: 'Media',
  patients: [
    {
      role: 'current',
      clinicalEpisodeId: 'ep_current',
      patientName: 'Paciente Uno',
      rut: '11.111.111-1',
      diagnosis: 'Neumonía',
      admissionDate: '2026-12-20',
    },
    {
      role: 'incoming',
      clinicalEpisodeId: 'ep_incoming',
      patientName: 'Paciente Dos',
      rut: '22.222.222-2',
      diagnosis: 'Apendicitis',
      admissionDate: '2026-12-28',
    },
  ],
  resolvesId: null,
  ...overrides,
});

export const registerSyncIncidentsRules = ({
  admin,
  nurse,
  doctor,
  editor,
  authed,
  unauth,
  setupDocBypass,
}: FirestoreRulesHarness): void => {
  describe('Sync Incidents Documentary Registry', () => {
    it('allows census editors (nurse/admin) to append valid opaque-id incidents and resolutions', async () => {
      await assertSucceeds(nurse().doc(`${basePath}/${validId}`).set(makeIncident('user_nurse')));
      await assertSucceeds(
        admin()
          .doc(`${basePath}/${resolvedId}`)
          .set(
            makeIncident('user_admin', {
              code: 'sync-conflict-resolved',
              outcome: 'resolved',
              resolvesId: validId,
              patients: [],
            })
          )
      );
    });

    it('denies creation to non-editor roles and unauthenticated callers', async () => {
      await assertFails(doctor().doc(`${basePath}/${validId}`).set(makeIncident('user_doctor')));
      await assertFails(editor().doc(`${basePath}/${validId}`).set(makeIncident('user_editor')));
      await assertFails(authed().doc(`${basePath}/${validId}`).set(makeIncident('user_basic')));
      await assertFails(unauth().doc(`${basePath}/${validId}`).set(makeIncident('anon')));
    });

    it('restricts read and list strictly to admin', async () => {
      await setupDocBypass(`${basePath}/${validId}`, {
        ...makeIncident('user_nurse'),
        occurredAt: new Date('2026-12-28T15:00:00.000Z'),
      });

      await assertSucceeds(admin().doc(`${basePath}/${validId}`).get());
      await assertSucceeds(admin().collection(basePath).get());

      for (const db of [nurse(), doctor(), editor(), authed(), unauth()]) {
        await assertFails(db.doc(`${basePath}/${validId}`).get());
        await assertFails(db.collection(basePath).get());
      }
    });

    it('rejects PHI/non-opaque IDs, forged actorUid, client clocks, >2 patients, bad codes, and extra keys', async () => {
      await assertFails(nurse().doc(`${basePath}/11111111-1_H5C1`).set(makeIncident('user_nurse')));
      await assertFails(nurse().doc(`${basePath}/${validId}`).set(makeIncident('user_admin')));
      await assertFails(
        nurse()
          .doc(`${basePath}/${validId}`)
          .set(makeIncident('user_nurse', { occurredAt: '2026-12-28T12:00:00.000Z' }))
      );
      await assertFails(
        nurse()
          .doc(`${basePath}/${validId}`)
          .set(makeIncident('user_nurse', { code: 'invented-code' }))
      );
      await assertFails(
        nurse()
          .doc(`${basePath}/${validId}`)
          .set(makeIncident('user_nurse', { outcome: 'ignored' }))
      );
      await assertFails(
        nurse()
          .doc(`${basePath}/${validId}`)
          .set(makeIncident('user_nurse', { censusDate: '28-12-2026' }))
      );
      await assertFails(
        nurse()
          .doc(`${basePath}/${validId}`)
          .set(makeIncident('user_nurse', { resolvesId: 'not-an-opaque-id' }))
      );
      await assertFails(
        nurse()
          .doc(`${basePath}/${validId}`)
          .set(makeIncident('user_nurse', { extraField: true }))
      );
      await assertFails(
        nurse()
          .doc(`${basePath}/${validId}`)
          .set(
            makeIncident('user_nurse', {
              patients: [
                makeIncident('user_nurse').patients[0],
                makeIncident('user_nurse').patients[1],
                {
                  role: 'crib',
                  clinicalEpisodeId: 'ep_3',
                  patientName: 'RN Uno',
                  rut: null,
                  diagnosis: null,
                  admissionDate: '2026-12-28',
                },
              ],
            })
          )
      );
    });

    it('enforces strict append-only immutability (no overwrite, update, or delete even for admin)', async () => {
      await setupDocBypass(`${basePath}/${validId}`, {
        ...makeIncident('user_nurse'),
        occurredAt: new Date('2026-12-28T15:00:00.000Z'),
      });

      await assertFails(nurse().doc(`${basePath}/${validId}`).set(makeIncident('user_nurse')));
      await assertFails(admin().doc(`${basePath}/${validId}`).set(makeIncident('user_admin')));
      await assertFails(admin().doc(`${basePath}/${validId}`).update({ outcome: 'resolved' }));
      await assertFails(nurse().doc(`${basePath}/${validId}`).delete());
      await assertFails(admin().doc(`${basePath}/${validId}`).delete());
    });
  });
};
