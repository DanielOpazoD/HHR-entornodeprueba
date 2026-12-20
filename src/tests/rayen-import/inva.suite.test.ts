import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import type {
  CensusImportDiff,
  DischargeEntry,
} from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import { scrubInvalidEpisodesFromDiff } from '@/features/rayen-import/domain/invalidClinicalEpisodePolicy';
import { prepareRayenStructuralPlan } from '@/features/rayen-import/workflow/prepareRayenStructuralPlan';
import {
  mapInvasiveDevices,
  mapRayenInvasiveDeviceEntries,
} from '@/features/rayen-import/mapping/mapDeviceToInstance';
import { parseInvasiveDevices } from '@/features/rayen-import/mapping/parseInvasiveDevices';
import type {
  DeviceTextItem,
  InvasiveDeviceRow,
} from '@/features/rayen-import/mapping/parseInvasiveDevices';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

describe('invalidClinicalEpisodePolicy', () => {
  const motherAlta = (cribEpisode: string): DischargeEntry => ({
    bedId: 'H1C1',
    rut: '12.345.678-5',
    patientName: 'Madre Sintética',
    kind: 'alta',
    status: 'Vivo',
    reason: 'administrative-discharge',
    encounterId: '900100',
    associatedClinicalCrib: {
      clinicalEpisodeId: cribEpisode,
      patientName: 'RN Sintético',
      rut: '12.345.678-5',
    },
  });

  describe('scrubInvalidEpisodesFromDiff', () => {
    it('keeps a valid mother leaving, without an egreso for her marked newborn', () => {
      const diff = {
        ...createEmptyCensusImportDiff(true),
        discharges: [motherAlta('900200')],
      };
      diff.summary.discharges = 1;

      const scrubbed = scrubInvalidEpisodesFromDiff(diff, new Set(['900200']));

      expect(scrubbed.discharges).toEqual([
        expect.objectContaining({ encounterId: '900100', associatedClinicalCrib: undefined }),
      ]);
      expect(scrubbed.summary.discharges).toBe(1);
      expect(scrubbed.invalidClinicalEpisodeIds).toEqual(['900200']);
    });

    it('keeps the counts the preview shows in step with the entries it removes', () => {
      const diff = {
        ...createEmptyCensusImportDiff(true),
        discharges: [{ ...motherAlta('900300'), encounterId: '900200' }],
        conflicts: [
          {
            bedId: null,
            clinicalEpisodeId: '900200',
            patientName: 'Duplicado',
            reason: 'Revisar.',
          },
          { bedId: 'H2C1', clinicalEpisodeId: '900400', patientName: 'Otro', reason: 'Revisar.' },
        ],
      };
      diff.summary.discharges = 1;
      diff.summary.conflicts = 2;

      const scrubbed = scrubInvalidEpisodesFromDiff(diff, new Set(['900200']));

      expect(scrubbed.discharges).toEqual([]);
      expect(scrubbed.summary.discharges).toBe(0);
      expect(scrubbed.conflicts).toHaveLength(1);
      expect(scrubbed.summary.conflicts).toBe(1);
    });

    it('leaves the plan untouched when no episode is marked', () => {
      const diff = { ...createEmptyCensusImportDiff(true), discharges: [motherAlta('900200')] };

      expect(scrubInvalidEpisodesFromDiff(diff, new Set())).toBe(diff);
    });
  });
});

