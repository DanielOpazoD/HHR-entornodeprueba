import { describe, expect, it } from 'vitest';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  buildCudyrPrintMetrics,
  resolveHandoffCudyrPrintDisplay,
} from '@/features/handoff/components/handoffCudyrPrintSupport';

describe('handoffCudyrPrintSupport', () => {
  it('builds print metrics from the same eligible summary used by CUDYR', () => {
    const record = DataFactory.createMockDailyRecord('2026-04-12', {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Elegible',
          admissionDate: '2026-04-11',
          admissionTime: '18:00',
          cudyr: DataFactory.createMockCudyr({ changeClothes: 1 }),
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: 'Bloqueado',
          admissionDate: '2026-04-12',
          admissionTime: '23:30',
          cudyr: DataFactory.createMockCudyr({ changeClothes: 3, vitalSigns: 3 }),
        }),
      } as never,
    });

    const metrics = buildCudyrPrintMetrics(record);

    expect(metrics.occupied).toBe(1);
    expect(metrics.categorized).toBe(1);
    expect(metrics.index).toBe(100);
  });

  it('suppresses score and category display for blocked night-shift admissions', () => {
    const display = resolveHandoffCudyrPrintDisplay('2026-04-12', {
      patientName: 'Bloqueado',
      admissionDate: '2026-04-12',
      admissionTime: '23:30',
      cudyr: DataFactory.createMockCudyr({ changeClothes: 3, vitalSigns: 3 }),
    });

    expect(display.isEligible).toBe(false);
    expect(display.visibleScores).toBeUndefined();
    expect(display.categorization.finalCat).toBe('');
  });

  it('shows an official imported category in the night-shift CUDYR section', () => {
    const display = resolveHandoffCudyrPrintDisplay('2026-07-15', {
      patientName: 'Categorizado en Eloísa',
      admissionDate: '2026-07-14',
      admissionTime: '18:00',
      evaluationScores: { cudyr: { category: 'C1', recordedDate: '2026-07-15' } },
    });

    expect(display.isEligible).toBe(true);
    expect(display.categorization).toMatchObject({ finalCat: 'C1', isCategorized: true });
    expect(display.visibleScores).toBeUndefined();
  });

  it('ignores an imported category owned by another night shift', () => {
    const display = resolveHandoffCudyrPrintDisplay('2026-07-15', {
      patientName: 'Registro desfasado',
      admissionDate: '2026-07-14',
      admissionTime: '18:00',
      evaluationScores: { cudyr: { category: 'C1', recordedDate: '2026-07-16' } },
    });

    expect(display.categorization.isCategorized).toBe(false);
  });

  it('preserves a valid imported result for an excluded patient without showing manual scores', () => {
    const display = resolveHandoffCudyrPrintDisplay('2026-04-12', {
      patientName: 'Sintético excluido',
      admissionDate: '2026-04-12',
      admissionTime: '23:30',
      evaluationScores: { cudyr: { category: ' c1 ', recordedDate: '2026-04-12' } },
      cudyr: DataFactory.createMockCudyr({ changeClothes: 3 }),
    });
    expect(display.isEligible).toBe(false);
    expect(display.hasValidImportedCudyr).toBe(true);
    expect(display.visibleScores).toBeUndefined();
    expect(display.categorization).toMatchObject({ finalCat: 'C1', isCategorized: true });
  });

  it.each([
    { category: 'C1', recordedDate: '2026-04-13' },
    { category: 'E4', recordedDate: '2026-04-12' },
    { category: '', recordedDate: '2026-04-12' },
  ])(
    'does not preserve an invalid or other-shift imported result for an excluded patient: %j',
    cudyr => {
      const display = resolveHandoffCudyrPrintDisplay('2026-04-12', {
        patientName: 'Sintético excluido',
        admissionDate: '2026-04-12',
        admissionTime: '23:30',
        evaluationScores: { cudyr },
      });
      expect(display.isEligible).toBe(false);
      expect(display.hasValidImportedCudyr).toBe(false);
      expect(display.categorization.isCategorized).toBe(false);
    }
  );

  it('marks clinical cribs, cuna-mode beds, CMA, and UEA placements as excluded while keeping valid imported results visible', () => {
    const base = {
      patientName: 'Paciente Excluido',
      admissionDate: '2026-04-11',
      admissionTime: '10:00',
      cudyr: DataFactory.createMockCudyr({ changeClothes: 2 }),
    };

    const crib = resolveHandoffCudyrPrintDisplay('2026-04-12', base, {
      bedId: 'R1',
      isClinicalCrib: true,
    });
    const cunaMode = resolveHandoffCudyrPrintDisplay('2026-04-12', {
      ...base,
      bedMode: 'Cuna',
    });
    const cma = resolveHandoffCudyrPrintDisplay('2026-04-12', {
      ...base,
      location: 'CMA',
    });
    const uea = resolveHandoffCudyrPrintDisplay('2026-04-12', {
      ...base,
      location: 'BOX1',
      evaluationScores: { cudyr: { category: 'B2', recordedDate: '2026-04-12' } },
    });

    expect(crib.isEligible).toBe(false);
    expect(crib.visibleScores).toBeUndefined();
    expect(cunaMode.isEligible).toBe(false);
    expect(cma.isEligible).toBe(false);
    expect(uea.isEligible).toBe(false);
    expect(uea.hasValidImportedCudyr).toBe(true);
    expect(uea.categorization.finalCat).toBe('B2');
  });
});
