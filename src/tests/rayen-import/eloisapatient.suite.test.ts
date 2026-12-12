import '~/eloisa-extension/contratos/eloisa-patient-code-contract.js';
import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import { EMPTY_PATIENT } from '@/constants/patient';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { extractEquivalentBedSourceCollisions } from '@/features/rayen-import/domain/bedOccupancyCollisionPolicy';
import type { ActivePrincipalPlacement } from '@/features/rayen-import/domain/bedOccupancyCollisionPolicy';
import { parseEloisaPatientCode } from '@/features/rayen-import/domain/eloisaPatientCode';
import { mergeReportDevices } from '@/features/rayen-import/domain/mergeReportDevices';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { mapRayenInvasiveDeviceEntries } from '@/features/rayen-import/mapping/mapDeviceToInstance';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('eloisaPatientCodeExtension', () => {
  type ExtensionContract = {
    buildPayload: (input: Record<string, unknown>) => Record<string, unknown>;
    createCode: (input: Record<string, unknown>) => Promise<string>;
  };

  const contract = (
    globalThis as typeof globalThis & {
      HhrEloisaPatientCodeContract: ExtensionContract;
    }
  ).HhrEloisaPatientCodeContract;

  describe('extension/HHR manual patient code compatibility', () => {
    it.each([
      ['2026-10-29T00:58:33.14-03:00', '2026-10-28', '22:58'],
      ['2026-10-29T03:58:00Z', '2026-10-28', '22:58'],
      ['2026-08-28T06:35:00-06:00', '2026-08-28', '06:35'],
      ['2026-10-28T22:58:00', '2026-10-28', '22:58'],
    ])('keeps the admission of %s in Rapa Nui local time', (admissionDatetime, date, time) => {
      const payload = contract.buildPayload({
        capturedAt: '2026-10-29T04:00:00.000Z',
        patient: {
          encounterId: '98765',
          firstGivenName: 'Ana',
          firstFamilyName: 'Rapa',
          run: '11.111.111-1',
          admissionDatetime,
        },
        deviceEntries: [],
      });
      expect(payload).toMatchObject({ admissionDate: date, admissionTime: time });
    });

    it('creates a code in the extension that HHR reads without losing accents or devices', async () => {
      const payload = contract.buildPayload({
        capturedAt: '2026-08-28T20:15:00.000Z',
        patient: {
          encounterId: '98765',
          firstGivenName: 'José',
          nextGivenNames: 'Ángel',
          firstFamilyName: 'Muñoz',
          secondFamilyName: 'Rapa Nui',
          run: '12.345.678-5',
          birthDate: '1980-05-04',
          gender: 'Masculino',
          admissionDatetime: '2026-08-28T06:35:00-06:00',
          diagnosis: 'Neumonía adquirida en la comunidad',
        },
        deviceEntries: [
          { name: 'VVP', installationDatetime: '2026-08-28T07:15:00-06:00' },
          { name: 'CVC', installationDatetime: '2026-08-27T19:40:00-06:00' },
          { name: 'VVP' },
          { name: 'CUP', removedDatetime: '2026-08-28T08:00:00Z' },
        ],
      });
      const code = await contract.createCode({ payload, cryptoApi: webcrypto });
      const parsed = await parseEloisaPatientCode(code);
      expect(parsed).toMatchObject({
        firstName: 'José',
        middleNames: 'Ángel',
        lastName: 'Muñoz',
        biologicalSex: 'Masculino',
        admissionDate: '2026-08-28',
        admissionTime: '06:35',
        devices: ['VVP', 'CVC'],
        deviceEntries: [
          { name: 'VVP', installationDatetime: '2026-08-28T07:15:00-06:00' },
          { name: 'CVC', installationDatetime: '2026-08-27T19:40:00-06:00' },
          { name: 'VVP' },
        ],
        encounterRoute: 'nurse',
      });

      let nextDeviceId = 0;
      const merged = mergeReportDevices(
        {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Demo',
          rut: '12.345.678-5',
          clinicalEpisodeId: parsed.encounterId,
        },
        mapRayenInvasiveDeviceEntries(parsed.deviceEntries),
        {
          now: new Date('2026-08-28T20:20:00.000Z'),
          createId: () => `device-${++nextDeviceId}`,
        }
      );
      expect(merged.deviceDetails).toMatchObject({
        'VVP#1': { installationDate: '2026-08-28' },
        CVC: { installationDate: '2026-08-27' },
      });
      expect(merged.deviceInstanceHistory).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'VVP#1',
            installationDate: '2026-08-28',
            installationTime: '07:15',
          }),
          expect.objectContaining({
            type: 'CVC',
            installationDate: '2026-08-27',
            installationTime: '19:40',
          }),
        ])
      );
    });

    it('fails closed when Eloísa omits a mandatory field', () => {
      expect(() =>
        contract.buildPayload({
          capturedAt: '2026-08-28T20:15:00.000Z',
          patient: { encounterId: '9', firstGivenName: 'Ana' },
        })
      ).toThrow(/obligatorios/i);
    });

    it('fails before generating a code when device evidence exceeds the v2 limits', () => {
      const patient = {
        encounterId: '98765',
        firstGivenName: 'Ana',
        firstFamilyName: 'Rapa',
        run: '11.111.111-1',
        admissionDatetime: '2026-08-28T06:35:00-06:00',
      };
      expect(() =>
        contract.buildPayload({
          capturedAt: '2026-08-28T20:15:00.000Z',
          patient,
          deviceEntries: Array.from({ length: 31 }, () => ({ name: 'VVP' })),
        })
      ).toThrow(/más de 30 dispositivos/i);
      expect(() =>
        contract.buildPayload({
          capturedAt: '2026-08-28T20:15:00.000Z',
          patient,
          deviceEntries: [{ name: 'X'.repeat(161) }],
        })
      ).toThrow(/demasiado extenso/i);
    });

    it('rejects an aggregate payload that exceeds the HHR parser limit', async () => {
      const payload = contract.buildPayload({
        capturedAt: '2026-08-28T20:15:00.000Z',
        patient: {
          encounterId: '98765',
          firstGivenName: 'Ana',
          firstFamilyName: 'Rapa',
          run: '11.111.111-1',
          admissionDatetime: '2026-08-28T06:35:00-06:00',
        },
        deviceEntries: Array.from({ length: 30 }, () => ({
          name: 'N'.repeat(160),
          location: 'L'.repeat(160),
          measuredNumber: '1'.repeat(40),
          installationDatetime: 'I'.repeat(80),
          expirationDatetime: 'E'.repeat(80),
        })),
      });

      await expect(contract.createCode({ payload, cryptoApi: webcrypto })).rejects.toThrow(
        /tamaño seguro/i
      );
    });
  });
});

