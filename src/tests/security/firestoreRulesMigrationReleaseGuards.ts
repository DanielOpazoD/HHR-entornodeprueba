import { assertFails } from '@firebase/rules-unit-testing';
import { describe, it } from 'vitest';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

export function registerMigrationReleaseGuards({
  unauth,
  authed,
  unauthorizedAuthed,
  doctor,
  nurse,
  admin,
  setupDocBypass,
}: FirestoreRulesHarness): void {
  describe('Migration release permission boundaries', () => {
    it('denies all client access to retired prescriptions and server-only PIN access config', async () => {
      const path = 'hospitals/H1/prescriptions/rx-boundary';
      const pinConfigPath = 'config/prescriptionsAccess';

      await setupDocBypass(path, {
        storagePath: 'prescriptions/hhr/rx-boundary/full.jpg',
        uploadedBy: 'server',
        prescriptionType: 'comun',
        patientRut: null,
        assignmentScope: 'unassigned',
      });
      await setupDocBypass(pinConfigPath, { pinHash: 'synthetic-hash' });

      for (const client of [admin(), nurse(), doctor(), authed(), unauth(), unauthorizedAuthed()]) {
        await assertFails(client.doc(path).get());
        await assertFails(
          client.doc('hospitals/H1/prescriptions/rx-new').set({ storagePath: 'client-attempt' })
        );
        await assertFails(client.doc(path).update({ prescriptionType: 'psicotropicos' }));
        await assertFails(client.doc(path).delete());

        await assertFails(client.doc(pinConfigPath).get());
        await assertFails(client.doc(pinConfigPath).set({ pinHash: 'client-write' }));
        await assertFails(client.doc(pinConfigPath).update({ pinHash: 'client-write' }));
        await assertFails(client.doc(pinConfigPath).delete());
      }
    });
  });
}
