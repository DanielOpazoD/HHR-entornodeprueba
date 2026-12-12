import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { createPatientFlowRequestCache } from '@/features/rayen-import/domain/patientFlowRequestCache';
import {
  isPavilionRecoveryEncounter,
  isPavilionRecoveryLocation,
} from '@/features/rayen-import/domain/pavilionRecoverySyncPolicy';
import { previousCensusEgresoCandidates } from '@/features/rayen-import/domain/previousCensusEgresoCandidates';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import {
  firstPatientFlowTimestamp,
  latestPatientFlowMovement,
  parsePatientFlowMovements,
} from '@/features/rayen-import/mapping/parsePatientFlow';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('patientDocumentsContentBridgeExtension', () => {
  const source = readHhrBridgeSource('contenido/content-hhr-patient-documents.js');

  describe('HHR patient documents content bridge', () => {
    it('does not install on an untrusted origin', () => {
      const addEventListener = vi.fn();
      const context = vm.createContext({
        window: {
          location: { origin: 'http://localhost:4000' },
          removeEventListener: () => undefined,
          addEventListener,
          postMessage: vi.fn(),
        },
        chrome: { runtime: { sendMessage: vi.fn() } },
        HhrRayenMessageContract: {
          types: { PATIENT_DOCUMENT_MANAGER_REQUEST: 'RAYEN_PATIENT_DOCUMENT_MANAGER_REQUEST' },
        },
        Set,
      });
      vm.runInContext(source, context, { filename: 'contenido/content-hhr-patient-documents.js' });
      expect(addEventListener).not.toHaveBeenCalled();
    });

    it.each(['http://localhost:3000', 'http://localhost:3001'])(
      'opens a selected document from trusted origin %s',
      async origin => {
        let onMessage:
          | ((event: { source: unknown; origin: string; data: Record<string, unknown> }) => void)
          | undefined;
        const sendMessage = vi.fn(async () => ({ ok: true, opened: true }));
        const postMessage = vi.fn();
        const windowObject = {
          location: { origin },
          removeEventListener: () => undefined,
          addEventListener: vi.fn((type: string, listener: typeof onMessage) => {
            if (type === 'message') onMessage = listener;
          }),
          postMessage,
        };
        const context = vm.createContext({
          window: windowObject,
          chrome: { runtime: { id: 'current-extension', sendMessage } },
          console: { warn: vi.fn() },
          HhrRayenMessageContract: {
            types: { PATIENT_DOCUMENT_MANAGER_REQUEST: 'RAYEN_PATIENT_DOCUMENT_MANAGER_REQUEST' },
          },
          Set,
        });
        vm.runInContext(source, context, {
          filename: 'contenido/content-hhr-patient-documents.js',
        });
        onMessage?.({
          source: windowObject,
          origin,
          data: {
            type: 'HHR_RAYEN_PATIENT_DOCUMENT_OPEN_REQUEST',
            reqId: 'docs-1',
            encId: '141121',
            documentId: 'id:10',
          },
        });
        await vi.waitFor(() =>
          expect(sendMessage).toHaveBeenCalledWith({
            type: 'RAYEN_PATIENT_DOCUMENT_MANAGER_REQUEST',
            encId: '141121',
            operation: 'open-document',
            documentId: 'id:10',
          })
        );
        expect(postMessage).toHaveBeenCalledWith(
          {
            type: 'HHR_RAYEN_PATIENT_DOCUMENT_OPEN_RESULT',
            reqId: 'docs-1',
            ok: true,
            opened: true,
            error: undefined,
          },
          origin
        );
      }
    );
  });
});