describe('epicrisisContentBridgeExtension', () => {
  const source = readHhrBridgeSource('contenido/content-hhr-epicrisis.js');

  describe('HHR epicrisis content bridge', () => {
    it('does not install the authenticated bridge on unrelated localhost origins', () => {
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
          types: {
            NURSING_MEDICAL_EPICRISIS_PRINT_REQUEST:
              'RAYEN_NURSING_MEDICAL_EPICRISIS_PRINT_REQUEST',
          },
        },
      });

      vm.runInContext(source, context, { filename: 'contenido/content-hhr-epicrisis.js' });
      expect(addEventListener).not.toHaveBeenCalled();
    });

    it.each(['http://localhost:3000', 'http://localhost:3001', 'https://testinghhr.netlify.app'])(
      'forwards only the download contract from trusted HHR origin %s',
      async origin => {
        let onMessage:
          | ((event: { source: unknown; origin?: string; data: Record<string, unknown> }) => void)
          | undefined;
        const postMessage = vi.fn();
        const sendMessage = vi.fn(async () => ({
          ok: true,
          episodes: [{ encId: '141336', startDate: '2026-07-18', endDate: '', active: true }],
        }));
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
            types: {
              NURSING_MEDICAL_EPICRISIS_PRINT_REQUEST:
                'RAYEN_NURSING_MEDICAL_EPICRISIS_PRINT_REQUEST',
            },
          },
        });
        vm.runInContext(source, context, { filename: 'contenido/content-hhr-epicrisis.js' });

        onMessage?.({
          source: windowObject,
          origin: windowObject.location.origin,
          data: {
            type: 'HHR_RAYEN_EPICRISIS_DOWNLOAD_REQUEST',
            reqId: 'request-1',
            encId: '141336',
            patientRun: '177527531',
            censusDate: '2026-07-19',
            operation: 'list',
          },
        });
        await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());

        expect(sendMessage).toHaveBeenCalledWith({
          type: 'RAYEN_NURSING_MEDICAL_EPICRISIS_PRINT_REQUEST',
          encId: '141336',
          patientRun: '177527531',
          censusDate: '2026-07-19',
          delivery: 'download',
          operation: 'list',
          documentType: undefined,
        });
        await vi.waitFor(() =>
          expect(postMessage).toHaveBeenCalledWith(
            {
              type: 'HHR_RAYEN_EPICRISIS_DOWNLOAD_RESULT',
              reqId: 'request-1',
              ok: true,
              episodes: [{ encId: '141336', startDate: '2026-07-18', endDate: '', active: true }],
              opened: false,
              error: undefined,
            },
            origin
          )
        );
      }
    );
  });
});

