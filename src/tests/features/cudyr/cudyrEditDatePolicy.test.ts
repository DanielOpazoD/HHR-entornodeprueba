import { describe, expect, it, vi } from 'vitest';
import { canEditCudyrForDate } from '@/shared/access/operationalAccessPolicy';
import { resolveCurrentClinicalDay } from '@/utils/clinicalDayUtils';

describe('canEditCudyrForDate', () => {
  it('allows nurse hospital to edit the current day', () => {
    expect(
      canEditCudyrForDate({
        role: 'nurse_hospital',
        readOnly: false,
        recordDate: '2026-04-12',
        todayISO: '2026-04-12',
      })
    ).toBe(true);
  });

  it('allows nurse hospital to edit the previous day', () => {
    expect(
      canEditCudyrForDate({
        role: 'nurse_hospital',
        readOnly: false,
        recordDate: '2026-04-11',
        todayISO: '2026-04-12',
      })
    ).toBe(true);
  });

  it('blocks nurse hospital from editing records older than X - 1', () => {
    expect(
      canEditCudyrForDate({
        role: 'nurse_hospital',
        readOnly: false,
        recordDate: '2026-04-10',
        todayISO: '2026-04-12',
      })
    ).toBe(false);
  });

  it('blocks non-admin editors from editing records older than X - 1', () => {
    expect(
      canEditCudyrForDate({
        role: 'editor',
        readOnly: false,
        recordDate: '2026-04-10',
        todayISO: '2026-04-12',
      })
    ).toBe(false);
  });

  it('allows admin to edit historical CUDYR records within the active 60-day window', () => {
    expect(
      canEditCudyrForDate({
        role: 'admin',
        readOnly: false,
        recordDate: '2026-04-01',
        todayISO: '2026-04-12',
      })
    ).toBe(true);
  });

  it('blocks admin from editing frozen historical CUDYR records (>60d / before 2026-11-15)', () => {
    expect(
      canEditCudyrForDate({
        role: 'admin',
        readOnly: false,
        recordDate: '2026-11-14',
        todayISO: '2027-01-02',
      })
    ).toBe(false);
    expect(
      canEditCudyrForDate({
        role: 'admin',
        readOnly: false,
        recordDate: '2026-11-15',
        todayISO: '2027-01-02',
      })
    ).toBe(true);
    expect(
      canEditCudyrForDate({
        role: 'admin',
        readOnly: false,
        recordDate: '2026-12-02',
        todayISO: '2027-02-01',
      })
    ).toBe(false);
    expect(
      canEditCudyrForDate({
        role: 'admin',
        readOnly: false,
        recordDate: '2026-12-03',
        todayISO: '2027-02-01',
      })
    ).toBe(true);
  });

  it('respects explicit readOnly even for admin', () => {
    expect(
      canEditCudyrForDate({
        role: 'admin',
        readOnly: true,
        recordDate: '2026-04-12',
        todayISO: '2026-04-12',
      })
    ).toBe(false);
  });

  it('uses the clinical day during the overnight window for X and X - 1 access', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-22T12:59:00.000Z')); // 06:59 in Rapa Nui

    expect(
      canEditCudyrForDate({
        role: 'nurse_hospital',
        readOnly: false,
        recordDate: '2026-04-20',
        todayISO: resolveCurrentClinicalDay(),
      })
    ).toBe(true);

    vi.useRealTimers();
  });

  it('closes X - 1 access once the new clinical day starts', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-22T15:01:00.000Z')); // 09:01 in Rapa Nui

    expect(
      canEditCudyrForDate({
        role: 'nurse_hospital',
        readOnly: false,
        recordDate: '2026-04-20',
        todayISO: resolveCurrentClinicalDay(),
      })
    ).toBe(false);

    vi.useRealTimers();
  });
});
