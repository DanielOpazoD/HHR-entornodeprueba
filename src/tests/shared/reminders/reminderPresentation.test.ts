import { describe, expect, it } from 'vitest';
import {
  formatReminderDateRange,
  formatReminderPriorityLabel,
  formatReminderShiftLabel,
} from '@/features/reminders/domain/reminderPresentation';

describe('reminderPresentation', () => {
  it('formatea fechas en dd-mm-aaaa', () => {
    expect(formatReminderDateRange('2026-03-15', '2026-03-20')).toBe('15-03-2026 a 20-03-2026');
  });

  it('muestra la vigencia indefinida sin exponer la fecha centinela', () => {
    const range = formatReminderDateRange('2026-12-31', '9999-12-31');

    expect(range).toBe('desde 31-12-2026 · indefinida');
    expect(range).not.toContain('9999');
  });

  it('construye labels de prioridad y turno consistentes', () => {
    expect(formatReminderPriorityLabel(3)).toBe('Prioridad Crítica');
    expect(formatReminderShiftLabel('night')).toBe('Noche');
  });
});
