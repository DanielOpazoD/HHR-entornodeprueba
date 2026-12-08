import { describe, expect, it } from 'vitest';
import {
  CUDYR_SCORE_FIELDS,
  finalizeCudyrCompletion,
  isCudyrScoreComplete,
  resolveCudyrRecordCompletion,
} from '@/domain/cudyr/cudyrCompletion';
import type { CudyrScore } from '@/types/domain/cudyr';
import type { DailyRecordCudyrState } from '@/types/domain/dailyRecordSlices';
import type { PatientData } from '@/types/domain/patient';
import { DataFactory } from '../../factories/DataFactory';

const completeScore = Object.fromEntries(
  CUDYR_SCORE_FIELDS.map(field => [field, 0])
) as unknown as CudyrScore;

const createEligiblePatient = (overrides: Partial<PatientData> = {}): PatientData =>
  DataFactory.createMockPatient('R1', {
    patientName: 'Paciente CUDYR',
    admissionDate: '2026-07-15',
    admissionTime: '10:00',
    ...overrides,
  });

describe('CUDYR night-shift completion policy', () => {
  it('requires every score field while accepting a clinically valid zero', () => {
    expect(isCudyrScoreComplete(completeScore)).toBe(true);
    expect(isCudyrScoreComplete({ ...completeScore, airway: 3 })).toBe(true);
    expect(isCudyrScoreComplete({ changeClothes: 1 })).toBe(false);
  });

  it('excludes clinical cribs, cuna-mode beds, CMA, and UEA beds from CUDYR closure eligibility', () => {
    const record: DailyRecordCudyrState = {
      date: '2026-07-16',
      activeExtraBeds: [],
      beds: {
        R1: createEligiblePatient({
          bedId: 'R1',
          cudyr: completeScore,
          clinicalCrib: createEligiblePatient({
            bedId: 'R1-crib',
            patientName: 'Recién nacido en cuna',
            cudyr: undefined,
          }),
        }),
        R2: createEligiblePatient({
          bedId: 'R2',
          patientName: 'Paciente pendiente',
          cudyr: undefined,
        }),
        H1C1: createEligiblePatient({
          bedId: 'H1C1',
          bedMode: 'Cuna',
          patientName: 'RN en modo cuna',
          cudyr: undefined,
        }),
        H1C2: createEligiblePatient({
          bedId: 'H1C2',
          location: 'CMA',
          patientName: 'Paciente CMA',
          cudyr: undefined,
        }),
        H2C1: createEligiblePatient({
          bedId: 'H2C1',
          location: 'BOX1',
          patientName: 'Paciente UEA',
          cudyr: undefined,
        }),
      },
    };

    expect(resolveCudyrRecordCompletion(record)).toEqual({
      eligibleCount: 2,
      completedCount: 1,
      isComplete: false,
    });

    record.beds.R2 = { ...record.beds.R2, cudyr: completeScore };
    expect(resolveCudyrRecordCompletion(record)).toEqual({
      eligibleCount: 2,
      completedCount: 2,
      isComplete: true,
    });
  });

  it('counts an eligible patient with a valid imported Eloísa CUDYR for the shift as complete', () => {
    const record: DailyRecordCudyrState = {
      date: '2026-07-16',
      activeExtraBeds: [],
      beds: {
        R1: createEligiblePatient({
          bedId: 'R1',
          cudyr: undefined,
          evaluationScores: {
            cudyr: {
              category: 'B2',
              recordedDate: '2026-07-16',
              source: 'Eloísa · Gestión de Camas',
            },
          },
        }),
      },
    };

    expect(resolveCudyrRecordCompletion(record)).toEqual({
      eligibleCount: 1,
      completedCount: 1,
      isComplete: true,
    });
  });

  it('normalizes every new closure owner to the record receiving the scores', () => {
    const record = DataFactory.createMockDailyRecord('2026-07-16', {
      cudyrLocked: true,
      cudyrShiftDate: '2026-07-17',
      cudyrUpdatedAt: '2026-07-17T15:00:00.000Z',
      cudyrUpdatedBy: 'Enfermera Día',
      cudyrUpdatedById: 'nurse-day',
      cudyrCompletedBy: 'Responsable obsoleto',
    });
    record.beds.R1 = createEligiblePatient({ cudyr: completeScore });

    expect(finalizeCudyrCompletion(record, { normalizeIntroducedLock: true })).toMatchObject({
      cudyrShiftDate: '2026-07-16',
      cudyrCompletedBy: 'Enfermera Día',
      cudyrLockedBy: 'nurse-day',
    });
  });
});