describe('patientFlowParser', () => {
  const patientFlowText = `
Flujo del Paciente
Paciente: Paciente Anterior RUN: 111111111
FECHA Y HORA CAMBIO SERVICIO AREA FUNCIONAL ESTACIÓN DE ENFERMERÍA SALA TIPO CAMA CAMA
23/07/2026 13:21:41 Área Médico Quirúrgica Cuidados Medios Hospitalizados Neo 1 Básica Neo1
23/07/2026 23:10:09 Área Médico Quirúrgica Cuidados Medios Hospitalizados Habitación 2 Básica C2
Pág. 1 de 1
`;

  describe('patient-flow parser', () => {
    it.each([1, 2, 3, 4])('reads the complete multiword BOX %s UEA bed column', number => {
      const label = `BOX ${number} UEA`;
      expect(
        latestPatientFlowMovement(`
      14/10/2026 23:10:09 Area Medico Quirurgica Hospitalizacion Urgencias ${label} Media ${label}
    `)
      ).toEqual({ changedAt: '2026-10-14T23:10:09', bedId: `BOX${number}`, sourceBedLabel: label });
    });

    it.each(['BOX 5 UEA', 'DESCONOCIDA'])(
      'does not infer a bed from the room when the final column is %s',
      label => {
        expect(
          latestPatientFlowMovement(`
      14/10/2026 22:00:00 Servicio Hospitalizados H6C1
      14/10/2026 23:10:09 Servicio Urgencias BOX 4 UEA Media ${label}
    `)
        ).toBeNull();
      }
    );

    it('distinguishes CMA and inpatient placements before a move to B4UEA', () => {
      expect(
        parsePatientFlowMovements(`
      23/07/2026 08:00:00 Área quirúrgica indiferenciada CMA NEO1 Básica NEO1
      23/07/2026 10:00:00 Área Médico Quirúrgica Indiferenciada Neo 1 Básica NEO1
      23/07/2026 11:00:00 AMQI Urgencias B4UEA Básica B4UEA
    `)
      ).toEqual([
        { changedAt: '2026-07-23T08:00:00', bedId: 'CMA_NEO1', sourceBedLabel: 'NEO1' },
        { changedAt: '2026-07-23T10:00:00', bedId: 'NEO1', sourceBedLabel: 'NEO1' },
        { changedAt: '2026-07-23T11:00:00', bedId: 'BOX4', sourceBedLabel: 'B4UEA' },
      ]);
    });

    it('parses the visual row layout emitted by the official Jasper traceability report', () => {
      const jasperLayout = `
      Flujo del Paciente
      Paciente: Paciente Ejemplo RUN: 111111111
      FECHA Y HORA CAMBIO SERVICIO AREA FUNCIONAL ESTACIÓN DE ENFERMERÍA SALA TIPO CAMA CAMA
      08/07/2026 14:19:46 Área Médico Quirúrgica Área Médico Quirúrgico Servicio Hospitalizados HHR Habitacion 1 Básica H1C2
      Indiferenciada Cuidados Medios
      12/07/2026 18:32:23 Área Médico Quirúrgica Área Médico Quirúrgico Servicio Hospitalizados HHR Habitacion 6 Básica H6C2
      Indiferenciada Cuidados Medios
      13/07/2026 09:33:07 Área Médico Quirúrgica Área Médico Quirúrgico Servicio Hospitalizados HHR Habitacion 1 Básica H1C2
    `;

      expect(parsePatientFlowMovements(jasperLayout)).toEqual([
        { changedAt: '2026-07-08T14:19:46', bedId: 'H1C2', sourceBedLabel: 'H1C2' },
        { changedAt: '2026-07-12T18:32:23', bedId: 'H6C2', sourceBedLabel: 'H6C2' },
        { changedAt: '2026-07-13T09:33:07', bedId: 'H1C2', sourceBedLabel: 'H1C2' },
      ]);
    });

    it('returns known HHR beds in chronological order and ignores report identity fields', () => {
      expect(parsePatientFlowMovements(patientFlowText)).toEqual([
        { changedAt: '2026-07-23T13:21:41', bedId: 'NEO1', sourceBedLabel: 'Neo1' },
        { changedAt: '2026-07-23T23:10:09', bedId: 'H2C2', sourceBedLabel: 'C2' },
      ]);
      expect(latestPatientFlowMovement(patientFlowText)).toMatchObject({ bedId: 'H2C2' });
      expect(firstPatientFlowTimestamp(patientFlowText)).toBe('2026-07-23T13:21:41');
    });

    it('fails closed when the final location cannot be mapped', () => {
      expect(
        parsePatientFlowMovements('23/07/2026 23:10:09 Servicio Sala Básica DESCONOCIDA')
      ).toEqual([]);
    });

    it.each([
      '31/02/2026 12:00:00 Servicio Sala Básica H2C2',
      '01/13/2026 12:00:00 Servicio Sala Básica H2C2',
      '01/01/0099 12:00:00 Servicio Sala Básica H2C2',
      '22/07/2026 25:00:00 Servicio Sala Básica H2C2',
    ])('rejects impossible report timestamp: %s', row => {
      expect(parsePatientFlowMovements(row)).toEqual([]);
      expect(latestPatientFlowMovement(row)).toBeNull();
    });

    it('does not reuse an earlier known bed when a later row has an unknown location', () => {
      expect(
        latestPatientFlowMovement(`
        23/07/2026 13:21:41 Servicio Sala Básica Neo1
        23/07/2026 23:10:09 Servicio Sala Básica DESCONOCIDA
      `)
      ).toBeNull();
    });

    it('fails the whole report closed when a later movement-shaped row has an invalid timestamp', () => {
      const partiallyMalformed = `
      23/07/2026 13:21:41 Servicio Sala Básica H2C2
      31/02/2026 23:10:09 Servicio Sala Básica H3C1
    `;

      expect(parsePatientFlowMovements(partiallyMalformed)).toEqual([]);
      expect(latestPatientFlowMovement(partiallyMalformed)).toBeNull();
      expect(firstPatientFlowTimestamp(partiallyMalformed)).toBeNull();
    });

    it('selects the latest placement at or before the census snapshot cutoff', () => {
      expect(
        latestPatientFlowMovement(
          `
          23/07/2026 23:10:09 Servicio Sala Básica H2C2
          24/07/2026 13:00:00 Servicio Sala Básica H2C3
        `,
          { notAfter: '2026-07-24T12:30:00' }
        )
      ).toMatchObject({ bedId: 'H2C2', changedAt: '2026-07-23T23:10:09' });
    });

    it('rejects conflicting beds at the same latest timestamp', () => {
      expect(
        latestPatientFlowMovement(`
        23/07/2026 23:10:09 Servicio Sala Básica H2C2
        23/07/2026 23:10:09 Servicio Sala Básica H2C3
      `)
      ).toBeNull();
    });
  });
});

