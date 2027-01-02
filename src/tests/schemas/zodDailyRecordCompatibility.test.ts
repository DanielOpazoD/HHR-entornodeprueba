import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { DailyRecordSchema as DailyRecordMiniSchema } from '@/schemas/zod/dailyRecord';
import { preprocess } from '@/schemas/zod/helpers';
import {
  DailyRecordSchema,
  hasStructuralRepairs,
  parseDailyRecordWithDefaults,
  parseDailyRecordWithDefaultsReport,
} from '@/schemas/zodSchemas';

describe('Handoff Checklist Synchronization Logic', () => {
  it('should include handoff checklist fields in DailyRecordSchema', () => {
    const rawData = {
      date: '2024-12-24',
      handoffDayChecklist: {
        escalaBraden: true,
        escalaRiesgoCaidas: false,
      },
      handoffNightChecklist: {
        estadistica: true,
        conteoNoControlados: true,
        conteoNoControladosProximaFecha: '2024-12-25',
      },
      handoffNovedadesDayShift: 'Test Day',
      handoffNovedadesNightShift: 'Test Night',
    };

    const parsed = DailyRecordSchema.parse(rawData);

    expect(parsed.handoffDayChecklist).toEqual({
      escalaBraden: true,
      escalaRiesgoCaidas: false,
    });
    expect(parsed.handoffNightChecklist?.conteoNoControlados).toBe(true);
    expect(parsed.handoffNovedadesDayShift).toBe('Test Day');
  });

  it('should recover handoff checklist fields in parseDailyRecordWithDefaults', () => {
    // Provide malformed data to force recovery logic
    const rawData = {
      date: '2024-12-24',
      beds: 'not-an-object', // This will fail strict parse
      handoffDayChecklist: { escalaBraden: true },
    };

    const parsed = parseDailyRecordWithDefaults(rawData, '2024-12-24');

    expect(parsed.handoffDayChecklist).toEqual({ escalaBraden: true });
    // The recovery logic should provide strings for novedades
    expect(typeof parsed.handoffNovedadesDayShift).toBe('string');
    expect(parsed.handoffNovedadesDayShift).toBe('');
  });
});

describe('zod daily record repair reports', () => {
  it('detects structural repairs in salvaged daily records', () => {
    const parsed = parseDailyRecordWithDefaultsReport(
      {
        date: '2026-03-04',
        beds: {
          R1: {
            patientName: 'Paciente Legacy',
            status: 'ESTADO_INVALIDO',
            clinicalEvents: [null],
          },
        },
      },
      '2026-03-04'
    );

    expect(hasStructuralRepairs(parsed.report)).toBe(true);
  });

  it('does not mark clean records as repaired', () => {
    const parsed = parseDailyRecordWithDefaultsReport(
      { date: '2026-03-04', beds: {}, nurses: ['', ''] },
      '2026-03-04'
    );

    expect(hasStructuralRepairs(parsed.report)).toBe(false);
  });
});

describe('Zod security upgrade', () => {
  it('rejects an oversized constrained array before validating its elements', () => {
    const inspectElement = vi.fn((value: unknown) => value);
    const schema = z.array(preprocess(inspectElement, z.string())).check(z.maxLength(2));
    const result = schema.safeParse(Array.from({ length: 5_000 }, () => 0));

    expect(result.success).toBe(false);
    if (result.success) throw new Error('Oversized input was accepted');
    expect(result.error.issues).toEqual([expect.objectContaining({ code: 'too_big', maximum: 2 })]);
    expect(inspectElement).not.toHaveBeenCalled();
  });

  it('rejects an oversized constrained set before validating its elements', () => {
    const inspectElement = vi.fn((value: unknown) => value);
    const schema = z.set(preprocess(inspectElement, z.string())).check(z.maxSize(2));
    const result = schema.safeParse(new Set(Array.from({ length: 5_000 }, (_, index) => index)));

    expect(result.success).toBe(false);
    if (result.success) throw new Error('Oversized input was accepted');
    expect(result.error.issues).toEqual([expect.objectContaining({ code: 'too_big', maximum: 2 })]);
    expect(inspectElement).not.toHaveBeenCalled();
  });

  it('keeps legacy defaults and absent episode fields while parsing a minimal stored day', () => {
    const record = DailyRecordMiniSchema.parse({
      date: '2026-10-24',
      lastUpdated: '2026-10-24T10:00:00Z',
      beds: { R1: { bedId: 'R1', patientName: 'Synthetic patient' } },
    });

    expect(record.beds.R1).toMatchObject({ bedMode: 'Cama', hasWristband: true, isBlocked: false });
    expect(record.discharges).toEqual([]);
    expect(record.nursesDayShift).toEqual(['', '']);
    expect(record.handoffDayChecklist).toEqual({});
    expect(record).not.toHaveProperty('clinicalDerivedLayout');
    expect(record.beds.R1).not.toHaveProperty('clinicalSyncCheckpoint');
    expect(record.beds.R1).not.toHaveProperty('vitalSignsHistory');
  });
});
