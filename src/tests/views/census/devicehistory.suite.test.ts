import { DEFAULT_DISCHARGE_TYPE } from '@/constants/clinicalMovementConstants';
import type { AccreditedEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { buildEloisaAdmissionInput } from '@/features/census/components/eloisaAdmissionInput';
import {
  buildDeviceHistoryTimestamp,
  buildInitialDeviceHistory,
  resolveActiveDeviceTypesFromHistory,
  resolveDeviceHistoryOwner,
  syncDeviceHistoryForDetails,
  syncDeviceHistoryForSelection,
} from '@/features/census/controllers/deviceHistoryController';
import {
  buildDischargeConfirmPayload,
  buildInitialDischargeFormState,
  mapDischargeValidationErrors,
  shouldShowBabyStatus,
  shouldShowMotherStatus,
} from '@/features/census/controllers/dischargeModalController';
import {
  cleanInvalidEpisodeFromPreviousDay,
  describePreviousDayCleanup,
} from '@/features/census/controllers/invalidEpisodePreviousDayCleanup';
import {
  clearModalFieldErrors,
  hasModalFieldErrors,
  submitModalForm,
} from '@/features/census/controllers/modalFormController';
import type { EloisaManualPatientPayload } from '@/features/rayen-import/manual-import';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DeviceDetails, DeviceInstance } from '@/types/domain/devices';
import { describe, expect, it, vi } from 'vitest';

