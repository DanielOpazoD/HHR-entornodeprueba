import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveDailyRecordConflict } from '@/services/repositories/conflictResolutionMatrix';
import {
  mergeMovementArrayById,
  reconcileMovementListThreeWay,
} from '@/services/repositories/conflictResolutionMovementMergePolicy';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it } from 'vitest';

describe('conflictResolutionMatrix.devices', () => {
  const makeRecord = (date: string, lastUpdated: string): DailyRecord => ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated,
    nurses: [],
    activeExtraBeds: [],
  });

  describe('conflictResolutionMatrix device merge policy', () => {
    it('does not resurrect a locally retired device during automatic merge', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente con dispositivo',
          devices: ['CVC', 'VVP#1'],
          deviceDetails: {
            CVC: { installationDate: '2026-02-16' },
            'VVP#1': { installationDate: '2026-02-17' },
          },
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente con dispositivo',
          devices: ['VVP#1'],
          deviceDetails: {
            CVC: {
              installationDate: '2026-02-16',
              removalDate: '2026-02-18',
              note: 'Retirado en turno',
            },
            'VVP#1': { installationDate: '2026-02-17' },
          },
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['beds.R1.devices', 'beds.R1.deviceDetails'],
      });

      expect(resolved.beds.R1.devices).toEqual(['VVP#1']);
      expect(resolved.beds.R1.deviceDetails?.CVC?.removalDate).toBe('2026-02-18');
    });

    it('preserves explicit same-episode device retirement with patient identity present', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente con CVC',
          rut: '22.222.222-2',
          admissionDate: '2026-02-10',
          clinicalEpisodeId: 'legacy_ep_remote',
          devices: ['CVC', 'VVP#1'],
          deviceDetails: {
            CVC: { installationDate: '2026-02-18' },
            'VVP#1': { installationDate: '2026-02-18' },
          },
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente con CVC',
          rut: '22.222.222-2',
          admissionDate: '2026-02-10',
          devices: ['VVP#1'],
          deviceDetails: {
            CVC: {
              installationDate: '2026-02-18',
              removalDate: '2026-02-18',
              note: 'Retirado en turno',
            },
            'VVP#1': { installationDate: '2026-02-18' },
          },
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['beds.R1.devices', 'beds.R1.deviceDetails'],
      });

      expect(resolved.beds.R1.devices).toEqual(['VVP#1']);
      expect(resolved.beds.R1.deviceDetails?.CVC?.removalDate).toBe('2026-02-18');
    });

    it('does not union stale local active VVPs over a newer remote active-device list', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente antiguo',
          devices: ['VVP#1'],
          deviceDetails: {
            'VVP#1': { installationDate: '2026-02-17' },
          },
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente antiguo',
          devices: ['VVP#1', 'VVP#2'],
          deviceDetails: {
            'VVP#1': { installationDate: '2026-02-17' },
            'VVP#2': { installationDate: '2026-02-16' },
          },
          deviceInstanceHistory: [
            {
              id: 'vvp-1',
              type: 'VVP#1',
              status: 'Active',
              installationDate: '2026-02-17',
              createdAt: 1,
              updatedAt: 1,
            },
            {
              id: 'stale-vvp-2',
              type: 'VVP#2',
              status: 'Active',
              installationDate: '2026-02-16',
              createdAt: 2,
              updatedAt: 2,
            },
          ],
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.beds.R1.devices).toEqual(['VVP#1']);
      expect(resolved.beds.R1.deviceDetails).toEqual({
        'VVP#1': { installationDate: '2026-02-17' },
      });
    });

    it('does not resurrect a device retired through device history when active details were cleaned', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente con dispositivo',
          devices: ['CVC', 'VVP#1'],
          deviceDetails: {
            CVC: { installationDate: '2026-02-16' },
            'VVP#1': { installationDate: '2026-02-17' },
          },
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente con dispositivo',
          devices: ['VVP#1'],
          deviceDetails: {
            'VVP#1': { installationDate: '2026-02-17' },
          },
          deviceInstanceHistory: [
            {
              id: 'cvc-1',
              type: 'CVC',
              status: 'Removed',
              installationDate: '2026-02-16',
              removalDate: '2026-02-18',
              createdAt: 1,
              updatedAt: 2,
            },
            {
              id: 'vvp-1',
              type: 'VVP#1',
              status: 'Active',
              installationDate: '2026-02-17',
              createdAt: 3,
              updatedAt: 3,
            },
          ],
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['*'],
      });

      expect(resolved.beds.R1.devices).toEqual(['VVP#1']);
      expect(resolved.beds.R1.deviceDetails).toEqual({
        'VVP#1': { installationDate: '2026-02-17' },
      });
      expect(resolved.beds.R1.deviceInstanceHistory).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'CVC', status: 'Removed', removalDate: '2026-02-18' }),
        ])
      );
    });

    it('keeps remote DMI state when stale local device paths belong to another episode', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente actual',
          rut: '22.222.222-2',
          admissionDate: '2026-02-18',
          clinicalEpisodeId: 'episode-current',
          devices: ['VVP#1'],
          deviceDetails: {
            'VVP#1': { installationDate: '2026-02-18' },
          },
          deviceInstanceHistory: [
            {
              id: 'current-vvp',
              type: 'VVP#1',
              status: 'Active',
              installationDate: '2026-02-18',
              clinicalEpisodeId: 'episode-current',
              patientRut: '22.222.222-2',
              createdAt: 10,
              updatedAt: 10,
            },
          ],
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente anterior',
          rut: '11.111.111-1',
          admissionDate: '2026-02-10',
          clinicalEpisodeId: 'episode-old',
          devices: ['CVC', 'VVP#1'],
          deviceDetails: {
            CVC: { installationDate: '2026-02-10' },
            'VVP#1': { installationDate: '2026-02-11' },
          },
          deviceInstanceHistory: [
            {
              id: 'old-cvc',
              type: 'CVC',
              status: 'Active',
              installationDate: '2026-02-10',
              clinicalEpisodeId: 'episode-old',
              patientRut: '11.111.111-1',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['beds.R1.devices', 'beds.R1.deviceDetails', 'beds.R1.deviceInstanceHistory'],
      });

      expect(resolved.beds.R1.devices).toEqual(['VVP#1']);
      expect(resolved.beds.R1.deviceDetails).toEqual({
        'VVP#1': { installationDate: '2026-02-18' },
      });
      expect(resolved.beds.R1.deviceInstanceHistory).toEqual([
        expect.objectContaining({
          id: 'current-vvp',
          clinicalEpisodeId: 'episode-current',
          patientRut: '22.222.222-2',
        }),
      ]);
      expect(resolved.beds.R1.deviceInstanceHistory?.map(item => item.id)).not.toContain('old-cvc');
    });
  });
});

