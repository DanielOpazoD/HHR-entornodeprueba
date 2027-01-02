import { describe, expect, it } from 'vitest';
import {
  resolvePrintableShiftLabel,
  resolvePrintableStaffList,
} from '@/features/handoff/components/HandoffPrintHeader';
import { resolveHandoffRowReadOnly } from '@/features/handoff/controllers/handoffViewController';

describe('handoffPrintHeaderController', () => {
  it('builds a printable shift label from schedule bounds', () => {
    expect(
      resolvePrintableShiftLabel('day', {
        dayStart: '08:00',
        dayEnd: '20:00',
        nightStart: '20:00',
        nightEnd: '08:00',
      })
    ).toBe('Turno Largo (08:00 - 20:00)');
  });

  it('normalizes printable staff lists and reports fallback state', () => {
    expect(resolvePrintableStaffList(['Ana', '', 'Luis'], 'Sin especificar')).toEqual({
      text: 'Ana, Luis',
      isFallback: false,
    });
    expect(resolvePrintableStaffList([], 'Sin especificar')).toEqual({
      text: 'Sin especificar',
      isFallback: true,
    });
  });
});

describe('handoffRowController', () => {
  it('locks the nursing note when the day is read-only or stability rules block the field', () => {
    expect(
      resolveHandoffRowReadOnly({
        readOnly: false,
        noteField: 'handoffNoteDayShift',
        canEditField: () => true,
      })
    ).toBe(false);
    expect(
      resolveHandoffRowReadOnly({
        readOnly: false,
        noteField: 'handoffNoteDayShift',
        canEditField: () => false,
      })
    ).toBe(true);
    expect(
      resolveHandoffRowReadOnly({
        readOnly: true,
        noteField: 'handoffNoteNightShift',
        canEditField: () => true,
      })
    ).toBe(true);
  });
});