describe('deviceHistoryController', () => {
  const createId = (() => {
    let n = 0;
    return () => `id-${++n}`;
  })();

  describe('deviceHistoryController', () => {
    it('stamps device events with the hospital day and wall-clock time', () => {
      // 04:05 UTC on Feb 15 is still 23:05 on Feb 14 in Rapa Nui (UTC-5).
      const timestamp = buildDeviceHistoryTimestamp({
        now: new Date('2026-02-15T04:05:00.000Z'),
      });

      expect(timestamp.date).toBe('2026-02-14');
      expect(timestamp.time).toBe('23:05');
      expect(timestamp.nowMs).toBe(new Date('2026-02-15T04:05:00.000Z').getTime());
    });

    it('backfills active history from current devices and keeps active first', () => {
      const history: DeviceInstance[] = [
        {
          id: 'x',
          type: 'CVC',
          status: 'Removed',
          installationDate: '2026-02-10',
          removalDate: '2026-02-12',
          createdAt: 1,
          updatedAt: 1,
        },
      ];
      const deviceDetails: DeviceDetails = {
        'VVP#1': { installationDate: '2026-02-11' },
      };

      const result = buildInitialDeviceHistory({
        history,
        currentDevices: ['VVP#1'],
        deviceDetails,
        timestamp: { date: '2026-02-15', time: '10:00', nowMs: 10 },
        createId,
      });

      expect(result[0].type).toBe('VVP#1');
      expect(result[0].status).toBe('Active');
      expect(result[0].installationDate).toBe('2026-02-11');
    });

    it('filters stale bed-scoped device history from a different clinical episode', () => {
      const result = buildInitialDeviceHistory({
        history: [
          {
            id: 'old-removed',
            type: 'CVC',
            status: 'Removed',
            installationDate: '2026-02-10',
            removalDate: '2026-02-11',
            clinicalEpisodeId: 'episode-old',
            patientRut: '11.111.111-1',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'legacy-bed-residue',
            type: 'TET',
            status: 'Removed',
            installationDate: '2026-02-12',
            removalDate: '2026-02-13',
            createdAt: 2,
            updatedAt: 2,
          },
          {
            id: 'same-episode',
            type: 'CUP',
            status: 'Removed',
            installationDate: '2026-02-13',
            removalDate: '2026-02-14',
            clinicalEpisodeId: 'episode-current',
            patientRut: '22.222.222-2',
            createdAt: 3,
            updatedAt: 3,
          },
        ],
        currentDevices: ['VVP#1'],
        deviceDetails: { 'VVP#1': { installationDate: '2026-02-15' } },
        owner: {
          clinicalEpisodeId: 'episode-current',
          patientRut: '22.222.222-2',
        },
        timestamp: { date: '2026-02-15', time: '10:00', nowMs: 10 },
        createId: () => 'new-vvp',
      });

      expect(result.map(item => item.id)).toEqual(['new-vvp', 'same-episode']);
      expect(result.find(item => item.id === 'new-vvp')).toMatchObject({
        type: 'VVP#1',
        clinicalEpisodeId: 'episode-current',
        patientRut: '22.222.222-2',
      });
    });

    it('resolves stable device history owner from episode and patient identity', () => {
      expect(
        resolveDeviceHistoryOwner({
          clinicalEpisodeId: 'episode-current',
          rut: '22.222.222-2',
          patientName: 'Paciente Actual',
        })
      ).toEqual({
        clinicalEpisodeId: 'episode-current',
        patientRut: '22.222.222-2',
        patientName: 'Paciente Actual',
      });
    });

    it('syncs history when selection removes and adds devices', () => {
      const previousHistory: DeviceInstance[] = [
        {
          id: 'h1',
          type: 'CVC',
          status: 'Active',
          installationDate: '2026-02-10',
          createdAt: 1,
          updatedAt: 1,
        },
      ];

      const sync = syncDeviceHistoryForSelection({
        previousDevices: ['CVC'],
        nextDevices: ['VVP#1'],
        previousHistory,
        deviceDetails: {},
        timestamp: { date: '2026-02-15', time: '10:00', nowMs: 100 },
        createId,
      });

      expect(sync.changed).toBe(true);
      expect(sync.history.some(item => item.type === 'CVC' && item.status === 'Removed')).toBe(
        true
      );
      expect(sync.history.some(item => item.type === 'VVP#1' && item.status === 'Active')).toBe(
        true
      );
    });

    it('syncs installation date changes and missing active entries from details', () => {
      const previousHistory: DeviceInstance[] = [
        {
          id: 'h1',
          type: 'CVC',
          status: 'Active',
          installationDate: '2026-02-10',
          createdAt: 1,
          updatedAt: 1,
        },
      ];

      const sync = syncDeviceHistoryForDetails({
        nextDetails: {
          CVC: { installationDate: '2026-02-12' },
          SNG: { installationDate: '2026-02-13' },
        },
        activeDevices: ['CVC', 'SNG'],
        previousHistory,
        timestamp: { date: '2026-02-15', time: '10:00', nowMs: 200 },
        createId,
      });

      expect(sync.changed).toBe(true);
      expect(sync.history.find(item => item.type === 'CVC')?.installationDate).toBe('2026-02-12');
      expect(sync.history.some(item => item.type === 'SNG' && item.status === 'Active')).toBe(true);
    });

    it('resolves unique active device types from history', () => {
      const types = resolveActiveDeviceTypesFromHistory([
        {
          id: '1',
          type: 'CVC',
          status: 'Active',
          installationDate: '2026-02-10',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: '2',
          type: 'CVC',
          status: 'Removed',
          installationDate: '2026-02-09',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: '3',
          type: 'VVP#1',
          status: 'Active',
          installationDate: '2026-02-11',
          createdAt: 1,
          updatedAt: 1,
        },
      ]);

      expect(types).toEqual(['CVC', 'VVP#1']);
    });
  });
});