describe('equivalentSourceBedCollision', () => {
  const EQUIVALENT_BEDS = ['R1', 'R2', 'R3', 'R4', 'NEO1', 'NEO2'] as const;
  const encounter = (bedId: string, episode: string, cma = false): RayenEncounter => ({
    encounterId: episode,
    run: cma ? '111111111' : '222222222',
    firstGivenName: cma ? 'Paciente CMA' : 'Paciente Hospitalizado',
    firstFamilyName: 'Prueba',
    admissionDatetime: '2026-08-21T08:00:00-06:00',
    service: cma ? 'Área quirúrgica indiferenciada' : 'Área Médico Quirúrgica Indiferenciada',
    room: cma ? `CMA ${bedId}` : bedId,
    bed: cma ? `CMA${bedId}` : bedId,
  });
  const patient = (source: RayenEncounter, bedId: string): PatientData => ({
    ...EMPTY_PATIENT,
    bedId,
    patientName: `${source.firstGivenName} Prueba`,
    rut: source.run ?? '',
    clinicalEpisodeId: source.encounterId,
    handoffNote: `nota-${source.encounterId}`,
  });
  const fixture = (bedId: string, reversed = false) => {
    const cma = encounter(bedId, `CMA-${bedId}`, true);
    const hospital = encounter(bedId, `MQ-${bedId}`);
    const current: DailyRecord = {
      date: '2026-08-21',
      beds: { [bedId]: patient(cma, bedId), H2C1: patient(hospital, 'H2C1') },
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '',
    };
    const snapshot: RayenCensusSnapshot = {
      capturedAt: '2026-08-21T12:00:00-06:00',
      facilityId: 1342,
      encounters: reversed ? [hospital, cma] : [cma, hospital],
      isComplete: true,
    };
    return { cma, hospital, current, snapshot };
  };
  const context = () => {
    let id = 0;
    return {
      idFactory: () => `movement-${++id}`,
      now: new Date('2026-08-21T12:30:00-06:00'),
      actor: 'Nurse Test',
      syncRunId: 'run-equivalent-assignments',
    };
  };

  describe('CMA and hospital assignments with the same bed label', () => {
    it.each(EQUIVALENT_BEDS)(
      'keeps both %s episodes and their notes without a forced disposition',
      bedId => {
        for (const reversed of [false, true]) {
          const { cma, hospital, current, snapshot } = fixture(bedId, reversed);
          const diff = reconcileCensus(current, snapshot);
          expect(diff.conflicts).toEqual([]);
          expect(diff.bedOccupancyCollisions).toEqual([]);
          const result = applyCensusImportDiff(current, diff, context());
          expect(result.skipped).toEqual([]);
          expect(result.record.beds[`CMA_${bedId}`]).toMatchObject({
            clinicalEpisodeId: cma.encounterId,
            handoffNote: `nota-${cma.encounterId}`,
          });
          expect(result.record.beds[bedId]).toMatchObject({
            clinicalEpisodeId: hospital.encounterId,
            handoffNote: `nota-${hospital.encounterId}`,
          });
          expect(result.record.beds.H2C1).toEqual(createEmptyPatient('H2C1'));
          expect(result.record.discharges).toEqual([]);
          expect(result.record.transfers).toEqual([]);
          const repeated = reconcileCensus(result.record, snapshot);
          expect(repeated.moves).toEqual([]);
          expect(repeated.admissions).toEqual([]);
          expect(repeated.conflicts).toEqual([]);
        }
      }
    );

    it('does not use an unrelated blocked bed as a workaround', () => {
      const { current, snapshot } = fixture('R1');
      current.beds.H3C1 = {
        ...EMPTY_PATIENT,
        bedId: 'H3C1',
        isBlocked: true,
        blockedReason: 'Mantención',
      };
      const result = applyCensusImportDiff(current, reconcileCensus(current, snapshot), context());
      expect(result.record.beds.H3C1).toEqual(current.beds.H3C1);
      expect(result.record.beds.R1.clinicalEpisodeId).toBe('MQ-R1');
      expect(result.record.beds.CMA_R1.clinicalEpisodeId).toBe('CMA-R1');
    });

    it('collapses two source aliases of one episode instead of duplicating that patient', () => {
      const { current, snapshot } = fixture('R1');
      delete current.beds.H2C1;
      snapshot.encounters[1] = {
        ...snapshot.encounters[0],
        service: 'Área Médico Quirúrgica Indiferenciada',
        room: 'R1',
        bed: 'R1',
      };
      const diff = reconcileCensus(current, snapshot);
      const result = applyCensusImportDiff(current, diff, context());
      expect(diff.conflicts).toEqual([]);
      expect(
        Object.values(result.record.beds).filter(value => value.clinicalEpisodeId === 'CMA-R1')
      ).toHaveLength(1);
      expect(result.record.beds.R1.clinicalEpisodeId).toBe('CMA-R1');
    });

    it('excludes future episodes when synchronizing a historical census', () => {
      const { current, snapshot } = fixture('R1');
      current.date = '2026-08-20';
      delete current.beds.H2C1;
      const diff = reconcileCensus(current, snapshot, {
        reference: new Date('2026-08-21T12:00:00-06:00'),
      });
      expect(diff.bedOccupancyCollisions).toEqual([]);
      expect(diff.admissions.some(entry => entry.source?.encounterId === 'MQ-R1')).toBe(false);
      expect(diff.moves.some(entry => entry.source?.encounterId === 'MQ-R1')).toBe(false);
    });

    it('retains a real conflict between two hospital episodes in the same assignment', () => {
      const existing = encounter('NEO1', 'existing');
      const current = fixture('NEO1').current;
      current.beds = { NEO1: patient(existing, 'NEO1') };
      const incoming = encounter('NEO1', 'incoming');
      incoming.run = '333333333';
      const snapshot = { ...fixture('NEO1').snapshot, encounters: [existing, incoming] };
      const diff = reconcileCensus(current, snapshot);
      expect(diff.conflicts.length).toBeGreaterThan(0);
      const result = applyCensusImportDiff(current, diff, context());
      expect(result.record.beds.NEO1.clinicalEpisodeId).toBe('existing');
      expect(result.record.discharges).toEqual([]);
    });
  });
});

