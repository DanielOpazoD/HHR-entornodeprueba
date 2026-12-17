import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { describe, expect, it } from 'vitest';
import { EMPTY_PATIENT } from '@/constants/patient';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import {
  createEmptyCensusImportDiff,
  withCensusSummary,
} from '@/features/rayen-import/domain/censusImportDiffFactory';
import type {
  DischargeEntry,
  CensusImportDiff,
} from '@/features/rayen-import/contracts/censusImportDiff';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';

const encounter = (encounterId: string, run: string, bed: string): RayenEncounter => ({
  encounterId,
  run,
  firstGivenName: encounterId,
  firstFamilyName: 'Paciente',
  admissionDatetime: '2026-08-21T08:00:00-06:00',
  service: 'Área Médico Quirúrgica Indiferenciada',
  room: bed,
  bed,
});

const patient = (bedId: string, source: RayenEncounter): PatientData => ({
  ...EMPTY_PATIENT,
  bedId,
  patientName: `${source.encounterId} Paciente`,
  rut: source.run ?? '',
  clinicalEpisodeId: source.encounterId,
  admissionDate: '2026-08-21',
  admissionTime: '08:00',
});

function scenario(turnover = false) {
  const selectedSource = encounter('CMA-R1', '11.111.111-1', 'R1');
  const otherSource = encounter('MQ-R1', '22.222.222-2', 'H2C1');
  const selected = patient(turnover ? 'R4' : 'R1', selectedSource);
  const other = patient('H2C1', otherSource);
  const current: DailyRecord = {
    date: '2026-08-21',
    beds: { [selected.bedId]: selected, H2C1: other },
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: '',
  };
  const diff: CensusImportDiff = {
    ...createEmptyCensusImportDiff(true),
    bedOccupancyCollisions: [
      {
        id: 'collision-R1',
        bedId: 'R1',
        candidates: [
          {
            clinicalEpisodeId: 'CMA-R1',
            sourceKind: 'cma',
            patient: selected,
            source: selectedSource,
            currentBedId: selected.bedId,
          },
          {
            clinicalEpisodeId: 'MQ-R1',
            sourceKind: 'medical-surgical',
            patient: other,
            source: otherSource,
            currentBedId: 'H2C1',
          },
        ],
        availableAlternativeBedIds: turnover ? [] : ['H3C1'],
      },
    ],
    bedOccupancyCollisionResolutions: [
      {
        collisionId: 'collision-R1',
        selectedEpisodeId: 'CMA-R1',
        otherDisposition: turnover ? { kind: 'remove' } : { kind: 'move', targetBedId: 'H3C1' },
      },
    ],
  };
  const apply = () =>
    applyCensusImportDiff(current, withCensusSummary(diff), {
      idFactory: () => 'movement-1',
      now: new Date('2026-08-21T12:30:00-06:00'),
      actor: 'Nurse Test',
      syncRunId: 'run-collision',
    });
  return { current, diff, apply };
}

const blocker = (bed: string) => patient(bed, encounter('BLOCKING', '33.333.333-3', bed));

const discharge = ({
  bedId,
  rut,
  patientName,
  clinicalEpisodeId,
  admissionDate,
  admissionTime,
}: PatientData): DischargeEntry => ({
  bedId,
  rut,
  patientName,
  kind: 'alta',
  status: 'Vivo',
  reason: 'administrative-discharge',
  encounterId: clinicalEpisodeId,
  expectedOccupant: clinicalEpisodeId
    ? { clinicalEpisodeId, rut }
    : { rut, admissionDate, admissionTime },
});

