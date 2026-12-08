import { describe, expect, it } from 'vitest';
import {
  applyCensusImportDiff,
  type ApplyContext,
} from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { DailyRecordSchema } from '@/schemas/zod/dailyRecord';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';

// Past dates so no future-date business rule can interfere with the structural check.
const REFERENCE = new Date('2020-06-01T12:00:00-06:00');
const NOW = new Date(2020, 5, 1, 15, 30, 0);

const makeCtx = (): ApplyContext => {
  let n = 0;
  return { idFactory: () => `id-${++n}`, now: NOW, syncRunId: 'validity-run' };
};

const makeRecord = (beds: Record<string, PatientData>): DailyRecord => ({
  date: '2020-06-01',
  beds,
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: '2020-06-01T08:00:00.000Z',
  dateTimestamp: new Date(2020, 5, 1).getTime(),
  activeExtraBeds: [],
});

const enc = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
  encounterId: 'E1',
  run: '100001314',
  firstGivenName: 'Ana',
  firstFamilyName: 'Perez',
  birthDate: '1980-01-01',
  service: 'Área Médico Quirúrgica Indiferenciada',
  room: 'H1',
  bed: 'C2',
  admissionDatetime: '2020-05-01T10:00:00-06:00',
  diagnosis: 'Neumonía',
  ...overrides,
});

const seedBed = (encounter: RayenEncounter): [string, PatientData] => {
  const { patient, bedId } = rayenToPatientData(encounter, REFERENCE);
  return [bedId ?? '', patient];
};

describe('produced DailyRecord validity (fix #2)', () => {
  it('a record produced by apply passes the HHR Zod schema and keeps dateTimestamp', () => {
    // Current census: patient A (general) + patient B (CMA bed R1).
    const encA = enc();
    const encB = enc({
      encounterId: 'ECMA',
      run: '10001226',
      firstGivenName: 'Ines',
      firstFamilyName: 'Leiva',
      service: 'Área quirúrgica indiferenciada',
      room: 'CMA R1',
      bed: 'CMAR1',
    });
    const [bedA, patA] = seedBed(encA);
    const [bedB, patB] = seedBed(encB);
    const current = makeRecord({ [bedA]: patA, [bedB]: patB });

    // Snapshot (complete): new admission C; B has a medical discharge (kept in bed,
    // pending administrative confirmation); A is absent from Ficha Médico. Only the
    // Gestión de Camas report below is allowed to vacate A's bed.
    const snapshot: RayenCensusSnapshot = {
      capturedAt: '2020-06-01T20:00:00-06:00',
      facilityId: 1342,
      isComplete: true,
      encounters: [
        enc({
          encounterId: 'C',
          run: '56333576',
          firstGivenName: 'Carlos',
          firstFamilyName: 'Vasquez',
          room: 'H2',
          bed: 'C1',
        }),
        { ...encB, hasMedicalDischarge: true },
      ],
    };

    const planned = planRayenCensusImport({ current, snapshot, reference: REFERENCE }).diff;
    const diff = applyEgresoReport(
      planned,
      [
        {
          run: encA.run,
          patientName: 'ANA PEREZ',
          bedLabel: bedA,
          servicio: encA.service ?? '',
          edad: '40',
          destino: 'Domicilio',
          motivo: 'Alta hospitalaria',
          fechaEgreso: '01-06-2020  15:30',
        },
      ],
      current
    );
    const { record, applied } = applyCensusImportDiff(current, diff, makeCtx());

    // Sanity on the scenario: C admitted, A administratively discharged, B kept in bed.
    expect(applied.admissions).toBe(1);
    expect(applied.discharges).toBe(1);
    expect(diff.summary.pendingAdministrativeDischarges).toBe(1);
    expect(record.discharges).toHaveLength(1);
    expect(record.beds[bedB]?.patientName).toBe(patB.patientName);

    // The real gate: the produced record must satisfy the HHR's own Zod schema.
    const result = DailyRecordSchema.safeParse(record);
    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.success).toBe(true);

    // Firestore rule precondition must survive the transformation.
    expect(record.dateTimestamp).toBe(current.dateTimestamp);
  });
});