describe('equivalentSourceBedCollisionLegacy', () => {
  const fixture = () => {
    const encounters: RayenEncounter[] = ['CMA-R2', 'MQ-R2'].map((encounterId, index) => ({
      encounterId,
      run: index ? '222222222' : '111111111',
      firstGivenName: index ? 'Paciente Hospitalizado' : 'Paciente CMA',
      firstFamilyName: 'Prueba',
      admissionDatetime: '2026-08-21T08:00:00-06:00',
      service: index ? 'Área Médico Quirúrgica Indiferenciada' : 'Área quirúrgica indiferenciada',
      room: index ? 'R2' : 'CMA R2',
      bed: index ? 'R2' : 'CMAR2',
    }));
    const current: DailyRecord = {
      date: '2026-08-21',
      beds: Object.fromEntries(
        encounters.map((entry, index) => {
          const bedId = index ? 'H2C1' : 'R2';
          return [
            bedId,
            {
              ...EMPTY_PATIENT,
              bedId,
              patientName: `${entry.firstGivenName} Prueba`,
              rut: entry.run,
              admissionDate: '2026-08-21',
              admissionTime: '08:00',
              handoffNote: `nota-${index}`,
            },
          ];
        })
      ),
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '',
    };
    const snapshot: RayenCensusSnapshot = {
      capturedAt: '2026-08-21T12:00:00-06:00',
      facilityId: 1342,
      encounters,
      isComplete: true,
    };
    return { current, snapshot };
  };
  const apply = (current: DailyRecord, snapshot: RayenCensusSnapshot) =>
    applyCensusImportDiff(current, reconcileCensus(current, snapshot), {
      idFactory: () => 'movement-legacy',
      now: new Date('2026-08-21T12:30:00-06:00'),
      syncRunId: 'legacy-test',
    });

  describe('legacy occupants before CMA assignments were separated', () => {
    it('uses a matching complete admission stamp to keep both patients and their notes', () => {
      const { current, snapshot } = fixture();
      const result = apply(current, snapshot);
      expect(result.skipped).toEqual([]);
      expect(result.record.beds.CMA_R2).toMatchObject({
        clinicalEpisodeId: 'CMA-R2',
        handoffNote: 'nota-0',
      });
      expect(result.record.beds.R2).toMatchObject({
        clinicalEpisodeId: 'MQ-R2',
        handoffNote: 'nota-1',
      });
      expect(result.record.beds.H2C1).toEqual(createEmptyPatient('H2C1'));
      expect(result.record.discharges).toEqual([]);
    });

    it('does not repeat legacy moves or duplicate patients on the next sync', () => {
      const { current, snapshot } = fixture();
      const first = apply(current, snapshot);
      const diff = reconcileCensus(first.record, snapshot);
      expect(diff.moves).toEqual([]);
      expect(diff.admissions).toEqual([]);
      expect(diff.conflicts).toEqual([]);
      expect(Object.values(first.record.beds).filter(patient => patient.patientName)).toHaveLength(
        2
      );
    });

    it.each(['missing', 'different'] as const)(
      'keeps both existing occupants when the admission stamp is %s',
      kind => {
        const { current, snapshot } = fixture();
        current.beds.R2.admissionTime = kind === 'missing' ? '' : '09:00';
        const diff = reconcileCensus(current, snapshot);
        const result = apply(current, snapshot);
        expect(diff.conflicts.length).toBeGreaterThan(0);
        expect(result.record.beds.R2).toMatchObject({ rut: '111111111', handoffNote: 'nota-0' });
        expect(result.record.beds.H2C1).toMatchObject({ rut: '222222222', handoffNote: 'nota-1' });
        expect(result.record.beds.CMA_R2).toBeUndefined();
        expect(result.record.discharges).toEqual([]);
      }
    );
  });
});