describe('patientFlowRequestCache', () => {
  describe('createPatientFlowRequestCache', () => {
    it('coalesces concurrent reads and reuses one valid report during the run', async () => {
      const readReport = vi.fn(async (encounterId: string) => ({
        base64: `pdf-${encounterId}`,
      }));
      const onHit = vi.fn();
      const onMiss = vi.fn();
      const cachedRead = createPatientFlowRequestCache(readReport, { onHit, onMiss });

      const [first, concurrent] = await Promise.all([cachedRead('142083'), cachedRead('142083')]);
      const later = await cachedRead('142083');

      expect(first).toEqual({ base64: 'pdf-142083' });
      expect(concurrent).toEqual(first);
      expect(later).toEqual(first);
      expect(readReport).toHaveBeenCalledTimes(1);
      expect(onMiss).toHaveBeenCalledTimes(1);
      expect(onHit).toHaveBeenCalledTimes(2);
    });

    it('does not share evidence between different encounters', async () => {
      const readReport = vi.fn(async (encounterId: string) => ({
        base64: `pdf-${encounterId}`,
      }));
      const cachedRead = createPatientFlowRequestCache(readReport);

      await Promise.all([cachedRead('142083'), cachedRead('142084')]);

      expect(readReport).toHaveBeenCalledTimes(2);
    });

    it('evicts empty, failed and rejected reads so a later stage can retry', async () => {
      const readReport = vi
        .fn<(encounterId: string) => Promise<{ base64: string; error?: string }>>()
        .mockResolvedValueOnce({ base64: '', error: 'temporal' })
        .mockRejectedValueOnce(new Error('red'))
        .mockResolvedValueOnce({ base64: 'pdf-recuperado' });
      const cachedRead = createPatientFlowRequestCache(readReport);

      await expect(cachedRead('142083')).resolves.toEqual({ base64: '', error: 'temporal' });
      await expect(cachedRead('142083')).rejects.toThrow('red');
      await expect(cachedRead('142083')).resolves.toEqual({ base64: 'pdf-recuperado' });

      expect(readReport).toHaveBeenCalledTimes(3);
    });
  });
});