describe('invalidClinicalEpisodeSync', () => {
  // Synthetic case modelled on 2026-11-05: Eloísa admitted the same person twice. The duplicate
  // episode was marked «paciente no válido»; the original episode stays in NEO1.
  const RUN = '12.345.678-5';
  const now = new Date('2026-11-05T18:00:00Z');
  const VALID = '900100';
  const DUPLICATE = '900200';

  const encounter = (encounterId: string, bed: string): RayenEncounter => ({
    encounterId,
    run: RUN,
    firstGivenName: 'Paciente',
    firstFamilyName: 'Sintética',
    birthDate: '1994-03-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: bed.startsWith('NEO') ? 'Neonatología' : 'Box',
    bed,
    admissionDatetime: '2026-11-05T08:30:00-05:00',
    diagnosis: 'Diagnóstico sintético',
  });

  const occupant = (bedId: string, clinicalEpisodeId: string): DailyRecord['beds'][string] => ({
    ...EMPTY_PATIENT,
    bedId,
    location: bedId,
    patientName: 'Paciente Sintética',
    rut: RUN,
    clinicalEpisodeId,
    admissionDate: '2026-11-05',
    admissionTime: '08:30',
  });

  const record = (beds: DailyRecord['beds']): DailyRecord => ({
    date: '2026-11-05',
    beds: { BOX2: { ...EMPTY_PATIENT, bedId: 'BOX2' }, ...beds },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '2026-11-05T17:00:00.000Z',
    activeExtraBeds: [],
  });

  const snapshot = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: now.toISOString(),
    facilityId: 1342,
    isComplete: true,
    encounters,
  });

  const duplicateEgreso: EgresoReportRow = {
    encounterId: DUPLICATE,
    run: RUN,
    patientName: 'Paciente Sintética',
    bedLabel: 'BOX2',
    servicio: 'Box',
    edad: '32',
    destino: 'Domicilio (Habitual)',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '05-11-2026 14:37',
    exactEpisodeVerification: 'verified',
  };

  const plan = async (
    baseRecord: DailyRecord,
    source: RayenCensusSnapshot,
    invalidEpisodeIds: ReadonlySet<string>,
    egresoRows: EgresoReportRow[] = [],
    previous: DailyRecord | null = null
  ): Promise<CensusImportDiff> => {
    const previousFor = async (day: string) => (previous?.date === day ? previous : null);
    const dailyRecord = {
      getAuthoritativeForDate: vi.fn(previousFor),
      getForDate: vi.fn(previousFor),
      getLocalForDateWithMeta: vi.fn().mockResolvedValue({
        record: null,
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
        writeState: 'none',
      }),
    } as unknown as DailyRecordRepositoryPort;
    const { diff } = await prepareRayenStructuralPlan({
      baseRecord,
      planningSnapshot: source,
      bundle: {
        id: 'synthetic-invalid-episode',
        startedAt: now.toISOString(),
        completedAt: now.toISOString(),
        facilityId: 1342,
        dateStart: baseRecord.date,
        dateEnd: baseRecord.date,
        fichaMedicoCapturedAt: now.toISOString(),
        gestionCamasCapturedAt: now.toISOString(),
        sourceSkewMs: 0,
        egresoRows,
      },
      isHistoricalDay: false,
      invalidEpisodeIds,
      reportDate: baseRecord.date,
      dailyRecord,
      isAdmin: true,
      counters: { requests: 0, cacheHits: 0, timeouts: 0 },
      measureEvidence: operation => operation(),
      extractStatisticalText: vi.fn().mockResolvedValue(''),
      evidenceClient: {
        lookupHospitalizations: vi.fn().mockResolvedValue({ ok: false }),
        lookupEgresos: vi.fn().mockResolvedValue([]),
        fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
        fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
      },
    });
    return diff;
  };

  /** Every planned entry that names the episode, in any of the places the sync writes from. */
  const entriesNaming = (diff: CensusImportDiff, episodeId: string): unknown[] =>
    [
      ...diff.admissions,
      ...diff.updates,
      ...diff.moves,
      ...diff.discharges,
      ...diff.pendingAdministrativeDischarges,
      ...diff.conflicts,
      ...(diff.reportEgresos ?? []),
      ...(diff.previousDayAdmissionCandidates ?? []),
    ].filter(entry => JSON.stringify(entry).includes(episodeId));

  const marked = new Set([DUPLICATE]);
  const unmarked = new Set<string>();

  describe('the Eloísa sync respects a patient marked as not valid', () => {
    it('never admits the duplicate episode again while Eloísa keeps it open', async () => {
      const current = record({ NEO1: occupant('NEO1', VALID) });
      const source = snapshot([encounter(VALID, 'NEO1'), encounter(DUPLICATE, 'BOX2')]);

      expect(entriesNaming(await plan(current, source, unmarked), DUPLICATE)).not.toEqual([]);

      const diff = await plan(current, source, marked);
      expect(entriesNaming(diff, DUPLICATE)).toEqual([]);
      expect(diff.admissions).toEqual([]);
      expect(diff.activeClinicalEpisodeIds).toEqual([VALID]);
    });

    it('never files the egreso Eloísa records to close the duplicate', async () => {
      const current = record({ NEO1: occupant('NEO1', VALID) });
      const source = snapshot([encounter(VALID, 'NEO1')]);

      expect(
        entriesNaming(await plan(current, source, unmarked, [duplicateEgreso]), DUPLICATE)
      ).not.toEqual([]);

      const diff = await plan(current, source, marked, [duplicateEgreso]);
      expect(entriesNaming(diff, DUPLICATE)).toEqual([]);
      expect(diff.discharges).toEqual([]);
      expect(diff.reportEgresos ?? []).toEqual([]);
    });

    it('leaves alone a bed that still holds the marked episode', async () => {
      const current = record({ NEO1: occupant('NEO1', VALID), BOX2: occupant('BOX2', DUPLICATE) });
      const source = snapshot([encounter(VALID, 'NEO1')]);

      expect(entriesNaming(await plan(current, source, unmarked), DUPLICATE)).not.toEqual([]);

      const diff = await plan(current, source, marked);
      expect(entriesNaming(diff, DUPLICATE)).toEqual([]);
      expect(diff.discharges).toEqual([]);
    });

    it('raises no review for a marked episode that was still in the previous census', async () => {
      const current = record({ NEO1: occupant('NEO1', VALID) });
      const source = snapshot([encounter(VALID, 'NEO1')]);
      const previous = {
        ...record({ NEO1: occupant('NEO1', VALID), BOX2: occupant('BOX2', DUPLICATE) }),
        date: '2026-11-04',
      };

      const control = await plan(current, source, unmarked, [], previous);
      expect(entriesNaming(control, DUPLICATE)).not.toEqual([]);
      expect(control.summary.conflicts).toBeGreaterThan(0);

      const diff = await plan(current, source, marked, [], previous);
      expect(entriesNaming(diff, DUPLICATE)).toEqual([]);
      expect(diff.conflicts).toEqual([]);
      expect(diff.summary.conflicts).toBe(0);
    });

    it('still admits a real readmission of the same person, which is another episode', async () => {
      const current = record({});
      const diff = await plan(current, snapshot([encounter(VALID, 'NEO1')]), marked);

      expect(diff.admissions).toEqual([
        expect.objectContaining({
          bedId: 'NEO1',
          patient: expect.objectContaining({ rut: RUN, clinicalEpisodeId: VALID }),
        }),
      ]);
    });
  });
});

