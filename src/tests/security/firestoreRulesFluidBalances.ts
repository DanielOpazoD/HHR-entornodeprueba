import { describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { serverTimestamp } from 'firebase/firestore';
import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

const path = 'hospitals/H1/fluidBalances/900001';
const entry = {
  key: '1',
  at: 1_773_136_800_000,
  kind: 'out',
  name: 'Diuresis',
  isUrine: true,
  ml: 300,
};
const day = { records: [entry], until: 1_773_144_000_000 };
const empty = { records: [], until: 1_773_273_600_000 };
const balance = (uid: string, over: Record<string, unknown> = {}) => ({
  encounterId: '900001',
  days: { '2026-03-10': day },
  unread: 0,
  readAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  updatedBy: uid,
  ...over,
});
const weight = (uid: string, weightKg: unknown) => ({
  encounterId: '900001',
  weightKg,
  updatedAt: serverTimestamp(),
  updatedBy: uid,
});

export const registerFluidBalanceRules = ({
  unauth,
  admin,
  nurse,
  doctor,
  editor,
  authed,
}: FirestoreRulesHarness): void => {
  describe('Fluid Balances', () => {
    it('lets census editors save it and clinical roles read it', async () => {
      await assertSucceeds(nurse().doc(path).set(balance('user_nurse')));
      await assertSucceeds(admin().doc(path).set(balance('user_admin')));
      await assertSucceeds(doctor().doc(path).get());
      await assertSucceeds(authed().doc(path).get());
      await assertFails(unauth().doc(path).get());
      await assertFails(doctor().doc(path).set(balance('user_doctor')));
      await assertFails(editor().doc(path).set(balance('user_editor')));
      await assertFails(authed().doc(path).set(balance('user_basic')));
    });

    it('rejects another stay, another author, a client clock, identity data and odd weights', async () => {
      for (const bad of [
        { encounterId: '900002' },
        { updatedBy: 'user_admin' },
        { updatedAt: new Date('2026-03-10T12:00:00Z') },
        { patientName: 'Paciente Sintetico Prueba' },
        { days: 'x' },
        { weightKg: 0 },
        { weightKg: '70' },
      ]) {
        await assertFails(nurse().doc(path).set(balance('user_nurse', bad)));
      }
    });

    it('corrects one day keeping the others, and never loses a saved one', async () => {
      const document = nurse().doc(path);
      await assertSucceeds(document.set(balance('user_nurse')));
      // As the app writes: only the days it read.
      const fields = [
        'days.2026-03-11',
        'unread',
        'readAt',
        'encounterId',
        'updatedAt',
        'updatedBy',
      ];
      await assertSucceeds(
        document.set(balance('user_nurse', { days: { '2026-03-11': empty } }), {
          mergeFields: fields,
        })
      );
      await assertSucceeds(
        document.set(weight('user_nurse', 70), {
          mergeFields: ['weightKg', 'encounterId', 'updatedAt', 'updatedBy'],
        })
      );
      const data = (await document.get()).data();
      expect(data).toMatchObject({
        days: { '2026-03-10': day, '2026-03-11': empty },
        weightKg: 70,
      });
      await assertFails(document.set(balance('user_nurse', { days: { '2026-03-11': empty } })));
      await assertFails(document.set(weight('user_nurse', 70)));
      await assertFails(document.delete());
      await assertFails(admin().doc(path).delete());
    });

    it('accepts a weight before any balance, and taking it off', async () => {
      await assertSucceeds(nurse().doc(path).set(weight('user_nurse', 3.4)));
      await assertSucceeds(nurse().doc(path).set(weight('user_nurse', null)));
      await assertSucceeds(nurse().doc(path).set(balance('user_nurse')));
    });
  });
};