describe('pavilionRecoverySyncPolicy', () => {
  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'enc-pr-1',
    run: '186585704',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Pabellón',
    service: 'Recuperación Pabellón',
    room: 'Pabellón-R1',
    bed: 'P-R1',
    ...overrides,
  });

  const record = (beds: DailyRecord['beds'] = {}): DailyRecord =>
    ({
      date: '2026-07-31',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-07-31T09:00:00.000Z',
    }) as DailyRecord;

  const snapshot = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-07-31T10:00:00.000Z',
    facilityId: 1342,
    encounters,
    isComplete: true,
  });

  describe('pavilion recovery synchronization policy', () => {
    it('recognizes the two temporary pavilion recovery positions', () => {
      expect(isPavilionRecoveryLocation('P-R1')).toBe(true);
      expect(isPavilionRecoveryLocation('Pabellón-R2')).toBe(true);
      expect(
        isPavilionRecoveryLocation('Área quirúrgica indiferenciada / Pabellón-R1 / P-R1')
      ).toBe(true);
      expect(isPavilionRecoveryLocation('R1')).toBe(false);
      expect(isPavilionRecoveryEncounter(encounter())).toBe(true);
    });

    it('does not import or clinically enrich active P-R1/P-R2 encounters', () => {
      const diff = reconcileCensus(
        record(),
        snapshot([
          encounter(),
          encounter({ encounterId: 'enc-pr-2', bed: 'P-R2', room: 'Pabellón-R2' }),
        ])
      );

      expect(diff.admissions).toEqual([]);
      expect(diff.updates).toEqual([]);
      expect(diff.moves).toEqual([]);
      expect(diff.conflicts).toEqual([]);
      expect(diff.pendingAdministrativeDischarges).toEqual([]);
      expect(diff.activeClinicalEpisodeIds).toEqual([]);
    });

    it('does not restore or discharge closed P-R1/P-R2 encounters', () => {
      const current = record({
        'P-R1': {
          bedId: 'P-R1',
          patientName: 'Paciente Pabellón Uno',
          rut: '18.658.570-4',
          clinicalEpisodeId: 'enc-pr-1',
        } as DailyRecord['beds'][string],
        'P-R2': {
          bedId: 'P-R2',
          patientName: 'Paciente Pabellón Dos',
          rut: '20.236.052-1',
          clinicalEpisodeId: 'enc-pr-2',
        } as DailyRecord['beds'][string],
      });
      const captured = snapshot([
        encounter({ hasMedicalDischarge: true }),
        encounter({
          encounterId: 'enc-pr-2',
          run: '202360521',
          room: 'H2',
          bed: 'C1',
          dischargeDatetime: '2026-07-31T09:30:00.000Z',
        }),
      ]);
      captured.activeBedAssignments = [{ encounterId: 'enc-pr-2', bedId: 'P-R2' }];

      const diff = reconcileCensus(current, captured);

      expect(diff.admissions).toEqual([]);
      expect(diff.updates).toEqual([]);
      expect(diff.moves).toEqual([]);
      expect(diff.discharges).toEqual([]);
      expect(diff.pendingAdministrativeDischarges).toEqual([]);
      expect(diff.conflicts).toEqual([]);
      expect(diff.activeClinicalEpisodeIds).toEqual([]);
      expect(diff.unchangedCount).toBe(0);
    });

    it('does not warn when a previously local episode is temporarily visible in P-R1', () => {
      const localPatient = {
        bedId: 'H1C1',
        patientName: 'Paciente Pabellón',
        rut: '18.658.570-4',
        clinicalEpisodeId: 'enc-pr-1',
      } as DailyRecord['beds'][string];
      const diff = reconcileCensus(record({ H1C1: localPatient }), snapshot([encounter()]));

      expect(diff.pendingAdministrativeDischarges).toEqual([]);
      expect(diff.conflicts).toEqual([]);
      expect(diff.activeClinicalEpisodeIds).toEqual([]);
    });
  });
});