describe('dischargeModalController', () => {
  describe('dischargeModalController', () => {
    it('builds initial state with defaults when no initial data exists', () => {
      const state = buildInitialDischargeFormState({
        recordDate: '2024-12-11',
        defaultTime: '12:00',
        dischargeTarget: 'both',
      });

      expect(state).toEqual({
        dischargeType: DEFAULT_DISCHARGE_TYPE,
        otherDetails: '',
        movementDate: '2024-12-11',
        dischargeTime: '12:00',
        localTarget: 'both',
      });
    });

    it('uses default time when initial discharge time is invalid', () => {
      const state = buildInitialDischargeFormState({
        recordDate: '2024-12-11',
        initialTime: '24:70',
        defaultTime: '12:00',
        dischargeTarget: 'both',
      });

      expect(state.dischargeTime).toBe('12:00');
    });

    it('maps discharge validation errors for time and typeOther', () => {
      const errors = mapDischargeValidationErrors('Vivo', 'Otra', '', '99:99');

      expect(errors.time).toBeTypeOf('string');
      expect(errors.other).toBeTypeOf('string');
    });

    it('builds payload with typeOther only when discharge type is Otra', () => {
      const payload = buildDischargeConfirmPayload({
        status: 'Vivo',
        dischargeType: 'Otra',
        otherDetails: 'Derivación especial',
        dischargeTime: '10:30',
        hasClinicalCrib: true,
        localTarget: 'baby',
      });

      expect(payload).toEqual({
        status: 'Vivo',
        type: 'Otra',
        typeOther: 'Derivación especial',
        time: '10:30',
        movementDate: undefined,
        dischargeTarget: 'baby',
      });
    });

    it('omits type/typeOther and dischargeTarget when not applicable', () => {
      const payload = buildDischargeConfirmPayload({
        status: 'Fallecido',
        dischargeType: 'Domicilio (Habitual)',
        otherDetails: '',
        dischargeTime: '08:00',
        hasClinicalCrib: false,
        localTarget: 'both',
      });

      expect(payload).toEqual({
        status: 'Fallecido',
        type: undefined,
        typeOther: undefined,
        time: '08:00',
        movementDate: undefined,
        dischargeTarget: undefined,
      });
    });

    it('resolves visibility helpers for mother and baby sections', () => {
      expect(shouldShowMotherStatus('mother')).toBe(true);
      expect(shouldShowMotherStatus('both')).toBe(true);
      expect(shouldShowMotherStatus('baby')).toBe(false);

      expect(shouldShowBabyStatus('baby', true)).toBe(true);
      expect(shouldShowBabyStatus('both', true)).toBe(true);
      expect(shouldShowBabyStatus('baby', false)).toBe(false);
    });
  });
});

describe('eloisaAdmissionInput', () => {
  const payload: EloisaManualPatientPayload = {
    version: 2,
    capturedAt: '2026-09-27T12:00:00.000Z',
    encounterId: 'synthetic-episode',
    firstName: 'Paciente',
    middleNames: 'de Prueba',
    lastName: 'Sintético',
    secondLastName: 'Local',
    rut: '12.345.678-5',
    birthDate: '1980-05-04',
    biologicalSex: 'Masculino',
    admissionDate: '2026-09-27',
    admissionTime: '06:35',
    diagnosis: 'Diagnóstico sintético',
    devices: ['VVP'],
    deviceEntries: [],
    encounterRoute: 'nurse',
  };
  const runtime = {
    now: new Date('2026-09-27T12:30:00.000Z'),
    createId: () => 'synthetic-device-id',
  };

  describe('Eloisa admission input mapping', () => {
    it('preserves identity, episode provenance and legacy devices without mutating the payload', () => {
      const before = structuredClone(payload);
      const result = buildEloisaAdmissionInput(payload, 'R2', runtime);
      expect(result).toMatchObject({
        bedId: 'R2',
        firstName: 'Paciente de Prueba',
        lastName: 'Sintético',
        secondLastName: 'Local',
        rut: payload.rut,
        birthDate: payload.birthDate,
        biologicalSex: 'Masculino',
        admissionDate: payload.admissionDate,
        admissionTime: '06:35',
        pathology: payload.diagnosis,
        devices: ['VVP'],
        clinicalEpisodeId: payload.encounterId,
        eloisaManualAdmissionSource: {
          method: 'eloisa_manual_code',
          capturedAt: payload.capturedAt,
          formatVersion: 2,
          encounterId: payload.encounterId,
          encounterRoute: 'nurse',
        },
      });
      expect(result.patientName).toContain('Paciente');
      expect(payload).toEqual(before);
      expect(buildEloisaAdmissionInput(payload, 'R2', runtime)).toEqual(result);
    });

    it('uses structured device evidence and injected ids instead of ambient time or randomness', () => {
      const withDevices = {
        ...payload,
        devices: ['CVC'],
        deviceEntries: [
          { name: 'Sonda Nasogástrica', installationDatetime: '2026-09-27T08:15:00-06:00' },
        ],
      };
      const before = structuredClone(withDevices);
      const result = buildEloisaAdmissionInput(withDevices, 'R1', runtime);
      expect(result.devices).toEqual(['SNG']);
      expect(result.deviceInstanceHistory).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'synthetic-device-id' })])
      );
      expect(withDevices).toEqual(before);
      expect(buildEloisaAdmissionInput(withDevices, 'R1', runtime)).toEqual(result);
    });
  });
});

