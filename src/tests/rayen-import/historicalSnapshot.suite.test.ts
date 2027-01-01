import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { RayenCensusSnapshot } from '@/features/rayen-import/contracts/rayenSnapshot';
import { reconstructHistoricalSnapshotAtClose } from '@/features/rayen-import/workflow/historicalSnapshotReconstruction';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

describe('historicalSnapshotClinicalCrib', () => {
  describe('historical mother and clinical crib reconstruction', () => {
    it.each([
      {
        distance: 'D-1',
        censusDay: '2026-07-25',
        admissionDay: '2026-07-26',
        flowDay: '26/07/2026',
      },
      {
        distance: 'D-7',
        censusDay: '2026-07-19',
        admissionDay: '2026-07-20',
        flowDay: '20/07/2026',
      },
    ])('reconstructs a new mother before attaching her newborn on $distance', async testCase => {
      const emptyRecord = { date: testCase.censusDay, beds: {} } as DailyRecord;
      const mother = {
        encounterId: '143100',
        run: '10.000.106-3',
        firstGivenName: 'Miduc Enudovur Mopef',
        firstFamilyName: 'Tinu',
        secondFamilyName: 'Genavi',
        admissionDatetime: `${testCase.admissionDay}T03:27:00-06:00`,
        administrativeSex: 'Mujer',
        room: 'H4',
        bed: 'C1',
      };
      const newborn = {
        encounterId: '143101',
        run: '10.000.106-3',
        firstGivenName: 'RN de Miduc',
        firstFamilyName: 'Tinu',
        secondFamilyName: 'Genavi',
        admissionDatetime: `${testCase.admissionDay}T05:10:00-06:00`,
        administrativeSex: 'Hombre',
        room: 'CH4',
        bed: 'C1',
        clinicalCribParentBedId: 'H4C1',
      };
      const motherAndNewbornSnapshot: RayenCensusSnapshot = {
        capturedAt: '2026-07-27T10:00:00-06:00',
        facilityId: 1342,
        isComplete: true,
        // The source order is intentionally RN first: reconstruction must be dependency-driven.
        encounters: [newborn, mother],
      };
      const motherFlow = `
Flujo del Paciente RUN: 100001063
${testCase.flowDay} 03:27:00 Servicio Estación Habitación 4 Básica C1
`;
      const fetchReport = vi.fn().mockResolvedValue({ base64: 'QQ==' });

      const result = await reconstructHistoricalSnapshotAtClose(
        testCase.censusDay,
        motherAndNewbornSnapshot,
        emptyRecord,
        [],
        { fetchReport, extractText: async () => motherFlow }
      );

      expect(fetchReport).toHaveBeenCalledOnce();
      expect(fetchReport).toHaveBeenCalledWith('143100');
      expect(result.conflicts).toEqual([]);
      expect(result.snapshot.encounters).toEqual([
        expect.objectContaining({
          encounterId: '143100',
          verifiedBedPlacement: expect.objectContaining({ bedId: 'H4C1' }),
        }),
        expect.objectContaining({
          encounterId: '143101',
          clinicalCribParentBedId: 'H4C1',
          verifiedBedPlacement: undefined,
        }),
      ]);

      const { diff } = planRayenCensusImport({
        current: emptyRecord,
        snapshot: result.snapshot,
        reference: new Date('2026-07-27T10:00:00-06:00'),
      });
      expect(diff.conflicts).toEqual([]);
      expect(diff.admissions).toHaveLength(1);
      expect(diff.admissions[0]).toMatchObject({
        bedId: 'H4C1',
        patient: {
          patientName: 'Miduc Enudovur Mopef Tinu Genavi',
          clinicalCrib: {
            patientName: 'Rn De Miduc Tinu Genavi',
            clinicalEpisodeId: '143101',
          },
        },
      });
    });
  });

  it('preserves a known historical crib after both exact episodes leave the live census', async () => {
    const { EMPTY_PATIENT } = await import('@/constants/patient');
    const mother = {
      ...EMPTY_PATIENT,
      bedId: 'H4C1',
      patientName: 'Madre sintética',
      rut: '10.000.106-3',
      clinicalEpisodeId: '143100',
      admissionDate: '2026-07-24',
      admissionTime: '14:00',
    };
    const child = {
      ...EMPTY_PATIENT,
      bedId: 'H4C1',
      bedMode: 'Cuna' as const,
      patientName: 'RN de Madre sintética',
      rut: '',
      neonatalMaternalRut: mother.rut,
      clinicalEpisodeId: '143101',
      admissionDate: '2026-07-24',
      admissionTime: '15:00',
    };
    const record = DataFactory.createMockDailyRecord('2026-07-25', {
      beds: { H4C1: { ...createEmptyPatient('H4C1'), ...mother, clinicalCrib: child } },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const row = {
      run: mother.rut,
      patientName: mother.patientName,
      bedLabel: 'H4C1',
      servicio: 'AMQI',
      edad: '30',
      destino: 'Domicilio',
      motivo: 'Alta',
      fechaEgreso: '26-07-2026 16:00',
      correctedDay: '2026-07-26',
      correctedTime: '14:00',
      encounterId: mother.clinicalEpisodeId,
      exactEpisodeVerification: 'verified' as const,
    };
    const result = await reconstructHistoricalSnapshotAtClose(
      record.date,
      { capturedAt: '2026-07-27T12:00:00Z', facilityId: 1342, encounters: [] },
      record,
      [
        row,
        {
          ...row,
          run: '',
          patientName: child.patientName,
          encounterId: child.clinicalEpisodeId,
          fromClinicalCrib: true,
        },
      ],
      {
        fetchReport: vi.fn().mockResolvedValue({ base64: 'QQ==' }),
        extractText: async () =>
          `Flujo del Paciente RUN: 100001063\n24/07/2026 14:00:00 Servicio Estación Habitación 4 Básica C1`,
      }
    );
    expect(result.conflicts).toEqual([]);
    expect(result.snapshot.encounters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          encounterId: child.clinicalEpisodeId,
          clinicalCribParentBedId: 'H4C1',
          run: '',
        }),
      ])
    );
    const unknown = { ...record, beds: { H4C1: { ...mother, clinicalCrib: undefined } } };
    const rejected = await reconstructHistoricalSnapshotAtClose(
      record.date,
      { capturedAt: '2026-07-27T12:00:00Z', facilityId: 1342, encounters: [] },
      unknown,
      [
        row,
        {
          ...row,
          run: '',
          patientName: child.patientName,
          encounterId: child.clinicalEpisodeId,
          fromClinicalCrib: true,
        },
      ],
      {
        fetchReport: vi.fn().mockResolvedValue({ base64: 'QQ==' }),
        extractText: async () =>
          `Flujo del Paciente RUN: 100001063\n24/07/2026 14:00:00 Servicio Estación Habitación 4 Básica C1`,
      }
    );
    expect(rejected.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: expect.objectContaining({ encounterId: child.clinicalEpisodeId }),
        }),
      ])
    );
  });

  it('keeps filed mother and crib departures out of occupancy after their own census night closes', async () => {
    const { EMPTY_PATIENT } = await import('@/constants/patient');
    const mother = {
      ...EMPTY_PATIENT,
      patientName: 'Madre sintética',
      clinicalEpisodeId: '143100',
      rut: '10.000.106-3',
    };
    const child = {
      ...EMPTY_PATIENT,
      patientName: 'RN de Madre sintética',
      clinicalEpisodeId: '143101',
      rut: '',
      neonatalMaternalRut: mother.rut,
      bedMode: 'Cuna' as const,
    };
    const record = asStoredDailyRecordShape({
      date: '2026-07-25',
      beds: { H4C1: { ...EMPTY_PATIENT } },
      discharges: [
        { id: 'mother', clinicalEpisodeId: mother.clinicalEpisodeId, originalData: mother },
        {
          id: 'child',
          clinicalEpisodeId: child.clinicalEpisodeId,
          originalData: child,
          isNested: true,
        },
      ],
      transfers: [],
      cma: [],
    });
    const row = {
      run: mother.rut,
      patientName: mother.patientName,
      bedLabel: 'H4C1',
      servicio: 'AMQI',
      edad: '30',
      destino: 'Domicilio',
      motivo: 'Alta',
      fechaEgreso: '26-07-2026 00:19',
      correctedDay: record.date,
      correctedTime: '00:19',
      encounterId: mother.clinicalEpisodeId,
      exactEpisodeVerification: 'verified' as const,
    };
    const fetchReport = vi.fn();
    const result = await reconstructHistoricalSnapshotAtClose(
      record.date,
      { capturedAt: '2026-07-27T12:00:00Z', facilityId: 1342, encounters: [] },
      record,
      [row, { ...row, run: '', encounterId: child.clinicalEpisodeId, fromClinicalCrib: true }],
      { fetchReport }
    );
    expect(result.conflicts).toEqual([]);
    expect(result.snapshot.encounters).toEqual([]);
    expect(fetchReport).not.toHaveBeenCalled();
  });
});

