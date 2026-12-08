import { buildMovementUndoSnapshot } from '@/application/census/movementRowBuilder';
import { recoverMissingSnapshotPlacements } from '@/features/rayen-import/bedTraceabilityResolver';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { mergeReportDevices } from '@/features/rayen-import/domain/mergeReportDevices';
import { mergeReportVitals } from '@/features/rayen-import/domain/mergeReportVitals';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import type { MappedDevice } from '@/features/rayen-import/mapping/mapDeviceToInstance';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DeviceInstance } from '@/types/domain/devices';
import type { PatientData } from '@/types/domain/patient';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { describe, expect, it, vi } from 'vitest';

describe('mergeReportDevices', () => {
  const patient = (over: Partial<PatientData> = {}): PatientData =>
    ({
      patientName: 'Ana Perez',
      rut: '1-9',
      clinicalEpisodeId: 'E1',
      devices: [],
      deviceDetails: {},
      deviceInstanceHistory: [],
      ...over,
    }) as unknown as PatientData;

  const cup: MappedDevice = {
    type: 'CUP',
    installationDate: '2026-06-29',
    installationTime: '10:32',
    location: 'Zona genital',
    note: 'Vence: 9/08/26 0:00',
  };

  const ctx = { now: new Date(2026, 6, 10, 12, 0, 0), createId: () => 'id-1' };

  describe('mergeReportDevices', () => {
    it('adds a new Active device with column type, details and full instance data', () => {
      const result = mergeReportDevices(patient(), [cup], ctx);
      expect(result.devices).toEqual(['CUP']);
      expect(result.deviceDetails?.CUP).toMatchObject({
        installationDate: '2026-06-29',
        note: 'Zona genital · Vence: 9/08/26 0:00',
      });
      expect(result.deviceInstanceHistory).toHaveLength(1);
      expect(result.deviceInstanceHistory?.[0]).toMatchObject({
        type: 'CUP',
        status: 'Active',
        installationDate: '2026-06-29',
        installationTime: '10:32',
        location: 'Zona genital',
        clinicalEpisodeId: 'E1',
        patientRut: '1-9',
      });
    });

    it('refreshes an already-Active device in place, without duplicating it', () => {
      const existingInstance: DeviceInstance = {
        id: 'old',
        type: 'CUP',
        status: 'Active',
        installationDate: '2026-06-01',
        installationTime: '',
        location: '',
        createdAt: 1,
        updatedAt: 1,
      };
      const before = patient({ devices: ['CUP'], deviceInstanceHistory: [existingInstance] });
      const result = mergeReportDevices(before, [cup], ctx);
      expect(result.deviceInstanceHistory).toHaveLength(1);
      expect(result.deviceInstanceHistory?.[0]).toMatchObject({
        id: 'old', // same instance, updated in place
        installationDate: '2026-06-29',
        location: 'Zona genital',
      });
      expect(result.devices).toEqual(['CUP']);
    });

    it('returns the patient unchanged when there are no devices', () => {
      const before = patient();
      expect(mergeReportDevices(before, [], ctx)).toBe(before);
    });

    it('keeps an HHR-managed device that Eloísa does NOT report (e.g. a manual CVC)', () => {
      // Nurse configured a CVC in HHR; it's absent from Eloísa's report, which only carries a CUP.
      const cvcInstance: DeviceInstance = {
        id: 'cvc-1',
        type: 'CVC',
        status: 'Active',
        installationDate: '2026-07-01',
        installationTime: '09:00',
        location: 'Yugular derecha',
        createdAt: 1,
        updatedAt: 1,
      };
      const before = patient({
        devices: ['CVC'],
        deviceDetails: { CVC: { installationDate: '2026-07-01' } },
        deviceInstanceHistory: [cvcInstance],
      });
      const result = mergeReportDevices(before, [cup], ctx);
      // The manual CVC survives; the Eloísa CUP is added alongside it.
      expect(result.devices).toEqual(['CVC', 'CUP']);
      expect(result.deviceDetails?.CVC).toMatchObject({ installationDate: '2026-07-01' });
      expect(result.deviceInstanceHistory?.find(d => d.type === 'CVC')).toMatchObject({
        id: 'cvc-1',
      });
      expect(result.deviceInstanceHistory?.some(d => d.type === 'CUP')).toBe(true);
    });

    it('never drops HHR-managed devices even when Eloísa reports an empty device list', () => {
      const before = patient({ devices: ['CVC', 'SNG'] });
      // Empty Eloísa report → no-op, so nothing the nurse manages is touched.
      expect(mergeReportDevices(before, [], ctx)).toBe(before);
    });

    it('persists normalization when a stored device type is duplicated', () => {
      const before = patient({ devices: ['VVP', 'VVP'] });

      const result = mergeReportDevices(before, [], ctx);

      expect(result).not.toBe(before);
      expect(result.devices).toEqual(['VVP']);
    });

    it('is a semantic no-op when Eloisa repeats the same active device', () => {
      const first = mergeReportDevices(patient(), [cup], ctx);
      const retried = mergeReportDevices(first, [cup], {
        ...ctx,
        now: new Date(2026, 6, 10, 12, 30, 0),
      });

      expect(retried).toBe(first);
      expect(retried.deviceInstanceHistory).toHaveLength(1);
    });

    it('migrates the legacy contaminated subcutaneous-catheter label in place', () => {
      const legacyType = 'Solucion para gotas Orales Catéter subcutáneo';
      const before = patient({
        devices: [legacyType],
        deviceDetails: {
          [legacyType]: { installationDate: '2026-07-30', note: 'Abdomen' },
        },
        deviceInstanceHistory: [
          {
            id: 'subcut-1',
            type: legacyType,
            status: 'Active',
            installationDate: '2026-07-30',
            installationTime: '08:00',
            location: 'Abdomen',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      });
      const result = mergeReportDevices(before, [], ctx);

      expect(result.devices).toEqual(['Catéter subcutáneo']);
      expect(result.deviceDetails).toEqual({
        'Catéter subcutáneo': { installationDate: '2026-07-30', note: 'Abdomen' },
      });
      expect(result.deviceInstanceHistory).toEqual([
        expect.objectContaining({ id: 'subcut-1', type: 'Catéter subcutáneo' }),
      ]);
    });

    it('coalesces an existing full nasogastric label with a new SNG report', () => {
      const before = patient({
        devices: ['Sonda Nasogástrica'],
        deviceDetails: { 'Sonda Nasogástrica': { installationDate: '2026-07-01' } },
        deviceInstanceHistory: [
          {
            id: 'existing-sng',
            type: 'Sonda Nasogástrica',
            status: 'Active',
            installationDate: '2026-07-01',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      });
      const report: MappedDevice = {
        type: 'SNG',
        installationDate: '2026-07-02',
        installationTime: '08:00',
        location: '',
        note: '',
      };

      const result = mergeReportDevices(before, [report], ctx);
      expect(result.devices).toEqual(['SNG']);
      expect(result.deviceDetails?.SNG?.installationDate).toBe('2026-07-02');
      expect(result.deviceInstanceHistory).toEqual([
        expect.objectContaining({
          id: 'existing-sng',
          type: 'SNG',
          installationDate: '2026-07-02',
        }),
      ]);
    });

    it.each([
      ['legacy-first', ['Solucion para gotas Orales Catéter subcutáneo', 'Catéter subcutáneo']],
      ['canonical-first', ['Catéter subcutáneo', 'Solucion para gotas Orales Catéter subcutáneo']],
    ] as const)('prefers canonical device details with %s insertion order', (_label, order) => {
      const details = {
        [order[0]]: { installationDate: '2026-07-01' },
        [order[1]]: { installationDate: '2026-07-30', note: 'Dato complementario' },
      };
      const canonicalDetails = { installationDate: '2026-07-30' };
      const source =
        order[0] === 'Catéter subcutáneo'
          ? { ...details, 'Catéter subcutáneo': canonicalDetails }
          : details;

      expect(mergeReportDevices(patient({ deviceDetails: source }), [], ctx).deviceDetails).toEqual(
        {
          'Catéter subcutáneo': {
            installationDate: '2026-07-30',
            note: 'Dato complementario',
          },
        }
      );
    });

    it('preserves separately tracked numbered VVP devices while normalizing aliases', () => {
      const before = patient({
        devices: ['VVP#1', 'VVP#2'],
        deviceDetails: {
          'VVP#1': { installationDate: '2026-07-29', note: 'Brazo derecho' },
          'VVP#2': { installationDate: '2026-07-30', note: 'Brazo izquierdo' },
        },
        deviceInstanceHistory: [
          {
            id: 'vvp-1',
            type: 'VVP#1',
            status: 'Active',
            installationDate: '2026-07-29',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'vvp-2',
            type: 'VVP#2',
            status: 'Active',
            installationDate: '2026-07-30',
            createdAt: 2,
            updatedAt: 2,
          },
        ],
      });

      expect(mergeReportDevices(before, [], ctx)).toBe(before);
      expect(before.devices).toEqual(['VVP#1', 'VVP#2']);
      expect(Object.keys(before.deviceDetails ?? {})).toEqual(['VVP#1', 'VVP#2']);
      expect(before.deviceInstanceHistory?.map(item => item.type)).toEqual(['VVP#1', 'VVP#2']);
    });

    it('keeps manual retirements closed and avoids duplicating devices after a manual document edit', () => {
      const synced = mergeReportDevices(patient({ rut: '55.123.456-7' }), [cup], ctx);
      const retiredByNurse: PatientData = {
        ...synced,
        documentType: 'Pasaporte',
        rut: 'AB987654',
        documentManualOverride: true,
        devices: [],
        deviceDetails: { CUP: { removalDate: '2026-07-09' } },
        deviceInstanceHistory: synced.deviceInstanceHistory?.map(item => ({
          ...item,
          status: 'Removed' as const,
          removalSource: 'manual' as const,
          removalDate: '2026-07-09',
        })),
      };

      const resynced = mergeReportDevices(retiredByNurse, [cup], ctx);
      expect(resynced.devices).toEqual([]);
      expect(resynced.deviceInstanceHistory).toHaveLength(1);
      expect(resynced.deviceInstanceHistory?.[0]?.status).toBe('Removed');
    });
  });
});

describe('mergeReportVitals', () => {
  const patient = { bedId: 'R1', patientName: 'X' } as unknown as PatientData;

  const rec = (recordedDate: string, heartRate: number): PatientVitalSigns => ({
    recordedDate,
    recordedAt: `${recordedDate} 08:00`,
    systolic: null,
    diastolic: null,
    heartRate,
    spo2: null,
    temperature: null,
    respiratoryRate: null,
    painEva: null,
    hgt: null,
    insulinUnits: null,
    insulinQuadrant: null,
    observations: null,
    author: '',
    authorRole: '',
  });

  describe('mergeReportVitals', () => {
    it('stores the latest reading available on the census day and excludes future data', () => {
      // Most-recent-first, as parseVitalSigns returns them.
      const records = [rec('2026-07-12', 90), rec('2026-07-11', 80), rec('2026-07-10', 70)];
      const result = mergeReportVitals(patient, records, '2026-07-11');

      expect(result.vitalSigns?.heartRate).toBe(80);
      expect(result.vitalSignsHistory?.map(r => r.heartRate)).toEqual([80, 70]);
    });

    it('the census glance skips an HGT-only newest reading and shows the last core vital (PA/FC/Sat/T°)', () => {
      const hgtOnly: PatientVitalSigns = { ...rec('2026-07-12', 0), heartRate: null, hgt: 142 };
      const records = [hgtOnly, rec('2026-07-11', 80)];
      const result = mergeReportVitals(patient, records, '2026-07-12');

      // Cell glance = last reading with a core vital (never left blank by the HGT-only measurement)…
      expect(result.vitalSigns?.heartRate).toBe(80);
      // …while the full history (HGT row included) still feeds the detail modal, newest first.
      expect(result.vitalSignsHistory?.map(r => r.hgt)).toEqual([142, null]);
    });

    it('caps the stored history length', () => {
      const many = Array.from({ length: 60 }, (_, i) => rec('2026-07-10', 60 + i));
      const result = mergeReportVitals(patient, many, '2026-07-10');
      expect(result.vitalSignsHistory?.length).toBe(48);
    });

    it('is a no-op when every measurement is later than the census day', () => {
      const result = mergeReportVitals(patient, [rec('2026-07-12', 90)], '2026-07-11');
      expect(result.vitalSigns).toBeUndefined();
      expect(result.vitalSignsHistory).toBeUndefined();
    });

    it('removes previously stored future readings while retaining valid historical ones', () => {
      const before = {
        ...patient,
        vitalSigns: rec('2026-07-12', 90),
        vitalSignsHistory: [rec('2026-07-12', 90), rec('2026-07-10', 70)],
      };
      const result = mergeReportVitals(before, [rec('2026-07-12', 90)], '2026-07-11');

      expect(result.vitalSigns?.heartRate).toBe(70);
      expect(result.vitalSignsHistory?.map(record => record.heartRate)).toEqual([70]);
    });

    it('is a no-op when there are no measurements at all', () => {
      const result = mergeReportVitals(patient, [], '2026-07-11');
      expect(result.vitalSigns).toBeUndefined();
      expect(result.vitalSignsHistory).toBeUndefined();
    });

    it('clears a stored future reading when a successful authoritative fetch returns no vitals', () => {
      const before = {
        ...patient,
        vitalSigns: rec('2026-07-12', 90),
        vitalSignsHistory: [rec('2026-07-12', 90)],
      };
      const result = mergeReportVitals(before, [], '2026-07-11');

      expect(result.vitalSigns).toBeUndefined();
      expect(result.vitalSignsHistory).toEqual([]);
    });

    it('is referentially stable on retry and replaces a corrected source event without duplication', () => {
      const original = { ...rec('2026-07-11', 80), sourceEventId: 'event-10' };
      const first = mergeReportVitals(patient, [original], '2026-07-11');
      expect(mergeReportVitals(first, [original], '2026-07-11')).toBe(first);

      const corrected = { ...original, heartRate: 84 };
      const result = mergeReportVitals(first, [corrected], '2026-07-11');
      expect(result.vitalSignsHistory).toHaveLength(1);
      expect(result.vitalSigns?.heartRate).toBe(84);
    });

    it('preserves older measurements omitted from a shorter incremental window', () => {
      const older = { ...rec('2026-06-01', 70), sourceEventId: 'old-event' };
      const newer = { ...rec('2026-07-10', 80), sourceEventId: 'new-event' };
      const before = mergeReportVitals(patient, [older], '2026-07-10');
      const result = mergeReportVitals(before, [newer], '2026-07-10');

      expect(result.vitalSignsHistory?.map(item => item.sourceEventId)).toEqual([
        'new-event',
        'old-event',
      ]);
    });

    it('migrates a legacy content-identical reading when Eloisa starts providing a source id', () => {
      const legacy = rec('2026-07-11', 80);
      const before = { ...patient, vitalSigns: legacy, vitalSignsHistory: [legacy] };
      const result = mergeReportVitals(
        before,
        [{ ...legacy, sourceEventId: 'event-10' }],
        '2026-07-11'
      );

      expect(result.vitalSignsHistory).toHaveLength(1);
      expect(result.vitalSignsHistory?.[0].sourceEventId).toBe('event-10');
    });

    it('orders readings by clinical time before using the source id as a tie breaker', () => {
      const earlier = {
        ...rec('2026-07-11', 80),
        recordedAt: '2026-07-11 08:00',
        sourceEventId: '999',
      };
      const later = {
        ...rec('2026-07-11', 90),
        recordedAt: '2026-07-11 09:00',
        sourceEventId: '1',
      };

      const result = mergeReportVitals(patient, [earlier, later], '2026-07-11');
      expect(result.vitalSignsHistory?.map(item => item.heartRate)).toEqual([90, 80]);
    });

    it('removes the old copy when a source correction moves the event after the census day', () => {
      const original = { ...rec('2026-07-10', 80), sourceEventId: 'event-10' };
      const before = mergeReportVitals(patient, [original], '2026-07-11');
      const corrected = {
        ...original,
        recordedDate: '2026-07-12',
        recordedAt: '2026-07-12 08:00',
        heartRate: 84,
      };

      const result = mergeReportVitals(before, [corrected], '2026-07-11');
      expect(result.vitalSigns).toBeUndefined();
      expect(result.vitalSignsHistory).toEqual([]);
    });
  });
});

describe('missingSnapshotPlacementRecovery', () => {
  const reference = new Date('2026-07-24T12:00:00-06:00');
  const encounter: RayenEncounter = {
    encounterId: '142040',
    run: '111111111',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Anterior',
    service: 'Área quirúrgica indiferenciada',
    room: 'Neo 1',
    bed: 'Neo1',
    admissionDatetime: '2026-07-23T13:21:41-06:00',
  };
  const patient = { ...rayenToPatientData(encounter, reference).patient, bedId: 'NEO1' };
  const current = {
    date: '2026-07-24',
    beds: { NEO1: patient },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  } as DailyRecord;
  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-07-24T12:30:00-06:00',
    facilityId: 1342,
    encounters: [],
    isComplete: true,
  };
  const flowText = [
    'Paciente: Paciente Anterior RUN: 111111111',
    '23/07/2026 13:21:41 Servicio Sala Básica Neo1',
    '23/07/2026 23:10:09 Servicio Sala Básica H2C2',
  ].join('\n');

  describe('missing snapshot placement recovery', () => {
    it('recovers an exact active episode omitted after a CMA-to-ward correction', async () => {
      const initialDiff = reconcileCensus(current, snapshot, { reference });
      const recovered = await recoverMissingSnapshotPlacements(
        current,
        snapshot,
        initialDiff,
        [
          {
            run: '111111111',
            encounterId: '142040',
            egreso: {
              id: '142040',
              hasAdministrativeDischarge: false,
              hasMedicalDischarge: false,
              hasNurseDischarge: false,
            },
          },
        ],
        {
          fetchReport: async () => ({ base64: 'JVBERg==' }),
          extractText: async () => flowText,
        },
        verified => reconcileCensus(current, verified, { reference })
      );

      expect(recovered.diff.pendingAdministrativeDischarges).toHaveLength(0);
      expect(recovered.diff.moves).toEqual([
        expect.objectContaining({ fromBedId: 'NEO1', toBedId: 'H2C2' }),
      ]);
      expect(recovered.snapshot.encounters).toEqual([
        expect.objectContaining({
          encounterId: '142040',
          verifiedBedPlacement: expect.objectContaining({ bedId: 'H2C2' }),
        }),
      ]);
    });

    it('does not recover an episode without explicit current administrative evidence', async () => {
      const initialDiff = reconcileCensus(current, snapshot, { reference });
      const fetchReport = vi.fn();
      const recovered = await recoverMissingSnapshotPlacements(
        current,
        snapshot,
        initialDiff,
        [{ encounterId: '142040', run: '111111111', egreso: { id: '142040' } }],
        { fetchReport },
        verified => reconcileCensus(current, verified, { reference })
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(recovered.diff.pendingAdministrativeDischarges).toEqual(
        initialDiff.pendingAdministrativeDischarges
      );
    });

    it('does not revive an episode that only awaits administrative discharge', async () => {
      const initialDiff = reconcileCensus(current, snapshot, { reference });
      const fetchReport = vi.fn();
      const recovered = await recoverMissingSnapshotPlacements(
        current,
        snapshot,
        initialDiff,
        [
          {
            encounterId: '142040',
            run: '111111111',
            egreso: {
              id: '142040',
              hasAdministrativeDischarge: false,
              hasMedicalDischarge: true,
              hasNurseDischarge: true,
            },
          },
        ],
        { fetchReport },
        verified => reconcileCensus(current, verified, { reference })
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(recovered.diff.pendingAdministrativeDischarges).toEqual(
        initialDiff.pendingAdministrativeDischarges
      );
    });

    it('fails closed when nursing-discharge aliases contradict each other', async () => {
      const initialDiff = reconcileCensus(current, snapshot, { reference });
      const fetchReport = vi.fn();
      const recovered = await recoverMissingSnapshotPlacements(
        current,
        snapshot,
        initialDiff,
        [
          {
            encounterId: '142040',
            run: '111111111',
            egreso: {
              id: '142040',
              hasAdministrativeDischarge: false,
              hasMedicalDischarge: false,
              hasNurseDischarge: true,
              hasNursingDischarge: false,
            },
          },
        ],
        { fetchReport },
        verified => reconcileCensus(current, verified, { reference })
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(recovered.diff.pendingAdministrativeDischarges).toEqual(
        initialDiff.pendingAdministrativeDischarges
      );
    });
  });
});

describe('movementUndoSnapshot', () => {
  describe('buildMovementUndoSnapshot', () => {
    it('excluye el caché de sincronización y conserva los datos clínicos visibles', () => {
      const patient = {
        patientName: 'Paciente Egresada',
        rut: '11.111.111-1',
        clinicalSyncCheckpoint: { version: 3, fingerprintVersion: 1, sources: {} },
        vitalSignsHistory: [{ takenAt: '2026-08-31T08:00:00', pa: '120/80' }],
        evaluationScores: { braden: [{ score: 17 }] },
        deviceDetails: { 'VVP#1': { installationDate: '2026-08-30' } },
      };

      const snapshot = buildMovementUndoSnapshot(patient);

      expect(snapshot).not.toHaveProperty('clinicalSyncCheckpoint');
      expect(snapshot.vitalSignsHistory).toEqual(patient.vitalSignsHistory);
      expect(snapshot.evaluationScores).toEqual(patient.evaluationScores);
      expect(snapshot.deviceDetails).toEqual(patient.deviceDetails);
      // Copia profunda: mutar el snapshot no toca al paciente en cama.
      snapshot.vitalSignsHistory[0].pa = 'mutado';
      expect(patient.vitalSignsHistory[0].pa).toBe('120/80');
    });
  });
});