describe('invalidEpisodePreviousDayCleanup', () => {
  // 13:00 in Rapa Nui on 2026-11-05: today's census day is 2026-11-05.
  const now = new Date('2026-11-05T18:00:00Z');
  const EPISODE = '900200' as AccreditedEpisodeId;

  const yesterday = (overrides: Partial<DailyRecord> = {}): DailyRecord =>
    DataFactory.createMockDailyRecord('2026-11-04', {
      lastUpdated: '2026-11-04T23:00:00.000Z',
      beds: {
        BOX2: DataFactory.createMockPatient('BOX2', {
          patientName: 'Ingreso Duplicado',
          clinicalEpisodeId: EPISODE,
        }),
        H1C1: DataFactory.createMockPatient('H1C1', {
          patientName: 'Otra Paciente',
          clinicalEpisodeId: '900100',
        }),
      },
      discharges: [
        DataFactory.createMockDischarge({ id: 'd-dup', clinicalEpisodeId: EPISODE }),
        DataFactory.createMockDischarge({ id: 'd-other', clinicalEpisodeId: '900100' }),
      ],
      ...overrides,
    });

  const repositoryFor = (record: DailyRecord | null, accepted = true) => ({
    getAuthoritativeForDate: vi.fn(async () => record),
    updatePartial: vi.fn(async () =>
      accepted
        ? { date: '2026-11-04', savedHere: true, state: 'confirmed', localCopy: 'current' }
        : { date: '2026-11-04', savedHere: false, state: 'not_saved', reason: 'blocked' }
    ),
  });

  const clean = (repository: ReturnType<typeof repositoryFor>, censusDate = '2026-11-05') =>
    cleanInvalidEpisodeFromPreviousDay({
      repository: repository as never,
      censusDate,
      clinicalEpisodeId: EPISODE,
      now,
    });

  describe('cleanInvalidEpisodeFromPreviousDay', () => {
    it('clears the bed through «Limpiar» and removes only that episode’s alta', async () => {
      const repository = repositoryFor(yesterday());

      expect(await clean(repository)).toEqual({ status: 'cleaned', day: '2026-11-04' });

      const [bedCall, movementCall] = repository.updatePartial.mock.calls as unknown as [
        string,
        Record<string, unknown>,
        Record<string, unknown>,
      ][];
      expect(bedCall[0]).toBe('2026-11-04');
      expect(Object.keys(bedCall[1])).toEqual(['beds.BOX2']);
      expect(bedCall[2]).toMatchObject({
        requireConfirmedRecord: true,
        intentionalBedClear: {
          bedId: 'BOX2',
          confirmedLastUpdated: '2026-11-04T23:00:00.000Z',
          confirmedOccupant: expect.objectContaining({ clinicalEpisodeId: EPISODE }),
        },
      });
      const discharges = movementCall[1].discharges as Array<{
        id: string;
        deletedAt?: string;
        deletedReason?: string;
      }>;
      expect(discharges.find(item => item.id === 'd-dup')).toMatchObject({
        deletedReason: 'invalid_episode',
        deletedAt: expect.any(String),
      });
      expect(discharges.find(item => item.id === 'd-other')?.deletedAt).toBeUndefined();
    });

    it('never writes a day past its 48 h, even before the morning handoff', async () => {
      // 07:00 on 2026-11-05 in Rapa Nui: the census day is still 2026-11-04, and 2026-11-03 began
      // 55 hours earlier.
      const early = repositoryFor(yesterday({ date: '2026-11-03' }));

      expect(
        await cleanInvalidEpisodeFromPreviousDay({
          repository: early as never,
          censusDate: '2026-11-04',
          clinicalEpisodeId: EPISODE,
          now: new Date('2026-11-05T12:00:00Z'),
        })
      ).toEqual({ status: 'not_applicable' });
      expect(early.getAuthoritativeForDate).not.toHaveBeenCalled();
      expect(early.updatePartial).not.toHaveBeenCalled();
    });

    it('leaves past census days, days without the episode and missing days alone', async () => {
      const past = repositoryFor(yesterday());
      expect(await clean(past, '2026-11-04')).toEqual({ status: 'not_applicable' });
      expect(past.getAuthoritativeForDate).not.toHaveBeenCalled();

      const unrelated = repositoryFor(
        yesterday({ beds: {}, discharges: [DataFactory.createMockDischarge({ id: 'x' })] })
      );
      expect(await clean(unrelated)).toEqual({ status: 'not_applicable' });

      expect(await clean(repositoryFor(null))).toEqual({ status: 'not_applicable' });
      expect(unrelated.updatePartial).not.toHaveBeenCalled();
    });

    it('does not touch a signed day or a newborn’s crib', async () => {
      const signed = repositoryFor(yesterday({ medicalSignature: { signedBy: 'Dr' } as never }));
      expect(await clean(signed)).toEqual({
        status: 'skipped',
        day: '2026-11-04',
        reason: 'signed',
      });

      const withCrib = yesterday();
      withCrib.beds.BOX2 = {
        ...withCrib.beds.BOX2,
        clinicalCrib: DataFactory.createMockPatient('BOX2', { clinicalEpisodeId: '900300' }),
      };
      const crib = repositoryFor(withCrib);
      expect(await clean(crib)).toEqual({
        status: 'skipped',
        day: '2026-11-04',
        reason: 'clinical_crib',
      });
      expect(signed.updatePartial).not.toHaveBeenCalled();
      expect(crib.updatePartial).not.toHaveBeenCalled();
    });

    it('reports a write the server did not accept', async () => {
      expect(await clean(repositoryFor(yesterday(), false))).toEqual({
        status: 'failed',
        day: '2026-11-04',
      });
    });

    it('tells the person what is left to review', () => {
      expect(describePreviousDayCleanup({ status: 'cleaned', day: '2026-11-04' })).toBeNull();
      expect(describePreviousDayCleanup({ status: 'failed', day: '2026-11-04' })).toContain(
        'no se pudo limpiar el 04-11-2026'
      );
      expect(
        describePreviousDayCleanup({ status: 'skipped', day: '2026-11-04', reason: 'signed' })
      ).toBe('El 04-11-2026 está firmado y no se modificó.');
    });
  });
});

