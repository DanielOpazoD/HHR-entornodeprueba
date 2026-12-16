import { describe, expect, it } from 'vitest';
import { resolveAdmissionDateAudit } from '@/domain/clinical-episode/admissionDatePolicy';
import { resolveAdmissionDateOptions } from '@/features/census/domain/admissionDateOptions';
import { resolveAdmissionTimePickerModel } from '@/features/census/domain/admissionTimeOptions';

describe('admission date and time options', () => {
  it.each([
    ['2026-02-13', '08:59', '2026-02-14'],
    ['2026-02-13', '09:00', '2026-02-13'],
    ['2026-02-15', '07:59', '2026-02-16'],
    ['2026-02-15', '08:00', '2026-02-15'],
  ])(
    'keeps the picker and admission audit aligned for %s at %s',
    (recordDate, admissionTime, expected) => {
      const audit = resolveAdmissionDateAudit({ recordDate, admissionTime });
      expect(audit.candidateDates).toEqual(
        resolveAdmissionDateOptions(recordDate).map(option => option.value)
      );
      expect(audit.suggestedAdmissionDate).toBe(expected);
    }
  );

  it('suggests the current clinical day window for suspicious admissions', () => {
    const audit = resolveAdmissionDateAudit({
      recordDate: '2026-03-10',
      admissionDate: '2024-01-01',
      admissionTime: '10:30',
    });

    expect(audit.isSuspicious).toBe(true);
    expect(audit.candidateDates).toEqual(['2026-03-09', '2026-03-10', '2026-03-11']);
    expect(audit.suggestedAdmissionDate).toBe('2026-03-10');
    expect(audit.message).toContain('ventana esperada');
  });

  it('accepts the next day for madrugada admissions', () => {
    const audit = resolveAdmissionDateAudit({
      recordDate: '2026-03-10',
      admissionDate: '2026-03-11',
      admissionTime: '02:15',
    });

    expect(audit.isSuspicious).toBe(false);
    expect(audit.suggestedAdmissionDate).toBe('2026-03-11');
  });

  it('returns the only allowed admission date options around the census tab date', () => {
    expect(resolveAdmissionDateOptions('2026-03-10')).toEqual([
      { value: '2026-03-09', label: '09-03-2026' },
      { value: '2026-03-10', label: '10-03-2026' },
      { value: '2026-03-11', label: '11-03-2026' },
    ]);
  });

  it('preserves an out-of-window value so it can be corrected visibly', () => {
    expect(resolveAdmissionDateOptions('2026-03-10', '2024-03-10')).toEqual([
      { value: '2024-03-10', label: '10-03-2024', isFallbackValue: true },
      { value: '2026-03-09', label: '09-03-2026' },
      { value: '2026-03-10', label: '10-03-2026' },
      { value: '2026-03-11', label: '11-03-2026' },
    ]);
  });

  it('orders time picker options from the current time backwards', () => {
    const model = resolveAdmissionTimePickerModel(
      // 17:36 on the hospital wall clock (Rapa Nui, UTC-5 in March).
      new Date('2026-03-10T17:36:00-05:00')
    );

    expect(model.hourOptions.slice(0, 5)).toEqual(['17', '16', '15', '14', '13']);
    expect(model.minuteOptions.slice(0, 5)).toEqual(['36', '35', '34', '33', '32']);
  });

  it('starts the time picker at the hospital hour, not the mainland device hour', () => {
    // 23:30 on a Santiago device is 21:30 in Rapa Nui.
    const model = resolveAdmissionTimePickerModel(new Date('2026-03-10T23:30:00-03:00'));

    expect(model.hourOptions[0]).toBe('21');
  });
});
