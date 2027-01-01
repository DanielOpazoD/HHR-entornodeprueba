import { describe, it, expect } from 'vitest';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { DailyRecordSchema } from '@/schemas/zod/dailyRecord';
import { DataFactory } from '@/tests/factories/DataFactory';
import { recoveryCases, occupancyKey } from '@/features/rayen-import/domain/rayenRecoveryCases';
import { movementPatch } from '@/features/rayen-import/workflow/movementReview';
import type { PatientData } from '@/types/domain/patient';
import type { RecoveryCase } from '@/features/rayen-import/domain/rayenRecoveryCases';

const day = '2026-12-14';
const at = day + 'T18:00:00Z';
const receipt = (item: RecoveryCase) => ({
  episode: item.episode,
  day,
  at,
  actorId: 'first',
  by: 'Primer turno',
  runId: item.runId,
  evidence: item.evidence,
});

function changeBed(report: boolean) {
  const patient = {
    ...createEmptyPatient('R1'),
    patientName: 'Demo',
    clinicalEpisodeId: 'one',
    admissionDate: day,
    devices: ['VVP'],
  };
  const key = occupancyKey(patient);
  const coverage = {
    total: 1,
    completed: 0,
    errors: 1,
    sourceErrors: 1,
    completedAt: at,
    issues: [
      {
        bedId: 'R1',
        source: 'devices' as const,
        reason: 'source_timeout' as const,
        diagnostic: { clinicalEpisodeId: 'one', bedId: 'R1', censusDate: day },
      },
    ],
  };
  const record = DataFactory.createMockDailyRecord(day, {
    beds: { R1: patient, R2: createEmptyPatient('R2') },
    rayenSync: { at, by: 'Demo', runId: 'sync', status: 'partial', coverage },
    rayenSyncHistory: [
      {
        id: 'sync',
        sourceDate: day,
        startedAt: at,
        status: 'partial',
        by: 'Demo',
        coverage,
        structuralReview: {
          historicalCorrectionsPending: false,
          historicalCorrectionsRequireFreshCapture: false,
          isolatedConflicts: 1,
          issues: [{ bedId: 'R1', reason: 'principal-bed-collision', occupancyKey: key }],
          movementChecks: [{ bedId: 'R1', occupancyKey: key }],
        },
      },
    ],
  });
  const review = record.rayenSyncHistory![0]!.structuralReview!;
  if (report)
    review.issues!.push({
      bedId: 'R1',
      reason: 'unverified-report-row',
      occupancyKey: key,
      diagnostic: { sourceTimestamp: at },
    });
  const cases = recoveryCases(record);
  expect(cases.map(c => c.kind)).toEqual(['devices', 'bed', 'discharge']);
  const item = cases.find(c => c.kind === 'bed')!;
  const patch = movementPatch(record, item, 'R2', receipt(item));
  record.beds.R1 = patch['beds.R1'] as PatientData;
  record.beds.R2 = patch['beds.R2'] as PatientData;
  return DailyRecordSchema.parse(JSON.parse(JSON.stringify(record)));
}

describe('Resolver across shifts', () => {
  it.each([true, false])(
    'preserves independent questions after a reviewed move and reload (report %s)',
    report => {
      const record = changeBed(report);
      record.beds.R1 = {
        ...createEmptyPatient('R1'),
        patientName: 'Otro',
        clinicalEpisodeId: 'two',
      };
      const pending = recoveryCases(record);
      expect(pending.map(({ kind, bed, episode }) => [kind, bed, episode])).toEqual([
        ['devices', 'R2', 'one'],
        ['discharge', 'R2', 'one'],
      ]);
      const exit = pending.find(c => c.kind === 'discharge')!;
      record.beds.R2!.dischargeReview = {
        ...receipt(exit),
        actorId: 'second',
        answer: 'hospitalized',
      };
      expect(recoveryCases(record).map(c => c.kind)).toEqual(['devices']);
      expect(record.beds.R2?.bedReview?.actorId).toEqual('first');
    }
  );
  it('still asks about devices if the next shift corrects the location again while confirming hospitalization', () => {
    const record = changeBed(true);
    record.beds.R3 = createEmptyPatient('R3');
    const exit = recoveryCases(record).find(c => c.kind === 'discharge')!;
    const patch = movementPatch(record, exit, 'R3', { ...receipt(exit), actorId: 'second' });
    record.beds.R2 = patch['beds.R2'] as PatientData;
    record.beds.R3 = patch['beds.R3'] as PatientData;
    expect(recoveryCases(record).map(c => [c.kind, c.bed])).toEqual([['devices', 'R3']]);
  });
  it('does not infer a move from a name, a different run or a different episode', () => {
    const record = changeBed(true);
    const patient = record.beds.R2!;
    const review = patient.bedReview!;
    for (const invalid of [
      undefined,
      { ...review, episode: 'two' },
      { ...review, day: '2026-12-13' },
      { ...review, runId: 'other' },
      { ...review, confirmedBedId: 'R3' },
      { ...review, fromBedId: 'R4' },
    ]) {
      patient.bedReview = invalid;
      expect(recoveryCases(record)).toEqual([]);
    }
    patient.bedReview = review;
    record.beds.R3 = { ...patient, bedId: 'R3' };
    expect(recoveryCases(record)).toEqual([]);
  });
});