describe('conflictResolutionMovementDeletionPolicy', () => {
  const makeRecord = (lastUpdated: string): DailyRecord =>
    ({
      date: '2026-02-18',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      nurses: [],
      activeExtraBeds: [],
      lastUpdated,
    }) as DailyRecord;

  describe('conflict resolution movement deletion policy', () => {
    it('keeps the first position and the last value per ID before comparing deletions', () => {
      const active = { id: 'a', time: '10:00' };
      const removed = { ...active, deletedAt: '2026-02-18T10:04:00.000Z' };
      const other = { id: 'b', time: '10:30' };
      const updated = { ...active, time: '11:00' };
      const local = [removed, other, updated];
      expect(mergeMovementArrayById([active], local, true)).toEqual([updated, other]);
      expect(mergeMovementArrayById([removed], local, true)).toEqual([removed, other]);
      expect(reconcileMovementListThreeWay([active], [active], local)).toBeNull();
    });

    it('keeps local-only movement rows during newer remote whole-record merges', () => {
      const remote = makeRecord('2026-02-18T10:05:00.000Z');
      remote.discharges = [];

      const local = makeRecord('2026-02-18T10:00:00.000Z');
      local.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
        {
          id: 'discharge-local-just-created',
          bedId: 'H2C2',
          patientName: 'Paciente Alta Local',
          rut: '10.000.105-5',
          diagnosis: 'Diagnóstico de egreso',
        },
      ]);

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.discharges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'discharge-local-just-created',
            patientName: 'Paciente Alta Local',
          }),
        ])
      );
    });

    it('keeps remote tombstones dominant when the same movement was deleted remotely', () => {
      const remote = makeRecord('2026-02-18T10:05:00.000Z');
      remote.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
        {
          id: 'discharge-deleted-remotely',
          bedId: 'R1',
          patientName: 'Paciente Alta',
          deletedAt: '2026-02-18T10:04:00.000Z',
        },
      ]);

      const local = makeRecord('2026-02-18T10:00:00.000Z');
      local.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
        {
          id: 'discharge-deleted-remotely',
          bedId: 'R1',
          patientName: 'Paciente Alta',
        },
      ]);

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.discharges).toHaveLength(1);
      expect(resolved.discharges[0]).toMatchObject({
        id: 'discharge-deleted-remotely',
        deletedAt: '2026-02-18T10:04:00.000Z',
      });
    });

    it('keeps remote tombstones dominant during changed-path movement merges', () => {
      const remote = makeRecord('2026-02-18T10:05:00.000Z');
      remote.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
        {
          id: 'discharge-deleted-remotely',
          bedId: 'R1',
          patientName: 'Paciente Alta',
          deletedAt: '2026-02-18T10:04:00.000Z',
        },
      ]);

      const local = makeRecord('2026-02-18T10:00:00.000Z');
      local.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
        {
          id: 'discharge-deleted-remotely',
          bedId: 'R1',
          patientName: 'Paciente Alta',
        },
      ]);

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['discharges'],
      });

      expect(resolved.discharges).toHaveLength(1);
      expect(resolved.discharges[0]).toMatchObject({
        id: 'discharge-deleted-remotely',
        deletedAt: '2026-02-18T10:04:00.000Z',
      });
    });

    it('preserves local-only movements during whole-record merge; deletions must travel as tombstones', () => {
      const remote = makeRecord('2026-02-18T10:05:00.000Z');
      remote.discharges = [];
      remote.transfers = [];
      remote.cma = [];

      const local = makeRecord('2026-02-18T10:00:00.000Z');
      local.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
        {
          id: 'discharge-deleted-remotely',
          bedId: 'R1',
          patientName: 'Paciente Alta',
        },
      ]);
      local.transfers = asStoredDailyRecordShape<DailyRecord['transfers']>([
        {
          id: 'transfer-deleted-remotely',
          bedId: 'R2',
          patientName: 'Paciente Traslado',
        },
      ]);
      local.cma = asStoredDailyRecordShape<DailyRecord['cma']>([
        {
          id: 'cma-deleted-remotely',
          bedName: 'R3',
          patientName: 'Paciente CMA',
        },
      ]);

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.discharges).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'discharge-deleted-remotely' })])
      );
      expect(resolved.transfers).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'transfer-deleted-remotely' })])
      );
      expect(resolved.cma).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'cma-deleted-remotely' })])
      );
    });

    it('keeps explicit local movement edits in changed-path merges', () => {
      const remote = makeRecord('2026-02-18T10:05:00.000Z');
      remote.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
        {
          id: 'd1',
          bedId: 'R1',
          patientName: 'Paciente Remoto',
        },
      ]);

      const local = makeRecord('2026-02-18T10:00:00.000Z');
      local.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
        {
          id: 'd1',
          bedId: 'R1',
          patientName: 'Paciente Editado Local',
        },
      ]);

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['discharges'],
      });

      expect(resolved.discharges).toHaveLength(1);
      expect(resolved.discharges[0].patientName).toBe('Paciente Editado Local');
    });
  });
});

