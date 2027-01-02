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

    it('adds and voids one manual diuresis at a time, signed and never rewritten', async () => {
      const id = '11111111-1111-4111-8111-111111111111';
      const other = '22222222-2222-4222-8222-222222222222';
      const change = (uid: string, key: string, entry: unknown, over = {}) => ({
        encounterId: '900001',
        manual: { [key]: entry },
        manualId: key,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
        ...over,
      });
      const fresh = (uid: string, over = {}) => ({
        at: entry.at,
        ml: 300,
        createdAt: serverTimestamp(),
        createdBy: uid,
        ...over,
      });
      const merge = (key: string, ...names: string[]) => ({
        mergeFields: [
          ...names.map(name => `manual.${key}.${name}`),
          'manualId',
          'encounterId',
          'updatedAt',
          'updatedBy',
        ],
      });
      const added = ['at', 'ml', 'createdAt', 'createdBy'];
      const document = nurse().doc(path);
      for (const bad of [
        { ml: -1 },
        { ml: 5001 },
        { ml: '300' },
        { at: 'x' },
        { createdBy: 'user_admin' },
        { createdAt: new Date('2026-03-10T12:00:00Z') },
        { note: 'Paciente Sintetico Prueba' },
      ]) {
        await assertFails(document.set(change('user_nurse', id, fresh('user_nurse', bad))));
      }
      await assertFails(
        document.set(change('user_nurse', id, fresh('user_nurse'), { manualId: other }))
      );
      await assertFails(
        doctor()
          .doc(path)
          .set(change('user_doctor', id, fresh('user_doctor')))
      );
      // Before any reading of Eloísa, and beside one.
      await assertSucceeds(
        document.set(change('user_nurse', id, fresh('user_nurse')), merge(id, ...added))
      );
      await assertSucceeds(
        document.set(balance('user_nurse'), {
          mergeFields: [
            'days.2026-03-10',
            'unread',
            'readAt',
            'encounterId',
            'updatedAt',
            'updatedBy',
          ],
        })
      );
      await assertSucceeds(
        admin()
          .doc(path)
          .set(change('user_admin', other, fresh('user_admin', { ml: 0 })), merge(other, ...added))
      );
      await assertFails(
        document.set(change('user_nurse', id, fresh('user_nurse', { ml: 900 })), merge(id, 'ml'))
      );
      // Without the others, even if its own entry is right.
      await assertFails(document.set(balance('user_nurse')));
      const voided = (uid: string) => ({ voidedAt: serverTimestamp(), voidedBy: uid });
      const names = ['voidedAt', 'voidedBy'];
      await assertFails(
        document.set(change('user_nurse', id, voided('user_admin')), merge(id, ...names))
      );
      await assertSucceeds(
        admin()
          .doc(path)
          .set(change('user_admin', id, voided('user_admin')), merge(id, ...names))
      );
      await assertFails(
        document.set(change('user_nurse', id, voided('user_nurse')), merge(id, ...names))
      );
      const data = (await document.get()).data();
      expect(data).toMatchObject({
        days: { '2026-03-10': day },
        manual: {
          [id]: { ml: 300, createdBy: 'user_nurse', voidedBy: 'user_admin' },
          [other]: { ml: 0 },
        },
      });
    });

    it('accepts a weight before any balance, and taking it off', async () => {
      await assertSucceeds(nurse().doc(path).set(weight('user_nurse', 3.4)));
      await assertSucceeds(nurse().doc(path).set(weight('user_nurse', null)));
      await assertSucceeds(nurse().doc(path).set(balance('user_nurse')));
    });
  });
};