describe('historicalSnapshotPavilionRecovery', () => {
  describe('historical pavilion recovery and active episode evidence', () => {
    const encodedReport = (text: string): string =>
      btoa(String.fromCharCode(...new TextEncoder().encode(text)));
    const extractText = async (buffer: ArrayBuffer): Promise<string> =>
      new TextDecoder().decode(buffer);

    it('recognizes the entire pavilion/CMA bed suffix printed in patient flow', async () => {
      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-09-15',
        {
          capturedAt: '2026-10-15T18:00:00-05:00',
          facilityId: 7,
          isComplete: true,
          encounters: [],
        },
        DataFactory.createMockDailyRecord('2026-09-15', { beds: {} }),
        [
          {
            run: '10.000.000-K',
            encounterId: '300',
            patientName: 'Paciente Sintetico',
            bedLabel: 'Pabellón-R2 CMA',
            servicio: 'Pabellón',
            edad: '40 años',
            destino: 'Domicilio',
            motivo: 'Alta',
            fechaEgreso: '17-09-2026 12:00',
          },
        ],
        {
          extractText,
          fetchReport: vi.fn().mockResolvedValue({
            base64: encodedReport(
              'Flujo del Paciente RUN: 10000000K\n15/09/2026 11:39:21 Area quirurgica Recuperacion Media Pabellón-R2 CMA'
            ),
          }),
        }
      );
      expect(result.snapshot.encounters).toEqual([]);
      expect(result.conflicts).toEqual([]);
    });

    it('omits episodes verified in P-R1/P-R2 at the historical cutoff without warnings', async () => {
      const pavilionSnapshot: RayenCensusSnapshot = {
        capturedAt: '2026-07-31T10:00:00-06:00',
        facilityId: 1342,
        isComplete: true,
        encounters: [
          {
            encounterId: '150001',
            run: '18.658.570-4',
            firstGivenName: 'Tamarii',
            firstFamilyName: 'Tinu Hey',
            admissionDatetime: '2026-07-30T07:00:00-06:00',
            service: 'Recuperación Pabellón',
            room: 'Pabellón-R1',
            bed: 'P-R1',
          },
          {
            encounterId: '150002',
            run: '20.236.052-1',
            firstGivenName: 'Nicolas Segundo',
            firstFamilyName: 'Quezada Ika',
            admissionDatetime: '2026-07-30T07:10:00-06:00',
            service: 'Recuperación Pabellón',
            room: 'Pabellón-R2',
            bed: 'P-R2',
          },
        ],
      };
      const pavilionRecord = DataFactory.createMockDailyRecord('2026-07-30', {
        beds: {
          R1: {
            ...createEmptyPatient('R1'),
            patientName: 'Tamarii Tinu Hey',
            rut: '18.658.570-4',
            clinicalEpisodeId: '150001',
            location: 'Área quirúrgica indiferenciada / Pabellón-R1 / P-R1',
          },
          R2: {
            ...createEmptyPatient('R2'),
            patientName: 'Nicolas Segundo Quezada Ika',
            rut: '20.236.052-1',
            clinicalEpisodeId: '150002',
            location: 'Área quirúrgica indiferenciada / Pabellón-R2 / P-R2',
          },
          R3: {
            ...createEmptyPatient('R3'),
            patientName: 'Paciente Pabellón Local',
            rut: '17.777.777-7',
            clinicalEpisodeId: '150004',
            location: 'Área quirúrgica indiferenciada / Pabellón-R1 / P-R1',
          },
        },
      });
      const fetchReport = vi.fn(async (encounterId: string) => {
        const runByEpisode: Record<string, string> = {
          '150001': '186585704',
          '150002': '202360521',
          '150005': '166666666',
        };
        return {
          base64: encodedReport(`
Flujo del Paciente RUN: ${runByEpisode[encounterId]}
30/07/2026 07:00:00 Servicio Recuperacion Pabellon ${encounterId === '150001' ? 'P-R1' : 'P-R2'}
`),
        };
      });

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-30',
        pavilionSnapshot,
        pavilionRecord,
        [
          {
            run: '16.666.666-6',
            encounterId: '150005',
            patientName: 'Paciente Pabellón Reporte',
            bedLabel: 'P-R2',
            servicio: 'Recuperación Pabellón',
            edad: '30 años',
            destino: 'Domicilio',
            motivo: 'Alta',
            fechaEgreso: '31-07-2026 11:30',
          },
        ],
        { fetchReport, extractText }
      );

      expect(fetchReport).toHaveBeenCalledTimes(3);
      expect(result.snapshot.encounters).toEqual([]);
      expect(result.conflicts).toEqual([]);
    });

    it('reconstructs the inpatient bed when a patient moved to P-R1 only after the cutoff', async () => {
      const snapshot: RayenCensusSnapshot = {
        capturedAt: '2026-07-31T10:30:00-06:00',
        facilityId: 1342,
        isComplete: true,
        encounters: [
          {
            encounterId: '150006',
            run: '12.345.678-5',
            firstGivenName: 'Paciente',
            firstFamilyName: 'Historico',
            admissionDatetime: '2026-07-30T06:00:00-06:00',
            service: 'Recuperación Pabellón',
            room: 'Pabellón-R1',
            bed: 'P-R1',
          },
        ],
      };
      const historicalRecord = DataFactory.createMockDailyRecord('2026-07-30', {
        beds: {
          H2C2: {
            ...createEmptyPatient('H2C2'),
            patientName: 'Paciente Historico',
            rut: '12.345.678-5',
            clinicalEpisodeId: '150006',
          },
        },
      });
      const fetchReport = vi.fn().mockResolvedValue({
        base64: encodedReport(`
Flujo del Paciente RUN: 123456785
30/07/2026 06:00:00 Servicio Habitacion 2 Intermedia H2C2
31/07/2026 10:00:00 Servicio Recuperacion Pabellon P-R1
`),
      });

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-30',
        snapshot,
        historicalRecord,
        [],
        { fetchReport, extractText }
      );

      expect(result.conflicts).toEqual([]);
      expect(result.snapshot.encounters).toEqual([
        expect.objectContaining({
          encounterId: '150006',
          verifiedBedPlacement: expect.objectContaining({ bedId: 'H2C2' }),
        }),
      ]);
    });

    it('keeps a discharged report row as evidence when P-R1 happened after the cutoff', async () => {
      const historicalRecord = DataFactory.createMockDailyRecord('2026-07-30', {
        beds: {
          H2C2: {
            ...createEmptyPatient('H2C2'),
            patientName: 'Paciente Egresado',
            rut: '12.345.678-5',
            clinicalEpisodeId: '150007',
            admissionDate: '2026-07-30',
          },
        },
      });
      const snapshot: RayenCensusSnapshot = {
        capturedAt: '2026-07-31T12:00:00-06:00',
        facilityId: 1342,
        isComplete: true,
        encounters: [],
      };
      const fetchReport = vi.fn().mockResolvedValue({
        base64: encodedReport(`
Flujo del Paciente RUN: 123456785
30/07/2026 06:00:00 Servicio Habitacion 2 Intermedia H2C2
31/07/2026 10:00:00 Servicio Recuperacion Pabellon P-R1
`),
      });

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-30',
        snapshot,
        historicalRecord,
        [
          {
            run: '12.345.678-5',
            encounterId: '150007',
            patientName: 'Paciente Egresado',
            bedLabel: 'P-R1',
            servicio: 'Recuperación Pabellón',
            edad: '40 años',
            destino: 'Domicilio',
            motivo: 'Alta',
            fechaEgreso: '31-07-2026 11:00',
          },
        ],
        { fetchReport, extractText }
      );

      expect(result.conflicts).toEqual([]);
      expect(result.snapshot.encounters).toEqual([
        expect.objectContaining({
          encounterId: '150007',
          verifiedBedPlacement: expect.objectContaining({ bedId: 'H2C2' }),
        }),
      ]);
    });

    it('recovers a Ficha Medico omission by clinical episode from active bed evidence', async () => {
      const reinaRecord = DataFactory.createMockDailyRecord('2026-07-30', {
        beds: {
          R2: {
            ...createEmptyPatient('R2'),
            patientName: 'Reina Haoa',
            firstName: 'Reina',
            lastName: 'Haoa',
            rut: '1.000.102-1',
            clinicalEpisodeId: '150003',
            admissionDate: '2026-07-29',
            location: 'Área Médico Quirúrgica Indiferenciada / Recuperación 2 / R2',
          },
        },
      });
      const activeBedSnapshot: RayenCensusSnapshot = {
        capturedAt: '2026-07-31T10:00:00-06:00',
        facilityId: 1342,
        isComplete: true,
        encounters: [],
        activeBedAssignments: [{ encounterId: '150003', bedId: 'R2' }],
      };
      const reinaFlow = `
Flujo del Paciente RUN: 10001021
29/07/2026 16:00:00 Servicio Estación CMA R2 Intermedia R2
30/07/2026 07:00:00 Servicio Estación Recuperación 2 Intermedia R2
`;
      const fetchReport = vi.fn().mockResolvedValue({ base64: 'QQ==' });

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-30',
        activeBedSnapshot,
        reinaRecord,
        [],
        { fetchReport, extractText: async () => reinaFlow }
      );

      expect(fetchReport).toHaveBeenCalledWith('150003');
      expect(result.conflicts).toEqual([]);
      expect(result.snapshot.encounters).toEqual([
        expect.objectContaining({
          encounterId: '150003',
          verifiedBedPlacement: expect.objectContaining({ bedId: 'R2' }),
        }),
      ]);
    });
  });
});