describe('invasiveDevices', () => {
  const item = (x: number, y: number, str: string): DeviceTextItem => ({ x, y, str });

  // The real x/y coordinates dumped from a live Resumen_diario_paciente.pdf (Foley patient).
  const REAL_LAYOUT: DeviceTextItem[] = [
    item(22, 314, 'DISPOSITIVOS'),
    item(91, 314, 'Nombre'),
    item(251, 314, 'Ubicación'),
    item(351, 314, 'Nro.'),
    item(391, 314, 'Fecha instalación'),
    item(491, 314, 'Fecha expiración'),
    item(20, 304, 'INVASIVOS:'),
    item(91, 302, 'Sonda vesical permanente'),
    item(251, 302, 'Zona genital'),
    item(351, 302, '14.0'),
    item(391, 302, '29/06/26 10:32'),
    item(491, 302, '9/08/26 0:00'),
    item(20, 281, 'SIGNOS VITALES Francisca Orellana - Paramédico'),
  ];

  describe('parseInvasiveDevices', () => {
    it('reconstructs the device row from the positional PDF layout', () => {
      expect(parseInvasiveDevices(REAL_LAYOUT)).toEqual([
        {
          nombre: 'Sonda vesical permanente',
          ubicacion: 'Zona genital',
          nro: '14.0',
          fechaInstalacion: '29/06/26 10:32',
          fechaExpiracion: '9/08/26 0:00',
        },
      ]);
    });

    it('skips the wrapped "INVASIVOS:" label and stops at SIGNOS VITALES', () => {
      expect(parseInvasiveDevices(REAL_LAYOUT)).toHaveLength(1);
    });

    it('returns [] when there is no devices table', () => {
      expect(parseInvasiveDevices([item(20, 281, 'SIGNOS VITALES')])).toEqual([]);
    });

    // Real dump (Hugo Zamora, encId 141225): the two-column PDF interleaves the medicamentos /
    // indicaciones text with the devices table by y. Those lines land at the nombre column with
    // "Programad"/"a" in the fecha column — they must NOT be captured as devices; only the VVP is.
    const INTERLEAVED_LAYOUT: DeviceTextItem[] = [
      item(22, 650, 'DISPOSITIVOS'),
      item(91, 650, 'Nombre'),
      item(251, 650, 'Ubicación'),
      item(351, 650, 'Nro.'),
      item(391, 650, 'Fecha instalación'),
      item(491, 650, 'Fecha expiración'),
      item(72, 641, '- 1 comprimido SOS si'),
      item(421, 641, 'Programad'),
      item(20, 640, 'INVASIVOS:'),
      item(91, 638, 'Vía Venosa Periférica'),
      item(251, 638, 'ESD'),
      item(351, 638, '20.0'),
      item(391, 638, '9/07/26 23:15'),
      item(491, 638, '12/07/26 0:00'),
      item(72, 632, 'agitacion (segundo SOS)'),
      item(421, 632, 'a'),
      item(20, 617, 'SIGNOS VITALES Ariki Merino - Médico'),
    ];

    it('ignores interleaved medication/indicaciones text, keeping only the real device', () => {
      expect(parseInvasiveDevices(INTERLEAVED_LAYOUT)).toEqual([
        {
          nombre: 'Vía Venosa Periférica',
          ubicacion: 'ESD',
          nro: '20.0',
          fechaInstalacion: '9/07/26 23:15',
          fechaExpiracion: '12/07/26 0:00',
        },
      ]);
    });
  });

  describe('mapInvasiveDevices', () => {
    it('maps nasogastric tubes to SNG without conflating nasojejunal tubes', () => {
      const mapped = mapRayenInvasiveDeviceEntries([
        { name: 'Sonda Nasogástrica', installationDatetime: '2026-09-25T08:00:00-06:00' },
        { name: 'Sonda Nasoyeyunal', installationDatetime: '2026-09-25T08:00:00-06:00' },
      ]);
      expect(mapped.map(device => device.type)).toEqual(['SNG', 'Sonda Nasoyeyunal']);
    });
    it('maps Sonda vesical → CUP with ISO install date + expiration note', () => {
      expect(mapInvasiveDevices(parseInvasiveDevices(REAL_LAYOUT))).toEqual([
        {
          type: 'CUP',
          installationDate: '2026-06-29',
          installationTime: '10:32',
          location: 'Zona genital',
          note: 'Vence: 9/08/26 0:00',
        },
      ]);
    });

    it('maps active JSON entries and excludes archived or removed devices', () => {
      expect(
        mapRayenInvasiveDeviceEntries([
          {
            name: 'Vía venosa periférica',
            location: 'Antebrazo D',
            installationDatetime: '2026-07-28T09:15:00-06:00',
            expirationDatetime: '2026-08-01T09:15:00-06:00',
          },
          {
            name: 'Sonda vesical permanente',
            installationDatetime: '2026-07-27T08:00:00-06:00',
            removedDatetime: '2026-07-28T08:00:00-06:00',
          },
        ])
      ).toEqual([
        {
          type: 'VVP#1',
          installationDate: '2026-07-28',
          installationTime: '09:15',
          location: 'Antebrazo D',
          note: 'Vence: 2026-08-01T09:15:00-06:00',
        },
      ]);
    });

    it('maps CVC and numbers multiple VVPs #1/#2', () => {
      const rows: InvasiveDeviceRow[] = [
        {
          nombre: 'Catéter venoso central',
          ubicacion: 'Subclavia D',
          nro: '',
          fechaInstalacion: '01/07/2026 08:00',
          fechaExpiracion: '',
        },
        {
          nombre: 'Vía venosa periférica',
          ubicacion: 'Antebrazo D',
          nro: '',
          fechaInstalacion: '02/07/2026 09:15',
          fechaExpiracion: '',
        },
        {
          nombre: 'Vía venosa periférica',
          ubicacion: 'Antebrazo I',
          nro: '',
          fechaInstalacion: '02/07/2026 10:00',
          fechaExpiracion: '',
        },
      ];
      const mapped = mapInvasiveDevices(rows);
      expect(mapped.map(m => m.type)).toEqual(['CVC', 'VVP#1', 'VVP#2']);
      expect(mapped[0]).toMatchObject({
        installationDate: '2026-07-01',
        installationTime: '08:00',
      });
    });

    it('normalizes Eloísa medication text around a subcutaneous catheter', () => {
      expect(
        mapRayenInvasiveDeviceEntries([
          {
            name: 'Solucion para gotas Orales Catéter subcutáneo',
            location: 'Abdomen',
            installationDatetime: '2026-07-30T08:00:00-06:00',
          },
        ])
      ).toEqual([
        expect.objectContaining({
          type: 'Catéter subcutáneo',
          location: 'Abdomen',
          installationDate: '2026-07-30',
        }),
      ]);
    });
  });
});