describe('conflictResolutionMovementMergePolicy', () => {
  describe('reconcileMovementListThreeWay (SAVE-02)', () => {
    const d1 = { id: 'dis-1', patientName: 'Paciente Uno', diagnosis: 'Dx Base 1', time: '10:00' };
    const d2 = { id: 'dis-2', patientName: 'Paciente Dos', diagnosis: 'Dx Base 2', time: '11:00' };

    it('merges disjoint edits on different patients while preserving both changes', () => {
      const stored = [{ ...d1, time: '10:15' }, d2];
      const incoming = [d1, { ...d2, diagnosis: 'Dx Editado 2' }];

      expect(reconcileMovementListThreeWay([d1, d2], stored, incoming)).toEqual([
        { ...d1, time: '10:15' },
        { ...d2, diagnosis: 'Dx Editado 2' },
      ]);
    });

    it('preserves remote additions and appends local additions on distinct IDs', () => {
      const d3 = { id: 'dis-3', patientName: 'Paciente Tres', diagnosis: 'Dx 3', time: '12:00' };
      const d4 = { id: 'dis-4', patientName: 'Paciente Cuatro', diagnosis: 'Dx 4', time: '13:00' };

      expect(reconcileMovementListThreeWay([d1], [d1, d3], [d1, d4])).toEqual([d1, d3, d4]);
    });

    it('preserves remote removal or soft-delete while applying a disjoint local edit', () => {
      const stored = [{ ...d1, deletedAt: '2026-11-27T12:00:00.000Z' }, d2];
      const incoming = [d1, { ...d2, time: '11:30' }];

      expect(reconcileMovementListThreeWay([d1, d2], stored, incoming)).toEqual([
        { ...d1, deletedAt: '2026-11-27T12:00:00.000Z' },
        { ...d2, time: '11:30' },
      ]);
      expect(reconcileMovementListThreeWay([d1, d2], [d2], incoming)).toEqual([
        { ...d2, time: '11:30' },
      ]);
    });

    it('applies a local removal while keeping a disjoint remote edit', () => {
      const stored = [{ ...d1, time: '10:20' }, d2];
      const incoming = [d1];

      expect(reconcileMovementListThreeWay([d1, d2], stored, incoming)).toEqual([
        { ...d1, time: '10:20' },
      ]);
    });

    it('accepts identical concurrent edits to the same movement ID', () => {
      const edited = { ...d1, time: '10:45' };
      expect(reconcileMovementListThreeWay([d1, d2], [edited, d2], [edited, d2])).toEqual([
        edited,
        d2,
      ]);
    });

    it('returns null (conflict) when both writers change the same movement ID differently', () => {
      const stored = [{ ...d1, time: '10:15' }, d2];
      const incoming = [{ ...d1, time: '10:30' }, d2];

      expect(reconcileMovementListThreeWay([d1, d2], stored, incoming)).toBeNull();
    });

    it('returns null (conflict) when one writer removes/soft-deletes and the other edits the same ID', () => {
      const edited = [{ ...d1, diagnosis: 'Dx Nuevo' }, d2];
      expect(reconcileMovementListThreeWay([d1, d2], [d2], edited)).toBeNull();
      expect(
        reconcileMovementListThreeWay(
          [d1, d2],
          [{ ...d1, deletedAt: '2026-11-27T12:00:00.000Z' }, d2],
          edited
        )
      ).toBeNull();
    });

    it('fails closed when any item lacks an explicit unique ID', () => {
      expect(
        reconcileMovementListThreeWay(
          [{ patientName: 'Sin ID' }],
          [{ patientName: 'Sin ID A' }],
          [{ patientName: 'Sin ID B' }]
        )
      ).toBeNull();
      expect(reconcileMovementListThreeWay([d1], [d1, d1], [d1])).toBeNull();
    });
  });
});