describe('reviewed collision and discharge precedence', () => {
  it('does not let stale discharge evidence remove the reviewed retained episode', () => {
    const { current, diff, apply } = scenario();
    current.beds.R1 = { ...current.beds.R1!, clinicalEpisodeId: undefined };
    diff.discharges.push(discharge(current.beds.R1), discharge(current.beds.H2C1!));
    const result = apply();
    expect(result.record.beds.R1.clinicalEpisodeId).toBe('CMA-R1');
    expect(result.record.beds.H3C1.clinicalEpisodeId).toBe('MQ-R1');
    expect(result.record.discharges).toHaveLength(0);
    expect(result.skipped).toHaveLength(0);
  });
  it('applies valid discharge evidence when the reviewed collision can no longer be applied', () => {
    const { current, diff, apply } = scenario();
    current.beds.H3C1 = blocker('H3C1');
    diff.discharges.push(discharge(current.beds.R1!));
    const result = apply();
    expect(result.record.beds.R1).toEqual(createEmptyPatient('R1'));
    expect(result.record.beds.H2C1.clinicalEpisodeId).toBe('MQ-R1');
    expect(result.record.beds.H3C1.clinicalEpisodeId).toBe('BLOCKING');
    expect(result.record.discharges).toHaveLength(1);
    expect(result.skipped).toEqual([
      expect.objectContaining({ kind: 'bed-collision', bedId: 'R1' }),
    ]);
  });
  it('vacates an unrelated reviewed discharge before placing the collision winner', () => {
    const { current, diff, apply } = scenario(true);
    current.beds.R1 = blocker('R1');
    diff.discharges.push({ ...discharge(current.beds.R1), correctedDay: current.date });
    const result = apply();
    expect(result.record.beds.R1.clinicalEpisodeId).toBe('CMA-R1');
    expect(result.record.beds.R4).toEqual(createEmptyPatient('R4'));
    expect(result.record.beds.H2C1).toEqual(createEmptyPatient('H2C1'));
    expect(result.record.discharges).toEqual([
      expect.objectContaining({ clinicalEpisodeId: 'BLOCKING' }),
    ]);
    expect(result.applied).toEqual({ admissions: 0, updates: 0, moves: 1, discharges: 1 });
    expect(result.skipped).toEqual([]);
  });

  it.each([
    'duplicada',
    'destino no ofrecido',
    'episodio en cuna',
    'destino bloqueado',
    'sin nombre',
  ])('rechaza la distribución completa sin dejar constancia si es inválida (%s)', problem => {
    const { current, diff, apply } = scenario();
    const resolutions = diff.bedOccupancyCollisionResolutions!;
    if (problem === 'duplicada') resolutions.push(resolutions[0]!);
    if (problem === 'destino no ofrecido')
      resolutions[0]!.otherDisposition = { kind: 'move', targetBedId: 'R4' };
    if (problem === 'episodio en cuna')
      current.beds.R4 = { ...blocker('R4'), clinicalCrib: current.beds.H2C1 };
    if (problem === 'destino bloqueado')
      current.beds.H3C1 = { ...createEmptyPatient('H3C1'), isBlocked: true };
    if (problem === 'sin nombre') current.beds.H3C1 = { ...blocker('H3C1'), patientName: '' };
    const { record, applied, skipped } = apply();
    expect(record.beds).toEqual(current.beds);
    expect(record.rayenBedCollisionResolutions ?? []).toEqual([]);
    expect(applied).toEqual({ admissions: 0, updates: 0, moves: 0, discharges: 0 });
    expect(skipped).toContainEqual(expect.objectContaining({ kind: 'bed-collision' }));
  });

  it('si la segunda cama se ocupó mientras se revisaba, tampoco mueve la primera pareja', () => {
    const { current, diff, apply } = scenario();
    const candidate = (id: string) => {
      const source = encounter(id, '', 'R4');
      return { clinicalEpisodeId: id, source, patient: patient('R4', source) };
    };
    diff.bedOccupancyCollisions!.push({
      id: 'collision-R4',
      bedId: 'R4',
      candidates: [
        { ...candidate('CMA-R4'), sourceKind: 'cma' },
        { ...candidate('MQ-R4'), sourceKind: 'medical-surgical' },
      ],
      availableAlternativeBedIds: [],
    });
    diff.bedOccupancyCollisionResolutions!.push({
      collisionId: 'collision-R4',
      selectedEpisodeId: 'CMA-R4',
      otherDisposition: { kind: 'remove' },
    });
    current.beds.R4 = blocker('R4');
    const { record, skipped } = apply();
    expect(record.beds).toEqual(current.beds);
    expect(record.rayenBedCollisionResolutions ?? []).toEqual([]);
    expect(skipped.map(s => s.bedId)).toEqual(['R1', 'R4']);
  });

  it('no registra en el día actual un egreso anterior ni borra al nuevo ocupante', () => {
    const { current, diff, apply } = scenario(true);
    current.beds.R1 = blocker('R1');
    diff.discharges.push({
      ...discharge(current.beds.R1),
      correctedDay: '2026-08-20',
      historicalMovementRecorded: true,
    });
    const { record, skipped } = apply();
    expect(record.beds.R1.clinicalEpisodeId).toBe('CMA-R1');
    expect(record.discharges).toEqual([]);
    expect(skipped).toEqual([]);
  });

  it('conserva el traslado independiente sin convertirlo en alta', () => {
    const { current, diff, apply } = scenario(true);
    current.beds.R1 = blocker('R1');
    diff.discharges.push({ ...discharge(current.beds.R1), kind: 'traslado' });
    const { record, skipped } = apply();
    expect(record.transfers).toEqual([expect.objectContaining({ clinicalEpisodeId: 'BLOCKING' })]);
    expect(record.transfers[0]?.movementProvenance?.source).toBe('gestion_camas');
    expect(record.discharges).toEqual([]);
    expect(record.beds.R4).toEqual(createEmptyPatient('R4'));
    expect(record.beds.R1.clinicalEpisodeId).toBe('CMA-R1');
    expect(record.beds.H2C1).toEqual(createEmptyPatient('H2C1'));
    expect(skipped).toEqual([]);
  });
});