describe('previousCensusEgresoCandidates', () => {
  const RUN = '10.000.116-0';
  const reportDate = '2026-09-13';
  const baseRow: EgresoReportRow = {
    run: RUN,
    patientName: 'Torol Corivama Vovipevi Linava',
    bedLabel: 'H5C1',
    servicio: 'Ginecobstetricia',
    edad: '18 años',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '13-09-2026 10:00',
  };

  const previousRecord = (): DailyRecord =>
    ({
      date: '2026-09-12',
      beds: {
        H5C1: {
          ...EMPTY_PATIENT,
          bedId: 'H5C1',
          patientName: baseRow.patientName,
          rut: RUN,
          clinicalEpisodeId: '1001',
          admissionDate: '2026-09-12',
          admissionTime: '08:00',
          clinicalCrib: {
            ...EMPTY_PATIENT,
            bedId: 'H5C1',
            bedMode: 'Cuna',
            patientName: 'Rn De Torol Vovipevi Linava',
            rut: RUN,
            clinicalEpisodeId: '1002',
            admissionDate: '2026-09-12',
            admissionTime: '08:05',
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-12T20:00:00.000Z',
    }) as DailyRecord;

  const newbornRow: EgresoReportRow = {
    ...baseRow,
    patientName: 'Rn De Torol Vovipevi Linava',
    edad: '0 días',
  };

  describe('D-1 exact discharge candidates', () => {
    it.each([
      { day: '2026-09-11', expected: 0 },
      { day: '2026-09-14', expected: 1 },
      { day: '2026-09-15', expected: 0 },
    ])(
      'bounds historical presence discovery to following-day evidence: $day',
      ({ day, expected }) => {
        const selected = previousRecord();
        selected.date = reportDate;
        expect(
          previousCensusEgresoCandidates(
            selected,
            [{ ...baseRow, correctedDay: day, correctedTime: '14:00' }],
            reportDate,
            true
          )
        ).toHaveLength(expected);
      }
    );

    it.each([
      { date: '11-09-2026 10:00', expected: 0 },
      { date: '12-09-2026 10:00', expected: 0 },
      { date: '13-09-2026 10:00', expected: 0 },
      { date: '13-09-2026 15:00', expected: 1 },
      { date: '14-09-2026 10:00', expected: 0 },
      { date: '14-09-2026 06:10', correctedDay: reportDate, expected: 1 },
    ])(
      'bounds selected-census discovery to its clinical day: $date',
      ({ date, correctedDay, expected }) => {
        const selected = previousRecord();
        selected.date = reportDate;
        expect(
          previousCensusEgresoCandidates(
            selected,
            [{ ...baseRow, fechaEgreso: date, correctedDay }],
            reportDate
          )
        ).toHaveLength(expected);
      }
    );

    it.each(['E9876543', 'F9876543'])(
      'keeps the complete identifier when discovering discharge candidates: %s',
      reportIdentifier => {
        const previous = previousRecord();
        previous.beds.H5C1 = {
          ...previous.beds.H5C1,
          rut: 'E9876543',
          documentType: 'Pasaporte',
          clinicalCrib: undefined,
        };
        expect(
          previousCensusEgresoCandidates(
            previous,
            [{ ...baseRow, run: reportIdentifier }],
            reportDate
          )
        ).toHaveLength(reportIdentifier === 'E9876543' ? 1 : 0);
      }
    );

    it('separates mother and newborn sharing maternal RUN and discharge day by name', () => {
      expect(
        previousCensusEgresoCandidates(previousRecord(), [baseRow, newbornRow], reportDate)
      ).toEqual([
        expect.objectContaining({ encounterId: '1001', fromClinicalCrib: false }),
        expect.objectContaining({ encounterId: '1002', fromClinicalCrib: true }),
      ]);
    });

    it('fails closed when duplicate report names cannot identify one episode', () => {
      expect(
        previousCensusEgresoCandidates(previousRecord(), [baseRow, { ...baseRow }], reportDate)
      ).toEqual([]);
    });

    it('does not use a D+1 row or an occupant without exact episode identity', () => {
      const previous = previousRecord();
      previous.beds.H5C1.clinicalEpisodeId = undefined;
      expect(
        previousCensusEgresoCandidates(
          previous,
          [{ ...newbornRow, fechaEgreso: '14-09-2026 15:00' }],
          reportDate
        )
      ).toEqual([]);
    });
  });

  it('identifies a known nested newborn through maternal RUN without assigning that RUN personally', () => {
    const previous = previousRecord();
    previous.beds.H5C1.clinicalCrib!.rut = '';
    expect(previousCensusEgresoCandidates(previous, [newbornRow], reportDate)).toEqual([
      expect.objectContaining({
        encounterId: '1002',
        run: RUN,
        personalRun: '',
        fromClinicalCrib: true,
      }),
    ]);
    previous.beds.R3 = {
      ...previous.beds.H5C1,
      clinicalEpisodeId: '1003',
      clinicalCrib: undefined,
    };
    expect(previousCensusEgresoCandidates(previous, [newbornRow], reportDate)).toEqual([]);
  });

  it('retains explicit maternal identity after the discharged parent has been cleared', () => {
    const previous = previousRecord();
    const child = { ...previous.beds.H5C1.clinicalCrib!, rut: '', neonatalMaternalRut: RUN };
    previous.beds.H5C1 = { ...EMPTY_PATIENT, bedId: 'H5C1', clinicalCrib: child };
    expect(previousCensusEgresoCandidates(previous, [newbornRow], reportDate)).toEqual([
      expect.objectContaining({ encounterId: '1002', run: RUN, personalRun: '' }),
    ]);
  });

  it('identifies a discharged newborn from the selected census movement after bed clearing', () => {
    const previous = previousRecord();
    const child = { ...previous.beds.H5C1.clinicalCrib!, rut: '', neonatalMaternalRut: RUN };
    previous.beds = {};
    previous.date = reportDate;
    previous.discharges = [
      {
        id: 'child',
        clinicalEpisodeId: '1002',
        patientName: child.patientName,
        rut: '',
        isNested: true,
        originalData: child,
      } as never,
    ];
    expect(
      previousCensusEgresoCandidates(
        previous,
        [{ ...newbornRow, fechaEgreso: '13-09-2026 15:00' }],
        reportDate
      )
    ).toEqual([
      expect.objectContaining({
        encounterId: '1002',
        run: RUN,
        personalRun: '',
        fromClinicalCrib: true,
      }),
    ]);
  });

  it('includes recorded transfers and CMA alongside an active same-day readmission with distinct episodes', () => {
    const selected = previousRecord();
    selected.date = reportDate;
    selected.beds = {
      H5C1: {
        ...selected.beds.H5C1,
        clinicalEpisodeId: '2002',
        clinicalCrib: undefined,
      },
    };
    selected.transfers = [
      {
        id: 'transfer-1',
        clinicalEpisodeId: '2001',
        patientName: baseRow.patientName,
        rut: RUN,
        bedId: 'H5C1',
        originalData: { ...selected.beds.H5C1, clinicalEpisodeId: '2001' },
      } as never,
    ];

    const candidates = previousCensusEgresoCandidates(
      selected,
      [{ ...baseRow, fechaEgreso: '13-09-2026 16:13' }],
      reportDate
    );
    expect(candidates.map(candidate => candidate.encounterId).sort()).toEqual(['2001', '2002']);

    selected.transfers = [];
    selected.cma = [
      {
        id: 'cma-1',
        clinicalEpisodeId: '2003',
        patientName: baseRow.patientName,
        rut: RUN,
        originalBedId: 'H5C1',
      } as never,
    ];
    const cmaCandidates = previousCensusEgresoCandidates(
      selected,
      [{ ...baseRow, fechaEgreso: '13-09-2026 16:13' }],
      reportDate
    );
    expect(cmaCandidates.map(candidate => candidate.encounterId).sort()).toEqual(['2002', '2003']);
  });

  it('fails closed when a recorded transfer lacks an episode ID alongside an active readmission', () => {
    const selected = previousRecord();
    selected.date = reportDate;
    selected.beds = {
      H5C1: {
        ...selected.beds.H5C1,
        clinicalEpisodeId: '2002',
        clinicalCrib: undefined,
      },
    };
    selected.transfers = [
      {
        id: 'legacy-transfer',
        clinicalEpisodeId: '',
        patientName: baseRow.patientName,
        rut: RUN,
        bedId: 'H5C1',
        originalData: { ...selected.beds.H5C1, clinicalEpisodeId: '' },
      } as never,
    ];

    expect(
      previousCensusEgresoCandidates(
        selected,
        [{ ...baseRow, fechaEgreso: '13-09-2026 16:13' }],
        reportDate
      )
    ).toEqual([]);
  });
});