describe('modalFormController', () => {
  describe('modalFormController', () => {
    it('detects field errors only when values contain messages', () => {
      expect(hasModalFieldErrors({})).toBe(false);
      expect(hasModalFieldErrors({ time: undefined, other: '' })).toBe(false);
      expect(hasModalFieldErrors({ time: 'Hora requerida' })).toBe(true);
    });

    it('clears selected field errors and keeps others', () => {
      const errors = { time: 'invalid', other: 'required', dateTime: undefined };
      const next = clearModalFieldErrors(errors, ['time', 'dateTime']);

      expect(next).toEqual({
        time: undefined,
        other: 'required',
        dateTime: undefined,
      });
      expect(next).not.toBe(errors);
    });

    it('returns original object when selected fields are already clear', () => {
      const errors = { time: undefined, other: 'required' };
      const next = clearModalFieldErrors(errors, ['time']);

      expect(next).toBe(errors);
    });

    it('stops submit when validation fails and reports errors', () => {
      const onConfirm = vi.fn();
      const onValidationErrors = vi.fn();

      const submitted = submitModalForm({
        state: { value: 'bad' },
        validate: () => ({ value: 'invalid' }),
        buildPayload: state => state.value,
        onValidationErrors,
        onConfirm,
      });

      expect(submitted).toBe(false);
      expect(onValidationErrors).toHaveBeenCalledWith({ value: 'invalid' });
      expect(onConfirm).not.toHaveBeenCalled();
    });

    it('submits payload when validation passes', () => {
      const onConfirm = vi.fn();
      const onValidationErrors = vi.fn();

      const submitted = submitModalForm({
        state: { value: 'ok' },
        validate: () => ({ value: undefined }),
        buildPayload: state => ({ normalized: state.value.toUpperCase() }),
        onValidationErrors,
        onConfirm,
      });

      expect(submitted).toBe(true);
      expect(onValidationErrors).not.toHaveBeenCalled();
      expect(onConfirm).toHaveBeenCalledWith({ normalized: 'OK' });
    });
  });
});
