import { describe, expect, it } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { buildRayenStructuralPersistenceBase } from '@/features/rayen-import/workflow/rayenStructuralPersistenceBase';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';

const patient = (bedId: string, note?: string): PatientData =>
  ({
    bedId,
    patientName: 'Paciente sanitizado',
    rut: 'ID-SANITIZADO',
    age: '40',
    pathology: 'Diagnóstico sanitizado',
    specialty: 'Medicina Interna',
    status: 'Estable',
    admissionDate: '2026-08-17',
    clinicalEpisodeId: 'episode-move-r4-r1',
    medicalHandoffNote: note,
    isBlocked: false,
    bedMode: 'Cama',
    hasCompanionCrib: false,
    hasWristband: true,
    devices: [],
    surgicalComplication: false,
    isUPC: false,
  }) as PatientData;

const record = (beds: DailyRecord['beds'], lastUpdated: string): DailyRecord => ({
  date: '2026-08-17',
  beds,
  discharges: [],
  transfers: [],
  cma: [],
  activeExtraBeds: [],
  lastUpdated,
});

const emptyDiff: CensusImportDiff = {
  admissions: [],
  updates: [],
  moves: [],
  discharges: [],
  pendingAdministrativeDischarges: [],
  conflicts: [],
  unchangedCount: 0,
  summary: {
    admissions: 0,
    updates: 0,
    moves: 0,
    discharges: 0,
    pendingAdministrativeDischarges: 0,
    conflicts: 0,
    unchanged: 0,
  },
};

describe('buildRayenStructuralPersistenceBase', () => {
  it.each([
    ['without a local record', null],
    ['with a local record', record({}, '2026-08-17T20:01:00.000Z')],
  ])('rejects duplicate authoritative episodes %s', (_label, local) => {
    const duplicated = patient('R4');
    const authoritative = record(
      { R4: duplicated, R1: { ...duplicated, bedId: 'R1' } },
      '2026-08-17T20:00:00.000Z'
    );

    expect(() => buildRayenStructuralPersistenceBase(authoritative, local, emptyDiff)).toThrow(
      'El censo autoritativo contiene el episodio episode-move-r4-r1 en R4 y R1'
    );
  });

  it('always returns the authoritative remote record directly without merging local state', () => {
    const authoritativePatient = { ...patient('R1'), medicalHandoffNote: 'Nota confirmada' };
    const authoritative = record({ R1: authoritativePatient }, '2026-08-17T20:01:00.000Z');
    const staleLocal = record(
      { R4: patient('R4', 'Nota local obsoleta') },
      '2026-08-17T20:00:00.000Z'
    );

    const base = buildRayenStructuralPersistenceBase(authoritative, staleLocal, emptyDiff);

    expect(base).toBe(authoritative);
    expect(base.beds.R4).toBeUndefined();
    expect(base.beds.R1?.medicalHandoffNote).toBe('Nota confirmada');
  });
});