describe('equivalentSourceBedCollisionUniqueness', () => {
  const placement = (
    clinicalEpisodeId: string,
    bedId: 'R1' | 'R2',
    isCma: boolean
  ): ActivePrincipalPlacement => ({
    encounter: { encounterId: clinicalEpisodeId } as never,
    mapped: {
      bedId,
      isCma,
      patient: {
        ...EMPTY_PATIENT,
        bedId,
        patientName: clinicalEpisodeId,
        clinicalEpisodeId,
      },
    } as never,
  });

  describe('equivalent source collision uniqueness', () => {
    it('never offers the same episode in two collision decisions', () => {
      const current: DailyRecord = {
        date: '2026-08-21',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
        activeExtraBeds: [],
        lastUpdated: '',
      };
      const result = extractEquivalentBedSourceCollisions(
        current,
        [
          placement('EP-REPEATED', 'R1', true),
          placement('EP-R1', 'R1', false),
          placement('EP-REPEATED', 'R2', true),
          placement('EP-R2', 'R2', false),
        ],
        () => undefined
      );

      expect(result.collisions).toHaveLength(0);
      expect(result.conflicts).toEqual([
        expect.objectContaining({ code: 'principal-bed-collision' }),
      ]);
      const candidateEpisodes = result.collisions.flatMap(collision =>
        collision.candidates.map(candidate => candidate.clinicalEpisodeId)
      );
      expect(candidateEpisodes).toHaveLength(new Set(candidateEpisodes).size);
      expect(result.remaining.map(item => item.encounter.encounterId)).not.toContain('EP-REPEATED');
    });
  });
});
